// Unit tests for src/paper.js — paper-trading engine (no I/O except an
// isolated temp state file).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  loadState, saveState, openPosition, closePosition, markPosition,
  applyFunding, portfolioSummary, settleLiquidations, STARTING_BALANCE,
} from '../src/paper.js';

function freshState() {
  const dir = mkdtempSync(join(tmpdir(), 'perpguard-test-'));
  const path = join(dir, 'paper.json');
  return { path, state: loadState(path) };
}

test('fresh state starts with $10,000 and no positions', () => {
  const { state } = freshState();
  assert.equal(state.balance, STARTING_BALANCE);
  assert.equal(STARTING_BALANCE, 10000);
  assert.deepEqual(state.positions, []);
});

test('open long 5x $2,000 SOL @ $100 locks $400 margin, liq at $81', () => {
  const { state } = freshState();
  const pos = openPosition(state, { symbol: 'SOL', side: 'long', leverage: 5, notionalUsd: 2000, price: 100 });
  assert.equal(pos.marginUsd, 400);
  assert.equal(pos.liquidationPrice, 81); // 100 * (1 - 0.2 + 0.01)
  assert.equal(state.balance, 9600);
});

test('open rejects leverage above 20x and unaffordable margin', () => {
  const { state } = freshState();
  assert.throws(() => openPosition(state, { symbol: 'SOL', side: 'long', leverage: 25, notionalUsd: 1000, price: 100 }));
  assert.throws(() => openPosition(state, { symbol: 'SOL', side: 'long', leverage: 10, notionalUsd: 200000, price: 100 }));
});

test('mark: long +10% on $2k notional = +$200 PnL, 50% ROE', () => {
  const { state } = freshState();
  const pos = openPosition(state, { symbol: 'SOL', side: 'long', leverage: 5, notionalUsd: 2000, price: 100 });
  const marked = markPosition(pos, 110);
  assert.equal(marked.unrealisedPnlUsd, 200);
  assert.equal(marked.roePct, 50);
  assert.equal(marked.liquidated, false);
});

test('mark: short liquidates when price hits liq price', () => {
  const { state } = freshState();
  const pos = openPosition(state, { symbol: 'SOL', side: 'short', leverage: 10, notionalUsd: 1000, price: 100 });
  assert.ok(Math.abs(pos.liquidationPrice - 109) < 1e-9, `liq ${pos.liquidationPrice}`);
  assert.equal(markPosition(pos, 109).liquidated, true);
  assert.equal(markPosition(pos, 108).liquidated, false);
});

test('close realises PnL and unlocks margin', () => {
  const { path, state } = freshState();
  const pos = openPosition(state, { symbol: 'SOL', side: 'long', leverage: 5, notionalUsd: 2000, price: 100 });
  const trade = closePosition(state, pos.id, 110);
  assert.equal(trade.realisedPnlUsd, 200);
  assert.equal(state.balance, 10200); // 9600 + 400 margin + 200 PnL
  assert.equal(state.positions.length, 0);
  assert.equal(state.trades.length, 1);
  // persists
  saveState(state, path);
  assert.equal(loadState(path).balance, 10200);
});

test('funding: long pays when rate is positive', () => {
  const { state } = freshState();
  const pos = openPosition(state, { symbol: 'SOL', side: 'long', leverage: 1, notionalUsd: 1000, price: 100 });
  const paid = applyFunding(state, pos, 0.001);
  assert.equal(paid, 1);
  assert.equal(pos.fundingPaidUsd, 1);
  assert.equal(state.balance, 10000 - 1000 - 1);
  // short receives the same rate
  const short = openPosition(state, { symbol: 'SOL', side: 'short', leverage: 1, notionalUsd: 1000, price: 100 });
  assert.equal(applyFunding(state, short, 0.001), -1);
});

test('settleLiquidations closes breached positions at the liq price', () => {
  const { state } = freshState();
  const pos = openPosition(state, { symbol: 'SOL', side: 'long', leverage: 10, notionalUsd: 1000, price: 100 });
  const liq = settleLiquidations(state, { SOL: 50 });
  assert.equal(liq.length, 1);
  assert.equal(liq[0].id, pos.id);
  assert.equal(liq[0].wasLiquidated, true);
  assert.equal(state.positions.length, 0);
  // margin $100, realised PnL = (91-100)/100*1000 = -$90 -> balance 9900+10 = 9910
  assert.equal(state.balance, 9910);
});

test('portfolioSummary: equity = balance + locked margin + unrealised', () => {
  const { state } = freshState();
  openPosition(state, { symbol: 'SOL', side: 'long', leverage: 5, notionalUsd: 2000, price: 100 });
  const s = portfolioSummary(state, { SOL: 110 });
  assert.equal(s.equity, 10200);
  assert.equal(s.totalReturnPct, 2);
  assert.equal(s.openPositions.length, 1);
});
