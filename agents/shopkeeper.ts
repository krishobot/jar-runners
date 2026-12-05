// The shopkeeper (jar operator) agent.
//  Watch loop (every 5 s): read new Released events with their block times and the price each searcher paid,
//    value each jar with the same Uniswap quotes searchers use, run reprice(), and send setConfig when it says so.
//  Drip loop (DRIP=1, every 45 s from round start): the demo app paying its fees into the jars.
// Run: CHAIN=sepolia PROFILE=demo DRIP=1 node --env-file=.env agents/shopkeeper.ts
import { createPublicClient, createWalletClient, http, parseAbi, parseAbiItem, type Chain } from "viem";
import { nonceManager, privateKeyToAccount } from "viem/accounts";
import { hederaTestnet, sepolia } from "viem/chains";
import { discoverJars, type JarRecord } from "./ens.ts";
import { cachedQuoter, uniswapQuoter } from "./price.ts";
import { DEMO, PROD, reprice, type JarHistory } from "./reprice.ts";
import { openDiary, type Diary } from "./hcs.ts";
import { checkIdentity, readIdentity } from "./identity.ts";

const POLICY = process.env.PROFILE === "prod" ? PROD : DEMO;
const DRIP: Record<string, bigint> = { WBTC: 50_000n, UNI: 3n * 10n ** 18n, LINK: 6n * 10n ** 18n };
const DRIP_EVERY_MS = Number(process.env.DRIP_EVERY_MS ?? 45_000);
const WATCH_EVERY_MS = Number(process.env.WATCH_EVERY_MS ?? 5_000);

const CHAINS: Record<string, { chain: Chain; rpc: string; legacy: boolean }> = {
  sepolia: { chain: sepolia, rpc: process.env.SEPOLIA_RPC_URL!, legacy: false },
  hedera: { chain: hederaTestnet, rpc: process.env.HEDERA_RPC_URL!, legacy: true },
};
const target = CHAINS[process.env.CHAIN ?? "sepolia"];
if (!target) throw new Error("set CHAIN to sepolia|hedera");

const releaserAbi = parseAbi([
  "function nonce() view returns (uint256)",
  "function threshold() view returns (uint256)",
  "function resource() view returns (address)",
  "function resourceRecipient() view returns (address)",
  "function maxReleaseLength() view returns (uint256)",
  "function setConfig(address resource, address resourceRecipient, uint256 threshold, uint256 maxReleaseLength)",
]);
const released = parseAbiItem(
  "event Released(uint256 indexed nonce, address indexed recipient, address indexed resource, address resourceRecipient, uint256 threshold, uint256 fee, address feeRecipient, address[] assets)",
);
const erc20Abi = parseAbi(["function balanceOf(address) view returns (uint256)", "function mint(address to, uint256 amount)"]);

// One key for setConfig and drips; the nonce manager keeps the two loops from colliding.
const account = privateKeyToAccount(process.env.DEPLOYER_KEY as `0x${string}`, { nonceManager });
const ens = createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC_URL) });
const pub = createPublicClient({ chain: target.chain, transport: http(target.rpc) });
const wallet = createWalletClient({ chain: target.chain, transport: http(target.rpc), account });
const legacy = target.legacy ? { type: "legacy" as const } : {};
const quote = cachedQuoter(uniswapQuoter(process.env.UNISWAP_API_KEY!, account.address), 60_000);
const log = (e: Record<string, unknown>) =>
  console.log(JSON.stringify({ t: new Date().toISOString(), agent: "shop.runners.jarrunners.eth", chain: target.chain.id, ...e }, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));

let diary: Diary | undefined;
const lastPrice = new Map<string, bigint>();

type Track = Omit<JarHistory, "price" | "value" | "now"> & { fromBlock: bigint; lastHoldLog: number };
const tracks = new Map<string, Track>();
const blockTime = new Map<bigint, number>();

