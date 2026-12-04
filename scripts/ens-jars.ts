// Wires the jar directory on Sepolia ENSv2, idempotently:
//  1. a UserRegistry as jarrunners.eth's subregistry,
//  2. JarDirectoryRegistrar holding ROLE_REGISTRAR on it,
//  3. jar1/jar2.jarrunners.eth listed through the registrar,
//  4. each jar's records on our resolver (releaser, chains, resource, basket and its price references).
// Run: node --env-file=.env scripts/ens-jars.ts
import { readFileSync } from "node:fs";
import {
  createPublicClient, createWalletClient, encodeAbiParameters, http, keccak256, labelhash, namehash, parseAbi,
  stringToBytes, toHex, zeroAddress,
} from "viem";
import { packetToBytes } from "viem/ens";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { ENS_V2_SEPOLIA, ownedResolverAddress } from "./ens-register.ts";

const SUBREGISTRY_IMPL = "0x9BD8a88719068D09ecee662f36C0E3856708366a";
const ALL_ROLES = BigInt("0x" + "1".repeat(64));
const ROLE_REGISTRAR = 1n;
const PARENT = "jarrunners.eth";
const deployment = JSON.parse(readFileSync("deployments/sepolia.json", "utf8"));

// Demo basket tokens and the real tokens whose Uniswap price stands in for them (mainnet, chain 1).
const PRICE_REF = {
  [deployment.tokens.jrWBTC]: { symbol: "WBTC", ref: "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599", decimals: 8 },
  [deployment.tokens.jrUNI]: { symbol: "UNI", ref: "0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984", decimals: 18 },
  [deployment.tokens.jrLINK]: { symbol: "LINK", ref: "0x514910771AF9Ca656af840dff83E8264EcF986CA", decimals: 18 },
};

const JARS = [
  { label: "jar1", salt: keccak256(stringToBytes("jar-1")), index: 0, basket: [deployment.tokens.jrWBTC, deployment.tokens.jrUNI] },
  { label: "jar2", salt: keccak256(stringToBytes("jar-2")), index: 1, basket: [deployment.tokens.jrLINK] },
];

const factoryAbi = parseAbi(["function deployProxy(address implementation, uint256 salt, bytes data) returns (address)"]);
const userRegistryAbi = parseAbi([
  "function initialize((address account, uint256 roleBitmap)[] grants)",
  "function grantRootRoles(uint256 roleBitmap, address account) returns (bool)",
  "function hasRootRoles(uint256 roleBitmap, address account) view returns (bool)",
  "function getSubregistry(string label) view returns (address)",
  "function getState(uint256 anyId) view returns ((uint8 status, uint64 expiry, address latestOwner, uint256 tokenId, uint256 resource))",
  "function setSubregistry(uint256 anyId, address registry)",
]);
const registrarAbi = parseAbi(["function ETH_REGISTRY() view returns (address)"]);
const directoryAbi = parseAbi(["function listJar(string label, address jarDeployer, bytes32 salt, address resolver) returns (uint256)"]);
const resolverAbi = parseAbi([
  "function setText(bytes name, string key, string value)",
  "function setAddress(bytes name, uint256 coinType, bytes addressBytes)",
]);

const account = privateKeyToAccount(process.env.DEPLOYER_KEY as `0x${string}`);
const transport = http(process.env.SEPOLIA_RPC_URL);
const pub = createPublicClient({ chain: sepolia, transport });
const wallet = createWalletClient({ chain: sepolia, transport, account });
const me = account.address;
const dns = (name: string) => toHex(packetToBytes(name));

async function write(label: string, req: Parameters<typeof wallet.writeContract>[0]) {
  const hash = await wallet.writeContract(req);
  const r = await pub.waitForTransactionReceipt({ hash });
  console.log(`${label}: ${r.status} ${hash}`);
  if (r.status !== "success") throw new Error(`${label} failed`);
  return r;
}

