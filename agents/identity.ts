// Each agent's identity is an ENS name, <agent>.runners.jarrunners.eth, owned by the agent's own key and resolving to
// it on Ethereum and on Hedera testnet (scripts/ens-agents.ts). At startup an agent checks that this still holds, so
// what other agents, judges and payers read in ENS is what the agent actually signs with.
import { labelhash, parseAbi, type PublicClient } from "viem";
import { findSubregistry, UNIVERSAL_RESOLVER } from "./ens.ts";

export const HEDERA_COIN_TYPE = 0x80000000n | 296n; // ENSIP-11

export type Identity = { name: string; self: string; owner: string | null; ethAddr: string | null; hederaAddr: string | null };
export type IdentityVerdict = { ok: true } | { ok: false; reason: string };

const same = (a: string | null, b: string) => !!a && a.toLowerCase() === b.toLowerCase();

export function checkIdentity(i: Identity): IdentityVerdict {
  if (!same(i.owner, i.self)) return { ok: false, reason: `${i.name} is owned by ${i.owner ?? "nobody"}, not ${i.self}` };
  if (!same(i.ethAddr, i.self)) return { ok: false, reason: `${i.name} addr (Ethereum) is ${i.ethAddr ?? "unset"}` };
  if (!same(i.hederaAddr, i.self)) return { ok: false, reason: `${i.name} addr (Hedera) is ${i.hederaAddr ?? "unset"}` };
  return { ok: true };
}

const regAbi = parseAbi([
  "function getSubregistry(string label) view returns (address)",
  "function getState(uint256 anyId) view returns ((uint8 status, uint64 expiry, address latestOwner, uint256 tokenId, uint256 resource))",
]);

/** Reads `<label>.runners.jarrunners.eth` from ENS: the registry owner and both addr records. */
export async function readIdentity(ens: PublicClient, label: string, self: string): Promise<Identity> {
  const name = `${label}.runners.jarrunners.eth`;
  const parentReg = await findSubregistry(ens, "jarrunners");
  const runnersReg = await ens.readContract({ address: parentReg, abi: regAbi, functionName: "getSubregistry", args: ["runners"] });
  const [state, ethAddr, hederaAddr] = await Promise.all([
    ens.readContract({ address: runnersReg, abi: regAbi, functionName: "getState", args: [BigInt(labelhash(label))] }),
    ens.getEnsAddress({ name, universalResolverAddress: UNIVERSAL_RESOLVER }).catch(() => null),
    ens.getEnsAddress({ name, coinType: HEDERA_COIN_TYPE, universalResolverAddress: UNIVERSAL_RESOLVER }).catch(() => null),
  ]);
  return { name, self, owner: state.status === 0 ? null : state.latestOwner, ethAddr, hederaAddr };
}
