// Unit tests for src/backtest.js — deterministic on synthetic price series.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runBacktest, runAllStrategies, STRATEGIES } from '../src/backtest.js';

// A smooth 20% uptrend over 60 days.
const uptrend = Array.from({ length: 60 }, (_, i) => 100 * (1 + 0.003 * i));
// A smooth 20% downtrend over 60 days.
const downtrend = Array.from({ length: 60 }, (_, i) => 100 * (1 - 0.003 * i));
// Flat prices.
const flat = Array(60).fill(100);
// A crash-then-recovery AFTER the 20-day SMA warmup: flat 100 for 25 days,
// -5%/day for 10 days (to 50), +5%/day for 20 days (back to 100), flat 5 days.
const crash = [
  ...Array(25).fill(100),
  ...Array.from({ length: 10 }, (_, i) => 100 * (1 - 0.05 * (i + 1))),
  ...Array.from({ length: 20 }, (_, i) => 50 * (1 + 0.05 * (i + 1))),
  ...Array(5).fill(100),
];

test('hold on a +20% uptrend returns about +11% at 1x (buys after 20d warmup)', () => {
  // Buys at day 20 (price 106) and sells at day 59 (price 117.7).
  const r = runBacktest(uptrend, { strategy: 'hold', leverage: 1 });
  assert.ok(r.totalReturnPct > 10 && r.totalReturnPct < 12, `hold return ${r.totalReturnPct}`);
  assert.equal(r.trades, 1);
  assert.equal(r.liquidations, 0);
});

test('trend beats hold on a downtrend (stays flat, no loss)', () => {
  const hold = runBacktest(downtrend, { strategy: 'hold', leverage: 1 });
  const trend = runBacktest(downtrend, { strategy: 'trend', leverage: 1 });
  assert.ok(hold.totalReturnPct < -10, `hold ${hold.totalReturnPct}`);
  assert.ok(trend.totalReturnPct >= -1, `trend ${trend.totalReturnPct}`);
});

test('trend-short profits on a downtrend', () => {
  const r = runBacktest(downtrend, { strategy: 'trend-short', leverage: 1 });
  assert.ok(r.totalReturnPct > 5, `trend-short ${r.totalReturnPct}`);
});

test('flat market: no strategy loses money beyond rounding', () => {
  for (const s of STRATEGIES) {
    const r = runBacktest(flat, { strategy: s, leverage: 1 });
    assert.ok(Math.abs(r.totalReturnPct) < 0.5, `${s} ${r.totalReturnPct}`);
  }
});

test('10x leverage on a -50% crash liquidates the account', () => {
  const r = runBacktest(crash, { strategy: 'hold', leverage: 10 });
  assert.equal(r.liquidations, 1);
  assert.equal(r.finalEquity, 0);
});

test('1x leverage survives the same crash', () => {
  const r = runBacktest(crash, { strategy: 'hold', leverage: 1 });
  assert.equal(r.liquidations, 0);
  assert.ok(r.finalEquity > 0);
});

test('max drawdown is reported and bounded', () => {
  const r = runBacktest(crash, { strategy: 'hold', leverage: 1 });
  assert.ok(r.maxDrawdownPct > 40 && r.maxDrawdownPct <= 55, `dd ${r.maxDrawdownPct}`);
});

test('runAllStrategies returns all four, best first', () => {
  const results = runAllStrategies(uptrend, { leverage: 1 });
  assert.equal(results.length, 4);
  assert.deepEqual(results.map((r) => r.strategy).sort(), [...STRATEGIES].sort());
  for (let i = 1; i < results.length; i++) {
    assert.ok(results[i - 1].totalReturnPct >= results[i].totalReturnPct);
  }
});

test('rejects unknown strategies and short history', () => {
  assert.throws(() => runBacktest(uptrend, { strategy: 'moon' }));
  assert.throws(() => runBacktest([100, 101], { strategy: 'hold' }));
  assert.throws(() => runBacktest(uptrend, { strategy: 'hold', leverage: 21 }));
});
