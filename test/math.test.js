// Unit tests for src/math.js — liquidation, PnL, margin, funding, vol.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  liquidationPrice, liquidationDistancePct, unrealisedPnl, roePct,
  requiredMargin, fundingPayment, annualisedFundingRate, sma,
  realisedVolatility, maxDrawdown, clamp,
} from '../src/math.js';

test('liquidation price: 10x long SOL @ $100, 1% maintenance', () => {
  // liq = 100 * (1 - 1/10 + 0.01) = 91
  assert.equal(liquidationPrice({ entryPrice: 100, leverage: 10, side: 'long' }), 91);
});

test('liquidation price: 10x short SOL @ $100, 1% maintenance', () => {
  const liq = liquidationPrice({ entryPrice: 100, leverage: 10, side: 'short' });
  assert.ok(Math.abs(liq - 109) < 1e-9, `liq ${liq}`);
});

test('liquidation price: 1x long cannot liquidate above zero', () => {
  // 1 - 1/1 + 0.01 = 0.01 -> liq at 1% of entry
  const liq = liquidationPrice({ entryPrice: 100, leverage: 1, side: 'long' });
  assert.ok(Math.abs(liq - 1) < 1e-9, `liq ${liq}`);
});

test('liquidation price: 5x long ETH @ $3000', () => {
  // 3000 * (1 - 0.2 + 0.01) = 2430
  assert.equal(liquidationPrice({ entryPrice: 3000, leverage: 5, side: 'long' }), 2430);
});

test('liquidation price rejects bad inputs', () => {
  assert.throws(() => liquidationPrice({ entryPrice: 0, leverage: 10, side: 'long' }));
  assert.throws(() => liquidationPrice({ entryPrice: 100, leverage: 0.5, side: 'long' }));
  assert.throws(() => liquidationPrice({ entryPrice: 100, leverage: 10, side: 'sideways' }));
});

test('liquidation distance: long 10x @100, now 95 -> 4% above liq in entry terms', () => {
  // liq 91; distance (95-91)/100 = 4%
  assert.equal(liquidationDistancePct({ entryPrice: 100, leverage: 10, side: 'long', currentPrice: 95 }), 4);
});

test('unrealised PnL: long +10% on $10k notional = +$1,000', () => {
  assert.equal(unrealisedPnl({ entryPrice: 100, currentPrice: 110, notionalUsd: 10000, side: 'long' }), 1000);
});

test('unrealised PnL: short +10% move = -$1,000', () => {
  assert.equal(unrealisedPnl({ entryPrice: 100, currentPrice: 110, notionalUsd: 10000, side: 'short' }), -1000);
});

test('ROE: $500 PnL on $1,000 margin = 50%', () => {
  assert.equal(roePct({ pnlUsd: 500, marginUsd: 1000 }), 50);
});

test('required margin: $10k notional at 10x = $1,000', () => {
  assert.equal(requiredMargin(10000, 10), 1000);
});

test('funding payment: -0.001 rate on $10k notional = -$10 (receives $10)', () => {
  assert.equal(fundingPayment({ notionalUsd: 10000, fundingRate: -0.001 }), -10);
});

test('annualised funding: 0.001/h = 876% per year', () => {
  assert.equal(annualisedFundingRate(0.001, 1), 0.001 * 24 * 365);
});

test('sma: 3-period average', () => {
  assert.deepEqual(sma([1, 2, 3, 4, 5], 3), [1, 1.5, 2, 3, 4]);
});

test('realised volatility: flat prices = 0', () => {
  assert.equal(realisedVolatility([100, 100, 100]), 0);
});

test('realised volatility: known series', () => {
  const v = realisedVolatility([100, 110, 100]);
  assert.ok(v > 0.09 && v < 0.11, `vol ${v}`);
});

test('max drawdown: peak 100 -> trough 80 = 20%', () => {
  assert.equal(maxDrawdown([100, 120, 96, 110]), 0.2);
});

test('max drawdown: monotonic rise = 0', () => {
  assert.equal(maxDrawdown([100, 110, 120]), 0);
});

test('clamp', () => {
  assert.equal(clamp(150, 0, 100), 100);
  assert.equal(clamp(-5, 0, 100), 0);
  assert.equal(clamp(50, 0, 100), 50);
});