async function timeOf(blockNumber: bigint) {
  let t = blockTime.get(blockNumber);
  if (t === undefined) {
    t = Number((await pub.getBlock({ blockNumber })).timestamp);
    blockTime.set(blockNumber, t);
  }
  return t;
}

async function jarValue(j: JarRecord, blockNumber: bigint) {
  try {
    let total = 0n;
    for (const b of j.basket) {
      const amount = await pub.readContract({ address: b.token, abi: erc20Abi, functionName: "balanceOf", args: [j.jar], blockNumber });
      total += await quote(b, amount);
    }
    return total;
  } catch {
    return undefined; // quotes failed: reprice() will refuse to cut
  }
}

async function watch(j: JarRecord) {
  const head = await pub.getBlock();
  const now = Number(head.timestamp);
  let tr = tracks.get(j.name);
  if (!tr) {
    tr = { anchor: now, lastRepriced: 0, fromBlock: head.number - 1n, lastHoldLog: 0 };
    tracks.set(j.name, tr);
    log({ jar: j.name, event: "watching", block: head.number });
    return;
  }

  // New releases since the last poll, timed by their blocks.
  // Read events one block behind the head: public RPCs are load-balanced and the node serving getLogs can be a block
  // behind the one that reported the head. Skip when there is no new block yet (Sepolia: 12 s blocks, 5 s polls).
  const upTo = head.number - 1n;
  const events = upTo > tr.fromBlock
    ? await pub.getContractEvents({ address: j.releaser, abi: [released], eventName: "Released", fromBlock: tr.fromBlock + 1n, toBlock: upTo })
    : [];
  for (const e of events) {
    const t = await timeOf(e.blockNumber!);
    tr.previousRelease = tr.lastRelease ?? tr.anchor;
    tr.lastRelease = t;
    tr.paid = e.args.threshold!;
    log({ jar: j.name, event: "release-seen", nonce: e.args.nonce, paid: e.args.threshold, by: e.args.recipient, interval: t - tr.previousRelease, tx: e.transactionHash });
    diary?.write({ event: "release-seen", jar: j.name, nonce: e.args.nonce, paid: e.args.threshold, interval: t - tr.previousRelease, target: POLICY.targetSeconds, tx: e.transactionHash });
  }
  if (upTo > tr.fromBlock) tr.fromBlock = upTo;

  const price = await pub.readContract({ address: j.releaser, abi: releaserAbi, functionName: "threshold", blockNumber: head.number });
  const value = await jarValue(j, head.number);
  lastPrice.set(j.name, price);
  const r = reprice({ ...tr, price, value, now }, POLICY);
  if (r.action === "keep") {
    if (now - tr.lastHoldLog >= 30) { log({ jar: j.name, event: "hold", price, value, reason: r.reason }); tr.lastHoldLog = now; }
    return;
  }

  // Re-check the nonce right before changing terms: if a release just landed, decide again next poll.
  const n1 = await pub.readContract({ address: j.releaser, abi: releaserAbi, functionName: "nonce", blockNumber: head.number });
  const n2 = await pub.readContract({ address: j.releaser, abi: releaserAbi, functionName: "nonce" });
  if (n2 !== n1) return;
  const [resource, recipient, maxLen] = await Promise.all([
    pub.readContract({ address: j.releaser, abi: releaserAbi, functionName: "resource" }),
    pub.readContract({ address: j.releaser, abi: releaserAbi, functionName: "resourceRecipient" }),
    pub.readContract({ address: j.releaser, abi: releaserAbi, functionName: "maxReleaseLength" }),
  ]);
  const hash = await wallet.writeContract({ address: j.releaser, abi: releaserAbi, functionName: "setConfig", args: [resource, recipient, r.price, maxLen], account, chain: target.chain, ...legacy });
  const rc = await pub.waitForTransactionReceipt({ hash });
  tr.lastRepriced = await timeOf(rc.blockNumber);
  log({ jar: j.name, event: r.action, rule: r.rule, from: price, to: r.price, factor: r.factor, value, target: POLICY.targetSeconds, reason: r.reason, tx: hash });
  diary?.write({ event: r.action, rule: r.rule, jar: j.name, from: price, to: r.price, factor: Number(r.factor.toFixed(4)), value, target: POLICY.targetSeconds, reason: r.reason, tx: hash });
  lastPrice.set(j.name, r.price);
}

