// Radar snapshot builder — combines the live CoinGecko derivatives feed with
// the Drift on-chain snapshot and scores every market.
//
// Data honesty rules (enforced here, not just documented):
//  - CoinGecko derivatives = LIVE (funding, basis, OI, price, 24h change).
//  - Drift on-chain = SNAPSHOT with a fetch timestamp. Every snapshot carries
//    a freshness check against CoinGecko spot; if the Drift oracle disagrees
//    with spot by > 2% the market is flagged STALE and its Drift numbers are
//    shown as "snapshot", never as live.
//  - When live fetching fails, the radar falls back to data/sample-radar.json
//    and says so in the output.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { coinMarkets, derivativesTickers, spotPrices } from './coingecko.js';
import { fetchDriftMarkets, freshnessCheck } from './drift.js';
import { scoreMarket } from './risk.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const SAMPLE_PATH = join(ROOT, 'data', 'sample-radar.json');

const TRACKED_COINS = [
  { id: 'bitcoin', symbol: 'BTC' },
  { id: 'solana', symbol: 'SOL' },
  { id: 'ethereum', symbol: 'ETH' },
];

/**
 * Build a radar snapshot.
 * @param {{live?: boolean, driftMarkets?: object|null}} opts
 *   live=false uses only the bundled sample data (offline demo).
 *   driftMarkets: pass a pre-fetched { markets, fetchedAt } to avoid refetching.
 */
export async function buildRadar({ live = true, driftMarkets = null } = {}) {
  const generatedAt = new Date().toISOString();
  let tickers = [];
  let spot = {};
  let coins = [];
  let drift = driftMarkets;
  let liveOk = false;
  let errors = [];

  if (live) {
    try {
      [tickers, spot, coins] = await Promise.all([
        derivativesTickers(),
        spotPrices(TRACKED_COINS.map((c) => c.id)),
        coinMarkets(TRACKED_COINS.map((c) => c.id)),
      ]);
      liveOk = true;
    } catch (e) {
      errors.push(`CoinGecko live fetch failed: ${e.message}`);
    }
    if (!drift) {
      try {
        drift = await fetchDriftMarkets();
      } catch (e) {
        errors.push(`Drift on-chain fetch failed: ${e.message}`);
        drift = null;
      }
    }
  }

  if (!liveOk) {
    // Offline fallback: the bundled sample snapshot (real data, labelled).
    const sample = JSON.parse(readFileSync(SAMPLE_PATH, 'utf8'));
    return { ...sample, generatedAt, live: false, errors: [...errors, 'served from bundled sample data'] };
  }

  // ---- per-coin rollup from the derivatives feed ----
  const markets = [];
  for (const coin of TRACKED_COINS) {
    const contracts = tickers.filter((t) => t.coinId === coin.id);
    if (contracts.length === 0) continue;
    const fundingRates = contracts.map((c) => c.fundingRate);
    const avgFunding = fundingRates.reduce((a, b) => a + b, 0) / fundingRates.length;
    const minFunding = Math.min(...fundingRates);
    const maxFunding = Math.max(...fundingRates);
    const totalOiUsd = contracts.reduce((a, c) => a + (c.openInterestUsd ?? 0), 0);
    const spotPrice = spot[coin.id]?.price ?? coins.find((c) => c.id === coin.id)?.price ?? null;
    const change24h = coins.find((c) => c.id === coin.id)?.change24hPct ?? null;
    const basisPct = spotPrice
      ? ((contracts[0].price - spotPrice) / spotPrice) * 100
      : null;

    // Drift snapshot for this coin, if present
    const driftMarket = drift?.markets?.find((m) => m.name === `${coin.symbol}-PERP`) ?? null;
    const driftFresh = driftMarket && spotPrice
      ? freshnessCheck(driftMarket, spotPrice)
      : null;

    const risk = scoreMarket({
      fundingRate: avgFunding,
      basisPct,
      change24hPct: change24h,
      longOi: driftFresh?.verdict === 'fresh' ? driftMarket.longOi : null,
      shortOi: driftFresh?.verdict === 'fresh' ? driftMarket.shortOi : null,
    });

    markets.push({
      coin: coin.id,
      symbol: coin.symbol,
      price: spotPrice,
      change24hPct: change24h,
      contracts: contracts.length,
      avgFundingRate: avgFunding,
      minFundingRate: minFunding,
      maxFundingRate: maxFunding,
      basisPct,
      openInterestUsd: totalOiUsd,
      drift: driftMarket
        ? {
            name: driftMarket.name,
            oraclePrice: driftMarket.oraclePrice,
            fundingRate: driftMarket.fundingRate,
            fundingPeriodSeconds: driftMarket.fundingPeriodSeconds,
            longOi: driftMarket.longOi,
            shortOi: driftMarket.shortOi,
            longShortRatio: driftMarket.longShortRatio,
            volume24hUsd: driftMarket.volume24hUsd,
            oracleUpdatedAt: driftMarket.oracleUpdatedAt,
            freshness: driftFresh,
          }
        : null,
      risk,
      topContracts: contracts
        .sort((a, b) => Math.abs(b.fundingRate) - Math.abs(a.fundingRate))
        .slice(0, 3)
        .map((c) => ({ exchange: c.exchange, symbol: c.symbol, fundingRate: c.fundingRate, price: c.price })),
    });
  }

  // Most extreme funding contracts overall (the liquidation watchlist)
  const extremes = [...tickers]
    .sort((a, b) => Math.abs(b.fundingRate) - Math.abs(a.fundingRate))
    .slice(0, 10)
    .map((c) => ({
      exchange: c.exchange,
      symbol: c.symbol,
      fundingRate: c.fundingRate,
      // Cost of holding for one day at this rate (3 funding periods/day).
      // Annualising is meaningless here — extreme rates never persist a year.
      dailyPct: c.fundingRate * 3 * 100,
      price: c.price,
      change24hPct: c.change24hPct,
    }));

  markets.sort((a, b) => (b.risk.score ?? -1) - (a.risk.score ?? -1));

  return {
    generatedAt,
    live: true,
    errors,
    driftSnapshotAt: drift?.fetchedAt ?? null,
    driftMarketsTotal: drift?.count ?? 0,
    markets,
    extremes,
  };
}

export function saveRadar(snapshot, path = join(ROOT, 'data', 'radar.json')) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(snapshot, null, 2));
  return path;
}
