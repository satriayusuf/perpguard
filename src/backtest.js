// Backtester — runs simple, honest strategies over CoinGecko daily history.
//
// Strategies (all trade at the daily close, one position at a time, full
// equity per trade):
//   hold         — buy at the first close, sell at the last close.
//   trend        — long when close > 20-day SMA, flat otherwise.
//   trend-short  — long when close > 20-day SMA, short when below it.
//   mean-revert  — long when close < 20-day SMA minus 1 std-dev, exit at SMA.
//
// Leverage is applied to the notional (default 1x). Liquidation is checked
// on daily closes only — the free CoinGecko history has no intraday
// high/low, so intraday wicks are NOT simulated; the report says so.
// That understates liquidation risk for high leverage, which is why the
// default backtest leverage is 1x and anything above 3x prints a warning.
//
// Every run reports: final equity, total return, max drawdown, win rate,
// trade count and Sharpe (daily). No strategy is cherry-picked: all four
// are always reported side by side.

import { maxDrawdown, sma } from './math.js';

export const STRATEGIES = ['hold', 'trend', 'trend-short', 'mean-revert'];

/**
 * Run one strategy over daily closes.
 * @param {number[]} closes daily close prices, oldest first
 * @param {{strategy: string, leverage?: number, startingBalance?: number, smaPeriod?: number}} opts
 */
export function runBacktest(closes, { strategy, leverage = 1, startingBalance = 10000, smaPeriod = 20 } = {}) {
  if (!STRATEGIES.includes(strategy)) throw new Error(`unknown strategy ${strategy} (use: ${STRATEGIES.join(', ')})`);
  if (closes.length < smaPeriod + 2) throw new Error(`need at least ${smaPeriod + 2} closes, got ${closes.length}`);
  if (!(leverage >= 1 && leverage <= 20)) throw new Error('leverage must be 1-20x');

  const ma = sma(closes, smaPeriod);
  const equityCurve = [startingBalance];
  let equity = startingBalance;
  let position = null; // { side, entry, notional, margin }
  let trades = [];
  let wins = 0;

  const open = (i, side) => {
    const margin = equity; // full equity per trade (paper-trading convention)
    position = { side, entry: closes[i], notional: margin * leverage, margin };
  };
  const close = (i) => {
    if (!position) return;
    const move = (closes[i] - position.entry) / position.entry;
    const pnl = (position.side === 'long' ? move : -move) * position.notional;
    equity = position.margin + pnl;
    const win = pnl > 0;
    if (win) wins++;
    trades.push({ side: position.side, entry: position.entry, exit: closes[i], pnlUsd: pnl, equityAfter: equity });
    position = null;
  };

  for (let i = smaPeriod; i < closes.length; i++) {
    const price = closes[i];
    const avg = ma[i];
    const std = stddev(closes.slice(Math.max(0, i - smaPeriod + 1), i + 1));
    let want = null; // 'long' | 'short' | null (flat)
    if (strategy === 'hold') want = i === smaPeriod ? 'long' : (position ? position.side : null);
    if (strategy === 'trend') want = price > avg ? 'long' : null;
    if (strategy === 'trend-short') want = price > avg ? 'long' : 'short';
    if (strategy === 'mean-revert') {
      if (!position && price < avg - std) want = 'long';
      else if (position && price >= avg) want = null;
      else want = position ? position.side : null;
    }
    if (strategy === 'hold' && i === closes.length - 1) want = null; // sell at the end
    if (position && position.side !== want) close(i);
    if (!position && want && equity > 0) open(i, want); // ruined accounts stay out
    // mark to market for the equity curve
    let marked = equity;
    if (position) {
      const move = (price - position.entry) / position.entry;
      marked = position.margin + (position.side === 'long' ? move : -move) * position.notional;
    }
    equityCurve.push(marked);
    // liquidation check on the daily close (see header note)
    if (position) {
      const liqBuffer = 1 / leverage - 0.01; // 1% maintenance margin
      const adverseMove = position.side === 'long'
        ? (position.entry - price) / position.entry
        : (price - position.entry) / position.entry;
      if (adverseMove >= liqBuffer) {
        // liquidated: lose the whole margin, position closed at liq price
        equity = 0;
        trades.push({ side: position.side, entry: position.entry, exit: price, pnlUsd: -position.margin, equityAfter: 0, liquidated: true });
        position = null;
        equityCurve[equityCurve.length - 1] = 0;
      }
    }
  }
  if (position) close(closes.length - 1);

  const totalReturnPct = ((equity - startingBalance) / startingBalance) * 100;
  const dd = maxDrawdown(equityCurve);
  const dailyReturns = [];
  for (let i = 1; i < equityCurve.length; i++) {
    if (equityCurve[i - 1] > 0) dailyReturns.push(equityCurve[i] / equityCurve[i - 1] - 1);
  }
  const mean = dailyReturns.reduce((a, b) => a + b, 0) / Math.max(1, dailyReturns.length);
  const sd = stddev(dailyReturns);
  const sharpe = sd > 0 ? (mean / sd) * Math.sqrt(365) : 0;

  return {
    strategy,
    leverage,
    days: closes.length,
    finalEquity: Math.round(equity * 100) / 100,
    totalReturnPct: Math.round(totalReturnPct * 100) / 100,
    maxDrawdownPct: Math.round(dd * 10000) / 100,
    sharpe: Math.round(sharpe * 100) / 100,
    trades: trades.length,
    winRatePct: trades.length ? Math.round((wins / trades.length) * 1000) / 10 : 0,
    liquidations: trades.filter((t) => t.liquidated).length,
    equityCurve,
    tradeLog: trades,
  };
}

function stddev(values) {
  if (values.length < 2) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return Math.sqrt(values.reduce((a, v) => a + (v - mean) ** 2, 0) / values.length);
}

/** Run every strategy and return them side by side (best-first by return). */
export function runAllStrategies(closes, opts = {}) {
  const results = STRATEGIES.map((strategy) => runBacktest(closes, { ...opts, strategy }));
  results.sort((a, b) => b.totalReturnPct - a.totalReturnPct);
  return results;
}