async function main() {
  const { address: resolver } = await ownedResolverAddress(me);
  const ethRegistry = await pub.readContract({ address: ENS_V2_SEPOLIA.registrar, abi: registrarAbi, functionName: "ETH_REGISTRY" });

  // 1. Subregistry for jarrunners.eth.
  let sub = await pub.readContract({ address: ethRegistry, abi: userRegistryAbi, functionName: "getSubregistry", args: ["jarrunners"] });
  if (sub === zeroAddress) {
    const salt = BigInt(keccak256(encodeAbiParameters(
      [{ type: "bytes32" }, { type: "bytes32" }, { type: "uint256" }],
      [keccak256(stringToBytes("UserRegistry")), namehash(PARENT), 0n])));
    const init = (await import("viem")).encodeFunctionData({
      abi: userRegistryAbi, functionName: "initialize", args: [[{ account: me, roleBitmap: ALL_ROLES }]],
    });
    const sim = await pub.simulateContract({
      account, address: ENS_V2_SEPOLIA.resolverFactory, abi: factoryAbi, functionName: "deployProxy", args: [SUBREGISTRY_IMPL, salt, init],
    });
    await write("deploy UserRegistry", sim.request);
    sub = sim.result;
    const { tokenId } = await pub.readContract({ address: ethRegistry, abi: userRegistryAbi, functionName: "getState", args: [BigInt(labelhash("jarrunners"))] });
    await write("set subregistry on jarrunners.eth", { address: ethRegistry, abi: userRegistryAbi, functionName: "setSubregistry", args: [tokenId, sub], account, chain: sepolia });
  }
  console.log(`subregistry ${sub}`);

  // 2. The registrar contract, with ROLE_REGISTRAR on the subregistry.
  let directory = process.env.JAR_DIRECTORY as `0x${string}` | undefined;
  if (!directory) {
    const art = JSON.parse(readFileSync("out/JarDirectoryRegistrar.sol/JarDirectoryRegistrar.json", "utf8"));
    const hash = await wallet.deployContract({
      abi: art.abi, bytecode: art.bytecode.object, args: [sub, deployment.tjar.factory],
    });
    const r = await pub.waitForTransactionReceipt({ hash });
    directory = r.contractAddress!;
    console.log(`deploy JarDirectoryRegistrar: ${r.status} ${directory}`);
  }
  if (!(await pub.readContract({ address: sub, abi: userRegistryAbi, functionName: "hasRootRoles", args: [ROLE_REGISTRAR, directory] }))) {
    await write("grant ROLE_REGISTRAR to the registrar", { address: sub, abi: userRegistryAbi, functionName: "grantRootRoles", args: [ROLE_REGISTRAR, directory], account, chain: sepolia });
  }

  // 3 + 4. List each jar, then write its records.
  for (const j of JARS) {
    const name = `${j.label}.${PARENT}`;
    const { status } = await pub.readContract({ address: sub, abi: userRegistryAbi, functionName: "getState", args: [BigInt(labelhash(j.label))] });
    if (status === 0) {
      await write(`list ${name}`, { address: directory, abi: directoryAbi, functionName: "listJar", args: [j.label, me, j.salt, resolver], account, chain: sepolia });
    }
    const jar = deployment.tjar.jars[j.index];
    const records: Record<string, string> = {
      "jar.address": jar.jar,
      "jar.releaser": jar.releaser,
      "jar.chains": "11155111,296",
      "jar.resource": deployment.tokens.jrUSDC,
      "jar.guard": deployment.guard,
      "jar.basket": JSON.stringify(j.basket.map((t) => ({ token: t, ...PRICE_REF[t] }))),
      description: `Uniswap Token Jar listed by Jar Runners (${j.label})`,
    };
    for (const [key, value] of Object.entries(records)) {
      await write(`  ${name} ${key}`, { address: resolver, abi: resolverAbi, functionName: "setText", args: [dns(name), key, value], account, chain: sepolia });
    }
  }
  console.log(`directory ${directory}`);
}

main().catch((e) => { console.error(e.shortMessage ?? e.message); process.exit(1); });
