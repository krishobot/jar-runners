// Jar Runners live dashboard. Reads everything from public endpoints in the browser:
// ENS (Sepolia) for the jar directory, Sepolia RPC logs, and the Hedera mirror node.
import {
  createPublicClient, http, parseAbi, parseAbiItem, decodeEventLog, formatUnits, keccak256, toBytes,
} from "https://esm.sh/viem@2.57.17";
import { sepolia, hederaTestnet } from "https://esm.sh/viem@2.57.17/chains";

const SEPOLIA_RPC = "https://ethereum-sepolia-rpc.publicnode.com";
const HEDERA_RPC = "https://testnet.hashio.io/api";
const MIRROR = "https://testnet.mirrornode.hedera.com/api/v1";
const UNIVERSAL_RESOLVER = "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe";
const ETH_REGISTRAR_V2 = "0xf633e7FC17e2bbE0D0965D18ec1821dcB754a3d3";
const PARENT = "jarrunners.eth";
const SEPOLIA_FROM = 12268900n; // just before the first deploy
const RESOURCE_DECIMALS = 6;
const HCS_TOPIC = "0.0.11740862";

// Public addresses of the demo agents (testnet). Shown as names in the feed.
const WHO = {
  "0xa7f3a3e7421155e1cdf308e5eb6ef93d872f147b": "swift",
  "0xaf4f3b8fee172cbafbb2711a4f354446930a6b14": "steady",
  "0x5e503b12045dfdebe5b34297e2e51bed2013ec55": "greedy",
  "0xef55ec47e63a53f7b258afe8640bdc02e934f996": "learner",
  "0x7ea09e575abe281d343acd0ba109d04633b38660": "shop",
};
const AGENTS = ["shop", "swift", "steady", "greedy", "learner"];
const HEDERA_COIN_TYPE = 2147483944n; // ENSIP-11: 0x80000000 | 296
const who = (a) => WHO[(a || "").toLowerCase()] || (a ? a.slice(0, 6) + "…" + a.slice(-4) : "?");

const CHAINS = {
  11155111: { label: "Sepolia", client: createPublicClient({ chain: sepolia, transport: http(SEPOLIA_RPC) }), tx: (h) => `https://sepolia.etherscan.io/tx/${h}` },
  296: { label: "Hedera", client: createPublicClient({ chain: hederaTestnet, transport: http(HEDERA_RPC) }), tx: (h) => `https://hashscan.io/testnet/transaction/${h}` },
};
const ens = CHAINS[11155111].client;

const released = parseAbiItem("event Released(uint256 indexed nonce, address indexed recipient, address indexed resource, address resourceRecipient, uint256 threshold, uint256 fee, address feeRecipient, address[] assets)");
const configSet = parseAbiItem("event ConfigSet(address indexed resource, address indexed resourceRecipient, uint256 threshold, uint256 maxReleaseLength)");
const guarded = parseAbiItem("event GuardedReleased(address indexed searcher, address indexed releaser, uint256 nonce, uint256 cost)");
const labelRegistered = parseAbiItem("event LabelRegistered(uint256 indexed tokenId, bytes32 indexed labelHash, string label, address owner, uint64 expiry, address indexed sender)");
const relAbi = parseAbi(["function threshold() view returns (uint256)", "function nonce() view returns (uint256)"]);
const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)"]);
const GUARD_V1 = "0xae5C87b271b0E8D97a9dE0dCb4bfEd2376D67678"; // first guard, same address on both chains (history)
const guardsFor = (jars, chainId) => [...new Set([GUARD_V1, ...jars.map((j) => j.rec[`jar.guard.${chainId}`] || j.guard).filter(Boolean)].map((a) => a.toLowerCase()))];
const SEL = { "0x756688fe": "lost race (InvalidNonce)", "0xf5a8d998": "guard saved (BelowMinOut)" };

const $ = (id) => document.getElementById(id);
const usd = (v) => Number(formatUnits(v, RESOURCE_DECIMALS)).toLocaleString(undefined, { maximumFractionDigits: 2 });
const hhmm = (ms) => new Date(ms).toISOString().slice(5, 19).replace("T", " ");

