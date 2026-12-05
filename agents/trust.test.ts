import { test } from "node:test";
import assert from "node:assert/strict";
import { spendLimiter } from "./trust.ts";

test("spend cap blocks a release that would exceed the hourly budget, and frees up after an hour", () => {
  let t = 0;
  const l = spendLimiter(100n, () => t);
  assert.equal(l.allows(60n), true);
  l.record(60n);
  assert.equal(l.allows(50n), false);
  assert.equal(l.allows(40n), true);
  t = 3_600_001;
  assert.equal(l.allows(100n), true);
});
