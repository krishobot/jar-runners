// The shopkeeper (jar operator) agent. Loop: discover our jars via ENS -> notice releases (nonce moves we did not
// cause) -> reprice() -> setConfig on the releaser. With DRIP=1 it also plays the demo app that pays its fees
// into the jars, so the market keeps moving.
// Run: CHAIN=sepolia DRIP=1 node --env-file=.env agents/shopkeeper.ts
import { createPublicClient, createWalletClient, http, parseAbi, type Chain } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hederaTestnet, sepolia } from "viem/chains";
import { discoverJars, type JarRecord } from "./ens.ts";
import { reprice, type Policy } from "./reprice.ts";

// Founder can tune these; recorded in DECISIONS.md.
export const POLICY: Policy = {
  fastSeconds: 120, staleSeconds: 600, raiseBps: 1_500, lowerBps: 1_000, floor: 20_000_000n, ceiling: 2_000_000_000n,
};
// Fee drip per basket token per round, in token base units (the demo "app" revenue).
const DRIP: Record<string, bigint> = { WBTC: 50_000n, UNI: 3n * 10n ** 18n, LINK: 6n * 10n ** 18n };
const DRIP_EVERY_MS = Number(process.env.DRIP_EVERY_MS ?? 90_000);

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
const mintAbi = parseAbi(["function mint(address to, uint256 amount)"]);

const account = privateKeyToAccount(process.env.DEPLOYER_KEY as `0x${string}`);
const ens = createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC_URL) });
const pub = createPublicClient({ chain: target.chain, transport: http(target.rpc) });
const wallet = createWalletClient({ chain: target.chain, transport: http(target.rpc), account });
const legacy = target.legacy ? { type: "legacy" as const } : {};
const log = (e: Record<string, unknown>) =>
  console.log(JSON.stringify({ t: new Date().toISOString(), agent: "shopkeeper.jarrunners.eth", chain: target.chain.id, ...e }, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));

type State = { nonce: bigint; lastRelease?: number; previousRelease?: number; lastRepriced: number };
const state = new Map<string, State>();
const nowS = () => Math.floor(Date.now() / 1000);

async function send(req: Parameters<typeof wallet.writeContract>[0]) {
  const hash = await wallet.writeContract({ ...req, ...legacy } as Parameters<typeof wallet.writeContract>[0]);
  await pub.waitForTransactionReceipt({ hash });
  return hash;
}

async function watch(j: JarRecord) {
  const nonce = await pub.readContract({ address: j.releaser, abi: releaserAbi, functionName: "nonce" });
  let s = state.get(j.name);
  if (!s) {
    state.set(j.name, { nonce, lastRepriced: nowS() });
    return;
  }
  if (nonce > s.nonce) {
    // Our own setConfig bumps are accounted for in `s.nonce` right after we send them, so any move here is a release.
    s = { ...s, nonce, previousRelease: s.lastRelease, lastRelease: nowS() };
    state.set(j.name, s);
    log({ jar: j.name, event: "release-seen", nonce });
  }
  const threshold = await pub.readContract({ address: j.releaser, abi: releaserAbi, functionName: "threshold" });
  const r = reprice({ threshold, lastRelease: s.lastRelease, previousRelease: s.previousRelease, lastRepriced: s.lastRepriced, now: nowS() }, POLICY);
  if (r.action === "keep") return;
  const [resource, recipient, maxLen] = await Promise.all([
    pub.readContract({ address: j.releaser, abi: releaserAbi, functionName: "resource" }),
    pub.readContract({ address: j.releaser, abi: releaserAbi, functionName: "resourceRecipient" }),
    pub.readContract({ address: j.releaser, abi: releaserAbi, functionName: "maxReleaseLength" }),
  ]);
  const hash = await send({ address: j.releaser, abi: releaserAbi, functionName: "setConfig", args: [resource, recipient, r.threshold, maxLen], account, chain: target.chain });
  state.set(j.name, { ...s, nonce: s.nonce + 1n, lastRepriced: nowS() });
  log({ jar: j.name, event: r.action, from: threshold, to: r.threshold, reason: r.reason, tx: hash });
}

async function drip(j: JarRecord) {
  for (const b of j.basket) {
    const amount = DRIP[b.symbol];
    if (!amount) continue;
    const hash = await send({ address: b.token, abi: mintAbi, functionName: "mint", args: [j.jar, amount], account, chain: target.chain });
    log({ jar: j.name, event: "fee-drip", token: b.symbol, amount, tx: hash });
  }
}

async function main() {
  let jars: JarRecord[] = [];
  let lastDiscovery = 0;
  let lastDrip = 0;
  log({ event: "start", owner: account.address, policy: POLICY, drip: !!process.env.DRIP });
  for (;;) {
    if (Date.now() - lastDiscovery > 5 * 60_000) {
      jars = (await discoverJars(ens, "jarrunners.eth", BigInt(process.env.ENS_FROM_BLOCK ?? "0"))).filter((j) => j.chains.includes(target.chain.id));
      lastDiscovery = Date.now();
      log({ event: "discovered", jars: jars.map((j) => j.name) });
    }
    for (const j of jars) {
      try {
        await watch(j);
      } catch (e) {
        log({ jar: j.name, event: "error", error: String((e as { shortMessage?: string }).shortMessage ?? e).slice(0, 200) });
      }
    }
    if (process.env.DRIP && Date.now() - lastDrip > DRIP_EVERY_MS) {
      for (const j of jars) await drip(j).catch((e) => log({ jar: j.name, event: "drip-error", error: String(e).slice(0, 200) }));
      lastDrip = Date.now();
    }
    if (process.env.ONCE) break;
    await new Promise((r) => setTimeout(r, 20_000));
  }
}

main().catch((e) => { log({ event: "fatal", error: String(e) }); process.exit(1); });