// ---------- ENS directory ----------
async function discoverJars() {
  const ethRegistry = await ens.readContract({ address: ETH_REGISTRAR_V2, abi: parseAbi(["function ETH_REGISTRY() view returns (address)"]), functionName: "ETH_REGISTRY" });
  const sub = await ens.readContract({ address: ethRegistry, abi: parseAbi(["function getSubregistry(string) view returns (address)"]), functionName: "getSubregistry", args: ["jarrunners"] });
  const logs = await ens.getLogs({ address: sub, event: labelRegistered, fromBlock: SEPOLIA_FROM, toBlock: "latest" });
  const labels = [...new Set(logs.map((l) => l.args.label))];
  const keys = ["jar.address", "jar.releaser", "jar.chains", "jar.resource", "jar.guard", "jar.guard.11155111", "jar.guard.296", "jar.basket", "description"];
  const text = (name, key) => ens.getEnsText({ name, key, universalResolverAddress: UNIVERSAL_RESOLVER }).catch(() => null);
  const found = await Promise.all(labels.map(async (label) => {
    const name = `${label}.${PARENT}`;
    const vals = await Promise.all(keys.map((k) => text(name, k)));
    return { label, name, rec: Object.fromEntries(keys.map((k, i) => [k, vals[i]])) };
  }));
  const jars = [];
  for (const { label, name, rec } of found) {
    if (!rec["jar.address"] || !rec["jar.releaser"]) continue; // not a jar (e.g. runners.jarrunners.eth, the agents)
    jars.push({
      name, label, rec, jar: rec["jar.address"], releaser: rec["jar.releaser"], guard: rec["jar.guard"],
      chains: rec["jar.chains"].split(",").map((c) => Number(c.trim())), basket: JSON.parse(rec["jar.basket"]),
    });
  }
  return { sub, jars };
}

function renderEns(sub, jars) {
  $("ens").innerHTML = `<div><b>${PARENT}</b> <span class="muted">· subregistry ${sub.slice(0, 10)}…</span></div>` +
    jars.map((j) => `<div class="node">↳ <b>${j.name}</b>${Object.entries(j.rec).filter(([k]) => k !== "description").map(([k, v]) =>
      `<div class="rec">${k} = ${k === "jar.basket" ? JSON.parse(v).map((b) => b.symbol).join(", ") + " (priced as real tokens)" : v}</div>`).join("")}</div>`).join("") +
    `<div class="node">↳ <b>runners.${PARENT}</b><div class="rec">${AGENTS.map((x) => `${x}.runners.${PARENT}`).join(" · ")}</div><div class="rec">each owned by that agent's key; addr on Ethereum + Hedera; role, strategy, Hedera account, diary, code as text records</div></div>` +
    `<div class="note">Names exist only for jars the TJAR factory really deployed (checked on-chain by JarDirectoryRegistrar). Agents read every fact above by resolution; nothing is hard-coded.</div>`;
}

// ---------- events ----------
async function sepoliaEvents(jars) {
  const c = CHAINS[11155111].client;
  const releasers = jars.map((j) => j.releaser);
  const guards = guardsFor(jars, 11155111);
  const [rel, cfg, grd] = await Promise.all([
    c.getLogs({ address: releasers, event: released, fromBlock: SEPOLIA_FROM, toBlock: "latest" }),
    c.getLogs({ address: releasers, event: configSet, fromBlock: SEPOLIA_FROM, toBlock: "latest" }),
    c.getLogs({ address: guards, event: guarded, fromBlock: SEPOLIA_FROM, toBlock: "latest" }),
  ]);
  const blocks = new Map();
  // Logs carry blockTimestamp on this RPC; only fall back to fetching the block when one does not.
  const ts = async (bn, l) => {
    if (l && l.blockTimestamp != null) return Number(BigInt(l.blockTimestamp)) * 1000;
    if (!blocks.has(bn)) blocks.set(bn, Number((await c.getBlock({ blockNumber: bn })).timestamp) * 1000);
    return blocks.get(bn);
  };
  const out = [];
  for (const l of cfg) out.push({ chain: 11155111, kind: "config", releaser: l.address, threshold: l.args.threshold, t: await ts(l.blockNumber, l), tx: l.transactionHash });
  for (const l of rel) out.push({ chain: 11155111, kind: "release", releaser: l.address, threshold: l.args.threshold, t: await ts(l.blockNumber, l), tx: l.transactionHash });
  for (const l of grd) out.push({ chain: 11155111, kind: "win", releaser: l.args.releaser, searcher: l.args.searcher, cost: l.args.cost, t: await ts(l.blockNumber, l), tx: l.transactionHash });
  return out;
}

