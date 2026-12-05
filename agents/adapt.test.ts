import { test } from "node:test";
import assert from "node:assert/strict";
import { adapt, fresh, rivalMarginBps } from "./adapt.ts";

test("losing a race makes the learner bid more eagerly (lower margin), but never below its floor", () => {
  let s = fresh(1_500);
  ({ state: s } = adapt(s, { kind: "lost-race" }));
  assert.equal(s.marginBps, 1_275); // -15%
  for (let i = 0; i < 30; i++) ({ state: s } = adapt(s, { kind: "lost-race" }));
  assert.equal(s.marginBps, s.floorBps);
});

test("a win probes for a little more profit next time", () => {
  const { state, change } = adapt(fresh(1_000), { kind: "won" });
  assert.equal(state.marginBps, 1_050);
  assert.equal(change?.why, "won: probe for more margin");
});

test("a rival release pulls the margin halfway toward just under the most eager rival seen", () => {
  let s = fresh(2_000);
  ({ state: s } = adapt(s, { kind: "rival-release", marginBps: 800 }));
  // target = 800 - 50 = 750; halfway from 2,000 -> 1,375
  assert.equal(s.marginBps, 1_375);
  ({ state: s } = adapt(s, { kind: "rival-release", marginBps: 1_200 }));
  // the most eager rival is still 800: target 750, halfway from 1,375 -> 1,062
  assert.equal(s.marginBps, 1_062);
});

test("a failed release (gas burned) raises the floor so the learner stops chasing thin jars", () => {
  const { state } = adapt(fresh(400), { kind: "failed" });
  assert.equal(state.floorBps, 400);
  assert.equal(state.marginBps, 400);
});

test("the margin never exceeds the ceiling", () => {
  let s = fresh(3_900);
  for (let i = 0; i < 10; i++) ({ state: s } = adapt(s, { kind: "won" }));
  assert.equal(s.marginBps, s.ceilBps);
});

test("rival margin is estimated from the last view before the jar was emptied", () => {
  assert.equal(rivalMarginBps({ net: 1_500_000n, cost: 30_000_000n }), 500);
  assert.equal(rivalMarginBps({ net: -1n, cost: 30_000_000n }), undefined);
});

test("history keeps every change with its reason, newest last, bounded", () => {
  let s = fresh(1_500);
  for (let i = 0; i < 60; i++) ({ state: s } = adapt(s, { kind: i % 2 ? "won" : "lost-race" }));
  assert.equal(s.history.length, 50);
  assert.ok(s.history.at(-1)!.why.startsWith("won"));
  assert.equal(s.wins, 30);
  assert.equal(s.lostRaces, 30);
});
