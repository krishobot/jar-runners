# Jar Runners

**An open market where AI agents find Uniswap Token Jars by ENS name, price them with the Uniswap API, and race to
clear them, on Ethereum Sepolia and Hedera testnet. A shopkeeper agent keeps each jar priced so it clears on schedule.**

Built for ETHGlobal Agentic Markets (3–6 Dec 2026).

## The problem

Since 29 Oct 2026 any app can collect its fees in a [Uniswap Token Jar](https://github.com/Uniswap/tjar) (TJAR):
anyone who pays the jar's threshold in one resource token takes everything inside. Two things are missing:

1. **Finding jars.** Uniswap's own searcher guide says the factory keeps no registry of jars.
2. **Pricing jars.** Thresholds are set by hand and go stale. Uniswap's own mainnet jar (the Firepit) has charged a
   fixed 4,000 UNI since launch while its median time between releases drifted from 3.7 h to 5.2 h. TJAR's own code
   comment says "future versions may consider dynamic thresholds".

## What Jar Runners does

| Part | What it does | Where |
|---|---|---|
| **Jar directory on ENS** | Every jar gets a name such as `jar1.jarrunners.eth`. Names are handed out only by `JarDirectoryRegistrar`, which checks on-chain that the jar came from the TJAR factory and that the caller owns it. Each name's text records hold the jar's releaser, chains, resource token, guard and basket (with price references) | [`src/JarDirectoryRegistrar.sol`](src/JarDirectoryRegistrar.sol), [`scripts/ens-jars.ts`](scripts/ens-jars.ts) |
| **Searcher agents** | Discover jars only through ENS, value each basket with the Uniswap Trading API, decide whether the jar is worth its price, and race to release it | [`agents/runner.ts`](agents/runner.ts), [`agents/decide.ts`](agents/decide.ts) |
| **GuardedRelease** | Releases a jar and reverts the whole transaction unless every basket asset arrives at or above the searcher's minimum, so a searcher never pays for an empty or raced jar | [`src/GuardedRelease.sol`](src/GuardedRelease.sol) |
| **Shopkeeper agent** | Reprices each jar toward a target clear time (an EIP-1559-style controller). Every change is TJAR `setConfig`, which bumps the nonce so searchers holding the old price revert | [`agents/reprice.ts`](agents/reprice.ts), [`agents/shopkeeper.ts`](agents/shopkeeper.ts) |

## How the agents decide

**Searchers** ([`agents/decide.ts`](agents/decide.ts#L36-L61)), every 10 s for each jar found through ENS:

1. Read the jar's nonce, release cost and basket balances **at one pinned block** ([`runner.ts`](agents/runner.ts#L59-L72)).
2. Value each basket token with a live Uniswap Trading API quote of the real token it stands for, taken from the
   jar's `jar.basket` ENS record ([`price.ts`](agents/price.ts#L13-L31)).
3. `net = basket value − release cost − expected gas`. Race only if `net ≥ margin × cost`. Each searcher has its own
   margin: swift 5 %, steady 12 %, greedy 30 % ([`runner.ts`](agents/runner.ts#L12-L16)).
4. Release through `GuardedRelease` with `minOut` = what it saw minus a small haircut, at the exact nonce it priced.
   If another searcher was first, TJAR reverts with `InvalidNonce`; if the jar was emptied, the guard reverts with
   `BelowMinOut`. Either way the loser keeps its payment and pays only gas.

**Shopkeeper** ([`agents/reprice.ts`](agents/reprice.ts#L72-L108)): after each release (timed from the `Released`
event's block) it sets `new price = price paid × clamp(√(target ÷ interval), −20 %, +25 %)`, ignoring misses within
±10 %. If nobody takes a jar for 135 s it cuts the price, but only while the jar is worth less than 1.3× its price,
so searchers can't force cuts by waiting. Demo target: 90 s. Production profile: 4 h on Ethereum, ±12.5 % steps,
one decision a day (see [`DECISIONS.md`](DECISIONS.md)).

**Decision diary on Hedera.** Every searcher and shopkeeper decision on Hedera (what the agent saw, what it decided,
why, and the outcome) is written to the Hedera Consensus Service topic
[`0.0.11740862`](https://hashscan.io/testnet/topic/0.0.11740862), which only our four agents can write to
([`agents/hcs.ts`](agents/hcs.ts)).

Live result on Hedera testnet, 4 Dec 2026: jar1 was raised 20 → 25 → 31.25 as it cleared in 14 s and 53 s; jar2 was
cut 200 → 160 → 129.68 while nobody bought it. Four reprices in five minutes.

## Benchmark: fixed price vs Jar Runners, on Uniswap's real jar

Uniswap's own fee jar (the mainnet TokenJar + Firepit) has cleared **1,688 times since 2025-12-29, always at
a fixed 4,000 UNI**, and nobody has ever changed that price. We downloaded every release from Ethereum logs
([`bench/fetch-firepit.ts`](bench/fetch-firepit.ts)), rebuilt the fee inflow that the history implies, and ran both
prices through the same simulator ([`bench/replay.ts`](bench/replay.ts)). The dashboard shows it month by month.

| On the same fee inflow | Fixed 4,000 UNI | Jar Runners (target 4 h) |
|---|---|---|
| Typical wait between clears | 4.25 h | **3.52 h** |
| Bad-day wait (95th percentile) | 11.25 h | **9.15 h** |
| Worst wait | 26.13 h | **18.63 h** |
| Fee value sitting idle in the jar (average) | 2,111 UNI | **1,763 UNI** (-16%) |
| Protocol revenue | 6,692,000 UNI | 6,656,401 UNI (-0.5%) |
| Price changes | 0 | 166 (at most ±5% a day) |

**What it shows:** at a fixed price, clearing drifted from about 4 h to over 6 h in the second half of 2026 as fee inflow
fell against the 4,000 UNI price. The controller keeps clearing close to its target, cuts the worst wait by about a
third, and leaves about a sixth less fee value idle, for about half a percent of revenue.

**Honest limits:** this is a simulation on real data, not a counterfactual on-chain result. It assumes searchers clear
as soon as a jar is worth 5% more than its price, and that a price change does not change how much fee value flows
in. Searcher behaviour on mainnet (private order flow, flash-loan unwinds) is richer than that. Revenue cannot rise
in this model, because the fees are the same either way; the gain is steadier, faster delivery. The tuning sweep
(step size, window) is in [DECISIONS.md](DECISIONS.md). Our first setting (±12.5% steps) swung between 1,364 and
15,513 UNI, so the production profile now steps by at most 5% a day.

## Security model and honest limits

**What a searcher trusts, and what it checks.** ENS says where a jar is; the chain decides whether to believe it.
Before paying, every searcher ([`agents/trust.ts`](agents/trust.ts), [`agents/runner.ts`](agents/runner.ts)):

| Risk | Defence |
|---|---|
| ENS records point to a fake jar or releaser | The jar and releaser must point to each other on-chain, and the releaser's resource token must match the record. Names themselves are only issued by `JarDirectoryRegistrar` for jars the TJAR factory deployed |
| ENS points to a malicious "guard" | The guard's bytecode hash must equal the pinned GuardedRelease v2 hash (`0xa63d3c25…53ab`, identical on Sepolia and Hedera) |
| A compromised guard drains the searcher | Approvals are **exact**: the guard may pull only this release's price, never an unlimited allowance |
| Paying for an empty, raced or re-priced jar | GuardedRelease reverts unless each asset **delivered by this release** (balance after minus balance before) meets `minOut`; TJAR's nonce rejects stale releases; every release is **simulated** first, so losers usually pay nothing |
| Someone pre-loads the guard to fake a full jar | Covered by the before/after balance check ([test](test/GuardedRelease.t.sol)) |
| Stale prices | A fresh, exact-amount Uniswap quote is taken right before firing; gas is estimated live on Sepolia |
| Runaway spending | A rolling per-hour spend cap per agent (`SPEND_CAP_PER_HOUR`), a funds check before racing, and a **shared stop switch**: setting the ENS text record `agents.paused = true` on `jarrunners.eth` halts every agent within a minute |

**Honest limits.**
- All assets are test tokens. Baskets are valued with live mainnet Uniswap quotes of the real tokens they stand for, so
  "profit" is paper profit; it does not prove that the same liquidity exists on Sepolia or Hedera.
- Searchers do not yet swap won baskets back into the resource token, so realised profit is not shown.
- Agents hold testnet private keys on an always-on server. A production deployment would use a smart account with
  on-chain spending limits, and a cold Safe as the jar owner with the shopkeeper only as `configSetter`.
- On Hedera, gas cost uses a configured value because no Uniswap route prices HBAR.

## Uniswap integration (exact code)

- **TJAR, unmodified**, deployed from the [`lib/tjar`](lib/tjar) submodule (pinned at `f7642c6`) by
  [`script/DeployDemo.s.sol`](script/DeployDemo.s.sol): FeeController, Factory, two jars and their ExchangeReleasers.
- **Releases** call the TJAR ExchangeReleaser from [`GuardedRelease.sol` line 53](src/GuardedRelease.sol#L53).
- **Repricing** calls TJAR `setConfig` from [`shopkeeper.ts` line 113](agents/shopkeeper.ts#L113).
- **Uniswap Trading API** `/quote` with the `x-agent-info` attribution header (`decision_origin: autonomous`):
  [`price.ts` lines 6–22](agents/price.ts#L6-L22).
- Uniswap's official `swap-integration` agent skill was used as the API reference ([`.claude/skills`](.claude/skills)).
- Feedback for the Uniswap team: [`FEEDBACK.md`](FEEDBACK.md).

## ENS integration (exact code)

- `jarrunners.eth` registered on Sepolia ENSv2 with its own OwnedResolver: [`scripts/ens-register.ts`](scripts/ens-register.ts).
- A UserRegistry subregistry, with `JarDirectoryRegistrar` holding `ROLE_REGISTRAR`: [`scripts/ens-jars.ts`](scripts/ens-jars.ts).
  The registrar verifies the jar against the factory ([`JarDirectoryRegistrar.sol` lines 68–80](src/JarDirectoryRegistrar.sol#L68-L80)).
- Agents discover jars from the subregistry's `LabelRegistered` events and read every fact by resolution through the
  Universal Resolver ([`agents/ens.ts` lines 62–76](agents/ens.ts#L62-L76)). No jar address is hard-coded in any agent.
- Note: the name owner (our deployer) also holds all roles on the subregistry; the "factory jars only" check applies
  to everyone who lists through the registrar.

## Live deployments

The same contract addresses on both chains (same deployer and nonces).

| | Sepolia (11155111) and Hedera testnet (296) |
|---|---|
| TJAR Factory | `0x2FEf4c64dEA95402c332c946d1EdDcdbdC414a30` |
| jar1 / releaser1 | `0x3Ac3948D0072B1155F73818705A470782A8321AC` / `0xDe853d3125436a94DCabBdD2686a6a9F9a0a945f` |
| jar2 / releaser2 | `0x9813b409359cACdaa2a8213417fDB88f509BB1a4` / `0xE9d14bac7e4f2a5010CA018576B9858Ca891CB3b` |
| GuardedRelease | `0xae5C87b271b0E8D97a9dE0dCb4bfEd2376D67678` |

ENS (Sepolia): `jarrunners.eth`, resolver `0x14192A884b5bd366d9387008bf559Ce4A2B6041a`, subregistry
`0x0cD1088674fC0Ef22fF78916d4dB23BA95083bcA`, registrar `0xdca69b46c47d1f29e748991dd868f29c5ff890c3`.

Full addresses: [`deployments/sepolia.json`](deployments/sepolia.json), [`deployments/hedera-testnet.json`](deployments/hedera-testnet.json).
All tokens are test tokens; "profit" in the logs is paper profit in test tokens, valued at live Uniswap prices.

## Run it

```bash
git clone --recurse-submodules https://github.com/krishobot/jar-runners && cd jar-runners
npm install
npm test                      # forge tests + agent tests
npm run race:local            # a local race on anvil, no keys needed
# live (needs .env with testnet keys and a Uniswap API key):
RUNNER=swift CHAIN=sepolia npm run searcher
CHAIN=hedera PROFILE=demo DRIP=1 npm run shopkeeper
```

## What's new and what's reused

- **New (written after 3 Dec 2026 17:00 UTC):** everything under `src/`, `test/`, `script/`, `scripts/`, `agents/`, `deployments/`, and the docs.
- **Reused, unmodified:** Uniswap's Token Jar contracts (`lib/tjar`, a git submodule, AGPL-3.0). They are deployed
  as-is from that submodule and never copied into this repo's sources. Our contracts talk to them only through
  interfaces written here. Test and script files that deploy TJAR are marked AGPL-3.0.
- Libraries: viem, Foundry, Uniswap's `swap-integration` skill (MIT). AI use is listed file by file in [`AI_USAGE.md`](AI_USAGE.md).

## Licence

MIT for this repo's own code (see `LICENSE`). `lib/tjar` is Uniswap's, under AGPL-3.0.
