// Jar discovery through ENS only. Nothing here knows a jar address in advance:
// the jar names come from the jarrunners.eth subregistry's LabelRegistered events,
// and every jar fact comes from resolving that name's text records.
import { parseAbi, parseAbiItem, zeroAddress, type PublicClient } from "viem";

export const UNIVERSAL_RESOLVER = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe" as const;
const ETH_REGISTRAR_V2 = "0xf633e7FC17e2bbE0D0965D18ec1821dcB754a3d3" as const;

export type BasketEntry = { token: `0x${string}`; symbol: string; ref: `0x${string}`; decimals: number };

export type JarRecord = {
  name: string;
  jar: `0x${string}`;
  releaser: `0x${string}`;
  chains: number[];
  resource: `0x${string}`;
  guard: `0x${string}`;
  /** Per-chain guard addresses (jar.guard.<chainId>); falls back to jar.guard. */
  guards: Record<number, `0x${string}`>;
  basket: BasketEntry[];
};

const labelRegistered = parseAbiItem(
  "event LabelRegistered(uint256 indexed tokenId, bytes32 indexed labelHash, string label, address owner, uint64 expiry, address indexed sender)",
);

/** Parses the text records of one jar name. Returns null if any required record is missing or malformed. */
export function parseJarRecords(name: string, text: Record<string, string | null>): JarRecord | null {
  const need = ["jar.address", "jar.releaser", "jar.chains", "jar.resource", "jar.guard", "jar.basket"];
  if (need.some((k) => !text[k])) return null;
  let basket: BasketEntry[];
  try {
    basket = JSON.parse(text["jar.basket"]!);
  } catch {
    return null;
  }
  if (!Array.isArray(basket) || basket.length === 0) return null;
  const chains = text["jar.chains"]!.split(",").map((c) => Number(c.trim())).filter((c) => Number.isInteger(c) && c > 0);
  return {
    name,
    jar: text["jar.address"] as `0x${string}`,
    releaser: text["jar.releaser"] as `0x${string}`,
    chains,
    resource: text["jar.resource"] as `0x${string}`,
    guard: text["jar.guard"] as `0x${string}`,
    guards: Object.fromEntries(
      chains.map((c) => [c, (text[`jar.guard.${c}`] || text["jar.guard"]) as `0x${string}`]),
    ),
    basket,
  };
}

/** The jarrunners.eth subregistry, found by asking the .eth registry (not hard-coded). */
export async function findSubregistry(ens: PublicClient, parentLabel: string) {
  const ethRegistry = await ens.readContract({
    address: ETH_REGISTRAR_V2, abi: parseAbi(["function ETH_REGISTRY() view returns (address)"]), functionName: "ETH_REGISTRY",
  });
  const sub = await ens.readContract({
    address: ethRegistry, abi: parseAbi(["function getSubregistry(string label) view returns (address)"]),
    functionName: "getSubregistry", args: [parentLabel],
  });
  if (sub === zeroAddress) throw new Error(`${parentLabel}.eth has no subregistry`);
  return sub;
}

/** Every jar listed under `parent` (e.g. "jarrunners.eth"), with its records. */
export async function discoverJars(ens: PublicClient, parent: string, fromBlock: bigint): Promise<JarRecord[]> {
  const sub = await findSubregistry(ens, parent.replace(/\.eth$/, ""));
  const logs = await ens.getLogs({ address: sub, event: labelRegistered, fromBlock, toBlock: "latest" });
  const labels = [...new Set(logs.map((l) => l.args.label!).filter(Boolean))];
  const jars: JarRecord[] = [];
  for (const label of labels) {
    const name = `${label}.${parent}`;
    const keys = ["jar.address", "jar.releaser", "jar.chains", "jar.resource", "jar.guard", "jar.guard.11155111", "jar.guard.296", "jar.basket"];
    const text: Record<string, string | null> = {};
    // Names under jarrunners.eth that are not jars (e.g. runners.jarrunners.eth, the agents) have no jar.address.
    text["jar.address"] = await ens.getEnsText({ name, key: "jar.address", universalResolverAddress: UNIVERSAL_RESOLVER }).catch(() => null);
    if (!text["jar.address"]) continue;
    for (const key of keys.slice(1)) {
      text[key] = await ens.getEnsText({ name, key, universalResolverAddress: UNIVERSAL_RESOLVER }).catch(() => null);
    }
    const rec = parseJarRecords(name, text);
    if (rec) jars.push(rec);
  }
  return jars;
}

/** The shared stop switch: if jarrunners.eth's text record `agents.paused` is "true", every agent stops trading. */
export async function agentsPaused(ens: PublicClient, parent: string): Promise<boolean> {
  const v = await ens.getEnsText({ name: parent, key: "agents.paused", universalResolverAddress: UNIVERSAL_RESOLVER }).catch(() => null);
  return (v ?? "").trim().toLowerCase() === "true";
}
