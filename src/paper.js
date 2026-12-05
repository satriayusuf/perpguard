// Paper-trading engine — virtual $10,000, real perps math, no real money.
// Positions are stored as plain JSON so the CLI, the dashboard and the
// backtester all read the same state. Nothing here touches a chain.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { liquidationPrice, requiredMargin, roePct, unrealisedPnl } from './math.js';

export const STARTING_BALANCE = 10000;
export const DEFAULT_MAINTENANCE_MARGIN_RATE = 0.01; // 1% — Drift-style
export const MAX_LEVERAGE = 20;

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_STATE_PATH = join(ROOT, 'data', 'paper.json');

function blankState() {
  return {
    version: 1,
    startingBalance: STARTING_BALANCE,
    balance: STARTING_BALANCE, // free cash (excludes margin locked in positions)
    positions: [], // open positions
    trades: [], // closed trades, newest last
    createdAt: new Date().toISOString(),
  };
}

export function loadState(path = DEFAULT_STATE_PATH) {
  if (!existsSync(path)) return blankState();
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function saveState(state, path = DEFAULT_STATE_PATH) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(state, null, 2));
  return state;
}

/**
 * Open a position. `price` is the current market price (USD).
 * Throws on insufficient free margin, bad leverage, or bad size.
 * Returns the new position.
 */
export function openPosition(state, { symbol, side, leverage, notionalUsd, price, maintenanceMarginRate = DEFAULT_MAINTENANCE_MARGIN_RATE }) {
  symbol = symbol.toUpperCase();
  if (side !== 'long' && side !== 'short') throw new Error("side must be 'long' or 'short'");
  if (!(leverage >= 1 && leverage <= MAX_LEVERAGE)) throw new Error(`leverage must be 1-${MAX_LEVERAGE}x`);
  if (!(notionalUsd > 0)) throw new Error('notionalUsd must be > 0');
  if (!(price > 0)) throw new Error('price must be > 0');
  const margin = requiredMargin(notionalUsd, leverage);
  if (margin > state.balance) {
    throw new Error(`insufficient balance: need $${margin.toFixed(2)} margin, have $${state.balance.toFixed(2)}`);
  }
  const liq = liquidationPrice({ entryPrice: price, leverage, side, maintenanceMarginRate });
  const position = {
    id: `P${Date.now().toString(36)}${state.positions.length + state.trades.length}`,
    symbol,
    side,
    leverage,
    notionalUsd,
    marginUsd: margin,
    entryPrice: price,
    liquidationPrice: liq,
    maintenanceMarginRate,
    openedAt: new Date().toISOString(),
    fundingPaidUsd: 0,
  };
  state.balance -= margin;
  state.positions.push(position);
  return position;
}

/**
 * Apply one funding settlement to an open position (longs pay when the rate
 * is positive). Mutates the position's fundingPaidUsd and the state's
 * balance; the margin stays locked until close.
 */
export function applyFunding(state, position, fundingRate) {
  const payment = position.notionalUsd * fundingRate * (position.side === 'long' ? 1 : -1);
  position.fundingPaidUsd += payment;
  state.balance -= payment;
  return payment;
}

/** Mark a position to the current price. Pure — returns a view, mutates nothing. */
export function markPosition(position, currentPrice) {
  const pnl = unrealisedPnl({
    entryPrice: position.entryPrice,
    currentPrice,
    notionalUsd: position.notionalUsd,
    side: position.side,
  });
  const netPnl = pnl - position.fundingPaidUsd;
  return {
    ...position,
    currentPrice,
    unrealisedPnlUsd: pnl,
    fundingPaidUsd: position.fundingPaidUsd,
    netPnlUsd: netPnl,
    roePct: roePct({ pnlUsd: netPnl, marginUsd: position.marginUsd }),
    distanceToLiqPct: position.liquidationPrice === 0
      ? -Infinity
      : ((currentPrice - position.liquidationPrice) / position.entryPrice) * (position.side === 'long' ? 1 : -1) * 100,
    liquidated: position.side === 'long' ? currentPrice <= position.liquidationPrice : currentPrice >= position.liquidationPrice,
  };
}

/**
 * Close a position at `price`. Realises PnL (minus funding paid), unlocks
 * margin, records the trade. Returns the closed trade record.
 */
export function closePosition(state, positionId, price) {
  const idx = state.positions.findIndex((p) => p.id === positionId);
  if (idx === -1) throw new Error(`no open position ${positionId}`);
  const position = state.positions[idx];
  const marked = markPosition(position, price);
  const realisedPnl = marked.netPnlUsd;
  const returned = position.marginUsd + realisedPnl;
  state.balance += returned;
  state.positions.splice(idx, 1);
  const trade = {
    ...position,
    exitPrice: price,
    closedAt: new Date().toISOString(),
    realisedPnlUsd: realisedPnl,
    roePct: marked.roePct,
    wasLiquidated: marked.liquidated,
  };
  delete trade.fundingPaidUsd;
  state.trades.push(trade);
  return trade;
}

/** Settle liquidations at the current price map { SYMBOL: price }. Returns liquidated trades. */
export function settleLiquidations(state, priceMap) {
  const liquidated = [];
  for (const position of [...state.positions]) {
    const price = priceMap[position.symbol];
    if (price == null) continue;
    if (markPosition(position, price).liquidated) {
      liquidated.push(closePosition(state, position.id, position.liquidationPrice));
    }
  }
  return liquidated;
}

/** Portfolio summary marked to the given price map. */
export function portfolioSummary(state, priceMap) {
  const marked = state.positions.map((p) => {
    const price = priceMap[p.symbol];
    return price == null ? { ...p, currentPrice: null } : markPosition(p, price);
  });
  const lockedMargin = state.positions.reduce((a, p) => a + p.marginUsd, 0);
  const unrealised = marked.reduce((a, p) => a + (p.netPnlUsd ?? 0), 0);
  const realised = state.trades.reduce((a, t) => a + t.realisedPnlUsd, 0);
  const equity = state.balance + lockedMargin + unrealised;
  return {
    balance: state.balance,
    lockedMargin,
    unrealisedPnlUsd: unrealised,
    realisedPnlUsd: realised,
    equity,
    totalReturnPct: ((equity - state.startingBalance) / state.startingBalance) * 100,
    openPositions: marked,
    closedTrades: state.trades.length,
    wins: state.trades.filter((t) => t.realisedPnlUsd > 0).length,
  };
}
