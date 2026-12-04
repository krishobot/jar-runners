// The shopkeeper's pricing rule. Pure: everything it needs is passed in.
// A jar that is emptied fast is underpriced, so raise its threshold. A jar nobody takes for a long time is
// overpriced, so lower it. Each change goes through TJAR's setConfig, which bumps the nonce, so any searcher
// still holding the old price reverts on-chain instead of paying the wrong amount.

export type Policy = {
  /** A release this soon (seconds) after the previous one means the jar is too cheap. */
  fastSeconds: number;
  /** No release for this long (seconds) means the jar is too expensive. */
  staleSeconds: number;
  raiseBps: number; // e.g. 1500 = +15%
  lowerBps: number; // e.g. 1000 = -10%
  floor: bigint;
  ceiling: bigint;
};

export type JarHistory = {
  threshold: bigint;
  /** Unix seconds of the two most recent releases (undefined if none seen). */
  lastRelease?: number;
  previousRelease?: number;
  /** Unix seconds of the last threshold change, so we never reprice twice for the same evidence. */
  lastRepriced: number;
  now: number;
};

export type Reprice = { action: "raise" | "lower"; threshold: bigint; reason: string } | { action: "keep"; reason: string };

const BPS = 10_000n;

export function reprice(h: JarHistory, p: Policy): Reprice {
  const sinceRelease = h.lastRelease === undefined ? Infinity : h.now - h.lastRelease;

  // Fast: the latest release came quickly after the previous one, and we haven't reacted to it yet.
  if (h.lastRelease !== undefined && h.previousRelease !== undefined && h.lastRelease > h.lastRepriced) {
    const gap = h.lastRelease - h.previousRelease;
    if (gap <= p.fastSeconds) {
      const up = min((h.threshold * (BPS + BigInt(p.raiseBps))) / BPS, p.ceiling);
      if (up > h.threshold) return { action: "raise", threshold: up, reason: `emptied ${gap}s after the last release` };
    }
  }

  // Stale: nobody took it for a long time since the last release or reprice.
  const quietFor = Math.min(sinceRelease, h.now - h.lastRepriced);
  if (quietFor >= p.staleSeconds) {
    const down = max((h.threshold * (BPS - BigInt(p.lowerBps))) / BPS, p.floor);
    if (down < h.threshold) return { action: "lower", threshold: down, reason: `no release for ${quietFor}s` };
  }

  return { action: "keep", reason: "price looks right" };
}

const min = (a: bigint, b: bigint) => (a < b ? a : b);
const max = (a: bigint, b: bigint) => (a > b ? a : b);
