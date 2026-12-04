// Registers jarrunners.eth on Sepolia ENSv2 for the deployer, with its own ENSv2 resolver.
// Mirrors the steps of ENS's ens-cli (deploy OwnedResolver -> commit -> wait -> approve -> register),
// signed locally with the testnet deployer key. Run: node --env-file=.env scripts/ens-register.ts
import {
  concat, createPublicClient, createWalletClient, encodeAbiParameters, encodeFunctionData, getContractAddress,
  http, keccak256, parseAbi, stringToBytes, toHex, zeroAddress, zeroHash,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { randomBytes } from "node:crypto";

export const ENS_V2_SEPOLIA = {
  registrar: "0xf633e7FC17e2bbE0D0965D18ec1821dcB754a3d3",
  paymentToken: "0x240b0316Df57887DBBE58b586508b19e633a14aa", // ENS test USDC, open mint on Sepolia
  resolverFactory: "0xDa70306C98E97eCe36F997a21368e53298572991",
  resolverImplementation: "0x115eb53F0c60696633855F90b138178Fb40b2b2C",
} as const;

const ALL_ROLES = BigInt("0x" + "1".repeat(64));
const LABEL = process.env.ENS_LABEL ?? "jarrunners";
const DURATION = 31_536_000n; // 1 year

const registrarAbi = parseAbi([
  "function isAvailable(string label) view returns (bool)",
  "function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)",
  "function makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) view returns (bytes32)",
  "function commit(bytes32 commitment)",
  "function register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256)",
]);
const factoryAbi = parseAbi([
  "function proxyLogic() view returns (address)",
  "function deployProxy(address implementation, uint256 salt, bytes data) returns (address)",
]);
const resolverInitAbi = parseAbi(["function initialize((address account, uint256 roleBitmap)[] grants, bytes[] calls)"]);
const erc20Abi = parseAbi(["function approve(address spender, uint256 amount) returns (bool)"]);

const account = privateKeyToAccount(process.env.DEPLOYER_KEY as `0x${string}`);
const transport = http(process.env.SEPOLIA_RPC_URL);
const pub = createPublicClient({ chain: sepolia, transport });
const wallet = createWalletClient({ chain: sepolia, transport, account });

async function send(label: string, to: `0x${string}`, data: `0x${string}`) {
  const hash = await wallet.sendTransaction({ to, data });
  const r = await pub.waitForTransactionReceipt({ hash });
  console.log(`${label}: ${r.status} ${hash}`);
  if (r.status !== "success") throw new Error(`${label} failed`);
}

/** The deployer's canonical OwnedResolver address, computed the way ens-cli does. */
export async function ownedResolverAddress(owner: `0x${string}`) {
  const proxyLogic = await pub.readContract({ address: ENS_V2_SEPOLIA.resolverFactory, abi: factoryAbi, functionName: "proxyLogic" });
  const salt = BigInt(keccak256(encodeAbiParameters(
    [{ type: "bytes32" }, { type: "address" }, { type: "uint256" }],
    [keccak256(stringToBytes("OwnedResolver")), owner, 0n])));
  const outerSalt = keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [owner, salt]));
  const bytecode = concat(["0x3d604d80600a3d3981f3363d3d373d3d3d363d73", proxyLogic, "0x5af43d82803e903d91602b57fd5bf3", outerSalt]);
  return { address: getContractAddress({ bytecode, from: ENS_V2_SEPOLIA.resolverFactory, opcode: "CREATE2", salt: outerSalt }), salt };
}

async function main() {
  const me = account.address;
  if (!(await pub.readContract({ address: ENS_V2_SEPOLIA.registrar, abi: registrarAbi, functionName: "isAvailable", args: [LABEL] }))) {
    throw new Error(`${LABEL}.eth is not available`);
  }

  const { address: resolver, salt } = await ownedResolverAddress(me);
  const existing = await pub.getCode({ address: resolver });
  if (!existing || existing === "0x") {
    const init = encodeFunctionData({ abi: resolverInitAbi, functionName: "initialize", args: [[{ account: me, roleBitmap: ALL_ROLES }], []] });
    const data = encodeFunctionData({ abi: factoryAbi, functionName: "deployProxy", args: [ENS_V2_SEPOLIA.resolverImplementation, salt, init] });
    await send("deploy OwnedResolver", ENS_V2_SEPOLIA.resolverFactory, data);
  }
  console.log(`resolver ${resolver}`);

  const secret = toHex(randomBytes(32));
  const args = [LABEL, me, secret, zeroAddress, resolver, DURATION, zeroHash] as const;
  const commitment = await pub.readContract({ address: ENS_V2_SEPOLIA.registrar, abi: registrarAbi, functionName: "makeCommitment", args });
  await send("commit", ENS_V2_SEPOLIA.registrar, encodeFunctionData({ abi: registrarAbi, functionName: "commit", args: [commitment] }));

  console.log("waiting 75 s for the commitment to mature");
  await new Promise((r) => setTimeout(r, 75_000));

  const [base, premium] = await pub.readContract({
    address: ENS_V2_SEPOLIA.registrar, abi: registrarAbi, functionName: "getRegisterPrice", args: [LABEL, DURATION, ENS_V2_SEPOLIA.paymentToken],
  });
  await send("approve test USDC", ENS_V2_SEPOLIA.paymentToken,
    encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [ENS_V2_SEPOLIA.registrar, base + premium] }));
  await send(`register ${LABEL}.eth`, ENS_V2_SEPOLIA.registrar, encodeFunctionData({
    abi: registrarAbi, functionName: "register",
    args: [LABEL, me, secret, zeroAddress, resolver, DURATION, ENS_V2_SEPOLIA.paymentToken, zeroHash],
  }));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error(e.shortMessage ?? e.message); process.exit(1); });
}
