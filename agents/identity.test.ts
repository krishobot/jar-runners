import { test } from "node:test";
import assert from "node:assert/strict";
import { checkIdentity } from "./identity.ts";

const self = "0xA7f3A3E7421155e1cdF308e5EB6ef93d872F147B";
const base = { name: "swift.runners.jarrunners.eth", self, owner: self, ethAddr: self, hederaAddr: self.toLowerCase() };

test("an agent's identity holds when it owns its name and both addr records point to it", () => {
  assert.deepEqual(checkIdentity(base), { ok: true });
});

test("someone else owning the name breaks the identity", () => {
  const v = checkIdentity({ ...base, owner: "0x0000000000000000000000000000000000000001" });
  assert.equal(v.ok, false);
  assert.match(!v.ok ? v.reason : "", /owned by/);
});

test("an addr record pointing elsewhere (payments would go to someone else) breaks the identity", () => {
  assert.equal(checkIdentity({ ...base, hederaAddr: "0x0000000000000000000000000000000000000002" }).ok, false);
  assert.equal(checkIdentity({ ...base, ethAddr: null }).ok, false);
});
