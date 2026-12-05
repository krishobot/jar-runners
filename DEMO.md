# Demo script (about 3 minutes)

Recorded by the founder, in his own voice. Everything shown is live. Open these before recording:

1. Dashboard: https://krishobot.github.io/jar-runners/
2. A terminal in the repo, with `.env` present (never show it on screen).
3. A second terminal tailing one agent: `ssh station-oracle 'tail -f ~/jar-runners/logs/learner-sepolia.log'`
   (or any agent: `swift-hedera`, `shop-sepolia`, …).
4. HashScan topic: https://hashscan.io/testnet/topic/0.0.11740862

Use a fresh label each time you record (`jar4`, `jar5`, …). `jar3` was the dry run.

## 1. The problem (0:00–0:30), dashboard top

> "Uniswap's fee switch collects protocol fees into a Token Jar. Anyone can buy everything in the jar for a fixed
> price, 4,000 UNI on mainnet, and that price has never changed. If the price is too high, fees sit idle for a day.
> If it's too low, searchers take the difference. Jar Runners is an autonomous revenue manager for that jar: agents
> that price it, race for it, and reprice it, on Sepolia and Hedera."

## 2. Proof on real data (0:30–1:00), benchmark panel

> "We replayed all 1,689 real releases of Uniswap's mainnet jar. On the same fee flow, our repricing rule cuts the
> worst wait from 26 hours to 19 and leaves 16 % less value sitting idle, for half a percent of revenue. It's a
> simulation on real data, and the assumptions are in the README."

## 3. Agents with identities (1:00–1:30), books panel and ENS directory

> "Every agent has its own ENS name, owned by its own key and payable on Ethereum and Hedera. Each one checks its own
> name when it starts. Four searchers with different margins, one of them a learner that tunes its own margin, plus a
> shopkeeper. These are their books: wins, spend, basket value and gas, published to Hedera every five minutes."

Point at `learner`: its current margin, and an `adapt` row in the diary with its reason.

## 4. Live: a new jar appears (1:30–2:30), terminal

```bash
node --env-file=.env scripts/demo-new-jar.ts jar4
```

> "I'm deploying a brand-new jar through Uniswap's own factory, on both chains, and listing it in ENS. Our registrar
> contract checks on chain that the factory really made it before it issues the name."

When it prints the last line, switch to the agent log terminal:

> "No agent knows this jar exists. They only read ENS... and there it is: `discovered jar4`. Each one checks the jar
> and the guard contract on chain, gets a fresh Uniswap quote, simulates, and races."

Wait for `won` / `lost-race` in the log, then refresh the dashboard: jar4's card and the race feed.

## 5. Safety and audit (2:30–3:00), diary panel and HashScan

> "Every decision on both chains goes to a Hedera Consensus Service topic: what the agent saw, what it decided and
> why. Approvals are exact, every release is simulated first, the guard contract refunds a losing searcher, and one
> ENS record, `agents.paused`, stops every agent at once. Jar Runners: Uniswap Token Jars, priced and cleared by
> agents you can verify."

## If something goes wrong on camera

- An agent shows `error: Uniswap quote failed … Rate limit`: it skips that tick and retries in 10 s. Keep talking.
- Nobody races the new jar on one chain within 60 s: the jar may not yet be worth its price on that chain's quote.
  Show the other chain.
- Stop switch, if ever needed: set the text record `agents.paused` = `true` on `jarrunners.eth`
  (any ENS manager, or ask Claude); every agent stops within a minute.
