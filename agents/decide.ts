// The searcher's brain: given what is in a jar and what releasing costs, race now or wait?
// Pure function, no network: every input is passed in, so it is easy to test and to explain.

export type Asset = {
  token: string;
  /** Raw amount the jar holds, in the token's base units. */
  amount: bigint;
  /** What that amount would sell for, in resource-token base units (from the Uniswap API quote). */
  value: bigint;
};

export type JarView = {
  name: string;
  /** The releaser nonce read together with the balances; the release must use this exact nonce. */
  nonce: bigint;
  /** releaseCost(): threshold plus protocol fee, in resource base units. */
  cost: bigint;
  basket: Asset[];
};

export type Strategy = {
  /** Profit the searcher demands on top of cost, in basis points of cost (1000 = 10%). */
  marginBps: number;
  /** Expected gas for the release plus the unwind swaps, in resource base units. */
  gasCost: bigint;
  /** How far below the seen amount minOut is set, in basis points (100 = 1%). */
  haircutBps: number;
};

export type Decision =
  | { action: "release"; nonce: bigint; assets: string[]; minOut: bigint[]; netProfit: bigint; reason: string }
  | { action: "wait"; reason: string; netProfit: bigint };

const BPS = 10_000n;

export function decide(jar: JarView, s: Strategy): Decision {
  const worth = jar.basket.filter((a) => a.amount > 0n && a.value > 0n);
  if (worth.length === 0) return { action: "wait", reason: `${jar.name}: empty`, netProfit: 0n };

  const basketValue = worth.reduce((sum, a) => sum + a.value, 0n);
  const netProfit = basketValue - jar.cost - s.gasCost;
  const required = (jar.cost * BigInt(s.marginBps)) / BPS;

  if (netProfit < required) {
    return {
      action: "wait",
      reason: `${jar.name}: net ${netProfit} below margin ${required}`,
      netProfit,
    };
  }

  const keep = BPS - BigInt(s.haircutBps);
  return {
    action: "release",
    nonce: jar.nonce,
    assets: worth.map((a) => a.token),
    minOut: worth.map((a) => (a.amount * keep) / BPS),
    netProfit,
    reason: `${jar.name}: net ${netProfit} clears margin ${required}`,
  };
}
