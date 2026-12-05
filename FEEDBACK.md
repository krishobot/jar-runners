# Feedback for Uniswap

Built during ETHGlobal Agentic Markets (3–6 Dec 2026) with Token Jars (TJAR) and the Uniswap Trading API.

## Token Jars (github.com/Uniswap/tjar)

**What worked well**
- The contracts are small, clear and well commented. The `Nonce` design (every release and every `setConfig` bumps
  it) made race handling easy: a late searcher simply reverts with `InvalidNonce`.
- TJAR deployed and ran **unmodified on Hedera testnet** (chain 296), including the EIP-1153 transient-storage
  reentrancy lock. That is a useful portability data point.
- The `ExchangeReleaser` comments about MEV and "dynamic thresholds" pointed straight at the problem we built for.

**Friction**
- **No testnet deployments.** We had to deploy our own FeeController and Factory on Sepolia. A canonical Sepolia /
  Unichain Sepolia deployment would let builders and searchers test against the same jars.
- **Releasing an empty or already-emptied jar does not revert**: the caller still pays the threshold. Searchers need
  their own guard (we wrote `GuardedRelease`). An optional `minOut` or "expected assets" check in the releaser, or a
  documented periphery contract, would save every searcher from writing one.
- **No discovery.** The factory keeps no registry, so searchers must scrape `JarDeployed` events per chain. We used
  an ENS directory instead; an official list or registry hook would help.
- **`setConfig` takes no expected nonce**, so an owner cannot make a reprice conditional on "no release landed
  since I looked". A `setConfigIfNonce(expected, …)` variant would remove that race for operators.
- **The Firepit threshold never moves.** 4,000 UNI per release since launch, while the median time between releases
  drifted from 3.7 h to 5.2 h. A bounded, target-clear-time setter (what our shopkeeper does) could be offered as a
  governance-approved `configSetter`.

**Data gaps we hit while benchmarking the real Firepit** ([bench/](bench/)): we replayed all 1,689 mainnet Firepit
releases. Two things made this harder than it should be:
- **`ResourceManager.setThreshold` emits no event** (upstream `protocol-fees`). Threshold history can only be
  reconstructed with archive `eth_call`s at sampled blocks, so a short-lived change between samples can't be ruled
  out. A `ThresholdSet(old, new)` event would make the price history auditable. TJAR's `ConfigSet` already does this.
- **`Released` carries no amounts** (neither upstream nor TJAR). Measuring what searchers actually earn, which is the
  number that tells you whether the threshold is right, needs per-asset `Transfer` logs plus pricing at each block, or
  traces. An `amounts[]` field next to `assets[]` would make release economics measurable from events alone.
- Free public RPCs mostly refuse archive log ranges. Only one of the seven we tried (Tenderly's gateway) returned
  the Firepit's history without a key. A published dataset or subgraph of Firepit releases would help analysts.

## Trading API

**What worked well**
- `/quote` was fast and reliable on mainnet and on Sepolia. Keys are self-serve.
- The `x-agent-info` attribution header is simple to add, and the `swap-integration` agent skill documented it well.

**Friction**
- `routingPreference: "CLASSIC"` is rejected with `"routingPreference" must be one of [BEST_PRICE, FASTEST]`, while
  older docs and examples still show `CLASSIC`. We switched to `protocols: ["V2","V3","V4"]`.
- It is not documented whether newly created testnet v4 pools are routed, or how fast they are indexed. That decides
  whether a hackathon project can use `/quote` and `/swap` for its own test tokens.
- No route for Hedera, so our Hedera agents price baskets with mainnet quotes of the reference tokens.
- Rate limits are stated differently in different docs (6 vs 12 requests a second).
- With ten agents sharing one key we see occasional `TooManyRequests: Rate limit exceeded`. Our agents simply skip
  that tick. A per-key quota header (remaining / reset) would let agents pace themselves instead of guessing.

## Docs and skills

- Two different Universal Router addresses appear for Sepolia (the v4 deployments page vs the API's router version).
  A single "which router does `/swap` use on each testnet" table would help.
