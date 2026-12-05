// Unit tests for src/risk.js — composite liquidation-risk score.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  fundingComponent, basisComponent, volatilityComponent, imbalanceComponent,
  band, suggestedMaxLeverage, scoreMarket,
} from '../src/risk.js';

test('funding component: zero funding = 0, 0.2%/period = 100', () => {
  assert.equal(fundingComponent(0), 0);
  assert.equal(fundingComponent(0.002), 100);
  assert.equal(fundingComponent(-0.002), 100);
  assert.equal(fundingComponent(0.001), 50);
});

test('basis component: 0.5% basis = 100', () => {
  assert.equal(basisComponent(0), 0);
  assert.equal(basisComponent(0.5), 100);
  assert.equal(basisComponent(-0.25), 50);
});

test('volatility component: 15% daily move = 100', () => {
  assert.equal(volatilityComponent(15), 100);
  assert.equal(volatilityComponent(-15), 100);
  assert.equal(volatilityComponent(0), 0);
  assert.equal(volatilityComponent(7.5), 50);
});

test('imbalance component: balanced book = 0, one-sided = 100', () => {
  assert.equal(imbalanceComponent(100, 100), 0);
  assert.equal(imbalanceComponent(100, 0), 100);
  assert.equal(imbalanceComponent(0, 100), 100);
  assert.equal(imbalanceComponent(75, 25), 50);
  assert.equal(imbalanceComponent(null, 100), null);
});

test('bands and suggested leverage', () => {
  assert.equal(band(0), 'Calm');
  assert.equal(band(24.9), 'Calm');
  assert.equal(band(25), 'Watch');
  assert.equal(band(50), 'High');
  assert.equal(band(75), 'Extreme');
  assert.equal(suggestedMaxLeverage(10), 20);
  assert.equal(suggestedMaxLeverage(30), 10);
  assert.equal(suggestedMaxLeverage(60), 5);
  assert.equal(suggestedMaxLeverage(90), 3);
});

test('scoreMarket: all-calm inputs score near 0', () => {
  const r = scoreMarket({ fundingRate: 0, basisPct: 0, change24hPct: 0, longOi: 100, shortOi: 100 });
  assert.equal(r.score, 0);
  assert.equal(r.band, 'Calm');
  assert.equal(r.suggestedMaxLeverage, 20);
  assert.equal(r.coverage, 100);
});

test('scoreMarket: all-extreme inputs score 100', () => {
  const r = scoreMarket({ fundingRate: 0.003, basisPct: 1, change24hPct: -20, longOi: 100, shortOi: 0 });
  assert.equal(r.score, 100);
  assert.equal(r.band, 'Extreme');
  assert.equal(r.suggestedMaxLeverage, 3);
});

test('scoreMarket: missing components renormalise weights', () => {
  // Only funding present (extreme): score must still be 100, coverage 25.
  const r = scoreMarket({ fundingRate: 0.005 });
  assert.equal(r.score, 100);
  assert.equal(r.coverage, 25);
  assert.deepEqual(r.drivers, ['funding 100/100']);
});

test('scoreMarket: no inputs at all', () => {
  const r = scoreMarket({});
  assert.equal(r.score, null);
  assert.equal(r.band, 'Unknown');
});

test('scoreMarket: crash-day SOL (Dec 2026) scores High or Extreme', () => {
  // SOL fell -14.4% in 24h with funding -0.0014 — a genuinely dangerous day.
  const r = scoreMarket({ fundingRate: -0.00137, basisPct: 0.06, change24hPct: -14.4 });
  assert.ok(r.score >= 50, `crash-day score ${r.score}`);
  assert.ok(['High', 'Extreme'].includes(r.band));
});
