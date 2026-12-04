import { test } from "node:test";
import assert from "node:assert/strict";
import { decide, type JarView, type Strategy } from "./decide.ts";

// All values are in resource-token base units (jrUSDC has 6 decimals, so 1_000_000n = 1 USDC).
const jar: JarView = {
  name: "jar1.jars.jarrunners.eth",
  nonce: 4n,
  cost: 50_000_000n, // 50 USDC threshold + fee
  basket: [
    { token: "0xWBTC", amount: 200_000n, value: 40_000_000n }, // worth 40 USDC
    { token: "0xUNI", amount: 12n * 10n ** 18n, value: 25_000_000n }, // worth 25 USDC
  ],
};

const careful: Strategy = { marginBps: 1_000, gasCost: 500_000n, haircutBps: 100 };

test("races when the basket beats cost + gas + margin", () => {
  const d = decide(jar, careful);
  assert.equal(d.action, "release");
  // basket 65 USDC, cost 50, gas 0.5 -> net 14.5 USDC; required margin 10% of cost = 5 USDC
  assert.equal(d.netProfit, 14_500_000n);
  assert.equal(d.nonce, 4n);
});

test("minOut is the seen amount minus the haircut, so a small top-up race still passes", () => {
  const d = decide(jar, careful);
  assert.equal(d.action, "release");
  assert.deepEqual(d.minOut, [198_000n, 12n * 10n ** 18n - 12n * 10n ** 16n]);
});

test("waits when profit is below the margin", () => {
  const thin: JarView = { ...jar, basket: [{ token: "0xWBTC", amount: 200_000n, value: 52_000_000n }] };
  const d = decide(thin, careful);
  assert.equal(d.action, "wait");
  assert.match(d.reason, /below margin/);
});

test("waits on an empty jar", () => {
  const d = decide({ ...jar, basket: [] }, careful);
  assert.equal(d.action, "wait");
  assert.match(d.reason, /empty/);
});

test("skips assets worth nothing so dust does not bloat the release", () => {
  const dusty: JarView = { ...jar, basket: [...jar.basket, { token: "0xDUST", amount: 5n, value: 0n }] };
  const d = decide(dusty, careful);
  assert.equal(d.action, "release");
  assert.deepEqual(d.assets, ["0xWBTC", "0xUNI"]);
});

test("a greedier strategy waits where a careful one races", () => {
  const greedy: Strategy = { ...careful, marginBps: 3_500 };
  assert.equal(decide(jar, greedy).action, "wait");
});
