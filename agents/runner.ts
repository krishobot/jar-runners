// A searcher agent. Loop: discover jars via ENS -> read each jar on this chain -> price the basket with the
// Uniswap Trading API -> decide() -> race through GuardedRelease. Every decision is printed as one JSON line.
// Run: RUNNER=swift CHAIN=sepolia node --env-file=.env agents/runner.ts
import { createPublicClient, createWalletClient, http, parseAbi, type Chain } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hederaTestnet, sepolia } from "viem/chains";
import { decide, type Strategy } from "./decide.ts";
import { agentsPaused, discoverJars, type JarRecord } from "./ens.ts";
import { spendLimiter, verifyJar } from "./trust.ts";
import { cachedQuoter, uniswapQuoter } from "./price.ts";
import { openDiary, type Diary } from "./hcs.ts";

// Founder's call (4 Dec): three personalities. marginBps = profit demanded over cost; haircutBps = minOut slack.
export const STRATEGIES: Record<string, Strategy> = {
  swift: { marginBps: 500, gasCost: 300_000n, haircutBps: 200 },
  steady: { marginBps: 1_200, gasCost: 300_000n, haircutBps: 100 },
  greedy: { marginBps: 3_000, gasCost: 300_000n, haircutBps: 50 },
};

const CHAINS: Record<string, { chain: Chain; rpc: string; legacy: boolean }> = {
  sepolia: { chain: sepolia, rpc: process.env.SEPOLIA_RPC_URL!, legacy: false },
  hedera: { chain: hederaTestnet, rpc: process.env.HEDERA_RPC_URL!, legacy: true },
};

const releaserAbi = parseAbi([
  "function nonce() view returns (uint256)",
  "function releaseCost() view returns (uint256 total, uint256 fee)",
]);
const erc20Abi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address, address) view returns (uint256)",
  "function approve(address, uint256) returns (bool)",
]);
const guardAbi = parseAbi([
  "function release(address releaser, uint256 nonce, address[] assets, uint256[] minOut, uint256 maxFee)",
]);

