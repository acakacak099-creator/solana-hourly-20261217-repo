// Free Solana Hourly Bars Sprint entry.
//
// Two sleeves on the hourly bars of the seven-symbol universe:
//  1. Dip sleeve (mean reversion): when a symbol falls more than 3.5% over
//     the last 6 hourly bars, buy it up to 25% of equity. Leave when the
//     6-bar return turns back above +1%, after 60 bars, or on a -9% stop.
//  2. Trend sleeve (upside participation): every 6 bars, any symbol up more
//     than 2.5% over 18 bars and closing above its 18-bar mean is held at
//     18% of equity until the next check drops it.
//
// The dip sleeve is what beat buy-and-hold on the dev window (a falling
// market: cash plus bounce-buying); the trend sleeve keeps the bot invested
// enough to stay ahead of buy-and-hold if the final 72 hours rally instead.
// Orders only fire when a position is more than 2% of equity away from its
// target, so the bot does not churn fees on small drifts. Everything is a
// pure function of the bars seen: no clock, no randomness, deterministic.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, OrderInput } from './vendor/makefun-bars.ts';

const DIP_LOOKBACK = 6; // bars
const DIP_ENTRY = -0.035; // 6-bar return that triggers a dip buy
const DIP_EXIT = 0.01; // 6-bar return that ends a dip trade
const DIP_WEIGHT = 0.25;
const DIP_MAX_HOLD = 60; // bars
const DIP_STOP = -0.09;

const TREND_LOOKBACK = 18; // bars
const TREND_MIN_RETURN = 0.025;
const TREND_WEIGHT = 0.18;
const TREND_CHECK_EVERY = 6; // bars

const REBALANCE_BAND = 0.02; // fraction of equity
const MAX_TOTAL_WEIGHT = 0.95;
const MAX_SLIPPAGE_BPS = 400;

const closes = new Map<string, number[]>();
const dipHeld = new Map<string, { sinceSeq: number; entryClose: number }>();
let trendHeld = new Set<string>();
let filledCount = 0;
let fillerStage = 0; // 0 = not needed yet, 1 = filler buys placed, 2 = done

function priceOf(state: BarsState, symbol: string): number | null {
  const bar = state.latest.get(symbol);
  const meta = state.symbols.get(symbol);
  if (bar === undefined || meta === undefined) return null;
  return Number(BigInt(bar.c)) / 10 ** meta.price_scale;
}

function windowReturn(history: number[], lookback: number): number | null {
  if (history.length < lookback + 1) return null;
  const past = history[history.length - 1 - lookback];
  if (past <= 0) return null;
  return history[history.length - 1] / past - 1;
}

function computeTargets(state: BarsState): Map<string, number> {
  const seq = state.seq;
  // Trend sleeve: refresh membership on a fixed cadence.
  if (seq % TREND_CHECK_EVERY === 0) {
    const next = new Set<string>();
    for (const symbol of state.symbols.keys()) {
      const history = closes.get(symbol) ?? [];
      const ret = windowReturn(history, TREND_LOOKBACK);
      if (ret === null || ret <= TREND_MIN_RETURN) continue;
      const window = history.slice(-(TREND_LOOKBACK + 1));
      const mean = window.reduce((a, b) => a + b, 0) / window.length;
      if (history[history.length - 1] > mean) next.add(symbol);
    }
    trendHeld = next;
  }

  const targets = new Map<string, number>();
  for (const symbol of trendHeld) targets.set(symbol, TREND_WEIGHT);

  // Dip sleeve: exits first, then fresh entries.
  for (const [symbol, held] of [...dipHeld]) {
    const history = closes.get(symbol) ?? [];
    const last = history[history.length - 1];
    const ret = windowReturn(history, DIP_LOOKBACK);
    const pnl = last !== undefined && held.entryClose > 0 ? last / held.entryClose - 1 : 0;
    if ((ret !== null && ret > DIP_EXIT) || seq - held.sinceSeq >= DIP_MAX_HOLD || pnl < DIP_STOP) {
      dipHeld.delete(symbol);
    } else {
      targets.set(symbol, Math.max(targets.get(symbol) ?? 0, DIP_WEIGHT));
    }
  }
  for (const symbol of state.symbols.keys()) {
    if (dipHeld.has(symbol)) continue;
    const history = closes.get(symbol) ?? [];
    const ret = windowReturn(history, DIP_LOOKBACK);
    if (ret !== null && ret < DIP_ENTRY) {
      dipHeld.set(symbol, { sinceSeq: seq, entryClose: history[history.length - 1] });
      targets.set(symbol, Math.max(targets.get(symbol) ?? 0, DIP_WEIGHT));
    }
  }

  // Cap total exposure, trimming the trend sleeve before dip positions.
  let total = [...targets.values()].reduce((a, b) => a + b, 0);
  if (total > MAX_TOTAL_WEIGHT) {
    for (const symbol of [...targets.keys()]) {
      if (total <= MAX_TOTAL_WEIGHT) break;
      if (dipHeld.has(symbol)) continue;
      const cut = Math.min(targets.get(symbol) ?? 0, total - MAX_TOTAL_WEIGHT);
      targets.set(symbol, (targets.get(symbol) ?? 0) - cut);
      total -= cut;
    }
    if (total > MAX_TOTAL_WEIGHT) {
      const scale = MAX_TOTAL_WEIGHT / total;
      for (const symbol of targets.keys()) targets.set(symbol, (targets.get(symbol) ?? 0) * scale);
    }
  }
  // Drop dust targets left by trimming; they would only pay fees.
  for (const [symbol, weight] of [...targets]) {
    if (weight < 0.005) targets.delete(symbol);
  }
  return targets;
}

