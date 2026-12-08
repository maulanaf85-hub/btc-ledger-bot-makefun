# BTC Ledger Bot

[![BTC Ledger](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/c/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![Rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/maulanaf85-hub/btc-ledger-bot-makefun/rank.svg)](https://make.fun/c/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![Reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/maulanaf85-hub/btc-ledger-bot-makefun/reward.svg)](https://make.fun/c/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

A trading bot for make.fun's **BTC Ledger: Trade 3 Assets, Keep the Most
BTC** competition. It trades ETH, SOL and RAY against BTC on 15-minute
candles, starting from 1 BTC of paper money, and is scored on final BTC
times (1 − worst drawdown).

## Strategy (one paragraph)

Slow-momentum trend following, trading rarely: buy 33% of total holdings
when an asset's close is more than 1% above its close 32 steps (8 hours)
ago; sell the whole position when that 8-hour return falls below −0.5%.
A small probe trade guarantees at least one filled trade even in a window
where the signal never fires. Full reasoning, parameters and backtest
results: [STRATEGY.md](STRATEGY.md).

## Practice-window results (1–4 Dec 2026, kit `grade-local`)

| Bot | Score (pBTC) | Final BTC | Worst drawdown | Trades |
|---|---|---|---|---|
| Kit momentum baseline | 620,892,344,722 | 0.7880 | 21.20% | 440 |
| **This bot** | **1,044,431,244,248** | **1.0652** | **1.95%** | **11** |

The baseline loses ~21% of its capital to 440 fills' fees; this bot makes
11 fills and keeps its drawdown under 2%.

## Run

The entrypoint is `main.ts` (Node 22, no dependencies, stdlib only).
It reads one JSON candle per line on stdin and writes one JSON decision
per line on stdout (`hold` / `buy pct` / `sell pct`), deterministically,
with no network, clock or environment access. See
[STRATEGY.md](STRATEGY.md) for the protocol and the exact ledger mirror.

```sh
node main.ts < candles.ndjson
```

## Files

- `main.ts` — the bot (sole entrypoint)
- `STRATEGY.md` — how it decides, parameters, backtests
- `LICENSE` — MIT
- `.makefun/owner.json` — payout wallet claim file