const name = process.env.RUNNER ?? "swift";
const strategy = STRATEGIES[name];
const target = CHAINS[process.env.CHAIN ?? "sepolia"];
if (!strategy || !target) throw new Error("set RUNNER to swift|steady|greedy and CHAIN to sepolia|hedera");
const key = process.env[`RUNNER_${name.toUpperCase()}_KEY`] as `0x${string}`;
const account = privateKeyToAccount(key);
const ens = createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC_URL) });
const pub = createPublicClient({ chain: target.chain, transport: http(target.rpc) });
const wallet = createWalletClient({ chain: target.chain, transport: http(target.rpc), account });
const freshQuote = uniswapQuoter(process.env.UNISWAP_API_KEY!, account.address);
const quote = cachedQuoter(freshQuote, 60_000);
// Safety limits: at most SPEND_CAP_PER_HOUR resource units paid for jars per rolling hour (default 2,000 jrUSDC).
const limiter = spendLimiter(BigInt(process.env.SPEND_CAP_PER_HOUR ?? "2000000000"));
const trusted = new Map<string, number>(); // jar name -> time it last passed verifyJar
let paused = false;
// Live gas: on Sepolia, value gasPrice x typical units with a Uniswap quote of WETH; elsewhere use the strategy value.
const WETH_REF = { token: "0x0000000000000000000000000000000000000000", symbol: "WETH", ref: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", decimals: 18 } as const;
const RELEASE_GAS_UNITS = 450_000n; // approve + guarded release, measured on Sepolia
const ENS_FROM_BLOCK = BigInt(process.env.ENS_FROM_BLOCK ?? "0");
const who = `${name}.runners.jarrunners.eth`;

const log = (event: Record<string, unknown>) =>
  console.log(JSON.stringify({ t: new Date().toISOString(), runner: who, chain: target.chain.id, ...event }, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));

// Exact-amount approval: the guard may pull only this release's cost, never more.
async function approveExactly(resource: `0x${string}`, guard: `0x${string}`, amount: bigint) {
  const a = await pub.readContract({ address: resource, abi: erc20Abi, functionName: "allowance", args: [account.address, guard] });
  if (a === amount) return;
  const hash = await wallet.writeContract({ address: resource, abi: erc20Abi, functionName: "approve", args: [guard, amount], ...(target.legacy ? { type: "legacy" as const } : {}) });
  await pub.waitForTransactionReceipt({ hash });
  // Public RPCs are load-balanced: wait until the node we simulate against also sees the new allowance.
  for (let i = 0; i < 6; i++) {
    const seen = await pub.readContract({ address: resource, abi: erc20Abi, functionName: "allowance", args: [account.address, guard] });
    if (seen === amount) return;
    await new Promise((r) => setTimeout(r, 2_000));
  }
}

async function gasCostNow(): Promise<bigint> {
  if (target.chain.id !== 11155111) return strategy.gasCost;
  try {
    const wei = (await pub.getGasPrice()) * RELEASE_GAS_UNITS;
    return await quote(WETH_REF, wei); // USDC base units, same scale as jrUSDC
  } catch {
    return strategy.gasCost;
  }
}

async function isTrusted(j: JarRecord, guard: `0x${string}`) {
  const at = trusted.get(j.name);
  if (at && Date.now() - at < 10 * 60_000) return true;
  const v = await verifyJar(pub, j, guard);
  if (!v.ok) { log({ jar: j.name, event: "untrusted", reason: v.reason, guard }); return false; }
  trusted.set(j.name, Date.now());
  return true;
}

async function look(j: JarRecord) {
  // Read everything at one block, so the nonce and the balances describe the same moment
  // (public RPC endpoints are load-balanced and can lag each other by a block or two).
  const blockNumber = await pub.getBlockNumber();
  const [nonce, [cost]] = await Promise.all([
    pub.readContract({ address: j.releaser, abi: releaserAbi, functionName: "nonce", blockNumber }),
    pub.readContract({ address: j.releaser, abi: releaserAbi, functionName: "releaseCost", blockNumber }),
  ]);
  const basket = await Promise.all(j.basket.map(async (b) => {
    const amount = await pub.readContract({ address: b.token, abi: erc20Abi, functionName: "balanceOf", args: [j.jar], blockNumber });
    return { token: b.token, amount, value: await quote(b, amount) };
  }));
  return { name: j.name, nonce, cost, basket };
}

// Hedera decision diary (HCS): release decisions and outcomes on Hedera, plus a heartbeat every 5 minutes.
let diary: Diary | undefined;
let lastBeat = 0;
const lastSeen = new Map<string, { decision: string; net: bigint; reason: string }>();

async function tick(jars: JarRecord[]) {
  for (const j of jars) {
    try {
      const view = await look(j);
      const gasCost = await gasCostNow();
      let d = decide(view, { ...strategy, gasCost });
      log({ jar: j.name, nonce: view.nonce, cost: view.cost, basket: view.basket, gasCost, decision: d.action, net: d.netProfit, reason: d.reason });
      lastSeen.set(j.name, { decision: d.action, net: d.netProfit, reason: d.reason });
      if (d.action !== "release") continue;
      const guard = j.guards[target.chain.id] ?? j.guard;
      if (paused) { log({ jar: j.name, event: "paused" }); continue; }
      if (!(await isTrusted(j, guard))) continue;
      const funds = await pub.readContract({ address: j.resource, abi: erc20Abi, functionName: "balanceOf", args: [account.address] });
      if (funds < view.cost) { log({ jar: j.name, event: "low-funds", funds, cost: view.cost }); continue; }
      if (!limiter.allows(view.cost)) { log({ jar: j.name, event: "spend-cap", spentLastHour: limiter.spentLastHour() }); continue; }
      // Re-price with fresh, exact-amount quotes (no cache) before committing money.
      const fresh = await Promise.all(view.basket.map(async (b, i) => ({ ...b, value: await freshQuote(j.basket[i], b.amount) })));
      d = decide({ ...view, basket: fresh }, { ...strategy, gasCost });
      if (d.action !== "release") { log({ jar: j.name, event: "fresh-quote-wait", reason: d.reason }); continue; }
      diary?.write({ event: "decide-release", jar: j.name, nonce: view.nonce, cost: view.cost, net: d.netProfit, gasCost, marginBps: strategy.marginBps,
        basket: fresh.map((b) => ({ token: b.token, amount: b.amount, value: b.value })), reason: d.reason });
      await approveExactly(j.resource, guard, view.cost);
      // Simulate first: a raced, re-priced or emptied jar fails here and costs nothing.
      const { request } = await pub.simulateContract({
        account, address: guard, abi: guardAbi, functionName: "release",
        args: [j.releaser, d.nonce, d.assets as `0x${string}`[], d.minOut, 0n],
        ...(target.legacy ? { type: "legacy" as const, gas: 700_000n } : {}),
      });
      const hash = await wallet.writeContract(request);
      const r = await pub.waitForTransactionReceipt({ hash });
      if (r.status === "success") limiter.record(view.cost);
      log({ jar: j.name, event: r.status === "success" ? "won" : "lost", tx: hash, nonce: d.nonce });
      diary?.write({ event: r.status === "success" ? "won" : "lost", jar: j.name, nonce: d.nonce, tx: hash });
    } catch (e) {
      const msg = (e as { shortMessage?: string; message: string }).shortMessage ?? (e as Error).message;
      const outcome = /InvalidNonce|0x756688fe/.test(msg) ? "lost-race" : /BelowMinOut|0xf5a8d998/.test(msg) ? "guard-saved" : "error";
      log({ jar: j.name, event: outcome, error: msg.slice(0, 200) });
      if (outcome !== "error") diary?.write({ event: outcome, jar: j.name });
    }
  }
}

async function main() {
  let jars: JarRecord[] = [];
  let lastDiscovery = 0;
  log({ event: "start", address: account.address, strategy });
  if (target.chain.id === 296 && process.env.HCS_TOPIC_ID) {
    diary = await openDiary({ evmAddress: account.address, key, topicId: process.env.HCS_TOPIC_ID, agent: who, log }).catch((e) => {
      log({ event: "diary-off", error: String(e).slice(0, 160) });
      return undefined;
    });
    diary?.write({ event: "start", strategy });
  }
  for (;;) {
    // Re-read ENS every minute: new jars are picked up without a restart, and the shared stop switch is honoured.
    if (Date.now() - lastDiscovery > 60_000) {
      const found = (await discoverJars(ens, "jarrunners.eth", ENS_FROM_BLOCK)).filter((j) => j.chains.includes(target.chain.id));
      const added = found.filter((f) => !jars.some((j) => j.name === f.name)).map((f) => f.name);
      jars = found;
      lastDiscovery = Date.now();
      const nowPaused = await agentsPaused(ens, "jarrunners.eth");
      if (nowPaused !== paused) { paused = nowPaused; log({ event: paused ? "stop-switch-on" : "stop-switch-off" }); diary?.write({ event: paused ? "stop-switch-on" : "stop-switch-off" }); }
      if (added.length) { log({ event: "discovered", jars: added }); diary?.write({ event: "discovered", jars: added }); }
    }
    await tick(jars);
    if (diary && Date.now() - lastBeat > 5 * 60_000) {
      diary.write({ event: "heartbeat", jars: Object.fromEntries([...lastSeen].map(([k, v]) => [k, { decision: v.decision, net: v.net }])) });
      lastBeat = Date.now();
    }
    if (process.env.ONCE) break;
    await new Promise((r) => setTimeout(r, Number(process.env.RUNNER_EVERY_MS ?? 10_000)));
  }
}

main().catch((e) => { log({ event: "fatal", error: String(e) }); process.exit(1); });