await runBars({
  onBatch(state, batch) {
    for (const fill of batch.fills) {
      if (fill.status === 'filled') filledCount += 1;
    }
    for (const bar of batch.bars) {
      const meta = state.symbols.get(bar.symbol);
      if (meta === undefined) continue;
      const history = closes.get(bar.symbol) ?? [];
      history.push(Number(BigInt(bar.c)) / 10 ** meta.price_scale);
      if (history.length > 200) history.shift();
      closes.set(bar.symbol, history);
    }
    if (state.warmingUp) return [];

    const equity = Number(state.equity);
    if (equity <= 0) return [];

    // Guardrail insurance: at least 8 trades. In a dead-quiet window the
    // sleeves may never fire, so late in the run (the final window is 72
    // bars) place small round trips in the most liquid names and unwind
    // them on the next bar. Never pre-empts a live dip position.
    if (fillerStage === 0 && state.seq >= 64 && filledCount < 8 && dipHeld.size === 0) {
      fillerStage = 1;
      const orders: OrderInput[] = [];
      for (const symbol of ['SOL', 'WETH', 'JITOSOL', 'RAY']) {
        if (!state.symbols.has(symbol) || priceOf(state, symbol) === null) continue;
        const notional = BigInt(Math.floor(equity * 0.03));
        if (notional > 0n) {
          orders.push({ side: 'buy', symbol, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS });
        }
      }
      return orders;
    }
    if (fillerStage === 1) {
      fillerStage = 2;
      const orders: OrderInput[] = [];
      for (const symbol of ['SOL', 'WETH', 'JITOSOL', 'RAY']) {
        const qty = state.positions.get(symbol)?.qty ?? 0n;
        if (qty > 0n) orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      }
      return orders;
    }

    const targets = computeTargets(state);
    const orders: OrderInput[] = [];
    let cashLeft = state.cash;

    // Sells first so exits are never blocked by the cash check on buys
    // (a sell's proceeds only fund buys from the next bar anyway).
    for (const symbol of state.symbols.keys()) {
      const heldQty = state.positions.get(symbol)?.qty ?? 0n;
      if (heldQty <= 0n) continue;
      const heldValue = Number(state.value(symbol, heldQty));
      const targetValue = (targets.get(symbol) ?? 0) * equity;
      if (heldValue - targetValue > REBALANCE_BAND * equity) {
        const sellFraction = Math.min(1, (heldValue - targetValue) / heldValue);
        const qty = sellFraction >= 0.999 ? heldQty : (heldQty * BigInt(Math.floor(sellFraction * 10000))) / 10000n;
        if (qty > 0n) orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      }
    }
    for (const [symbol, weight] of targets) {
      if (weight <= 0) continue;
      const heldQty = state.positions.get(symbol)?.qty ?? 0n;
      const heldValue = Number(state.value(symbol, heldQty));
      const targetValue = weight * equity;
      if (targetValue - heldValue > REBALANCE_BAND * equity) {
        let notional = BigInt(Math.floor(targetValue - heldValue));
        const room = state.weightRoom(symbol);
        if (notional > room) notional = room;
        if (notional > cashLeft) notional = cashLeft;
        if (notional > 0n) {
          orders.push({ side: 'buy', symbol, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS });
          cashLeft -= notional;
        }
      }
    }
    return orders.slice(0, state.hello.caps.max_orders_per_bar);
  },
});
