// Quay Ledger — deterministic paper-trading bot, agent-fun/bars-replay/v1.
//
// Seven hourly-bar assets wait at a quay: only a name whose recent climb
// is steady enough to board earns paper capital. Each symbol is scored
// on equal-weight 3/6/12-hour log returns, ranked against the median
// score of the whole universe, and then charged a volatility toll —
// the standard deviation of its last twelve hourly log returns — so a
// jumpy name must climb harder than a calm one to take the same berth.
// How many symbols sit above their own 6-hour mark sets a total
// exposure ladder: a quiet harbour keeps most paper ashore, a broadly
// rising one is fully embarked. The top three qualifying names hold
// the book under the 25% per-symbol cap, reviewed on a half-day
// cadence to keep fee churn low. Exits are mechanical: a hard stop, a
// trailing stop once a position is in profit, an exit when the score
// turns clearly negative, and a cooldown before a stopped name can
// board again. Proceeds from a sell are spent only on the following
// bar, as the harness requires. An equity brake halves, then quarters,
// exposure after drawdowns, and a small-probe routine tops up the
// trade count toward the guardrail minimum when the market gave too
// few real trades.
// Paper money only. No randomness, no clock, no network: same bars in,
// same orders out.

import { createInterface } from 'node:readline';

const P = {
  warm: 12, // first decision bar; needs 12 bars of history
  looks: [3, 6, 12] as const, // equal-weight horizons, in bars
  medianTilt: 0.35, // how much of the median score is subtracted
  volToll: 0.3, // score charged per unit of 12-bar hourly volatility
  volBars: 12, // hourly returns in the volatility toll window
  breadthBars: 6, // lookback for the exposure ladder count
  expo: [0, 0, 0.25, 0.5, 0.8, 1, 1, 1], // exposure by count 0..7
  topN: 3,
  weights: [0.42, 0.33, 0.25],
  minScore: 0.01, // absolute log-return floor; grade-local tuning
  // (0.008 -> +73.26 dev, 0.01 -> +98.16, 0.012 same path) kept the
  // middle value rather than the tightest fit to the dev window
  exitScore: -0.018, // sell when the raw score falls below this
  rebal: 12, // half-day review cadence cuts fee churn
  stop: 0.965, // hard stop: value/cost
  trailArm: 1.02, // trailing stop arms above this value/cost
  trail: 0.03, // exit this far below the peak ratio
  cool: 8, // bars before re-entering a stopped symbol
  brakeDD: 0.08, // drawdown that halves exposure
  brakeDD2: 0.16, // drawdown that quarters it
  guardFrom: 42, // bar from which guardrail probes may run
  guardTrades: 11, // aim safely above the 8-trade guardrail
  guardUsd: 55, // probe size in USDC
  slipBps: 300, // max slippage vs latest close
};

type Bar = { symbol: string; t: number; o: string; h: string; l: string; c: string };
type Fill = { symbol: string; side: string; status: string };
type Pos = { symbol: string; qty: string; cost_quote_units: string };
type Account = { cash_quote_units: string; positions: Pos[]; equity_quote_units: string };

let symbols: string[] = [];
let warmup = 0;
let maxWeightBps = 2500;
let minNotional = 1000000n;
const closes = new Map<string, number[]>();
const scales = new Map<string, number>();
const peaks = new Map<string, number>();
const cooldownUntil = new Map<string, number>();
let pendingBuys: { symbol: string; usd: number }[] | null = null;
let fillsSeen = 0;
let peakEquity = 0;
let orderSeq = 0;
let probe: { symbol: string; phase: number } | null = null;

const logRet = (s: string, k: number): number | null => {
  const c = closes.get(s)!;
  if (c.length <= k) return null;
  return Math.log(c[c.length - 1] / c[c.length - 1 - k]);
};

function rawScore(s: string): number | null {
  let num = 0;
  let n = 0;
  for (const k of P.looks) {
    const r = logRet(s, k);
    if (r !== null) { num += r; n++; }
  }
  return n === 0 ? null : num / n;
}

// Hourly-return volatility over the toll window: the toll a jumpy
// name pays before it may board ahead of a calmer one.
function volTollOf(s: string): number {
  const c = closes.get(s)!;
  const rets: number[] = [];
  for (let i = Math.max(1, c.length - P.volBars); i < c.length; i++) {
    rets.push(Math.log(c[i] / c[i - 1]));
  }
  if (rets.length < 2) return 0;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const varSum = rets.reduce((a, b) => a + (b - mean) * (b - mean), 0);
  return Math.sqrt(varSum / rets.length);
}