async function dripRound(jars: JarRecord[]) {
  const sends = jars.flatMap((j) => j.basket.filter((b) => DRIP[b.symbol]).map(async (b) => {
    const hash = await wallet.writeContract({ address: b.token, abi: erc20Abi, functionName: "mint", args: [j.jar, DRIP[b.symbol]], account, chain: target.chain, ...legacy });
    log({ jar: j.name, event: "fee-drip", token: b.symbol, amount: DRIP[b.symbol], tx: hash });
  }));
  await Promise.allSettled(sends);
}

async function main() {
  const jars = (await discoverJars(ens, "jarrunners.eth", BigInt(process.env.ENS_FROM_BLOCK ?? "0"))).filter((j) => j.chains.includes(target.chain.id));
  log({ event: "start", owner: account.address, profile: process.env.PROFILE ?? "demo", policy: POLICY, jars: jars.map((j) => j.name), drip: !!process.env.DRIP });
  const identity = await readIdentity(ens, "shop", account.address).then(checkIdentity).catch((e) => ({ ok: false as const, reason: String(e).slice(0, 160) }));
  log({ event: identity.ok ? "identity-verified" : "identity-mismatch", name: "shop.runners.jarrunners.eth", ...(identity.ok ? {} : { reason: identity.reason }) });
  if (target.chain.id === 296 && process.env.HCS_TOPIC_ID) {
    diary = await openDiary({ evmAddress: account.address, key: process.env.DEPLOYER_KEY!, topicId: process.env.HCS_TOPIC_ID, agent: "shop.runners.jarrunners.eth", log }).catch((e) => {
      log({ event: "diary-off", error: String(e).slice(0, 160) });
      return undefined;
    });
    diary?.write({ event: "start", identity: identity.ok ? "shop.runners.jarrunners.eth verified" : identity.reason, profile: process.env.PROFILE ?? "demo", targetSeconds: POLICY.targetSeconds, jars: jars.map((j) => j.name) });
    setInterval(() => diary?.write({ event: "heartbeat", prices: Object.fromEntries(lastPrice) }), 5 * 60_000);
  }

  if (process.env.DRIP) {
    const tick = () => dripRound(jars).catch((e) => log({ event: "drip-error", error: String(e).slice(0, 200) }));
    setInterval(tick, DRIP_EVERY_MS);
    void tick();
  }
  let lastDiscovery = Date.now();
  for (;;) {
    // Re-read ENS every minute: a jar listed while the shop runs is watched, repriced and dripped without a restart.
    if (Date.now() - lastDiscovery > 60_000) {
      lastDiscovery = Date.now();
      const found = await discoverJars(ens, "jarrunners.eth", BigInt(process.env.ENS_FROM_BLOCK ?? "0"))
        .then((f) => f.filter((j) => j.chains.includes(target.chain.id))).catch(() => jars);
      const added = found.filter((f) => !jars.some((j) => j.name === f.name)).map((f) => f.name);
      jars.splice(0, jars.length, ...found); // in place: the drip timer holds the same array
      if (added.length) { log({ event: "discovered", jars: added }); diary?.write({ event: "discovered", jars: added }); }
    }
    for (const j of jars) {
      try {
        await watch(j);
      } catch (e) {
        log({ jar: j.name, event: "error", error: String((e as { shortMessage?: string }).shortMessage ?? e).slice(0, 200) });
      }
    }
    if (process.env.ONCE) break;
    await new Promise((r) => setTimeout(r, WATCH_EVERY_MS));
  }
  if (process.env.ONCE) process.exit(0);
}

main().catch((e) => { log({ event: "fatal", error: String(e) }); process.exit(1); });
