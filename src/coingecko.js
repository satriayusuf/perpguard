// CoinGecko public API client (no key needed).
// Used for everything LIVE in PerpGuard: spot prices, perps funding rates /
// basis / open interest across exchanges, and historical prices for the
// backtester. All calls are plain GETs with a short timeout and a clear
// error when the API is unreachable or rate-limited (HTTP 429).

const BASE = 'https://api.coingecko.com/api/v3';
const TIMEOUT_MS = 20000;

async function getJson(path, { retries = 2 } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const res = await fetch(BASE + path, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status === 429) {
      // Free tier is ~30 calls/min on a SHARED egress IP — back off and retry.
      lastError = new Error('CoinGecko rate limit (HTTP 429) — wait a minute and retry');
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 12000 * (attempt + 1)));
        continue;
      }
      throw lastError;
    }
    if (!res.ok) throw new Error(`CoinGecko ${path} HTTP ${res.status}`);
    return res.json();
  }
  throw lastError;
}

export async function ping() {
  const j = await getJson('/ping');
  return j?.gecko_says ?? null;
}

/** Spot prices + 24h change for a list of CoinGecko coin ids. */
export async function spotPrices(ids) {
  const q = ids.join(',');
  const j = await getJson(`/simple/price?ids=${encodeURIComponent(q)}&vs_currencies=usd&include_24hr_change=true&include_24hr_vol=true`);
  return Object.fromEntries(
    Object.entries(j).map(([id, v]) => [
      id,
      { price: v.usd, change24hPct: v.usd_24h_change ?? null, volume24hUsd: v.usd_24h_vol ?? null },
    ]),
  );
}

/**
 * All perpetual contracts CoinGecko tracks, with funding rate, basis,
 * spread, price and 24h change. `include_tickers=all` is the only way the
 * free API exposes per-contract funding rates. The endpoint pages at 100
 * contracts; we walk up to 5 pages (500 contracts) to cover the long tail.
 */
export async function derivativesTickers(maxPages = 3) {
  const out = [];
  for (let page = 1; page <= maxPages; page++) {
    let j;
    try {
      j = await getJson(`/derivatives?include_tickers=all&page=${page}`);
    } catch (e) {
      if (page === 1) throw e;
      // Later pages are best-effort: keep what we have rather than failing
      // the whole radar over a rate limit.
      out.rateLimited = true;
      break;
    }
    if (!Array.isArray(j) || j.length === 0) break;
    out.push(...j);
    if (j.length < 100) break;
    // Pace page fetches so the shared-IP free tier is not tripped.
    await new Promise((r) => setTimeout(r, 1200));
  }
  return out
    .filter((d) => d.contract_type === 'perpetual' && d.funding_rate != null)
    .map((d) => ({
      exchange: d.market,
      exchangeId: d.exchange_id,
      symbol: d.symbol,
      coinId: d.coin_id,
      price: Number(d.price),
      indexPrice: d.index != null ? Number(d.index) : null,
      basis: d.basis != null ? Number(d.basis) : null,
      fundingRate: Number(d.funding_rate), // per funding interval, as a decimal
      spread: d.spread != null ? Number(d.spread) : null,
      change24hPct: d.price_percentage_change_24h != null ? Number(d.price_percentage_change_24h) : null,
      openInterestUsd: d.open_interest != null ? Number(d.open_interest) : null,
    }));
}

/** Daily OHLC-ish history: [[timestampMs, priceUsd], ...]. */
export async function marketChart(coinId, days = 90) {
  const j = await getJson(`/coins/${encodeURIComponent(coinId)}/market_chart?vs_currency=usd&days=${days}&interval=daily`);
  return (j.prices ?? []).map(([ts, price]) => ({ ts, price }));
}

/** One coin's market snapshot (for the dashboard header). */
export async function coinMarkets(ids) {
  const j = await getJson(
    `/coins/markets?vs_currency=usd&ids=${encodeURIComponent(ids.join(','))}&price_change_percentage=24h,7d`,
  );
  return j.map((c) => ({
    id: c.id,
    symbol: c.symbol.toUpperCase(),
    name: c.name,
    price: c.current_price,
    change24hPct: c.price_change_percentage_24h,
    change7dPct: c.price_change_percentage_7d_in_currency,
    volume24hUsd: c.total_volume,
    marketCapUsd: c.market_cap,
  }));
}
