// Unit tests for src/drift.js — decode REAL Drift PerpMarket accounts fetched
// from Solana mainnet RPC on 2026-12-05 (snapshot dated 2026-04-01).
// Expected values were cross-checked against CoinGecko history for that date:
// SOL was $83.04 at 2026-04-01 00:00 UTC and $83.9-84.0 around 18:31 UTC.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePerpMarket, freshnessCheck, perpMarketDiscriminator } from '../src/drift.js';

const FIX = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const solBuf = Buffer.from(readFileSync(join(FIX, 'sol-perp-account.b64'), 'utf8').trim(), 'base64');
const btcBuf = Buffer.from(readFileSync(join(FIX, 'btc-perp-account.b64'), 'utf8').trim(), 'base64');

test('discriminator is the Anchor account:PerpMarket hash prefix', () => {
  assert.equal(perpMarketDiscriminator().toString('hex'), '0adf0c2c6bf537f7');
});

test('SOL-PERP decodes: name, index, status, margins', () => {
  const m = decodePerpMarket(solBuf, '8UJgxaiQx5nTrdDgph5FiahMmzduuLTLf5WmsPegYA6W');
  assert.equal(m.name, 'SOL-PERP');
  assert.equal(m.marketIndex, 0);
  assert.equal(m.status, 1); // active
  assert.equal(m.contractType, 0); // perpetual
  assert.equal(m.marginRatioInitial, 0.05); // 5% initial margin
  assert.equal(m.marginRatioMaintenance, 0.03); // 3% maintenance margin
  assert.ok(m.numberOfUsers > m.numberOfUsersWithBase);
});

test('SOL-PERP decodes: oracle price matches CoinGecko 2026-04-01 18:31 UTC', () => {
  const m = decodePerpMarket(solBuf);
  assert.ok(Math.abs(m.oraclePrice - 83.9452) < 0.001, `oracle ${m.oraclePrice}`);
  assert.equal(m.oracleUpdatedAt, '2026-04-01T18:31:47.000Z');
  assert.ok(Math.abs(m.oracleTwap - 84.4024) < 0.001);
  assert.ok(Math.abs(m.markPrice - 84.321) < 0.01);
});

test('SOL-PERP decodes: funding rate is a sane per-hour rate', () => {
  const m = decodePerpMarket(solBuf);
  assert.equal(m.fundingPeriodSeconds, 3600);
  // Raw on-chain -1,024,958 converts (via lastFundingOracleTwap) to
  // -0.00121% per hour — small and negative, consistent with the tiny
  // mark-oracle gap on 2026-04-01. The naive raw/1e9 conversion would give
  // a nonsense -0.10%/h (and -55%/h for BTC).
  assert.ok(Math.abs(m.fundingRate - -0.0000121) < 1e-7, `funding ${m.fundingRate}`);
  assert.ok(m.fundingRate24hAvg < 0 && m.fundingRate24hAvg > -0.0001);
});

test('BTC-PERP funding converts to the same sane scale as SOL', () => {
  const m = decodePerpMarket(btcBuf);
  assert.ok(Math.abs(m.fundingRate - -0.00000813) < 1e-7, `btc funding ${m.fundingRate}`);
});

test('SOL-PERP decodes: open interest and volume are plausible', () => {
  const m = decodePerpMarket(solBuf);
  assert.ok(m.longOi > 300000 && m.longOi < 500000, `long OI ${m.longOi}`);
  assert.ok(m.shortOi > 300000 && m.shortOi < 500000, `short OI ${m.shortOi}`);
  assert.ok(m.longShortRatio > 0.8 && m.longShortRatio < 1.2);
  assert.ok(m.volume24hUsd > 10_000_000 && m.volume24hUsd < 200_000_000, `vol24 ${m.volume24hUsd}`);
  assert.ok(m.openInterestUsd > 50_000_000, `OI usd ${m.openInterestUsd}`);
});

test('SOL-PERP decodes: order sizes and slot', () => {
  const m = decodePerpMarket(solBuf);
  assert.equal(Number(m.amm.orderStepSize) / 1e9, 0.01); // 0.01 SOL step
  assert.equal(Number(m.amm.orderTickSize), 100);
  assert.equal(m.lastUpdateSlot, 410366402n);
});

test('BTC-PERP decodes and differs from SOL-PERP', () => {
  const m = decodePerpMarket(btcBuf, '2UZMvVTBQR9yWxrEdzEQzXWE61bUjqQ5VpJAGqVb3B19');
  assert.equal(m.name, 'BTC-PERP');
  assert.equal(m.marketIndex, 1);
  assert.ok(m.oraclePrice > 50000 && m.oraclePrice < 150000, `btc oracle ${m.oraclePrice}`);
  assert.notEqual(m.oraclePrice, decodePerpMarket(solBuf).oraclePrice);
});

test('decode rejects wrong-size buffers', () => {
  assert.throws(() => decodePerpMarket(Buffer.alloc(100)));
  assert.throws(() => decodePerpMarket(Buffer.alloc(1217)));
});

test('freshnessCheck: April snapshot vs Dec spot price is STALE', () => {
  const m = decodePerpMarket(solBuf);
  const f = freshnessCheck(m, 57.65); // CoinGecko SOL spot, 2026-12-05
  assert.equal(f.verdict, 'stale');
  assert.ok(f.diffPct > 40, `diff ${f.diffPct}`);
  assert.ok(f.ageHours > 5000);
});

test('freshnessCheck: matching price and fresh timestamp is FRESH', () => {
  const m = { ...decodePerpMarket(solBuf), oracleUpdatedAt: new Date().toISOString(), oraclePrice: 100 };
  const f = freshnessCheck(m, 100.5);
  assert.equal(f.verdict, 'fresh');
});
