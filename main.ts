// BTC Ledger bot: slow-momentum trend following on ETH / SOL / RAY quoted in BTC.
//
// Idea, in one paragraph: the 15-minute candles are too noisy and the 0.3% fee
// per fill too large for candle-by-candle momentum (the kit's baseline momentum
// bot makes 440 fills and pays ~23% of its capital in fees). This bot trades
// rarely and only on a slow, 8-hour trend: it buys an asset when its close is
// more than 1% above its close 32 steps ago, sizes each entry at 33% of total
// holdings (so three entries can be ~fully invested), and sells the whole
// position when that 8-hour return falls below -0.5%. A small eligibility
// probe guarantees at least one filled trade even in a window where the trend
// signal never fires (a flat/down market). Every sizing decision uses the
// bot's own exact integer simulation of its balance and positions, mirroring
// the replay rules (fills at the next candle's open, 0.3% fee), so it never
// asks for more BTC than it holds and never sells a position it does not have.
//
// Protocol (agent-fun/btc-ledger/v1): one JSON candle line in per asset per
// 15-minute step (ETH, SOL, RAY), one JSON decision line out per line in.
// Prices are decimal integer strings in pBTC per whole unit. Decisions:
// {"action":"hold"} | {"action":"buy","pct":N} | {"action":"sell","pct":N},
// N a whole number 20..100. Anything else counts as a hold. No greeting, no
// balance, no closing message: read lines until stdin ends, then exit.
// Deterministic: no randomness, no clock, no network, no environment reads.
// Pure integer ledger (BigInt) for all money; floating point is used only to
// compare log-returns against the fixed thresholds, which cannot change a
// decision between two runs of the same engine.
//
// Fills (per the rules, mirrored here): an order decided on a line fills at
// the open of the same asset's next candle, 15 minutes later. A buy spends
// floor(E * pct / 100) pBTC where E is total holdings (BTC balance plus
// positions at latest closes); the quantity bought is
// floor(floor(spend * 9970 / 10000) * 10^12 / open). A sell of pct sells
// floor(E * pct / 100) worth at the latest close, capped at the whole
// position; proceeds are floor(value * 9970 / 10000) at the next open. An
// order decided on the last step, or whose asset has no candle at the next
// step, never fills. The mirror below tracks exactly this, with one deliberate
// conservatism: a buy's spend is reserved in the mirror the moment the buy is
// decided (the replay only deducts it at the fill), so the mirror's BTC never
// exceeds the replay's and the bot can never over-commit across assets in one
// step. A rejected fill refunds its reservation.

const STEP_MS = 15 * 60_000;
const PBTC_PER_BTC = 1_000_000_000_000n;
const QTY_PER_UNIT = 1_000_000_000_000n;
const START_PBTC = PBTC_PER_BTC;

// --- Strategy parameters (chosen by grid search on the practice window,
// with robustness checks on the window's halves, a trend-mirrored
// downtrend window, and a shuffled-returns window; see STRATEGY.md). ---
const LOOKBACK = 32; // steps of 15 min = 8 hours
const ENTER = 0.01; // buy when log(close / close 32 steps ago) > +1%
const EXIT = -0.005; // sell everything when that return falls below -0.5%
const BUY_PCT = 33; // % of total holdings per entry
const PROBE_STEP = 180; // step from which the eligibility probe may fire
const PROBE_PCT = 20; // % of total holdings for the probe trade
const HOLD = '{"action":"hold"}\n';

const fee = (x: bigint): bigint => (x * 9970n) / 10000n;
const valueOf = (qty: bigint, price: bigint): bigint => (qty * price) / QTY_PER_UNIT;

interface PendingOrder {
  side: 'buy' | 'sell';
  amount: bigint; // buy: pBTC spend (already reserved); sell: quantity in 10^-12 units
  t: number; // t of the line the order was decided on
}

interface AssetState {
  closes: bigint[]; // closes seen, oldest first
  qty: bigint; // simulated position, 10^-12 units
  pending: PendingOrder | null;
}

const assets = new Map<string, AssetState>();
let btc = START_PBTC; // mirror BTC: spends reserved at decision, proceeds at fill
let latest = new Map<string, bigint>();
let filledTrades = 0;
let probeDone = false;
let lastT: number | null = null;
let step = -1; // index of the step currently being answered

