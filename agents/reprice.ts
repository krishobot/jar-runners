// The shopkeeper's pricing rule: steer each jar toward a target clear time (an EIP-1559-style controller).
// Pure: everything it needs is passed in, and all times are block timestamps (seconds).
//
//  On a release:  new = clamp( paid × clamp((T/I)^k, 1-maxDown, 1+maxUp), floor, ceiling )
//                 keep if |T/I - 1| <= deadband; never cut while the jar is worth >= (1+g) × paid.
//  When quiet:    after q >= Q seconds with no release or reprice, cut by max((T/q)^k, 1-maxDown),
//                 only if 0 < value < (1+g) × price, at most once per Q.
//  Otherwise keep. With no value (quotes failed) there are no cuts at all.
//
// Why a time target: with steady fee inflow and competing searchers, the operator earns about the same per
// second whatever the price is; the price only decides how often the jar clears. So we aim for a clear time.
// Each change is TJAR setConfig, which bumps the nonce, so searchers still holding the old price revert.

export type Policy = {
  targetSeconds: number; // T*
  k: number; // damping: 0.5 halves the miss after each release
  maxUpBps: number; // largest raise per step, 2500 = +25%
  maxDownBps: number; // largest cut per step, 2000 = -20%
  deadbandBps: number; // ignore misses this small, 1000 = 10%
  quietSeconds: number; // Q
  guardBps: number; // g: no cut while value >= (1+g) × price, 3000 = 30%
  floor: bigint;
  ceiling: bigint;
};

// Founder-approved values (4 Dec 2026), from reports/Token Jar repricing policy.md.
export const DEMO: Policy = {
  targetSeconds: 90, k: 0.5, maxUpBps: 2_500, maxDownBps: 2_000, deadbandBps: 1_000,
  quietSeconds: 135, guardBps: 3_000, floor: 10_000_000n, ceiling: 400_000_000n,
};
// Production profile (Ethereum mainnet; 1 h target on L2s/Hedera), tuned by replaying the real Firepit history
// (bench/replay.ts, 5 Dec 2026): applied once a day to the median interval of the last 7 days, steps capped at +/-5%
// (12.5% oscillated between 1,364 and 15,513 UNI), quiet rule after 24 h.
export const PROD: Policy = {
  targetSeconds: 4 * 3600, k: 0.5, maxUpBps: 500, maxDownBps: 500, deadbandBps: 2_000,
  quietSeconds: 24 * 3600, guardBps: 1_000, floor: 0n, ceiling: 2n ** 255n,
};

export type JarHistory = {
  /** Current threshold on the releaser. */
  price: bigint;
  /** Block time of the latest release and the threshold that release paid (from the Released event). */
  lastRelease?: number;
  paid?: bigint;
  /** Block time of the release before it, or when the shopkeeper started watching an empty jar. */
  previousRelease?: number;
  anchor: number;
  /** Block time of our last setConfig (0 if never). */
  lastRepriced: number;
  /** Jar contents valued in resource units at the same Uniswap quotes searchers use; undefined if quotes failed. */
  value?: bigint;
  now: number;
};

export type Reprice =
  | { action: "raise" | "lower"; rule: "release" | "quiet"; price: bigint; factor: number; reason: string }
  | { action: "keep"; reason: string };

const BPS = 10_000;

function bounded(factor: number, p: Policy) {
  return Math.min(Math.max(factor, 1 - p.maxDownBps / BPS), 1 + p.maxUpBps / BPS);
}

function apply(base: bigint, factor: number, p: Policy) {
  const scaled = (base * BigInt(Math.round(factor * BPS))) / BigInt(BPS);
  return scaled < p.floor ? p.floor : scaled > p.ceiling ? p.ceiling : scaled;
}

const underGuard = (value: bigint | undefined, price: bigint, p: Policy) =>
  value !== undefined && value > 0n && value * BigInt(BPS) < price * BigInt(BPS + p.guardBps);

export function reprice(h: JarHistory, p: Policy): Reprice {
  // Release rule: react once to each new release.
  if (h.lastRelease !== undefined && h.paid !== undefined && h.lastRelease > h.lastRepriced) {
    const since = h.previousRelease ?? h.anchor;
    const interval = Math.max(1, h.lastRelease - since);
    const ratio = p.targetSeconds / interval;
    if (Math.abs(ratio - 1) <= p.deadbandBps / BPS) {
      return { action: "keep", reason: `cleared in ${interval}s, target ${p.targetSeconds}s: on target` };
    }
    const factor = bounded(Math.pow(ratio, p.k), p);
    if (factor < 1 && !underGuard(h.value, h.paid, p)) {
      return { action: "keep", reason: `cleared slowly (${interval}s) but the jar is worth ${h.value ?? "?"} >= ${1 + p.guardBps / BPS}x price: searchers are waiting, not overpriced` };
    }
    const price = apply(h.paid, factor, p);
    if (price !== h.price) {
      return {
        action: price > h.price ? "raise" : "lower", rule: "release", price, factor,
        reason: `cleared in ${interval}s vs target ${p.targetSeconds}s -> x${factor.toFixed(3)}`,
      };
    }
  }

  // Quiet rule: nobody took the jar for a while.
  const quietSince = Math.max(h.lastRelease ?? h.anchor, h.lastRepriced);
  const q = h.now - quietSince;
  if (q >= p.quietSeconds && underGuard(h.value, h.price, p)) {
    const factor = Math.max(Math.pow(p.targetSeconds / q, p.k), 1 - p.maxDownBps / BPS);
    const price = apply(h.price, factor, p);
    if (price < h.price) {
      return {
        action: "lower", rule: "quiet", price, factor,
        reason: `quiet ${q}s, worth ${h.value} < guard ${(h.price * BigInt(BPS + p.guardBps)) / BigInt(BPS)} -> x${factor.toFixed(3)}`,
      };
    }
  }
  return { action: "keep", reason: "price looks right" };
}
