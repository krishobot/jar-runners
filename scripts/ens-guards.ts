// Points every jar's ENS records at GuardedRelease v2, one record per chain (the v2 addresses differ by chain).
// Agents read jar.guard.<chainId> and refuse any guard whose bytecode hash is not the pinned one in agents/trust.ts.
// Run: node --env-file=.env scripts/ens-guards.ts
import { createPublicClient, createWalletClient, http, parseAbi, toHex } from "viem";
import { packetToBytes } from "viem/ens";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { ownedResolverAddress } from "./ens-register.ts";

export const GUARD_V2 = {
  11155111: "0xbef50053A920117977171149929A5C47a3c81358",
  296: "0x3745Aae3045e74813C4a60552bf0F9bC605fA820",
} as const;

const resolverAbi = parseAbi(["function setText(bytes name, string key, string value)"]);
const account = privateKeyToAccount(process.env.DEPLOYER_KEY as `0x${string}`);
const transport = http(process.env.SEPOLIA_RPC_URL);
const pub = createPublicClient({ chain: sepolia, transport });
const wallet = createWalletClient({ chain: sepolia, transport, account });
const { address: resolver } = await ownedResolverAddress(account.address);

for (const name of ["jar1.jarrunners.eth", "jar2.jarrunners.eth"]) {
  const records: Record<string, string> = {
    "jar.guard": GUARD_V2[11155111],
    "jar.guard.11155111": GUARD_V2[11155111],
    "jar.guard.296": GUARD_V2[296],
  };
  for (const [key, value] of Object.entries(records)) {
    const hash = await wallet.writeContract({ address: resolver, abi: resolverAbi, functionName: "setText", args: [toHex(packetToBytes(name)), key, value] });
    const r = await pub.waitForTransactionReceipt({ hash });
    console.log(`${name} ${key} = ${value}: ${r.status}`);
  }
}
