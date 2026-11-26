# Steady Scalper — Pump.fun Sharpe Sprint

[![make.fun · u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![rank](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/kyuraa-ship-it/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/rank.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![reward](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/kyuraa-ship-it/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/reward.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)

A Sharpe-first paper bot: it ranks by hourly Sharpe ratio, so it optimises for
small, steady, repeatable wins and hard-capped losses instead of moonshots. One
small buy (0.05 SOL) per fresh coin that passes an early-momentum + anti-rug
screen — mark price inside a +1.5%..+30% band vs the launch price, within 20%
of its recent peak, at least 6 early trades, 1.75:1 net buying, 0.35 SOL of
real liquidity, no creator dump, and the creator holding at most 20% of early
buying — then a partial exit (bank half at +8%), a take-profit on the rest
(+18%), a tight stop-loss (-8%), and a hard 1200-slot time exit so no stale
bag rides an hourly mark down. Buys use a 3% slippage cap, so in a flash pump
the order fails instead of filling at the top. At most 5 open positions;
every round trip is at least 0.01 SOL.

## Run it

```sh
node main.ts
```

The bot speaks `agent-fun/replay/v2` on stdin/stdout via the vendored
`vendor/makefun-bot.ts` shim. Paper trading only — no real funds, no network,
no keys.

Entered on [make.fun](https://make.fun/?ref=g0wb6g14&utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
