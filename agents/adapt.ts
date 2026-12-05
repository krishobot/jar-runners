// The learner's rule: how a searcher tunes its own profit margin from what happens to it. Pure, no network.
//
// The margin is the profit a searcher demands over a jar's cost before it races. Too high and others always get there
// first; too low and it pays for jars that are barely worth it. The learner moves it on four signals:
//   - lost a race      -> 15% lower: someone accepts less, so bid sooner;
//   - won              -> 5% higher: probe whether the jar would have paid more;
//   - saw a rival take a jar -> halfway toward 0.5 point under the most eager rival seen recently;
//   - a release failed on chain (gas burned) -> floor up 1 point: stop chasing thin jars.
// Every change keeps its reason, so the dashboard and the Hedera diary can show why the agent changed its mind.

export type Outcome =
  | { kind: "won" }
  | { kind: "lost-race" }
  | { kind: "failed" }
  | { kind: "rival-release"; marginBps: number };

export type Change = { from: number; to: number; why: string };

export type AdaptState = {
  marginBps: number;
  floorBps: number;
  ceilBps: number;
  wins: number;
  lostRaces: number;
  failures: number;
  /** Estimated margins of recent rival releases, newest last (at most 10). */
  rivals: number[];
  /** Every change with its reason, newest last (at most 50). */
  history: Change[];
};

const UNDERCUT_BPS = 50;

export function fresh(marginBps: number, floorBps = 300, ceilBps = 4_000): AdaptState {
  return { marginBps, floorBps, ceilBps, wins: 0, lostRaces: 0, failures: 0, rivals: [], history: [] };
}

/** A rival's margin, estimated from our last view of the jar before it was emptied. */
export function rivalMarginBps(last: { net: bigint; cost: bigint }): number | undefined {
  if (last.net <= 0n || last.cost <= 0n) return undefined;
  return Number((last.net * 10_000n) / last.cost);
}

export function adapt(s: AdaptState, o: Outcome): { state: AdaptState; change?: Change } {
  const next: AdaptState = { ...s, rivals: [...s.rivals], history: [...s.history] };
  let target = s.marginBps;
  let why = "";
  switch (o.kind) {
    case "lost-race":
      next.lostRaces++;
      target = Math.floor(s.marginBps * 0.85);
      why = "lost a race: bid sooner";
      break;
    case "won":
      next.wins++;
      target = Math.floor(s.marginBps * 1.05);
      why = "won: probe for more margin";
      break;
    case "failed":
      next.failures++;
      next.floorBps = s.floorBps + 100;
      why = "release failed on chain: raise the floor";
      break;
    case "rival-release": {
      next.rivals = [...s.rivals, o.marginBps].slice(-10);
      const eagerest = Math.min(...next.rivals);
      target = Math.floor((s.marginBps + (eagerest - UNDERCUT_BPS)) / 2);
      why = `rival took a jar at ~${o.marginBps} bps: move toward ${eagerest - UNDERCUT_BPS}`;
      break;
    }
  }
  next.marginBps = Math.min(Math.max(target, next.floorBps), next.ceilBps);
  if (next.marginBps === s.marginBps && next.floorBps === s.floorBps) return { state: next };
  const change = { from: s.marginBps, to: next.marginBps, why };
  next.history = [...next.history, change].slice(-50);
  return { state: next, change };
}
