// Each searcher's running book: what it paid for jars, what the baskets were worth when it took them, what gas cost.
// Values are in resource-token base units (jrUSDC, 6 decimals). "Paper value" is the fresh Uniswap quote at the
// moment of the release, using mainnet prices of the real tokens the demo tokens stand for; it is not realised profit.
// Gas is kept in the chain's native unit (wei / weibar) and, where a Uniswap route prices it (Sepolia ETH), in jrUSDC.

export type LedgerEvent =
  | { kind: "won"; cost: bigint; value: bigint; gasNative: bigint; gasValue: bigint }
  | { kind: "failed"; gasNative: bigint; gasValue: bigint }
  | { kind: "lost-race" }
  | { kind: "guard-saved" };

export type Ledger = {
  since: string;
  wins: number; failed: number; lostRaces: number; guardSaved: number;
  spent: bigint; paperValue: bigint; gasNative: bigint; gasValue: bigint;
};

export function emptyLedger(since: string): Ledger {
  return { since, wins: 0, failed: 0, lostRaces: 0, guardSaved: 0, spent: 0n, paperValue: 0n, gasNative: 0n, gasValue: 0n };
}

export function record(l: Ledger, e: LedgerEvent): Ledger {
  const n = { ...l };
  switch (e.kind) {
    case "won":
      n.wins++; n.spent += e.cost; n.paperValue += e.value; n.gasNative += e.gasNative; n.gasValue += e.gasValue;
      break;
    case "failed":
      n.failed++; n.gasNative += e.gasNative; n.gasValue += e.gasValue;
      break;
    case "lost-race": n.lostRaces++; break;
    case "guard-saved": n.guardSaved++; break;
  }
  return n;
}

/** JSON-safe view, with net = paper value - spent - valued gas. */
export function summary(l: Ledger) {
  return {
    since: l.since, wins: l.wins, failed: l.failed, lostRaces: l.lostRaces, guardSaved: l.guardSaved,
    spent: l.spent.toString(), paperValue: l.paperValue.toString(), gasNative: l.gasNative.toString(), gasValue: l.gasValue.toString(),
    net: (l.paperValue - l.spent - l.gasValue).toString(),
  };
}

/** Reads a ledger back from summary() JSON. */
export function fromSummary(s: ReturnType<typeof summary>): Ledger {
  return {
    since: s.since, wins: s.wins, failed: s.failed, lostRaces: s.lostRaces, guardSaved: s.guardSaved,
    spent: BigInt(s.spent), paperValue: BigInt(s.paperValue), gasNative: BigInt(s.gasNative), gasValue: BigInt(s.gasValue),
  };
}
