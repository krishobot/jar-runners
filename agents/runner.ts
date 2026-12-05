// A searcher agent. Loop: discover jars via ENS -> read each jar on this chain -> price the basket with the
// Uniswap Trading API -> decide() -> race through GuardedRelease. Every decision is printed as one JSON line.
// Run: RUNNER=swift CHAIN=sepolia node --env-file=.env agents/runner.ts
import { createPublicClient, createWalletClient, http, maxUint256, parseAbi, type Chain } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hederaTestnet, sepolia } from "viem/chains";
import { decide, type Strategy } from "./decide.ts";
import { discoverJars, type JarRecord } from "./ens.ts";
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
const quote = cachedQuoter(uniswapQuoter(process.env.UNISWAP_API_KEY!, account.address), 60_000);
const ENS_FROM_BLOCK = BigInt(process.env.ENS_FROM_BLOCK ?? "0");
const who = `${name}.runners.jarrunners.eth`;

const log = (event: Record<string, unknown>) =>
  console.log(JSON.stringify({ t: new Date().toISOString(), runner: who, chain: target.chain.id, ...event }, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));

async function ensureAllowance(resource: `0x${string}`, guard: `0x${string}`) {
  const a = await pub.readContract({ address: resource, abi: erc20Abi, functionName: "allowance", args: [account.address, guard] });
  if (a > 10n ** 30n) return;
  const hash = await wallet.writeContract({ address: resource, abi: erc20Abi, functionName: "approve", args: [guard, maxUint256], ...(target.legacy ? { type: "legacy" as const } : {}) });
  await pub.waitForTransactionReceipt({ hash });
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
      const d = decide(view, strategy);
      log({ jar: j.name, nonce: view.nonce, cost: view.cost, basket: view.basket, decision: d.action, net: d.netProfit, reason: d.reason });
      lastSeen.set(j.name, { decision: d.action, net: d.netProfit, reason: d.reason });
      if (d.action !== "release") continue;
      diary?.write({ event: "decide-release", jar: j.name, nonce: view.nonce, cost: view.cost, net: d.netProfit, marginBps: strategy.marginBps,
        basket: view.basket.map((b) => ({ token: b.token, amount: b.amount, value: b.value })), reason: d.reason });
      await ensureAllowance(j.resource, j.guard);
      const hash = await wallet.writeContract({
        address: j.guard, abi: guardAbi, functionName: "release",
        args: [j.releaser, d.nonce, d.assets as `0x${string}`[], d.minOut, 0n],
        ...(target.legacy ? { type: "legacy" as const, gas: 700_000n } : {}),
      });
      const r = await pub.waitForTransactionReceipt({ hash });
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
    if (Date.now() - lastDiscovery > 5 * 60_000) {
      jars = (await discoverJars(ens, "jarrunners.eth", ENS_FROM_BLOCK)).filter((j) => j.chains.includes(target.chain.id));
      lastDiscovery = Date.now();
      log({ event: "discovered", jars: jars.map((j) => j.name) });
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
