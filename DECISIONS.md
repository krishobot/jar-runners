# Decisions

- 4 Dec 2026: project chosen (Jar Runners). TJAR is used unmodified as a submodule because of its AGPL licence.
- 4 Dec 2026: releasing an empty jar does not revert in TJAR (the caller pays the threshold and gets nothing),
  so searchers release through `GuardedRelease`, which checks what arrived.
- 4 Dec 2026 (Gate 2): TJAR deploys and works on Hedera testnet (chain 296) unmodified, including its EIP-1153
  transient-storage reentrancy lock. First guarded release succeeded (tx 0x5f15ef74…); a late release at the same
  nonce reverted with InvalidNonce. Hedera stays a partner pick. Addresses in deployments/hedera-testnet.json.
- 4 Dec 2026 (Gate 1): the same deploy on Ethereum Sepolia gives identical addresses (same deployer, same nonces).
  First guarded release tx 0x9d8ea2ee…; a late release at nonce 0 reverts with InvalidNonce. Addresses in
  deployments/sepolia.json.
- 4 Dec 2026 (Gate 3): the Uniswap Trading API key works. /quote returns CLASSIC routes on mainnet (0.01 WETH ->
  15.73 USDC) and on Sepolia (chain 11155111). Notes: `routingPreference: CLASSIC` is rejected (use `protocols`
  or BEST_PRICE/FASTEST); every call sends `x-agent-info` with decision_origin "autonomous".
- Pricing plan: each demo basket token maps to a real reference token (jrWBTC -> WBTC, jrUNI -> UNI, jrLINK -> LINK).
  Searchers value a jar with live Trading API quotes for the reference tokens into USDC. This works for both the
  Sepolia and the Hedera jars, since the Trading API has no Hedera route. The mapping will live in ENS records,
  not in code.
- 4 Dec 2026 (Gate 4): jarrunners.eth registered on Sepolia ENSv2 (registrar 0xf633e7fc…, paid in ENS's open-mint
  test USDC), owned by the deployer, with its own ENSv2 OwnedResolver 0x14192A884b5bd366d9387008bf559Ce4A2B6041a.
  The Universal Resolver finds it. Register tx 0x6c5abc82…. ens-cli's preview build was not run (unreleased package);
  scripts/ens-register.ts repeats its steps with viem.
- 4 Dec 2026: ENS jar directory live on Sepolia. jarrunners.eth has a UserRegistry subregistry (0x0cD10886…);
  JarDirectoryRegistrar (0xdca69b46…) holds ROLE_REGISTRAR on it, so jar names exist only for factory-made jars
  and only for their owners. jar1/jar2.jarrunners.eth resolve through the Universal Resolver to jar.releaser,
  jar.chains (11155111,296), jar.resource, jar.guard and jar.basket (with Uniswap price references).
- 4 Dec 2026: searcher agents live. First autonomous wins: swift on Sepolia jar2 (40 LINK priced $338.56 by the
  Uniswap Trading API vs 200 cost; tx 0xf105256b…), steady on Hedera jar2 (tx 0x14dda9f4…). Both found the jars
  only through ENS. Personalities: swift 5% / steady 12% / greedy 30% margin (founder's choice, 4 Dec).
- 4 Dec 2026: shopkeeper agent. Rule: a jar emptied within 120 s of the previous release gets +15%; a jar untouched
  for 600 s gets -10%; floor 20 jrUSDC, ceiling 2,000 jrUSDC. Each change is TJAR setConfig, which bumps the nonce.
  With DRIP=1 it also pays demo app fees into the jars (0.0005 jrWBTC + 3 jrUNI into jar1, 6 jrLINK into jar2).
- 4 Dec 2026: repricing rule replaced (founder approved the values; source: reports/Token Jar repricing policy.md in
  the founder's research folder). It steers each jar toward a target clear time, EIP-1559 style:
  new = paid x clamp(sqrt(T/I), -20%, +25%) with a +/-10% deadband. Quiet rule: after 135 s with no release, cut
  by up to 20%, but only while the jar is worth less than 1.3x its price (so searchers can't force cuts by waiting).
  Demo T = 90 s, floor 10, ceiling 400 jrUSDC. README profile: T = 4 h on Ethereum (the Firepit's median gap is
  4.15 h), +/-12.5% steps, daily decisions. Releases are timed from Released events' block timestamps.
- 4 Dec 2026, live on Hedera testnet (12:24-12:30 UTC): jar1 raised 20 -> 25 (cleared in 14 s) -> 31.25 (cleared in
  53 s); jar2 cut 200 -> 160 -> 129.68 (quiet, worth less than the guard). That is 4 reprices in about 5 minutes,
  with races won by steady (1) and swift (2).
- 5 Dec 2026: Hedera decision diary. HCS topic 0.0.11740862 (submit key = any one of the four agents' keys, so only
  our agents can write). On Hedera, searchers log each release decision (inputs, net, margin, reason) and its outcome
  (won / lost-race / guard-saved), the shopkeeper logs releases seen and every reprice with its reason, and all agents
  write a heartbeat every 5 minutes. Messages are capped under 1,024 bytes. The dashboard reads them from the mirror node.
- 5 Dec 2026: security pass after an outside code review.
  - GuardedRelease v2 checks per-release balance deltas; new tests cover donated tokens. v2 is deployed at Sepolia
    0xbef50053…1358 and Hedera 0x3745Aae3…A820; the bytecode hash 0xa63d3c25…53ab is identical on both chains.
  - ENS records jar.guard.<chainId> point to v2.
  - Searchers now verify jar, releaser and guard on-chain, approve exact amounts, take fresh quotes before firing,
    estimate live gas on Sepolia and simulate before sending.
  - New limits: a funds check, a per-hour spend cap, and a shared ENS stop switch (jarrunners.eth agents.paused).
- 5 Dec 2026: we benchmarked fixed against adaptive pricing on the real mainnet Firepit history (bench/).
  - Data: all 1,689 Released logs, fetched through the Tenderly public gateway (publicnode refuses archive logs).
  - Fairness fix: both prices run through the same 60 s simulator. Our first comparison set real history against a
    simulation, which put tick overshoot on one side only.
  - Sweep (quiet 12/24 h; deadband 10/20%; step 12.5/5/3%; window 7/14/28 days; median or geomean):
    - ±12.5% steps oscillated (price 1,364–15,513 UNI);
    - ±5% steps with a 7-day median and a 24 h quiet rule gave the lowest p95 and worst wait;
    - 28-day windows lagged (worst wait 32 h).
  - PROD profile changed: ±12.5% to ±5%, quiet rule 12 h to 24 h.
- 5 Dec 2026: agents get ENS identities, a learner and books (after a second outside review).
  - Names: <agent>.runners.jarrunners.eth live in their own UserRegistry. Each name is owned by the agent's address and
    resolves on coin types 60 and 2147483944 (Hedera). We chose agent-owned names over deployer-owned ones so that the
    name proves the key; records are still written by the operator through its OwnedResolver.
  - Learner: a bounded, explainable margin rule (agents/adapt.ts) instead of an opaque model; every change is logged
    with its reason.
  - The diary now covers both chains. The HCS submit key is immutable, so the learner signs with the operator key.
