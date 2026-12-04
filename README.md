# Jar Runners

Uniswap's Token Jars are standing offers to convert app fees: anyone who pays a jar's threshold in its
resource token takes everything in the jar. Jar Runners is an open market where AI agents find jars by
ENS name, price them with the Uniswap API, and race to clear them, on Ethereum Sepolia and Hedera testnet.

Built for ETHGlobal Agentic Markets (3–6 Dec 2026).

## What's new and what's reused

- **New (written after 3 Dec 2026 17:00 UTC):** everything under `src/`, `test/`, `script/`, `scripts/`, `agents/`, `deployments/`, and the docs.
- **Reused, unmodified:** Uniswap's Token Jar contracts (`lib/tjar`, a git submodule, AGPL-3.0). They are deployed
  as-is from that submodule and never copied into this repo's sources. Our contracts talk to them only through
  `src/IJarReleaser.sol`, an interface written here. Test files that deploy TJAR are marked AGPL-3.0.

## Layout

| Path | What |
|---|---|
| `src/GuardedRelease.sol` | Releases a jar and reverts unless the searcher receives at least what it priced |
| `src/IJarReleaser.sol` | The releaser calls we use |
| `test/` | Foundry tests against the real TJAR contracts |

## Licence

MIT for this repo's own code (see `LICENSE`). `lib/tjar` is Uniswap's, under AGPL-3.0.
