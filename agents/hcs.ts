// The Hedera decision diary: agents append their decisions to a Hedera Consensus Service topic, so every choice
// (what the agent saw, what it decided, why, and the outcome) is timestamped by Hedera consensus and public.
// Writes are queued and never block or crash the agent; a failed write is logged locally and dropped.
import { Client, PrivateKey, TopicMessageSubmitTransaction } from "@hashgraph/sdk";

const MIRROR = "https://testnet.mirrornode.hedera.com/api/v1";
const MAX_BYTES = 1000; // HCS allows 1024 per chunk; stay under so one message is one chunk

export type Diary = { write: (entry: Record<string, unknown>) => void; close: () => void };

/** Hedera account ID (0.0.x) behind an EVM address, from the public mirror node. */
export async function accountIdOf(evmAddress: string): Promise<string> {
  const r = await fetch(`${MIRROR}/accounts/${evmAddress}`).then((x) => x.json() as Promise<{ account?: string }>);
  if (!r.account) throw new Error(`no Hedera account for ${evmAddress}`);
  return r.account;
}

/** Shrinks an entry to fit one HCS message: drops the longest fields first, then truncates. */
export function fit(entry: Record<string, unknown>, max = MAX_BYTES): string {
  const ser = (o: Record<string, unknown>) => JSON.stringify(o, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  let e = { ...entry };
  let s = ser(e);
  while (Buffer.byteLength(s) > max) {
    const keys = Object.keys(e).filter((k) => !["v", "agent", "event", "t"].includes(k));
    if (keys.length === 0) return s.slice(0, max);
    const longest = keys.sort((a, b) => ser({ [b]: e[b] }).length - ser({ [a]: e[a] }).length)[0];
    const { [longest]: _drop, ...rest } = e;
    e = { ...rest, truncated: true };
    s = ser(e);
  }
  return s;
}

export async function openDiary(opts: { evmAddress: string; key: string; topicId: string; agent: string; log: (e: Record<string, unknown>) => void }): Promise<Diary> {
  const accountId = await accountIdOf(opts.evmAddress);
  const client = Client.forTestnet().setOperator(accountId, PrivateKey.fromStringECDSA(opts.key.replace(/^0x/, "")));
  let chain: Promise<void> = Promise.resolve();
  const write = (entry: Record<string, unknown>) => {
    const message = fit({ v: 1, agent: opts.agent, t: new Date().toISOString(), ...entry });
    chain = chain.then(async () => {
      try {
        const tx = await new TopicMessageSubmitTransaction({ topicId: opts.topicId, message }).execute(client);
        const r = await tx.getReceipt(client);
        opts.log({ event: "diary", seq: r.topicSequenceNumber?.toString(), topic: opts.topicId });
      } catch (e) {
        opts.log({ event: "diary-error", error: String((e as Error).message ?? e).slice(0, 160) });
      }
    });
  };
  return { write, close: () => client.close() };
}