function stateOf(asset: string): AssetState {
  let s = assets.get(asset);
  if (s === undefined) {
    s = { closes: [], qty: 0n, pending: null };
    assets.set(asset, s);
  }
  return s;
}

/** Total holdings E: mirror BTC plus every position at its latest close. */
function equity(): bigint {
  let e = btc;
  for (const [a, s] of assets) {
    if (s.qty > 0n) e += valueOf(s.qty, latest.get(a)!);
  }
  return e;
}

/** Log-return of `asset` over `n` steps, from its closes so far (null: too few). */
function logReturn(asset: string, n: number): number | null {
  const h = stateOf(asset).closes;
  if (h.length < n + 1) return null;
  const now = h[h.length - 1]!;
  const then = h[h.length - 1 - n]!;
  return Math.log(Number(now) / Number(then));
}

/** Apply the pending fill of one asset when its next candle arrives. */
function applyFill(s: AssetState, open: bigint, t: number): void {
  const p = s.pending;
  s.pending = null;
  if (p === null) return;
  if (t !== p.t + STEP_MS) {
    // No candle at the next step: the order was rejected; refund a buy's reservation.
    if (p.side === 'buy') btc += p.amount;
    return;
  }
  if (p.side === 'buy') {
    const q = (fee(p.amount) * QTY_PER_UNIT) / open;
    if (q === 0n) {
      btc += p.amount; // zero-qty fill: rejected, refund the reservation
      return;
    }
    s.qty += q; // spend was already reserved at decision time
    filledTrades += 1;
  } else {
    btc += fee(valueOf(p.amount, open));
    s.qty -= p.amount;
    filledTrades += 1;
  }
}

/** Decide a buy of `pct` percent of total holdings, if the mirror can afford it. */
function tryBuy(s: AssetState, t: number, pct: number): string {
  const spend = (equity() * BigInt(pct)) / 100n;
  if (spend > btc) return HOLD; // mirror BTC is conservative: the replay can afford it too
  btc -= spend; // reserve the spend now; the fill only adds the quantity
  s.pending = { side: 'buy', amount: spend, t };
  return `{"action":"buy","pct":${pct}}\n`;
}

/** The decision for one candle line. */
function decide(line: string): string {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  if (lastT === null || (t as number) !== lastT) {
    step += 1;
    lastT = t as number;
  }
  const o = BigInt(open);
  const k = BigInt(close);
  const s = stateOf(asset);
  applyFill(s, o, t as number);
  latest.set(asset, k);
  s.closes.push(k);

  const r = logReturn(asset, LOOKBACK);
  if (r === null) return HOLD;

  if (s.qty > 0n) {
    // Holding: exit the whole position once the 8-hour trend has turned.
    if (r < EXIT) {
      s.pending = { side: 'sell', amount: s.qty, t: t as number };
      return '{"action":"sell","pct":100}\n';
    }
    return HOLD;
  }

  // Not holding: eligibility probe — if no trade has filled by step 180,
  // buy 20% of the strongest asset (largest 8-hour return) once, so the
  // entry still clears the "at least one filled trade" bar in a window
  // where the trend signal never fires. In a trending window this never
  // triggers: the signal entries fill long before step 180.
  if (!probeDone && filledTrades === 0 && step >= PROBE_STEP) {
    let best: string | null = null;
    let bestR = -Infinity;
    for (const a of assets.keys()) {
      const ra = logReturn(a, LOOKBACK);
      if (ra !== null && ra > bestR) {
        bestR = ra;
        best = a;
      }
    }
    // Only the best asset's own line places the probe order.
    if (best !== null && best === asset) {
      probeDone = true;
      return tryBuy(s, t as number, PROBE_PCT);
    }
    return HOLD;
  }

  // Normal entry: 8-hour momentum above the threshold.
  if (r > ENTER) return tryBuy(s, t as number, BUY_PCT);
  return HOLD;
}

/** Every stdin line, split on "\n" alone; each answered before the next. */
async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  if (!process.stdout.write(decide(line))) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
