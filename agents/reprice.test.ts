import { test } from "node:test";
import assert from "node:assert/strict";
import { DEMO, PROD, reprice } from "./reprice.ts";

const U = 1_000_000n; // 1 jrUSDC

test("a jar emptied in 45 s (target 90) is raised by the +25% cap", () => {
  const r = reprice({ price: 20n * U, paid: 20n * U, previousRelease: 1_000, lastRelease: 1_045, anchor: 900, lastRepriced: 0, value: 0n, now: 1_050 }, DEMO);
  assert.equal(r.action, "raise");
  assert.equal(r.action !== "keep" && r.price, 25n * U);
});

test("a jar emptied right on the 90 s target keeps its price (deadband)", () => {
  const r = reprice({ price: 39n * U, paid: 39n * U, previousRelease: 1_000, lastRelease: 1_088, anchor: 0, lastRepriced: 0, now: 1_090 }, DEMO);
  assert.equal(r.action, "keep");
});

test("a jar emptied slowly (170 s) is cut, but at most -20%", () => {
  const r = reprice({ price: 200n * U, paid: 200n * U, previousRelease: 1_000, lastRelease: 1_170, anchor: 0, lastRepriced: 0, value: 10n * U, now: 1_171 }, DEMO);
  assert.equal(r.action, "lower");
  // sqrt(90/170) = 0.7276 -> capped at 0.80
  assert.equal(r.action !== "keep" && r.price, 160n * U);
});

test("no cut when the jar is still worth >= 1.3x the price (searchers are just waiting)", () => {
  const r = reprice({ price: 200n * U, paid: 200n * U, previousRelease: 1_000, lastRelease: 1_170, anchor: 0, lastRepriced: 0, value: 300n * U, now: 1_171 }, DEMO);
  assert.equal(r.action, "keep");
  assert.match(r.reason, /waiting/);
});

test("reacts to each release only once", () => {
  const r = reprice({ price: 25n * U, paid: 20n * U, previousRelease: 1_000, lastRelease: 1_045, anchor: 0, lastRepriced: 1_050, value: 0n, now: 1_060 }, DEMO);
  assert.equal(r.action, "keep");
});

test("a quiet jar worth less than the guard is cut: 140 s -> 200 becomes ~160", () => {
  const r = reprice({ price: 200n * U, anchor: 1_000, lastRepriced: 0, value: 153n * U, now: 1_140 }, DEMO);
  assert.equal(r.action, "lower");
  assert.equal(r.action !== "keep" && r.rule, "quiet");
  // sqrt(90/140) = 0.8018
  assert.equal(r.action !== "keep" && r.price, 160_360_000n);
});

test("no quiet cut without a price (quotes failed) or for an empty jar", () => {
  assert.equal(reprice({ price: 200n * U, anchor: 1_000, lastRepriced: 0, now: 1_200 }, DEMO).action, "keep");
  assert.equal(reprice({ price: 200n * U, anchor: 1_000, lastRepriced: 0, value: 0n, now: 1_200 }, DEMO).action, "keep");
});

test("no second quiet cut within the quiet window", () => {
  const r = reprice({ price: 160n * U, anchor: 1_000, lastRepriced: 1_140, value: 153n * U, now: 1_200 }, DEMO);
  assert.equal(r.action, "keep");
});

test("floor and ceiling hold", () => {
  const low = reprice({ price: 11n * U, paid: 11n * U, previousRelease: 0, lastRelease: 1_000, anchor: 0, lastRepriced: 0, value: 1n, now: 1_001 }, DEMO);
  assert.equal(low.action !== "keep" && low.price, 10n * U);
  const high = reprice({ price: 390n * U, paid: 390n * U, previousRelease: 0, lastRelease: 10, anchor: 0, lastRepriced: 0, value: 0n, now: 11 }, DEMO);
  assert.equal(high.action !== "keep" && high.price, 400n * U);
});

test("production profile: Firepit's 5.23 h median against 4 h gives one -12.5% step", () => {
  const paid = 4_000n * 10n ** 18n;
  const r = reprice({ price: paid, paid, previousRelease: 0, lastRelease: Math.round(5.23 * 3600), anchor: 0, lastRepriced: -1, value: paid, now: 19_000 }, PROD);
  assert.equal(r.action, "lower");
  assert.equal(r.action !== "keep" && r.price, 3_500n * 10n ** 18n);
});