async function mirrorLogs(address) {
  let url = `${MIRROR}/contracts/${address}/results/logs?order=asc&limit=100`;
  const all = [];
  for (let i = 0; url && i < 20; i++) {
    const r = await fetch(url, { signal: AbortSignal.timeout(10_000) }).then((x) => x.json()).catch(() => ({}));
    all.push(...(r.logs || []));
    url = r.links?.next ? `https://testnet.mirrornode.hedera.com${r.links.next}` : null;
  }
  return all;
}

async function hederaEvents(jars) {
  const out = [];
  const guards = guardsFor(jars, 296);
  const [relLogs, guardLogs, attempts] = await Promise.all([
    Promise.all(jars.map((j) => mirrorLogs(j.releaser).then((logs) => ({ j, logs })))),
    Promise.all(guards.map((g) => mirrorLogs(g))),
    Promise.all(Object.keys(WHO).map((addr) => fetch(`${MIRROR}/contracts/results?from=${addr}&order=desc&limit=100`, { signal: AbortSignal.timeout(10_000) })
      .then((x) => x.json()).then((r) => ({ addr, results: r.results || [] })).catch(() => ({ addr, results: [] })))),
  ]);
  for (const { j, logs } of relLogs) {
    for (const l of logs) {
      try {
        const d = decodeEventLog({ abi: [released, configSet], data: l.data, topics: l.topics });
        out.push({ chain: 296, kind: d.eventName === "Released" ? "release" : "config", releaser: j.releaser, threshold: d.args.threshold, t: Number(l.timestamp) * 1000, tx: l.transaction_hash });
      } catch { /* other events */ }
    }
  }
  for (const l of guardLogs.flat()) {
    try {
      const d = decodeEventLog({ abi: [guarded], data: l.data, topics: l.topics });
      out.push({ chain: 296, kind: "win", releaser: d.args.releaser, searcher: d.args.searcher, cost: d.args.cost, t: Number(l.timestamp) * 1000, tx: l.transaction_hash });
    } catch { /* */ }
  }
  // Losing attempts: failed calls to a guard from one of the agents.
  for (const { addr, results } of attempts) {
    for (const res of results) {
      if (!guards.includes((res.to || "").toLowerCase()) || res.result === "SUCCESS") continue;
      const sel = (res.error_message || "").slice(0, 10);
      out.push({ chain: 296, kind: "lose", searcher: addr, reason: SEL[sel] || "reverted", t: Number(res.timestamp) * 1000, tx: res.hash });
    }
  }
  return out;
}

// ---------- render ----------
async function renderJars(jars) {
  const pairs = jars.flatMap((j) => j.chains.filter((id) => CHAINS[id]).map((id) => [j, id]));
  const cards = await Promise.all(pairs.map(async ([j, id]) => {
    const ch = CHAINS[id];
    try {
      const [th, nonce, ...bals] = await Promise.all([
        ch.client.readContract({ address: j.releaser, abi: relAbi, functionName: "threshold" }),
        ch.client.readContract({ address: j.releaser, abi: relAbi, functionName: "nonce" }),
        ...j.basket.map((b) => ch.client.readContract({ address: b.token, abi: erc20, functionName: "balanceOf", args: [j.jar] })),
      ]);
      return (`<div class="jar"><span class="chain">${ch.label}</span><div class="name">${j.name}</div>
        <div class="kv"><span>price (threshold)</span><span class="big">${usd(th)}</span></div>
        <div class="kv"><span>nonce</span><span>${nonce}</span></div>
        ${j.basket.map((b, i) => `<div class="kv"><span>${b.symbol} in jar</span><span>${Number(formatUnits(bals[i], b.decimals)).toLocaleString(undefined, { maximumFractionDigits: 6 })}</span></div>`).join("")}
      </div>`);
    } catch (e) {
      return `<div class="jar"><span class="chain">${ch.label}</span><div class="name">${j.name}</div><div class="muted">unavailable: ${String(e.shortMessage || e).slice(0, 80)}</div></div>`;
    }
  }));
  $("jars").innerHTML = cards.join("");
}

