// Downloads every release of Uniswap's mainnet Firepit (the fee-switch Token Jar's releaser, fixed 4,000 UNI price)
// from public Ethereum logs, with block timestamps, into bench/data/firepit-releases.json. Read-only, no keys.
// Run: node bench/fetch-firepit.ts
import { createPublicClient, http, parseAbiItem } from "viem";
import { mainnet } from "viem/chains";
import { mkdirSync, writeFileSync } from "node:fs";

const FIREPIT = "0x0D5Cd355e2aBEB8fb1552F56c965B867346d6721";
const FROM = 24_116_000n; // just before the first release (block 24,116,850)
const STEP = 50_000n;
const released = parseAbiItem("event Released(uint256 indexed nonce, address indexed recipient, address[] assets)");
const pub = createPublicClient({ chain: mainnet, transport: http(process.env.MAINNET_RPC_URL ?? "https://ethereum-rpc.publicnode.com") });

const head = await pub.getBlockNumber();
const logs: { block: bigint; nonce: bigint; tx: string }[] = [];
for (let from = FROM; from <= head; from += STEP) {
  const to = from + STEP - 1n > head ? head : from + STEP - 1n;
  for (let attempt = 0; ; attempt++) {
    try {
      const got = await pub.getLogs({ address: FIREPIT, event: released, fromBlock: from, toBlock: to });
      logs.push(...got.map((l) => ({ block: l.blockNumber!, nonce: l.args.nonce!, tx: l.transactionHash! })));
      break;
    } catch (e) {
      if (attempt >= 4) throw e;
      await new Promise((r) => setTimeout(r, 1_500 * (attempt + 1)));
    }
  }
  process.stdout.write(`\r${to}/${head}  releases so far: ${logs.length}`);
}

// Block timestamps, 10 at a time.
const times = new Map<bigint, number>();
const blocks = [...new Set(logs.map((l) => l.block))];
for (let i = 0; i < blocks.length; i += 10) {
  await Promise.all(blocks.slice(i, i + 10).map(async (b) => {
    for (let attempt = 0; ; attempt++) {
      try { times.set(b, Number((await pub.getBlock({ blockNumber: b })).timestamp)); return; }
      catch (e) { if (attempt >= 4) throw e; await new Promise((r) => setTimeout(r, 1_000 * (attempt + 1))); }
    }
  }));
  process.stdout.write(`\rtimestamps ${Math.min(i + 10, blocks.length)}/${blocks.length}   `);
}

const out = logs
  .map((l) => ({ nonce: Number(l.nonce), block: Number(l.block), time: times.get(l.block)!, tx: l.tx }))
  .sort((a, b) => a.block - b.block);
mkdirSync("bench/data", { recursive: true });
writeFileSync("bench/data/firepit-releases.json", JSON.stringify({ source: `Released logs of ${FIREPIT} on Ethereum mainnet`, fetchedAtBlock: Number(head), thresholdUNI: 4000, releases: out }, null, 1));
console.log(`\nsaved ${out.length} releases, nonce ${out[0]?.nonce}..${out.at(-1)?.nonce}`);
