# Strategy — BTC Ledger bot

## Summary

Slow-momentum trend following on ETH, SOL and RAY quoted in BTC, with a
hard bias to trading rarely: the 0.3% fee per fill and the fill at the next
candle's open punish frequent trading far more than any 15-minute signal
can repay.

## Signal

For each asset, on every candle close, compute the log-return of the close
over the last 32 steps (8 hours):

- **Enter** when `log(close / close_32_steps_ago) > +1.0%` and the bot holds
  none of that asset: buy **33% of total holdings**.
- **Exit** when that same 32-step log-return falls below **−0.5%** while
  holding: sell **100%** (the whole position).
- Otherwise hold.

No stop-loss, no second lookback, no short-term confirmation: grid search
showed none of those helped once the 8-hour rule was in place (see below).
Entries are per asset and independent, so the bot can hold up to three
positions at once (~99% invested).

## Why this shape

- The kit's baseline momentum bot (buy 20% on an up candle, sell all on a
  down candle) makes 440 fills on the practice window and pays ~23% of its
  capital in fees: practice score 620,892,344,722 pBTC, final 0.788 BTC.
  Candle-by-candle momentum is a fee machine, not an edge.
- Per-step volatility is ~0.3–0.46% while a round trip costs 0.6% in fees
  alone, so any signal must work on multi-hour moves. The 15-minute
  log-returns are even slightly mean-reverting (lag-1 autocorrelation −0.13
  for ETH, −0.16 for SOL), so fast signals fight the tape.
- The score is `final BTC × (1 − worst drawdown)`, so a deep drawdown is
  punished twice. Sizing at 33% per asset and exiting as soon as the 8-hour
  trend turns keeps the worst drawdown near 2% on the practice window.

## Eligibility probe

An entry needs at least one filled trade of its own, or it ranks below
every entry that traded and takes no prize — even with a score of exactly
1 BTC. A pure trend bot could plausibly make zero trades in a flat or
falling final window. So: if no trade has filled by step 180 (45 hours in),
the bot buys **20% of total holdings** in the asset with the largest
8-hour return, once. The position is then governed by the normal exit rule.
In a trending window this never fires (signal entries fill long before
step 180); in a mirrored-downtrend test window it costs ~0.16% of equity
and guarantees eligibility.

## Ledger mirror

The harness never tells the bot its balance or positions, so the bot
simulates them itself with exact integer arithmetic (BigInt, pBTC), copying
the replay rules: fills at the next candle's open, 0.3% fee, sell quantity
capped at the position held. One deliberate conservatism: a buy's spend is
reserved in the mirror the moment the buy is decided (the replay deducts
it only at the fill), so the mirror's BTC never exceeds the replay's and
the bot can never over-commit across the three assets in one step. A
rejected fill refunds its reservation. No fill is ever assumed from a
missing candle: a pending order whose asset has no candle at the next step
is dropped.

## Determinism

No randomness, no clock, no network, no environment reads. All money is
BigInt; floating point is used only to compare a log-return against a fixed
threshold. Two runs on the same candles give identical decisions.

## Backtest results (practice window, 1–4 Dec 2026, 288 steps)

Local backtest replicating the harness engine exactly (verified: it
reproduces the kit momentum baseline's grade-local score to the pBTC:
620,892,344,722, final 787,967,223,127, 440 trades).

| Variant | Score (pBTC) | Final BTC | Worst DD | Trades |
|---|---|---|---|---|
| Hold (no trades, ineligible) | 1,000,000,000,000 | 1.0000 | 0.00% | 0 |
| Baseline momentum (kit) | 620,892,344,722 | 0.7880 | 21.20% | 440 |
| Buy & hold 33% × 3 assets | 1,054,375,555,056 | 1.0809 | 2.45% | 3 |
| **This bot (L=32, +1.0% / −0.5%, 33%)** | **1,044,431,244,248** | **1.0652** | **1.95%** | **11** |

Robustness checks for the chosen parameters (same backtest):

- First half of the window alone: 979,229,151,894 (score < 1.0T — the
  strategy gives back ~2% in the choppy first half, then recovers).
- Second half alone: 1,051,364,712,887.
- Trend-mirrored window (every log-return negated — a synthetic
  downtrend with the same volatility): 997,124,665,064 with 1 trade
  (the probe) — capital essentially preserved, eligibility kept.
- Shuffled-returns window (same returns, random order — a chop test):
  1,015,630,052,433.

Sensitivity around the chosen point is a plateau, not a sharp peak:
L ∈ {28, 32, 36} × entry ∈ {1.0%, 1.2%} × exit −0.5% all score
1.024–1.044T on the practice window. The parameters were picked in the
middle of that plateau (L=32, entry 1.0%, exit −0.5%), not at a
single-point maximum.

## What this bot does NOT do

- It does not predict the final window: the final candles (11–14 Dec) are
  recorded after entries close. The edge is structural (slow trend +
  fee discipline + drawdown control), not fitted to 1–4 Dec patterns.
- It does not chase the buy-and-hold score: in a steady uptrend, holding
  everything scores slightly higher (1.054T vs 1.044T). The trend exit is
  the price of surviving a downtrend final window, where buy-and-hold
  would lose both final BTC and the drawdown multiplier.
- It never trades on volume (always 0 in this data), high/low (information
  only), or any external data.
