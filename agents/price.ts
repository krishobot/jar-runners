// Values basket tokens with the Uniswap Trading API. Demo tokens are priced by the real token they stand
// for (the `ref` in the jar's ENS record), quoted on Ethereum mainnet into USDC. Every request carries the
// x-agent-info header with decision_origin "autonomous", as Uniswap's swap-integration skill asks.
import type { BasketEntry } from "./ens.ts";

const API = "https://trade-api.gateway.uniswap.org/v1/quote";
const USDC_MAINNET = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
export const AGENT_INFO = JSON.stringify({ integration_name: "jar-runners", decision_origin: "autonomous", version: "0.1.0" });

export type Quoter = (entry: BasketEntry, amount: bigint) => Promise<bigint>;

/** USDC (6 decimals) that `amount` of the entry's reference token would sell for. Throws on API errors. */
export function uniswapQuoter(apiKey: string, swapper: string): Quoter {
  return async (entry, amount) => {
    if (amount === 0n) return 0n;
    const res = await fetch(API, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": apiKey, "x-agent-info": AGENT_INFO },
      body: JSON.stringify({
        swapper, tokenIn: entry.ref, tokenOut: USDC_MAINNET, tokenInChainId: "1", tokenOutChainId: "1",
        amount: amount.toString(), type: "EXACT_INPUT", slippageTolerance: 0.5, protocols: ["V2", "V3", "V4"],
      }),
    });
    const body = (await res.json()) as { quote?: { output?: { amount?: string } }; errorCode?: string; detail?: string };
    const out = body.quote?.output?.amount;
    if (!res.ok || !out) throw new Error(`Uniswap quote failed for ${entry.symbol}: ${body.errorCode ?? res.status} ${body.detail ?? ""}`);
    return BigInt(out);
  };
}

/** Caches quotes per token for `ttlMs`, scaling linearly by amount, so a busy loop does not hammer the API. */
export function cachedQuoter(inner: Quoter, ttlMs: number, now: () => number = Date.now): Quoter {
  const unit = new Map<string, { at: number; perUnit: number }>();
  return async (entry, amount) => {
    if (amount === 0n) return 0n;
    const hit = unit.get(entry.ref);
    if (hit && now() - hit.at < ttlMs) return BigInt(Math.floor(Number(amount) * hit.perUnit));
    const value = await inner(entry, amount);
    unit.set(entry.ref, { at: now(), perUnit: Number(value) / Number(amount) });
    return value;
  };
}