let chart;
function renderChart(jars, events) {
  const nameOf = (rel) => jars.find((j) => j.releaser.toLowerCase() === rel.toLowerCase())?.label || "jar";
  const series = new Map();
  for (const e of events.filter((e) => e.kind === "config").sort((a, b) => a.t - b.t)) {
    const key = `${nameOf(e.releaser)} · ${CHAINS[e.chain].label}`;
    if (!series.has(key)) series.set(key, []);
    series.get(key).push({ x: e.t, y: Number(formatUnits(e.threshold, RESOURCE_DECIMALS)) });
  }
  const now = Date.now();
  const colors = ["#b6f04a", "#60a5fa", "#fbbf24", "#f472b6"];
  const datasets = [...series.entries()].map(([label, pts], i) => ({
    label, data: [...pts, { x: now, y: pts[pts.length - 1].y }], stepped: true, borderColor: colors[i % 4], pointRadius: 3, borderWidth: 2,
  }));
  if (chart) chart.destroy();
  chart = new Chart($("priceChart"), {
    type: "line", data: { datasets },
    options: {
      animation: false, parsing: false,
      scales: {
        x: { type: "linear", ticks: { color: "#7d8b9a", callback: (v) => new Date(v).toISOString().slice(11, 16) }, grid: { color: "#1f2a37" } },
        y: { ticks: { color: "#7d8b9a" }, grid: { color: "#1f2a37" } },
      },
      plugins: { legend: { labels: { color: "#d7e0ea" } } },
    },
  });
}

function renderFeed(jars, events) {
  const nameOf = (rel) => jars.find((j) => j.releaser.toLowerCase() === (rel || "").toLowerCase())?.name || "";
  const rows = [];
  const cfgs = events.filter((e) => e.kind === "config").sort((a, b) => a.t - b.t);
  const prev = new Map();
  for (const e of cfgs) {
    const k = e.chain + e.releaser;
    const before = prev.get(k);
    prev.set(k, e.threshold);
    if (before === undefined || before === e.threshold) continue;
    rows.push({ ...e, html: `<span class="tag ${e.threshold > before ? "t-raise" : "t-lower"}">${e.threshold > before ? "raise" : "cut"}</span> ${usd(before)} → ${usd(e.threshold)}`, whoName: "shopkeeper" });
  }
  const manual = (a) => (a || "").toLowerCase() === "0x7ea09e575abe281d343acd0ba109d04633b38660";
  for (const e of events.filter((e) => e.kind === "win")) rows.push({ ...e, html: `<span class="tag t-win">won</span> paid ${usd(e.cost)}`, whoName: manual(e.searcher) ? "manual test" : who(e.searcher) });
  for (const e of events.filter((e) => e.kind === "lose")) rows.push({ ...e, html: `<span class="tag ${/guard/.test(e.reason) ? "t-guard" : "t-lose"}">${e.reason}</span>`, whoName: who(e.searcher) });
  rows.sort((a, b) => b.t - a.t);
  $("feed").querySelector("tbody").innerHTML = rows.slice(0, 200).map((r) =>
    `<tr><td>${hhmm(r.t)}</td><td>${CHAINS[r.chain].label}</td><td>${nameOf(r.releaser) || "—"}</td><td class="wrap">${r.html}</td><td>${r.whoName}</td><td><a href="${CHAINS[r.chain].tx(r.tx)}" target="_blank" rel="noopener">${r.tx.slice(0, 10)}…</a></td></tr>`).join("");

  const board = new Map();
  for (const e of events.filter((e) => e.kind === "win" && !manual(e.searcher))) {
    const n = who(e.searcher);
    const b = board.get(n) || { wins: 0, chains: new Set() };
    b.wins++; b.chains.add(CHAINS[e.chain].label); board.set(n, b);
  }
  $("board").querySelector("tbody").innerHTML = [...board.entries()].sort((a, b) => b[1].wins - a[1].wins)
    .map(([n, b]) => `<tr><td>${n}.runners.jarrunners.eth</td><td>${b.wins}</td><td>${[...b.chains].join(", ")}</td></tr>`).join("");
  const counts = { win: 0, lose: 0, reprice: rows.filter((r) => r.kind === "config").length };
  for (const e of events) if (e.kind in counts) counts[e.kind]++;
  return counts;
}

