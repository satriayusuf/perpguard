// Composite liquidation-risk score (0-100, higher = riskier).
//
// A perps trader's liquidation risk is not one number from one feed — it is
// the combination of crowded positioning, extreme funding, stretched basis
// and realised volatility. PerpGuard scores each component 0-100 and blends
// them with fixed, documented weights so the score is reproducible and
// explainable: every score ships with its drivers.
//
// Components:
//   funding    (30%) — |funding rate| per period. 0.05%/period scores 25,
//                      0.10% scores 50, 0.20%+ scores 100. Extreme funding
//                      means one side is paying hard to hold — the classic
//                      crowded-trade setup that precedes liquidation cascades.
//   basis      (15%) — |mark - index| / index. A wide basis means the perp
//                      trades far from spot; it snaps back violently.
//   volatility (30%) — |24h price change| (and realised vol when history is
//                      available). 15% daily move scores 100.
//   imbalance  (25%) — |long - short| / (long + short) open interest. A
//                      one-sided book liquidates one-sidedly.
//
// Bands:  0-25 Calm · 25-50 Watch · 50-75 High · 75-100 Extreme.

import { clamp } from './math.js';

export const WEIGHTS = { funding: 0.3, basis: 0.15, volatility: 0.3, imbalance: 0.25 };

export function fundingComponent(fundingRate) {
  if (fundingRate == null || !Number.isFinite(fundingRate)) return null;
  return clamp((Math.abs(fundingRate) / 0.002) * 100, 0, 100);
}

export function basisComponent(basisPct) {
  // basisPct = (mark - index) / index * 100
  if (basisPct == null || !Number.isFinite(basisPct)) return null;
  return clamp((Math.abs(basisPct) / 0.5) * 100, 0, 100);
}

export function volatilityComponent(change24hPct, realisedVolDailyPct = null) {
  const fromChange = change24hPct != null && Number.isFinite(change24hPct)
    ? clamp((Math.abs(change24hPct) / 15) * 100, 0, 100)
    : null;
  const fromRealised = realisedVolDailyPct != null && Number.isFinite(realisedVolDailyPct)
    ? clamp((realisedVolDailyPct / 8) * 100, 0, 100)
    : null;
  if (fromChange == null) return fromRealised;
  if (fromRealised == null) return fromChange;
  return Math.max(fromChange, fromRealised);
}

export function imbalanceComponent(longOi, shortOi) {
  if (longOi == null || shortOi == null) return null;
  const total = longOi + shortOi;
  if (!(total > 0)) return null;
  return clamp((Math.abs(longOi - shortOi) / total) * 100, 0, 100);
}

export function band(score) {
  if (score < 25) return 'Calm';
  if (score < 50) return 'Watch';
  if (score < 75) return 'High';
  return 'Extreme';
}

/** Suggested maximum leverage for a new position at this risk level. */
export function suggestedMaxLeverage(score) {
  if (score >= 75) return 3;
  if (score >= 50) return 5;
  if (score >= 25) return 10;
  return 20;
}

/**
 * Score one market. Input fields (all optional except the ones you pass):
 *   { fundingRate, basisPct, change24hPct, realisedVolDailyPct, longOi, shortOi }
 * Missing components are dropped and the remaining weights renormalised,
 * so a market with only CoinGecko data still gets a fair score.
 * Returns { score, band, components, drivers, coverage }.
 */
export function scoreMarket(input) {
  const components = {
    funding: fundingComponent(input.fundingRate),
    basis: basisComponent(input.basisPct),
    volatility: volatilityComponent(input.change24hPct, input.realisedVolDailyPct),
    imbalance: imbalanceComponent(input.longOi, input.shortOi),
  };
  const present = Object.entries(components).filter(([, v]) => v != null);
  if (present.length === 0) return { score: null, band: 'Unknown', components, drivers: [], coverage: 0 };
  const weightSum = present.reduce((a, [k]) => a + WEIGHTS[k], 0);
  const score = present.reduce((a, [k, v]) => a + (v * WEIGHTS[k]) / weightSum, 0);
  const drivers = present
    .map(([k, v]) => ({ component: k, value: Math.round(v), weight: WEIGHTS[k] / weightSum }))
    .sort((a, b) => b.value * b.weight - a.value * a.weight)
    .slice(0, 2)
    .map((d) => `${d.component} ${d.value}/100`);
  return {
    score: Math.round(score * 10) / 10,
    band: band(score),
    components: Object.fromEntries(Object.entries(components).map(([k, v]) => [k, v == null ? null : Math.round(v)])),
    drivers,
    coverage: Math.round((present.length / 4) * 100),
    suggestedMaxLeverage: suggestedMaxLeverage(score),
  };
}
