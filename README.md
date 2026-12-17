# Free Solana Hourly Bars Sprint — entry

[![make.fun · u-tidy-panda-57-1115-free-solana-e325f39e](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e)
[![rank](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e/acakacak099-creator/solana-hourly-20261217-repo/rank.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e)
[![reward](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e/acakacak099-creator/solana-hourly-20261217-repo/reward.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e)

Hourly Solana OHLCV bot for the make.fun bars-replay harness (`main.ts`,
vendored SDK in `vendor/makefun-bars.ts`).

Strategy, two sleeves:

- **Dip sleeve** — buy a symbol up to 25% of equity after a >3.5% fall over
  6 hourly bars; exit when the 6-bar return recovers above +1%, after 60
  bars, or on a −9% stop.
- **Trend sleeve** — every 6 bars, hold at 18% any symbol up >2.5% over 18
  bars and closing above its 18-bar mean, so a rallying final window is not
  missed while sitting in cash.

Orders fire only outside a 2%-of-equity rebalance band, total exposure is
capped at 95%, and the bot is a pure function of the bars it has seen
(deterministic across both grading runs). On the dev window it graded
+245 USDC net PnL with 3.7% max drawdown, ahead of buy-and-hold.