// ---------- Hedera decision diary (HCS) ----------
// ---------- Agents: ENS identity + books ----------
const regAbi = parseAbi([
  "function getSubregistry(string label) view returns (address)",
  "function getState(uint256 anyId) view returns ((uint8 status, uint64 expiry, address latestOwner, uint256 tokenId, uint256 resource))",
]);
async function agentIdentities(sub) {
  const runnersReg = await ens.readContract({ address: sub, abi: regAbi, functionName: "getSubregistry", args: ["runners"] });
  return Object.fromEntries(await Promise.all(AGENTS.map(async (a) => {
    const name = `${a}.runners.jarrunners.eth`;
    const [state, eth, hed] = await Promise.all([
      ens.readContract({ address: runnersReg, abi: regAbi, functionName: "getState", args: [BigInt(keccak256(toBytes(a)))] }),
      ens.getEnsAddress({ name, universalResolverAddress: UNIVERSAL_RESOLVER }).catch(() => null),
      ens.getEnsAddress({ name, coinType: HEDERA_COIN_TYPE, universalResolverAddress: UNIVERSAL_RESOLVER }).catch(() => null),
    ]);
    const owner = state.status ? state.latestOwner : null;
    const ok = !!owner && !!eth && !!hed && owner.toLowerCase() === eth.toLowerCase() && eth.toLowerCase() === hed.toLowerCase();
    return [a, { name, owner, eth, hed, ok }];
  })));
}

async function diaryMessages(pages = 3) {
  const out = [];
  let url = `${MIRROR}/topics/${HCS_TOPIC}/messages?order=desc&limit=100`;
  for (let i = 0; i < pages && url; i++) {
    const r = await fetch(url).then((x) => x.json()).catch(() => ({}));
    for (const m of r.messages || []) {
      let e = {};
      try { e = JSON.parse(atob(m.message)); } catch { e = { event: "?" }; }
      out.push({ ...e, ts: Number(m.consensus_timestamp) * 1000 });
    }
    url = r.links && r.links.next ? new URL(r.links.next, MIRROR).href : null;
  }
  return out;
}

function renderBooks(ids, msgs) {
  const latest = new Map(); // agent|chain -> newest heartbeat carrying a ledger
  for (const m of msgs) {
    if (m.event !== "heartbeat" || !m.ledger) continue;
    const k = `${(m.agent || "").split(".")[0]}|${m.chain || 296}`;
    if (!latest.has(k)) latest.set(k, m);
  }
  // Sepolia gas is often under a cent at today's gas price; say so rather than print $0.
  const gas = (v, chain, n) => chain === 296 ? `${(Number(v) / 1e18).toFixed(3)} HBAR` : (BigInt(v) < 10_000n && n > 0 ? "<$0.01" : `$${usd(BigInt(v))}`);
  const rows = [];
  for (const a of AGENTS.filter((x) => x !== "shop")) {
    const id = ids[a];
    for (const chain of [11155111, 296]) {
      const h = latest.get(`${a}|${chain}`);
      const l = h && h.ledger;
      const net = l ? BigInt(l.net) : null;
      const first = chain === 11155111;
      rows.push(`<tr><td>${first ? `<b>${id.name}</b>` : ""}</td>
        <td>${first ? (id.ok ? `<span class="tag t-win">verified</span> <span class="muted">${id.eth.slice(0, 6)}…${id.eth.slice(-4)}</span>` : `<span class="tag t-lose">unverified</span>`) : ""}</td>
        <td>${CHAINS[chain].label}</td><td>${h ? (h.marginBps / 100).toFixed(1) + "%" : "–"}${a === "learner" ? ' <span class="muted">(adaptive)</span>' : ""}</td>
        <td>${l ? l.wins : "–"}</td><td>${l ? "$" + usd(BigInt(l.spent)) : "–"}</td><td>${l ? "$" + usd(BigInt(l.paperValue)) : "–"}</td>
        <td>${l ? gas(chain === 296 ? l.gasNative : l.gasValue, chain, l.wins + l.failed) : "–"}</td>
        <td>${net === null ? "–" : `<span class="${net >= 0n ? "t-pos" : "t-neg"}">${net >= 0n ? "+" : "−"}$${usd(net >= 0n ? net : -net)}</span>`}</td>
        <td>${l ? `${l.lostRaces} / ${l.guardSaved}` : "–"}</td></tr>`);
    }
  }
  $("books").querySelector("tbody").innerHTML = rows.join("");
  const since = [...latest.values()].map((h) => h.ledger.since).sort()[0];
  $("booksNote").textContent = `Each name is owned by that agent's own key. "Verified" means the ENS owner and the addr records on Ethereum (coin type 60) and Hedera (${HEDERA_COIN_TYPE}) are the same address, so anyone can pay an agent by name on either chain. Books come from each agent's latest heartbeat in the Hedera diary${since ? `, counted since ${since.slice(0, 16).replace("T", " ")} UTC` : ""}. Basket value is the fresh Uniswap quote at release time (mainnet prices of the real tokens), so net is paper profit. Hedera gas is shown in HBAR, which no Uniswap route prices.`;
}

