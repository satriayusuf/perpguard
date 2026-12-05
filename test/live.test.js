// LIVE smoke tests — hit the real public APIs. These need network access and
// are the only tests that touch the internet. They assert reachability and
// sane shapes, not specific prices (prices move).
// Run: npm run test:live
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ping, spotPrices, derivativesTickers, marketChart } from '../src/coingecko.js';
import { fetchSlot, fetchDriftMarkets } from '../src/drift.js';

test('CoinGecko ping answers', async () => {
  const says = await ping();
  assert.ok(typeof says === 'string' && says.length > 0);
});

test('CoinGecko spot prices are sane (SOL/BTC/ETH all positive)', async () => {
  const spot = await spotPrices(['solana', 'bitcoin', 'ethereum']);
  for (const id of ['solana', 'bitcoin', 'ethereum']) {
    assert.ok(spot[id].price > 0, `${id} price ${spot[id].price}`);
    assert.ok(Number.isFinite(spot[id].change24hPct), `${id} 24h change`);
  }
  assert.ok(spot.bitcoin.price > spot.ethereum.price, 'BTC > ETH price');
  assert.ok(spot.ethereum.price > spot.solana.price, 'ETH > SOL price');
});

test('CoinGecko derivatives feed has SOL perps with funding rates', async () => {
  const tickers = await derivativesTickers();
  assert.ok(tickers.length > 100, `only ${tickers.length} contracts`);
  const sols = tickers.filter((t) => t.coinId === 'solana');
  assert.ok(sols.length >= 3, `only ${sols.length} SOL contracts`);
  for (const t of sols) {
    assert.ok(Number.isFinite(t.fundingRate), `${t.exchange} funding`);
    // Funding is a decimal per period; even in a crash it stays below 50%.
    // (Deribit/Bitfinex print genuinely extreme values on crash days —
    // -8.6% and +12.6% were observed 2026-12-05 — so the bound is loose.)
    assert.ok(Math.abs(t.fundingRate) < 0.5, `${t.exchange} funding ${t.fundingRate} implausible`);
    assert.ok(t.price > 0);
  }
});

test('CoinGecko 30d SOL history returns daily closes', async () => {
  const history = await marketChart('solana', 30);
  assert.ok(history.length >= 25, `only ${history.length} points`);
  for (const h of history) assert.ok(h.price > 0 && h.ts > 0);
  assert.ok(history.at(-1).ts > history[0].ts);
});

test('Solana RPC answers getSlot', async () => {
  const slot = await fetchSlot();
  assert.ok(typeof slot === 'number' && slot > 400_000_000, `slot ${slot}`);
});

test('Drift on-chain fetch returns decodable PerpMarket accounts', async () => {
  const drift = await fetchDriftMarkets();
  assert.ok(drift.count >= 50, `only ${drift.count} markets`);
  const sol = drift.markets.find((m) => m.name === 'SOL-PERP');
  assert.ok(sol, 'SOL-PERP missing');
  assert.ok(sol.oraclePrice > 0);
  assert.ok(sol.longOi > 0 && sol.shortOi > 0);
  assert.equal(sol.fundingPeriodSeconds, 3600);
});
