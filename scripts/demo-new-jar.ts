// Live demo: a brand-new jar appears, and the agents find it through ENS alone, with no restart and no config change.
//  1. deploy the jar + releaser through the TJAR Factory on Sepolia and Hedera (same CREATE2 address on both);
//  2. seed it with some fees (test UNI + LINK);
//  3. list it as <label>.jarrunners.eth through JarDirectoryRegistrar (which checks the factory really made it) and
//     write its records in one resolver multicall.
// Within about a minute every searcher logs "discovered" and starts racing it; the shopkeeper starts repricing it.
// Run: node --env-file=.env scripts/demo-new-jar.ts jar3
import { readFileSync } from "node:fs";
import { createPublicClient, createWalletClient, encodeFunctionData, http, keccak256, parseAbi, stringToBytes, toHex, type Chain } from "viem";
import { packetToBytes } from "viem/ens";
import { privateKeyToAccount } from "viem/accounts";
import { hederaTestnet, sepolia } from "viem/chains";
import { ownedResolverAddress } from "./ens-register.ts";

// GuardedRelease v2 per chain (same as scripts/ens-guards.ts; not imported, because that script writes on import).
const GUARD_V2 = { 11155111: "0xbef50053A920117977171149929A5C47a3c81358", 296: "0x3745Aae3045e74813C4a60552bf0F9bC605fA820" } as const;

const label = process.argv[2] ?? "jar3";
const salt = keccak256(stringToBytes(`demo-${label}`));
const THRESHOLD = 25_000_000n; // 25 jrUSDC
const dep = JSON.parse(readFileSync("deployments/sepolia.json", "utf8"));
const T = dep.tokens;
const SEED = [
  { token: T.jrUNI, symbol: "UNI", ref: "0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984", decimals: 18, amount: 6n * 10n ** 18n },
  { token: T.jrLINK, symbol: "LINK", ref: "0x514910771AF9Ca656af840dff83E8264EcF986CA", decimals: 18, amount: 2n * 10n ** 18n },
];

const factoryAbi = parseAbi([
  "function deploy(address revenueToken, address revenueRecipient, uint256 threshold, address owner, address configSetter, bytes32 salt) returns (address jar, address releaser)",
  "function predictJar(address deployer, bytes32 salt) view returns (address)",
]);
const jarAbi = parseAbi(["function releaser() view returns (address)"]);
const tokenAbi = parseAbi(["function mint(address to, uint256 amount)"]);
const directoryAbi = parseAbi(["function listJar(string label, address jarDeployer, bytes32 salt, address resolver) returns (uint256)"]);
const resolverAbi = parseAbi(["function setText(bytes name, string key, string value)", "function multicall(bytes[] data) returns (bytes[])"]);

const account = privateKeyToAccount(process.env.DEPLOYER_KEY as `0x${string}`);
const t0 = Date.now();
const say = (m: string) => console.log(`[+${((Date.now() - t0) / 1000).toFixed(0).padStart(3)}s] ${m}`);

async function onChain(chain: Chain, rpc: string, legacy: boolean) {
  const pub = createPublicClient({ chain, transport: http(rpc) });
  const wallet = createWalletClient({ chain, transport: http(rpc), account });
  const opts = legacy ? { type: "legacy" as const, gas: 3_000_000n } : {};
  const jar = await pub.readContract({ address: dep.tjar.factory, abi: factoryAbi, functionName: "predictJar", args: [account.address, salt] });
  if ((await pub.getCode({ address: jar }))?.length) {
    say(`${chain.name}: ${label} already deployed at ${jar}`);
  } else {
    const hash = await wallet.writeContract({ address: dep.tjar.factory, abi: factoryAbi, functionName: "deploy",
      args: [T.jrUSDC, account.address, THRESHOLD, account.address, account.address, salt], ...opts });
    await pub.waitForTransactionReceipt({ hash });
    say(`${chain.name}: TJAR Factory deployed ${label} at ${jar}`);
  }
  const releaser = await pub.readContract({ address: jar, abi: jarAbi, functionName: "releaser" });
  for (const s of SEED) {
    const hash = await wallet.writeContract({ address: s.token, abi: tokenAbi, functionName: "mint", args: [jar, s.amount], ...(legacy ? { type: "legacy" as const } : {}) });
    await pub.waitForTransactionReceipt({ hash });
  }
  say(`${chain.name}: seeded ${label} with 6 UNI + 2 LINK (test tokens)`);
  return { jar, releaser };
}

const sep = await onChain(sepolia, process.env.SEPOLIA_RPC_URL!, false);
const hed = await onChain(hederaTestnet, process.env.HEDERA_RPC_URL!, true);
if (sep.jar !== hed.jar || sep.releaser !== hed.releaser) throw new Error("jar addresses differ between chains");

// ENS: the registrar checks Factory.predictJar, the jar <-> releaser link and the owner before issuing the name.
const pub = createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC_URL) });
const wallet = createWalletClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC_URL), account });
const { address: resolver } = await ownedResolverAddress(account.address);
const name = `${label}.jarrunners.eth`;
let hash = await wallet.writeContract({ address: dep.ens.jarDirectoryRegistrar, abi: directoryAbi, functionName: "listJar", args: [label, account.address, salt, resolver] });
await pub.waitForTransactionReceipt({ hash });
say(`ENS: JarDirectoryRegistrar verified the jar against the factory and issued ${name}`);
const records: Record<string, string> = {
  "jar.address": sep.jar,
  "jar.releaser": sep.releaser,
  "jar.chains": "11155111,296",
  "jar.resource": T.jrUSDC,
  "jar.guard": GUARD_V2[11155111],
  "jar.guard.11155111": GUARD_V2[11155111],
  "jar.guard.296": GUARD_V2[296],
  "jar.basket": JSON.stringify(SEED.map(({ token, symbol, ref, decimals }) => ({ token, symbol, ref, decimals }))),
  description: `Uniswap Token Jar listed live by Jar Runners (${label})`,
};
const dns = toHex(packetToBytes(name));
hash = await wallet.writeContract({ address: resolver, abi: resolverAbi, functionName: "multicall",
  args: [Object.entries(records).map(([k, v]) => encodeFunctionData({ abi: resolverAbi, functionName: "setText", args: [dns, k, v] }))] });
await pub.waitForTransactionReceipt({ hash });
say(`ENS: ${Object.keys(records).length} records written for ${name}. Agents re-read ENS every 60 s; watch for "discovered".`);
