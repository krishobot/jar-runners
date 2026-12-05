import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyLedger, record, summary } from "./ledger.ts";

test("a win adds cost, paper value and gas, and net is value minus cost minus valued gas", () => {
  let l = emptyLedger("2026-12-05T00:00:00Z");
  l = record(l, { kind: "won", cost: 20_000_000n, value: 23_000_000n, gasNative: 10n ** 12n, gasValue: 4_000n });
  l = record(l, { kind: "won", cost: 30_000_000n, value: 33_000_000n, gasNative: 10n ** 12n, gasValue: 6_000n });
  const s = summary(l);
  assert.equal(s.wins, 2);
  assert.equal(s.spent, "50000000");
  assert.equal(s.paperValue, "56000000");
  assert.equal(s.gasValue, "10000");
  assert.equal(s.net, "5990000");
  assert.equal(s.gasNative, "2000000000000");
});

test("a release that reverts on chain costs gas only; lost races and guard saves are counted, cost nothing", () => {
  let l = emptyLedger("t");
  l = record(l, { kind: "failed", gasNative: 5n, gasValue: 7n });
  l = record(l, { kind: "lost-race" });
  l = record(l, { kind: "guard-saved" });
  const s = summary(l);
  assert.deepEqual([s.wins, s.failed, s.lostRaces, s.guardSaved], [0, 1, 1, 1]);
  assert.equal(s.net, "-7");
});

test("the ledger survives a JSON round trip (bigints kept as strings)", () => {
  const l = record(emptyLedger("t"), { kind: "won", cost: 1n, value: 3n, gasNative: 1n, gasValue: 1n });
  const back = JSON.parse(JSON.stringify(summary(l)));
  assert.equal(back.net, "1");
});