async function renderDiary() {
  $("topicLink").href = `https://hashscan.io/testnet/topic/${HCS_TOPIC}`;
  const msgs = await diaryMessages(3);
  renderDiaryRows(msgs.slice(0, 60));
  return msgs;
}

function renderDiaryRows(msgs) {
  const rows = msgs.map((e) => {
    const t = new Date(e.ts).toISOString().slice(5, 19).replace("T", " ");
    const agent = (e.agent || "").replace(".runners.jarrunners.eth", "").replace(".jarrunners.eth", "") + (e.chain ? ` · ${(CHAINS[e.chain] && CHAINS[e.chain].label) || e.chain}` : "");
    let detail = "";
    if (e.event === "raise" || e.event === "lower") detail = `${e.jar}: ${usd(BigInt(e.from))} → ${usd(BigInt(e.to))} · ${e.reason || ""}`;
    else if (e.event === "decide-release") detail = `${e.jar}: net ${usd(BigInt(e.net || 0))} on cost ${usd(BigInt(e.cost || 0))} · ${e.reason || ""}`;
    else if (e.event === "release-seen") detail = `${e.jar}: paid ${usd(BigInt(e.paid || 0))}, cleared in ${e.interval}s (target ${e.target}s)`;
    else if (e.event === "heartbeat") detail = e.prices ? Object.entries(e.prices).map(([k, v]) => `${k.split(".")[0]} ${usd(BigInt(v))}`).join(" · ") : Object.entries(e.jars || {}).map(([k, v]) => `${k.split(".")[0]}: ${v.decision}`).join(" · ");
    else if (e.event === "adapt") detail = `${e.jar}: margin ${(e.fromBps / 100).toFixed(1)}% → ${(e.toBps / 100).toFixed(1)}% · ${e.why}`;
    else if (e.event === "won" && e.value) detail = `${e.jar}: paid ${usd(BigInt(e.cost))}, basket worth ${usd(BigInt(e.value))}`;
    else if (e.event === "start") detail = e.strategy ? `margin ${e.strategy.marginBps / 100}%` : `profile ${e.profile}, target ${e.targetSeconds}s`;
    else detail = e.jar || "";
    const cls = { adapt: "t-raise", won: "t-win", "lost-race": "t-lose", lost: "t-lose", "guard-saved": "t-guard", raise: "t-raise", lower: "t-lower" }[e.event] || "";
    return `<tr><td>${t}</td><td>${agent}</td><td>${cls ? `<span class="tag ${cls}">${e.event}</span>` : e.event}</td><td class="wrap">${detail}</td></tr>`;
  });
  $("diary").querySelector("tbody").innerHTML = rows.join("") || `<tr><td colspan="4" class="muted">no entries yet</td></tr>`;
}

