// Creates the Jar Runners decision diary: a Hedera Consensus Service topic that only our four agents can write to
// (submit key = any one of their keys). Anyone can read it on HashScan or the mirror node.
// Run once: node --env-file=.env scripts/hcs-topic.ts   (prints the topic ID; add it to .env as HCS_TOPIC_ID)
import { Client, KeyList, PrivateKey, TopicCreateTransaction } from "@hashgraph/sdk";
import { readFileSync, writeFileSync } from "node:fs";

const OPERATOR_ID = process.env.HEDERA_OPERATOR_ID ?? "0.0.11727064"; // the deployer's Hedera account (EVM alias)
const operatorKey = PrivateKey.fromStringECDSA(process.env.DEPLOYER_KEY!.replace(/^0x/, ""));
const agentKeys = ["RUNNER_SWIFT_KEY", "RUNNER_STEADY_KEY", "RUNNER_GREEDY_KEY"].map((k) =>
  PrivateKey.fromStringECDSA(process.env[k]!.replace(/^0x/, "")).publicKey,
);

const submitKey = new KeyList([operatorKey.publicKey, ...agentKeys], 1);
const client = Client.forTestnet().setOperator(OPERATOR_ID, operatorKey);

const tx = await new TopicCreateTransaction()
  .setTopicMemo("Jar Runners decision diary: every searcher and shopkeeper decision on Hedera testnet")
  .setSubmitKey(submitKey)
  .execute(client);
const receipt = await tx.getReceipt(client);
const topicId = receipt.topicId!.toString();
console.log(`topic ${topicId}`);
console.log(`https://hashscan.io/testnet/topic/${topicId}`);

const path = "deployments/hedera-testnet.json";
const d = JSON.parse(readFileSync(path, "utf8"));
d.hcs = { decisionTopic: topicId, submitKey: "any one of the shopkeeper and the three searchers" };
writeFileSync(path, JSON.stringify(d, null, 2) + "\n");
client.close();
