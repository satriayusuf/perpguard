// PerpGuard math — pure functions, no I/O. All money math in plain numbers;
// prices in USD, sizes in USD notional, leverage as a plain multiple (e.g. 5 = 5x).
// Precision constants match Drift Protocol's on-chain layout where noted.

export const PRICE_PRECISION = 1e6; // Drift oracle/mark prices are i64 * 1e-6 USD
// Drift funding: the on-chain lastFundingRate is the funding payment per 1
// base asset (quote-precision units), NOT a dimensionless rate. Convert with
//   rate = raw * PRICE_PRECISION / lastFundingOracleTwap / FUNDING_RATE_PRECISION
// (see src/drift.js). FUNDING_RATE_PRECISION here is the 1e9 scale of the
// derived daily rate in the Drift SDK.
export const FUNDING_RATE_PRECISION = 1e9;
export const BASE_PRECISION = 1e9; // Drift base asset amounts are i128 * 1e-9 coins
export const QUOTE_PRECISION = 1e6; // Drift quote amounts are i128 * 1e-6 USD

/** Clamp a number into [min, max]. */
export function clamp(x, min, max) {
  return Math.min(max, Math.max(min, x));
}

/**
 * Liquidation price for an isolated-margin perp position.
 *
 * margin = notional / leverage. The position is liquidated when the loss
 * eats the margin down to the maintenance margin (mmr * notional).
 *   long:  liq = entry * (1 - 1/lev + mmr)
 *   short: liq = entry * (1 + 1/lev - mmr)
 * Returns null when the inputs cannot liquidate (leverage <= 1 with mmr 0
 * is still liquidatable in theory; leverage < 1 is rejected).
 */
export function liquidationPrice({ entryPrice, leverage, side, maintenanceMarginRate = 0.01 }) {
  if (!(entryPrice > 0)) throw new Error('entryPrice must be > 0');
  if (!(leverage >= 1)) throw new Error('leverage must be >= 1');
  if (side !== 'long' && side !== 'short') throw new Error("side must be 'long' or 'short'");
  if (maintenanceMarginRate < 0 || maintenanceMarginRate >= 1) {
    throw new Error('maintenanceMarginRate must be in [0, 1)');
  }
  const buffer = 1 / leverage - maintenanceMarginRate;
  if (buffer <= 0) return side === 'long' ? 0 : Infinity; // margin already below maintenance
  const raw = side === 'long'
    ? entryPrice * (1 - buffer)
    : entryPrice * (1 + buffer);
  // Round away binary float noise (e.g. 109.00000000000001) so boundary
  // comparisons in the simulator behave. 8 decimals is far below any
  // meaningful price tick.
  return Math.round(raw * 1e8) / 1e8;
}

/** Distance from current price to liquidation, as a fraction of entry price. */
export function liquidationDistancePct({ entryPrice, leverage, side, currentPrice, maintenanceMarginRate = 0.01 }) {
  const liq = liquidationPrice({ entryPrice, leverage, side, maintenanceMarginRate });
  if (liq === 0) return -Infinity;
  if (!Number.isFinite(liq)) return Infinity;
  return ((currentPrice - liq) / entryPrice) * (side === 'long' ? 1 : -1) * 100;
}

/** Unrealised PnL in USD for a position. side: 'long' | 'short'. */
export function unrealisedPnl({ entryPrice, currentPrice, notionalUsd, side }) {
  if (!(entryPrice > 0)) throw new Error('entryPrice must be > 0');
  const move = (currentPrice - entryPrice) / entryPrice;
  return (side === 'long' ? move : -move) * notionalUsd;
}

/** Return on margin (ROE) in percent. */
export function roePct({ pnlUsd, marginUsd }) {
  if (!(marginUsd > 0)) throw new Error('marginUsd must be > 0');
  return (pnlUsd / marginUsd) * 100;
}

/** Required initial margin for a notional at a given leverage. */
export function requiredMargin(notionalUsd, leverage) {
  if (!(notionalUsd > 0)) throw new Error('notionalUsd must be > 0');
  if (!(leverage >= 1)) throw new Error('leverage must be >= 1');
  return notionalUsd / leverage;
}

/**
 * Funding payment for one funding period, in USD.
 * Positive fundingRate means longs pay shorts (rate > 0: longs pay).
 * Returns the amount the position PAYS (> 0 = pays out, < 0 = receives).
 */
export function fundingPayment({ notionalUsd, fundingRate }) {
  return notionalUsd * fundingRate;
}

/** Annualised funding rate from a per-period rate and period length in hours. */
export function annualisedFundingRate(fundingRate, periodHours = 1) {
  return fundingRate * (24 / periodHours) * 365;
}

/**
 * Max leverage allowed by a maintenance-margin + initial-margin budget.
 * (Used by the simulator to reject over-leveraged orders.)
 */
export function maxLeverage(maintenanceMarginRate = 0.01) {
  return Math.floor(1 / (maintenanceMarginRate + 0.001));
}

/**
 * Simple moving average of the last `period` values (or fewer at the start).
 */
export function sma(values, period) {
  const out = [];
  for (let i = 0; i < values.length; i++) {
    const slice = values.slice(Math.max(0, i - period + 1), i + 1);
    out.push(slice.reduce((a, b) => a + b, 0) / slice.length);
  }
  return out;
}

/** Standard deviation of daily log returns (as a fraction). */
export function realisedVolatility(prices) {
  if (prices.length < 2) return 0;
  const rets = [];
  for (let i = 1; i < prices.length; i++) rets.push(Math.log(prices[i] / prices[i - 1]));
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, r) => a + (r - mean) ** 2, 0) / rets.length;
  return Math.sqrt(variance);
}

/** Max drawdown of an equity curve, as a fraction (0..1). */
export function maxDrawdown(equityCurve) {
  let peak = -Infinity;
  let worst = 0;
  for (const v of equityCurve) {
    peak = Math.max(peak, v);
    if (peak > 0) worst = Math.max(worst, (peak - v) / peak);
  }
  return worst;
}
