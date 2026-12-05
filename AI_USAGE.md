# AI usage

This project uses AI coding assistants (Claude Code) under the founder's direction. Per ETHGlobal's rules, each file
is listed below as founder-written, AI-assisted or AI-generated, and the spec and planning files are committed.

| File | Status |
|---|---|
| `src/GuardedRelease.sol` | AI-generated, reviewed by the founder |
| `src/IJarReleaser.sol` | AI-generated |
| `src/JarDirectoryRegistrar.sol`, `test/JarDirectoryRegistrar.t.sol` | AI-generated, reviewed by the founder |
| `test/GuardedRelease.t.sol` | AI-assisted (spec agreed with the founder) |
| `README.md`, `SPEC.md`, `foundry.toml` | AI-assisted |

Updated as the build goes on.

## Tools and skills

- Claude Code, directed by the founder, for planning, code and docs.
- Uniswap's official `swap-integration` agent skill (MIT, github.com/Uniswap/uniswap-ai), installed with
  `npx skills add uniswap/uniswap-ai --skill swap-integration`, kept in `.claude/skills/` and pinned in
  `skills-lock.json`. Used as the reference for Trading API calls.

| File | Status |
|---|---|
| `script/DeployDemo.s.sol`, `scripts/local-race.sh` | AI-generated, run and checked by the founder |
| `agents/decide.ts`, `agents/decide.test.ts` | AI-generated; strategy values chosen by the founder |
| `deployments/*.json`, `DECISIONS.md` | AI-assisted |
| `agents/ens.ts`, `agents/price.ts`, `agents/runner.ts`, `agents/ens.test.ts` | AI-generated, run and checked by the founder |
| `agents/reprice.ts`, `agents/reprice.test.ts`, `agents/shopkeeper.ts` | AI-generated; pricing policy values chosen by the founder |
| `agents/reprice.ts` (target clear-time rule), `agents/shopkeeper.ts` (event-driven) | AI-generated from founder-approved research and values |
| `scripts/ens-register.ts`, `scripts/ens-jars.ts` | AI-generated (steps follow ENS's ens-cli), run by the founder's session |
| `package.json`, `package-lock.json`, `foundry.toml`, `.gitignore` | AI-assisted |

## Planning artifacts

The research and planning behind this project (idea selection, prize analysis, repricing policy) were produced with
Claude Code research agents during the event. Their conclusions are summarised in `SPEC.md` and `DECISIONS.md`.
| `agents/hcs.ts`, `agents/hcs.test.ts`, `scripts/hcs-topic.ts`, diary wiring in `runner.ts`/`shopkeeper.ts`, dashboard diary panel | AI-generated, run and checked by the founder |
| `agents/trust.ts`, `agents/trust.test.ts`, `scripts/ens-guards.ts`, GuardedRelease v2 delta check | AI-generated after an outside code review; reviewed by the founder |
| `bench/` (Firepit fetch + replay), dashboard benchmark panel | AI-generated; numbers reproduced by `node bench/replay.ts` |
| `agents/adapt.ts`, `agents/identity.ts`, `agents/ledger.ts` (+ tests), `scripts/ens-agents.ts`, dashboard books panel | AI-generated after a second outside review; behaviour checked live on Sepolia and Hedera |
