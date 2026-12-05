import { test } from "node:test";
import assert from "node:assert/strict";
import { fit } from "./hcs.ts";

test("small entries pass through unchanged", () => {
  const s = fit({ v: 1, agent: "swift", event: "won", jar: "jar1.jarrunners.eth", nonce: 7n });
  assert.deepEqual(JSON.parse(s), { v: 1, agent: "swift", event: "won", jar: "jar1.jarrunners.eth", nonce: "7" });
});

test("oversized entries drop their biggest fields first and stay under the limit", () => {
  const s = fit({ v: 1, agent: "swift", event: "decide-release", jar: "jar1", basket: "x".repeat(2000), reason: "short" }, 300);
  const o = JSON.parse(s);
  assert.ok(Buffer.byteLength(s) <= 300);
  assert.equal(o.event, "decide-release");
  assert.equal(o.basket, undefined);
  assert.equal(o.reason, "short");
  assert.equal(o.truncated, true);
});
