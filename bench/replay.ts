// Replays the real history of Uniswap's mainnet Firepit (fixed 4,000 UNI) through Jar Runners' target-clear-time rule.
//
// Model (all assumptions are stated, results are a simulation, not on-chain fact):
//  - Searchers clear a jar as soon as its contents are worth price x (1 + m), m = searcher margin (default 5%).
//  - So, at the fixed historical price P0, the fee inflow during each real interval I_i was P0(1+m)/I_i per second.
//    We rebuild that inflow curve from the 1,689 real releases and keep it identical for both markets.
//  - Market A (fixed) and market B (adaptive) both run through one 60 s simulator on that inflow. Market B (adaptive): the same inflow, priced by the PROD profile of
//    agents/reprice.ts: target 4 h, once-a-day decision on the median of the last 7 days, steps capped at +/-5%,
//    +/-20% deadband; quiet rule after 24 h with a 10% value guard.
// Run: node bench/replay.ts   -> bench/results.json, docs/bench.json, prints a summary
import { readFileSync, writeFileSync } from "node:fs";

type Rel = { time: number };
const data = JSON.parse(readFileSync("bench/data/firepit-releases.json", "utf8")) as { releases: Rel[]; thresholdUNI: number };
const P0 = data.thresholdUNI;
const M = Number(process.env.MARGIN ?? 0.05);
const TARGET = 4 * 3600, DEADBAND = Number(process.env.DEADBAND ?? 0.2), STEP = Number(process.env.STEP ?? 0.05), QUIET = Number(process.env.QUIET_H ?? 24) * 3600, GUARD = 0.10;
const WINDOW_DAYS = Number(process.env.WINDOW_DAYS ?? 7), STAT = process.env.STAT ?? "median";
const geomean = (a: number[]) => Math.exp(a.reduce((s, v) => s + Math.log(Math.max(v, 1)), 0) / a.length);
const FLOOR = P0 * 0.25, CEILING = P0 * 4;

const t = data.releases.map((r) => r.time);
// Inflow rate (UNI-equivalent per second) on each real interval [t[i-1], t[i]).
const seg = t.slice(1).map((end, i) => ({ start: t[i], end, rate: (P0 * (1 + M)) / Math.max(1, end - t[i]) }));
const T0 = seg[0].start, T1 = seg.at(-1)!.end;
const rateAt = (x: number) => { let lo = 0, hi = seg.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (seg[mid].start <= x) lo = mid; else hi = mid - 1; } return seg[lo].rate; };

function median(a: number[]) { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : NaN; }
function pct(a: number[], p: number) { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; }

// Both markets run through the same 60 s simulator, so tick effects (a large deposit overshooting a threshold) hit
// both alike. Market A keeps the fixed price; market B reprices.
const DT = 60;
function simulate(adaptive: boolean) {
  let price = P0, value = 0, lastRelease = T0, lastReprice = T0, lastDecisionDay = -1, valueTime = 0, revenue = 0, searcher = 0;
  const intervals: number[] = [], releases: { time: number; price: number }[] = [], priceSteps: { time: number; price: number }[] = [{ time: T0, price }];
  for (let x = T0; x < T1; x += DT) {
    value += rateAt(x) * DT;
    valueTime += value * DT;
    if (value >= price * (1 + M)) {
      intervals.push(x - lastRelease); releases.push({ time: x, price }); revenue += price; searcher += value - price;
      lastRelease = x; value = 0;
      const day = Math.floor(x / 86400);
      if (adaptive && day !== lastDecisionDay) { // once a day, at the first release after 00:00 UTC
        lastDecisionDay = day;
        const week = releases.filter((r) => r.time > x - WINDOW_DAYS * 86400).map((r, i, arr) => (i ? r.time - arr[i - 1].time : NaN)).filter((v) => !Number.isNaN(v));
        const med = STAT === "geomean" ? geomean(week) : median(week);
        if (week.length >= 5 && Math.abs(TARGET / med - 1) > DEADBAND) {
          const f = Math.min(Math.max(Math.sqrt(TARGET / med), 1 - STEP), 1 + STEP);
          price = Math.min(Math.max(price * f, FLOOR), CEILING); lastReprice = x; priceSteps.push({ time: x, price });
        }
      }
    } else if (adaptive && x - Math.max(lastRelease, lastReprice) >= QUIET && value < price * (1 + GUARD)) {
      price = Math.max(price * (1 - STEP), FLOOR); lastReprice = x; priceSteps.push({ time: x, price });
    }
  }
  return { intervals, releases, priceSteps, valueTime, revenue, searcher };
}
const simA = simulate(false), simB = simulate(true);
const { intervals, releases, priceSteps } = simB;

