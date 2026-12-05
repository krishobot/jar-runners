// Gives every agent its own ENS identity on Sepolia ENSv2, idempotently:
//  1. a UserRegistry for runners.jarrunners.eth, and the name runners.jarrunners.eth pointing to it;
//  2. <agent>.runners.jarrunners.eth for each agent, OWNED BY THE AGENT'S OWN ADDRESS (so the name proves the key);
//  3. records: addr on Ethereum (60) and on Hedera testnet (ENSIP-11 coin type 0x80000000|296), so the agent is payable
//     by name on both chains, and profile text records (role, strategy, chains, Hedera account, diary, code).
// Agents check their own name at startup: owner and addr must equal their key's address (agents/identity.ts).
// Run: node --env-file=.env scripts/ens-agents.ts
import { readFileSync, writeFileSync } from "node:fs";
import {
  createPublicClient, createWalletClient, encodeAbiParameters, encodeFunctionData, http, keccak256, labelhash, namehash,
  parseAbi, stringToBytes, toHex, zeroAddress,
} from "viem";
import { packetToBytes } from "viem/ens";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { ENS_V2_SEPOLIA, ownedResolverAddress } from "./ens-register.ts";

const SUBREGISTRY_IMPL = "0x9BD8a88719068D09ecee662f36C0E3856708366a";
const ALL_ROLES = BigInt("0x" + "1".repeat(64));
const OWNER_ROLES = (1n << 16n) | (1n << 24n); // renew + set resolver, as for jars
const YEAR = 365n * 24n * 3600n;
export const HEDERA_COIN_TYPE = 0x80000000n | 296n; // ENSIP-11 EVM chain coin type
const REPO = "https://github.com/krishobot/jar-runners";
const DASHBOARD = "https://krishobot.github.io/jar-runners/";
const TOPIC = "0.0.11740862";

const runnersJson = JSON.parse(readFileSync("deployments/runners.json", "utf8"));
const addrOf = (key: string) => privateKeyToAccount(process.env[key] as `0x${string}`).address;
const AGENTS = [
  { label: "shop", key: "DEPLOYER_KEY", hedera: "0.0.11727064", role: "shopkeeper",
    strategy: { kind: "target-clear-time", sepolia: "demo: 90 s target", hedera: "prod: 4 h target, at most 5% a day" },
    description: "Jar Runners shopkeeper: reprices Uniswap Token Jars toward a target clear time.", code: "agents/shopkeeper.ts" },
  { label: "swift", key: "RUNNER_SWIFT_KEY", hedera: "0.0.11727581", role: "searcher", strategy: { marginBps: 500, haircutBps: 200, adaptive: false },
    description: "Jar Runners searcher: races for jars at a 5% margin.", code: "agents/runner.ts" },
  { label: "steady", key: "RUNNER_STEADY_KEY", hedera: "0.0.11727583", role: "searcher", strategy: { marginBps: 1200, haircutBps: 100, adaptive: false },
    description: "Jar Runners searcher: races for jars at a 12% margin.", code: "agents/runner.ts" },
  { label: "greedy", key: "RUNNER_GREEDY_KEY", hedera: "0.0.11727593", role: "searcher", strategy: { marginBps: 3000, haircutBps: 50, adaptive: false },
    description: "Jar Runners searcher: waits for a 30% margin.", code: "agents/runner.ts" },
  { label: "learner", key: "RUNNER_LEARNER_KEY", hedera: "0.0.11741349", role: "searcher", strategy: { startBps: 1500, haircutBps: 100, adaptive: true, rule: "agents/adapt.ts" },
    description: "Jar Runners searcher that tunes its own margin from wins, lost races, failed releases and rival behaviour.", code: "agents/adapt.ts" },
];

const factoryAbi = parseAbi(["function deployProxy(address implementation, uint256 salt, bytes data) returns (address)"]);
const regAbi = parseAbi([
  "function initialize((address account, uint256 roleBitmap)[] grants)",
  "function getSubregistry(string label) view returns (address)",
  "function getState(uint256 anyId) view returns ((uint8 status, uint64 expiry, address latestOwner, uint256 tokenId, uint256 resource))",
  "function register(string label, address owner, address registry, address resolver, uint256 roleBitmap, uint64 expires) returns (uint256)",
]);
const registrarAbi = parseAbi(["function ETH_REGISTRY() view returns (address)"]);
const resolverAbi = parseAbi([
  "function setText(bytes name, string key, string value)",
  "function setAddress(bytes name, uint256 coinType, bytes addressBytes)",
  "function multicall(bytes[] data) returns (bytes[])",
]);

const account = privateKeyToAccount(process.env.DEPLOYER_KEY as `0x${string}`);
const transport = http(process.env.SEPOLIA_RPC_URL);
const pub = createPublicClient({ chain: sepolia, transport });
const wallet = createWalletClient({ chain: sepolia, transport, account });
const me = account.address;
const dns = (name: string) => toHex(packetToBytes(name));

