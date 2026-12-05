// What a searcher checks before it trusts anything it found through ENS. ENS says where a jar is; the chain says
// whether to believe it. A jar is used only if all of these hold on the chain the searcher is about to pay on:
//   1. the jar names the releaser, and the releaser names the jar (TJAR's own two-way link);
//   2. the guard's bytecode hash equals the GuardedRelease v2 hash pinned below (so ENS can't redirect funds to a
//      look-alike contract);
//   3. the releaser's resource token is the token the ENS record claims.
import { keccak256, parseAbi, type PublicClient } from "viem";
import type { JarRecord } from "./ens.ts";

/** keccak256 of GuardedRelease v2's deployed bytecode (identical on Sepolia and Hedera testnet, 5 Dec 2026). */
export const GUARD_V2_CODEHASH = "0xa63d3c2551ba77e50b38d62fd85ac2ea412eebf2e085bbdead1a3829b9ae53ab";

const jarAbi = parseAbi(["function releaser() view returns (address)"]);
const releaserAbi = parseAbi(["function TOKEN_JAR() view returns (address)", "function resource() view returns (address)"]);

export type Verdict = { ok: true } | { ok: false; reason: string };

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export async function verifyJar(pub: PublicClient, j: JarRecord, guard: `0x${string}`): Promise<Verdict> {
  const [jarReleaser, releaserJar, resource, guardCode] = await Promise.all([
    pub.readContract({ address: j.jar, abi: jarAbi, functionName: "releaser" }),
    pub.readContract({ address: j.releaser, abi: releaserAbi, functionName: "TOKEN_JAR" }),
    pub.readContract({ address: j.releaser, abi: releaserAbi, functionName: "resource" }),
    pub.getCode({ address: guard }),
  ]);
  if (!same(jarReleaser, j.releaser) || !same(releaserJar, j.jar)) return { ok: false, reason: "jar and releaser do not point to each other" };
  if (!same(resource, j.resource)) return { ok: false, reason: "resource token differs from the ENS record" };
  if (!guardCode || keccak256(guardCode) !== GUARD_V2_CODEHASH) return { ok: false, reason: "guard bytecode is not GuardedRelease v2" };
  return { ok: true };
}

/** Rolling one-hour spend cap, in resource-token base units. */
export function spendLimiter(capPerHour: bigint, now: () => number = Date.now) {
  const spent: { t: number; amount: bigint }[] = [];
  const total = () => {
    const cutoff = now() - 3_600_000;
    while (spent.length && spent[0].t < cutoff) spent.shift();
    return spent.reduce((s, x) => s + x.amount, 0n);
  };
  return {
    allows: (amount: bigint) => total() + amount <= capPerHour,
    record: (amount: bigint) => spent.push({ t: now(), amount }),
    spentLastHour: total,
  };
}