// Market A: the real history.
const realIntervals = t.slice(1).map((v, i) => v - t[i]);
let realValueTime = 0; for (const s of seg) realValueTime += 0.5 * s.rate * (s.end - s.start) ** 2;
const days = (T1 - T0) / 86400;
const inBand = (a: number[]) => a.filter((v) => Math.abs(v / TARGET - 1) <= DEADBAND).length / a.length;
const h = (s: number) => +(s / 3600).toFixed(2);
const half = (a: number[]) => [a.slice(0, a.length >> 1), a.slice(a.length >> 1)];

function summary(name: string, iv: number[], revenueUNI: number, valueTimeIntegral: number, steps: number, searcherUNI: number) {
  const [a, b] = half(iv);
  return {
    market: name, releases: iv.length, releasesPerDay: +(iv.length / days).toFixed(2),
    medianHours: h(median(iv)), p90Hours: h(pct(iv, 0.9)), p95Hours: h(pct(iv, 0.95)), maxHours: h(Math.max(...iv)),
    shareWithinTargetBand: +inBand(iv).toFixed(3),
    medianHoursFirstHalf: h(median(a)), medianHoursSecondHalf: h(median(b)),
    avgFeesWaitingInJarUNI: Math.round(valueTimeIntegral / (T1 - T0)),
    protocolRevenueUNI: Math.round(revenueUNI), searcherSurplusUNI: Math.round(searcherUNI), priceChanges: steps,
  };
}
const real = summary("Real history (fixed 4,000 UNI)", realIntervals, P0 * realIntervals.length, realValueTime, 0, P0 * M * realIntervals.length);
const A = summary("A: fixed 4,000 UNI (simulated)", simA.intervals, simA.revenue, simA.valueTime, 0, simA.searcher);
const B = summary("B: Jar Runners adaptive (simulated)", simB.intervals, simB.revenue, simB.valueTime, simB.priceSteps.length - 1, simB.searcher);

// Monthly medians for the dashboard chart.
const month = (s: number) => new Date(s * 1000).toISOString().slice(0, 7);
const byMonth = (rels: number[], iv: number[]) => { const m = new Map<string, number[]>(); iv.forEach((v, i) => { const k = month(rels[i]); (m.get(k) ?? m.set(k, []).get(k)!).push(v); }); return Object.fromEntries([...m].map(([k, v]) => [k, h(median(v))])); };
const chart = {
  months: byMonth(t.slice(1), realIntervals), fixedMonths: byMonth(simA.releases.map((r) => r.time), simA.intervals), adaptiveMonths: byMonth(releases.map((r) => r.time), intervals),
  priceSteps: priceSteps.map((p) => ({ t: p.time, price: Math.round(p.price) })), targetHours: TARGET / 3600,
};
const out = { real, assumptions: { searcherMargin: M, targetHours: TARGET / 3600, deadband: DEADBAND, dailyStepCap: STEP, quietHours: QUIET / 3600, valueGuard: GUARD, fromDate: new Date(T0 * 1000).toISOString(), toDate: new Date(T1 * 1000).toISOString(), days: +days.toFixed(1) }, A, B, chart };
writeFileSync("bench/results.json", JSON.stringify(out, null, 2));
writeFileSync("docs/bench.json", JSON.stringify(out));
console.table([real, A, B].map(({ market, releases, medianHours, p95Hours, maxHours, shareWithinTargetBand, avgFeesWaitingInJarUNI, protocolRevenueUNI, searcherSurplusUNI }) => ({ market, releases, medianHours, p95Hours, maxHours, shareWithinTargetBand, avgFeesWaitingInJarUNI, protocolRevenueUNI, searcherSurplusUNI })));