async function write(label: string, req: Parameters<typeof wallet.writeContract>[0]) {
  for (let attempt = 0; ; attempt++) {
    try {
      const hash = await wallet.writeContract(req);
      const r = await pub.waitForTransactionReceipt({ hash });
      console.log(`${label}: ${r.status}`);
      if (r.status !== "success") throw new Error(`${label} reverted`);
      return r;
    } catch (e) {
      if (attempt >= 2) throw e;
      await new Promise((res) => setTimeout(res, 4_000));
    }
  }
}

async function main() {
  const { address: resolver } = await ownedResolverAddress(me);
  const ethRegistry = await pub.readContract({ address: ENS_V2_SEPOLIA.registrar, abi: registrarAbi, functionName: "ETH_REGISTRY" });
  const sub = await pub.readContract({ address: ethRegistry, abi: regAbi, functionName: "getSubregistry", args: ["jarrunners"] });
  const expires = BigInt(Math.floor(Date.now() / 1000)) + YEAR;

  // 1. runners.jarrunners.eth and its own registry.
  let runnersReg = await pub.readContract({ address: sub, abi: regAbi, functionName: "getSubregistry", args: ["runners"] });
  if (runnersReg === zeroAddress) {
    const salt = BigInt(keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }, { type: "uint256" }],
      [keccak256(stringToBytes("UserRegistry")), namehash("runners.jarrunners.eth"), 0n])));
    const init = encodeFunctionData({ abi: regAbi, functionName: "initialize", args: [[{ account: me, roleBitmap: ALL_ROLES }]] });
    const sim = await pub.simulateContract({ account, address: ENS_V2_SEPOLIA.resolverFactory, abi: factoryAbi, functionName: "deployProxy", args: [SUBREGISTRY_IMPL, salt, init] });
    await write("deploy UserRegistry for runners.jarrunners.eth", sim.request);
    runnersReg = sim.result;
    const { status } = await pub.readContract({ address: sub, abi: regAbi, functionName: "getState", args: [BigInt(labelhash("runners"))] });
    if (status === 0) {
      await write("register runners.jarrunners.eth", { address: sub, abi: regAbi, functionName: "register", args: ["runners", me, runnersReg, resolver, OWNER_ROLES, expires], account, chain: sepolia });
    }
    await write("runners.jarrunners.eth description", { address: resolver, abi: resolverAbi, functionName: "setText",
      args: [dns("runners.jarrunners.eth"), "description", "The Jar Runners agents. Each subname is owned by that agent's own key."], account, chain: sepolia });
  }
  console.log(`runners registry ${runnersReg}`);

  // 2 + 3. One name per agent, owned by the agent.
  const out: Record<string, { address: string; hederaAccount: string }> = {};
  for (const a of AGENTS) {
    const name = `${a.label}.runners.jarrunners.eth`;
    const addr = addrOf(a.key);
    const { status } = await pub.readContract({ address: runnersReg, abi: regAbi, functionName: "getState", args: [BigInt(labelhash(a.label))] });
    if (status === 0) {
      await write(`register ${name} -> ${addr}`, { address: runnersReg, abi: regAbi, functionName: "register", args: [a.label, addr, zeroAddress, resolver, OWNER_ROLES, expires], account, chain: sepolia });
    }
    const text: Record<string, string> = {
      description: a.description,
      url: DASHBOARD,
      "com.github": "krishobot/jar-runners",
      "agent.role": a.role,
      "agent.strategy": JSON.stringify(a.strategy),
      "agent.chains": "11155111,296",
      "agent.hedera.account": a.hedera,
      "agent.diary": `hedera-testnet:topic:${TOPIC}`,
      "agent.code": `${REPO}/blob/main/${a.code}`,
    };
    // All of an agent's records in one resolver multicall.
    const calls = [
      encodeFunctionData({ abi: resolverAbi, functionName: "setAddress", args: [dns(name), 60n, addr] }),
      encodeFunctionData({ abi: resolverAbi, functionName: "setAddress", args: [dns(name), HEDERA_COIN_TYPE, addr] }),
      ...Object.entries(text).map(([key, value]) => encodeFunctionData({ abi: resolverAbi, functionName: "setText", args: [dns(name), key, value] })),
    ];
    await write(`  ${name}: ${calls.length} records`, { address: resolver, abi: resolverAbi, functionName: "multicall", args: [calls], account, chain: sepolia });
    out[name] = { address: addr, hederaAccount: a.hedera };
  }

  runnersJson.ens = { parent: "runners.jarrunners.eth", registry: runnersReg, agents: out, note: "Each name is owned by the agent's own address; addr is set on Ethereum (60) and Hedera testnet (2147483944)." };
  runnersJson.runners[addrOf("RUNNER_LEARNER_KEY")] = { name: "learner", marginBps: "adaptive (starts 1500)" };
  writeFileSync("deployments/runners.json", JSON.stringify(runnersJson, null, 2) + "\n");
}

main().catch((e) => { console.error(e.shortMessage ?? e.message); process.exit(1); });
