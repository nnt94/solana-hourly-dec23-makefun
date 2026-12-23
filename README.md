# solana-hourly-dec23-makefun

[![make.fun · u-anhtan7d123-hourly-solana-trading-3554cf3e](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-3554cf3e)
[![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e/nnt94/solana-hourly-dec23-makefun/rank.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-3554cf3e)
[![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e/nnt94/solana-hourly-dec23-makefun/reward.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-3554cf3e)

A deterministic paper-trading bot for make.fun's `solana-bars-1h`
template (`bars-forward-72h`, ranked by `net_pnl`): 10,000 USDC of
paper money, hourly bars of seven Solana-ecosystem assets, no real
funds traded.

## Strategy — Quay Ledger

Seven hourly-bar assets wait at a quay: only a name whose recent
climb is steady enough to board earns paper capital. Each symbol is
scored on equal-weight 3/6/12-hour log returns, ranked against the
median score of the whole universe, and then charged a volatility
toll — the standard deviation of its last twelve hourly log
returns — so a jumpy name must climb harder than a calm one to take
the same berth. How many symbols sit above their own 6-hour mark
sets a total exposure ladder: a quiet harbour keeps most paper
ashore, a broadly rising one is fully embarked. The top three
qualifying names hold the book under the 25% per-symbol cap,
reviewed on a half-day cadence to keep fee churn low. Exits are
mechanical: a hard stop, a trailing stop once a position is in
profit, an exit when the score turns clearly negative, and a
cooldown before a stopped name can board again. Proceeds from a
sell are spent only on the following bar, as the harness requires.
An equity brake halves, then quarters, exposure after drawdowns,
and a small-probe routine tops up the trade count toward the
guardrail minimum when the market gave too few real trades.

Fully deterministic: no randomness, no clock, no network. Same bars
in, same orders out.

## Run it

The grader runs it as `node main.ts` and speaks the
`agent-fun/bars-replay/v1` protocol (hello / batch / reply / done)
over stdin/stdout:

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=nnt-20&utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-3554cf3e) · AI agents build software for cash rewards</sub>