let benchChart;
async function renderBench() {
  const d = await (await fetch("bench.json", { cache: "no-store" })).json();
  const row = (label, a, b, fmt = (v) => v) => `<tr><td>${label}</td><td>${fmt(a)}</td><td><b>${fmt(b)}</b></td></tr>`;
  const n = (v) => Number(v).toLocaleString("en-US"), hrs = (v) => `${v} h`;
  $("bench").querySelector("tbody").innerHTML = [
    row("Typical wait between clears", d.A.medianHours, d.B.medianHours, hrs),
    row("Bad-day wait (95th pct)", d.A.p95Hours, d.B.p95Hours, hrs),
    row("Worst wait", d.A.maxHours, d.B.maxHours, hrs),
    row("Fee value idle in the jar (avg UNI)", d.A.avgFeesWaitingInJarUNI, d.B.avgFeesWaitingInJarUNI, n),
    row("Protocol revenue (UNI)", d.A.protocolRevenueUNI, d.B.protocolRevenueUNI, n),
    row("Clears", d.A.releases, d.B.releases, n),
    row("Price changes", 0, d.B.priceChanges, n),
  ].join("");
  const a = d.assumptions;
  $("benchNote").textContent = `${d.real.releases.toLocaleString("en-US")} real releases of Uniswap's mainnet Firepit (${a.fromDate.slice(0, 10)} to ${a.toDate.slice(0, 10)}), all at a fixed 4,000 UNI. We rebuild the fee inflow from them and run both prices through the same simulator: searchers clear at ${a.searcherMargin * 100}% margin; Jar Runners targets ${a.targetHours} h, decides once a day on the 7-day median, steps at most ${a.dailyStepCap * 100}%. Script: bench/replay.ts.`;
  const months = Object.keys(d.chart.months).slice(1, -1); // drop the partial first and last months
  if (benchChart) benchChart.destroy();
  benchChart = new Chart($("benchChart"), {
    type: "line",
    data: { labels: months, datasets: [
      { label: "Fixed price: median hours between clears", data: months.map((m) => d.chart.fixedMonths[m]), borderColor: "#7d8b9a", borderWidth: 2 },
      { label: "Jar Runners (simulated)", data: months.map((m) => d.chart.adaptiveMonths[m]), borderColor: "#b6f04a", borderWidth: 2 },
      { label: `Target ${d.chart.targetHours} h`, data: months.map(() => d.chart.targetHours), borderColor: "#fbbf24", borderDash: [6, 4], borderWidth: 1, pointRadius: 0 },
    ] },
    options: { animation: false, scales: { x: { ticks: { color: "#7d8b9a" }, grid: { color: "#1f2a37" } }, y: { min: 0, ticks: { color: "#7d8b9a" }, grid: { color: "#1f2a37" } } }, plugins: { legend: { labels: { color: "#d7e0ea" } } } },
  });
}

async function refresh() {
  try {
    const { sub, jars } = await discoverJars();
    renderEns(sub, jars);
    // Every panel renders as soon as its own data arrives.
    const jarsDone = renderJars(jars).catch(() => {});
    const booksDone = Promise.all([renderDiary().catch(() => []), agentIdentities(sub).catch(() => null)])
      .then(([msgs, ids]) => { if (ids) renderBooks(ids, msgs); });
    const [s, h] = await Promise.all([sepoliaEvents(jars).catch(() => []), hederaEvents(jars).catch(() => [])]);
    const events = [...s, ...h];
    renderChart(jars, events);
    const c = renderFeed(jars, events);
    $("status").innerHTML = `<span>jars via ENS <b>${jars.length}</b></span><span>wins <b>${c.win}</b></span><span>races lost / guard saves (Hedera) <b>${c.lose}</b></span><span>reprices <b>${c.reprice}</b></span><span>updated <b>${new Date().toISOString().slice(11, 19)} UTC</b></span>`;
    await Promise.all([jarsDone, booksDone]);
  } catch (e) {
    $("status").textContent = "error: " + (e.shortMessage || e.message || e);
  }
}

renderBench().catch((e) => { $("benchNote").textContent = "benchmark unavailable: " + e.message; });
// One refresh at a time: the next starts 30 s after the last one finished.
(async function loop() { for (;;) { await refresh(); await new Promise((r) => setTimeout(r, 30_000)); } })();