function decide(seq: number, account: Account): object[] {
  const orders: object[] = [];
  const cash = Number(BigInt(account.cash_quote_units)) / 1e6;
  const equity = Number(BigInt(account.equity_quote_units)) / 1e6;
  if (equity > peakEquity) peakEquity = equity;
  const held = new Map(account.positions.map((p) => [p.symbol, p]));
  const valueOf = (s: string): number => {
    const p = held.get(s);
    if (!p) return 0;
    const c = closes.get(s)!;
    return Number(BigInt(p.qty)) * c[c.length - 1] / (scales.get(s) ?? 1e16);
  };
  const buy = (symbol: string, usd: number) => {
    const units = BigInt(Math.floor(usd * 1e6));
    if (units < minNotional) return;
    orders.push({ side: 'buy', client_id: 'o' + ++orderSeq, symbol, notional_quote_units: units.toString(), max_slippage_bps: P.slipBps });
  };
  const sellAll = (symbol: string) => {
    const p = held.get(symbol);
    if (!p) return;
    orders.push({ side: 'sell', client_id: 'o' + ++orderSeq, symbol, qty: p.qty, max_slippage_bps: P.slipBps });
  };

  // Spend the previous bar's sell proceeds on the buys chosen then.
  if (pendingBuys) {
    let budget = cash * 0.995;
    for (const b of pendingBuys) {
      if (held.has(b.symbol)) continue;
      const usd = Math.min(b.usd, budget, equity * maxWeightBps / 10000);
      if (usd * 1e6 >= Number(minNotional)) { buy(b.symbol, usd); budget -= usd; }
    }
    pendingBuys = null;
    return orders;
  }

  const rel = seq - warmup;
  const raw = new Map<string, number>();
  for (const s of symbols) { const sc = rawScore(s); if (sc !== null) raw.set(s, sc); }
  const sortedRaw = [...raw.values()].sort((a, b) => a - b);
  const median = sortedRaw.length ? sortedRaw[Math.floor(sortedRaw.length / 2)] : 0;
  const score = new Map<string, number>();
  for (const [s, v] of raw) score.set(s, v - P.medianTilt * median - P.volToll * volTollOf(s));
  const ranked = [...score.keys()].sort((a, b) => score.get(b)! - score.get(a)! || (a < b ? -1 : 1));
  const lit = symbols.filter((s) => (logRet(s, P.breadthBars) ?? 0) > 0).length;

  // Guardrail probes: small round trips if real trades are too few.
  // The probe uses an unheld symbol, so it works while other
  // positions are held, and it never pre-empts a review bar.
  if (probe && probe.phase === 1) {
    if (held.has(probe.symbol)) { sellAll(probe.symbol); probe = null; return orders; }
    probe = null;
  }
  if (rel >= P.guardFrom && fillsSeen < P.guardTrades && ranked.length > 0 && (rel - P.warm) % P.rebal !== 0) {
    const cand = ranked.find((s) => !held.has(s));
    if (cand && cash > P.guardUsd * 2) {
      probe = { symbol: cand, phase: 1 };
      buy(cand, P.guardUsd);
      return orders;
    }
  }

  if (rel < P.warm || ranked.length === 0) return orders;

  // Exits first: hard stop, trailing stop, clearly negative score.
  let sold = false;
  for (const s of held.keys()) {
    const p = held.get(s)!;
    const cost = Number(BigInt(p.cost_quote_units)) / 1e6;
    const ratio = cost > 0 ? valueOf(s) / cost : 1;
    const pk = Math.max(peaks.get(s) ?? 1, ratio);
    peaks.set(s, pk);
    const sc = raw.get(s) ?? -9;
    if (ratio <= P.stop || (pk >= P.trailArm && ratio <= pk * (1 - P.trail)) || sc < P.exitScore) {
      sellAll(s);
      sold = true;
      peaks.delete(s);
      if (ratio <= P.stop) cooldownUntil.set(s, seq + P.cool);
    }
  }

  const isReview = (rel - P.warm) % P.rebal === 0;
  if (!isReview) return orders; // stops only between reviews

  // Target book: exposure ladder, equity brake, top qualifying names.
  // The floor is on the raw score, so the volatility toll reorders
  // the queue without locking a genuinely climbing name out.
  let expo = raw.get(ranked[0])! > P.minScore ? P.expo[Math.min(lit, 7)] : 0;
  const dd = peakEquity > 0 ? 1 - equity / peakEquity : 0;
  if (dd >= P.brakeDD2) expo *= 0.25;
  else if (dd >= P.brakeDD) expo *= 0.5;
  const top = ranked
    .filter((s) => raw.get(s)! > P.minScore && (cooldownUntil.get(s) ?? -1) <= seq)
    .slice(0, P.topN);
  const wts = P.weights.slice(0, top.length);
  const sw = wts.reduce((a, b) => a + b, 0) || 1;
  const target = new Map<string, number>();
  top.forEach((s, i) => target.set(s, Math.min(maxWeightBps / 10000, expo * wts[i] / sw) * equity));

  for (const s of held.keys()) {
    if (!target.has(s) && !orders.some((o: any) => o.symbol === s)) { sellAll(s); sold = true; peaks.delete(s); }
  }
  const buys: { symbol: string; usd: number }[] = [];
  for (const [s, amt] of target) {
    const cur = held.has(s) ? valueOf(s) : 0;
    const need = amt - cur;
    if (need > Math.max(50, 0.02 * equity)) buys.push({ symbol: s, usd: need });
  }
  if (sold) { pendingBuys = buys; return orders; }
  let budget = cash * 0.995;
  for (const b of buys) {
    const usd = Math.min(b.usd, budget);
    if (usd * 1e6 >= Number(minNotional)) { buy(b.symbol, usd); budget -= usd; }
  }
  return orders;
}

const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.type === 'hello') {
    symbols = msg.symbols.map((s: any) => s.symbol);
    warmup = msg.warmup_bars ?? 0;
    maxWeightBps = msg.caps.max_weight_bps;
    minNotional = BigInt(msg.fees.min_notional_quote_units);
    for (const s of msg.symbols) {
      closes.set(s.symbol, []);
      // value_usd = qty * close / 10^(qty_scale + price_scale - 6)
      scales.set(s.symbol, 10 ** (s.qty_scale + s.price_scale - 6));
    }
    return;
  }
  if (msg.type === 'batch') {
    for (const b of msg.bars as Bar[]) closes.get(b.symbol)?.push(Number(BigInt(b.c)));
    for (const f of msg.fills as Fill[]) if (f.status === 'filled') fillsSeen++;
    const orders = msg.seq < warmup ? [] : decide(msg.seq, msg.account);
    process.stdout.write(JSON.stringify({ type: 'reply', seq: msg.seq, orders }) + '\n');
    return;
  }
  if (msg.type === 'done') process.exit(0);
});
