import { test } from "node:test";
import assert from "node:assert/strict";
import { parseJarRecords } from "./ens.ts";
import { cachedQuoter } from "./price.ts";

const full = {
  "jar.address": "0x3Ac3948D0072B1155F73818705A470782A8321AC",
  "jar.releaser": "0xDe853d3125436a94DCabBdD2686a6a9F9a0a945f",
  "jar.chains": "11155111, 296",
  "jar.resource": "0xaDDe37ad7238ee0Beb4147e2B79bc69ab6C5FE4c",
  "jar.guard": "0xae5C87b271b0E8D97a9dE0dCb4bfEd2376D67678",
  "jar.basket": '[{"token":"0xDb4f","symbol":"WBTC","ref":"0x2260","decimals":8}]',
};

test("parses a complete jar record", () => {
  const r = parseJarRecords("jar1.jarrunners.eth", full);
  assert.ok(r);
  assert.deepEqual(r.chains, [11155111, 296]);
  assert.equal(r.basket[0].symbol, "WBTC");
});

test("rejects a jar with a missing record", () => {
  assert.equal(parseJarRecords("x", { ...full, "jar.releaser": null }), null);
});

test("rejects a jar with a broken basket record", () => {
  assert.equal(parseJarRecords("x", { ...full, "jar.basket": "not json" }), null);
  assert.equal(parseJarRecords("x", { ...full, "jar.basket": "[]" }), null);
});

test("cached quoter reuses a recent price and scales by amount", async () => {
  let calls = 0;
  let t = 0;
  const q = cachedQuoter(async (_e, amt) => { calls++; return amt * 2n; }, 1_000, () => t);
  const e = { token: "0x1", symbol: "X", ref: "0xref", decimals: 18 } as const;
  assert.equal(await q(e, 10n), 20n);
  assert.equal(await q(e, 30n), 60n);
  assert.equal(calls, 1);
  t = 5_000;
  await q(e, 10n);
  assert.equal(calls, 2);
});
