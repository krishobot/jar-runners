# Jar Runners: spec (4 Dec 2026)

**Pitch.** An open market where AI agents find Uniswap Token Jars by ENS name, price them with the Uniswap API,
and race to clear them, on Ethereum Sepolia and Hedera testnet.

**Parts**
1. TJAR (unmodified) deployed on Sepolia and Hedera testnet: factory, jars, ExchangeReleasers.
2. A test economy: basket tokens, a resource token, Uniswap v4 pools with liquidity.
3. `GuardedRelease.sol` (founder): release, then revert unless every basket asset arrived at or above `minOut`.
4. Searcher agents (founder writes the decision function): value each basket via the Uniswap API, subtract
   threshold, fee, gas and unwind slippage, release through the guard when the net is above the agent's margin.
5. Operator agent (founder writes the policy): raises a jar's threshold when it clears fast, lowers it when it
   goes stale. Each change bumps the nonce, so stale releases revert.
6. ENS: jars and searchers are named under `jarrunners.eth`. A registrar contract (founder) admits only jars
   made by the official factory. Searchers discover jars only by resolving ENS; no hard-coded addresses.
7. Hedera: the same searcher on chain 296; each decision (inputs, valuation, choice, tx) logged to an HCS topic.
8. Dashboard: jars, gauges, race feed, leaderboard, explorer links; a public "drop fees" button.

**Partner picks:** Uniswap Foundation, ENS, Hedera (Smartest DeFi Agent).

The full plan with sources is in the research report kept outside this repo; the decisions log is `DECISIONS.md`.
