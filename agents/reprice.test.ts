import { test } from "node:test";
import assert from "node:assert/strict";
import { reprice, type Policy } from "./reprice.ts";

const p: Policy = { fastSeconds: 120, staleSeconds: 600, raiseBps: 1_500, lowerBps: 1_000, floor: 20_000_000n, ceiling: 1_000_000_000n };

test("raises the price when the jar is emptied quickly", () => {
  const r = reprice({ threshold: 100_000_000n, previousRelease: 1_000, lastRelease: 1_060, lastRepriced: 900, now: 1_070 }, p);
  assert.equal(r.action, "raise");
  assert.equal(r.action === "raise" && r.threshold, 115_000_000n);
});

test("does not raise twice for the same release", () => {
  const r = reprice({ threshold: 115_000_000n, previousRelease: 1_000, lastRelease: 1_060, lastRepriced: 1_070, now: 1_100 }, p);
  assert.equal(r.action, "keep");
});

test("lowers the price when nobody takes the jar", () => {
  const r = reprice({ threshold: 100_000_000n, lastRelease: 1_000, lastRepriced: 1_000, now: 1_700 }, p);
  assert.equal(r.action, "lower");
  assert.equal(r.action === "lower" && r.threshold, 90_000_000n);
});

test("never goes below the floor or above the ceiling", () => {
  const low = reprice({ threshold: 21_000_000n, lastRepriced: 0, now: 10_000 }, p);
  assert.equal(low.action === "lower" && low.threshold, 20_000_000n);
  const atFloor = reprice({ threshold: 20_000_000n, lastRepriced: 0, now: 10_000 }, p);
  assert.equal(atFloor.action, "keep");
  const high = reprice({ threshold: 990_000_000n, previousRelease: 0, lastRelease: 10, lastRepriced: 0, now: 20 }, p);
  assert.equal(high.action === "raise" && high.threshold, 1_000_000_000n);
});

test("keeps the price in the normal range", () => {
  const r = reprice({ threshold: 100_000_000n, previousRelease: 0, lastRelease: 400, lastRepriced: 300, now: 500 }, p);
  assert.equal(r.action, "keep");
});
