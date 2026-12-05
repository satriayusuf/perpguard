#!/usr/bin/env node
// PerpGuard CLI — radar, paper trading, backtest, dashboard. No server, no
// keys, no transactions. Usage: node src/cli.js <command> [args]
// Run `node src/cli.js help` for the full list.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spotPrices, marketChart, ping, derivativesTickers } from './coingecko.js';
import { fetchDriftMarkets, fetchSlot, freshnessCheck, DEFAULT_RPC_URL } from './drift.js';
import { buildRadar, saveRadar } from './radar.js';
import { buildDashboard } from './render.js';
import {
  loadState, saveState, openPosition, closePosition,
  portfolioSummary, settleLiquidations, STARTING_BALANCE,
} from './paper.js';
import { runAllStrategies } from './backtest.js';
import { liquidationPrice } from './math.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DATA = join(ROOT, 'data');

const SYMBOL_TO_COIN = {
  BTC: 'bitcoin', ETH: 'ethereum', SOL: 'solana', XRP: 'ripple', DOGE: 'dogecoin',
  ADA: 'cardano', AVAX: 'avalanche-2', LINK: 'chainlink', DOT: 'polkadot', NEAR: 'near',
  ARB: 'arbitrum', SUI: 'sui', JUP: 'jupiter', PYTH: 'pyth-network', BONK: 'bonk',
};

const fmtUsd = (n, dp = 2) =>
  n == null || !Number.isFinite(n) ? '—' : '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
const fmtPct = (n, dp = 2) => (n == null || !Number.isFinite(n) ? '—' : `${n >= 0 ? '+' : ''}${n.toFixed(dp)}%`);

function usage() {
  console.log(`PerpGuard — Solana perps liquidation-risk radar + paper-trading simulator

Usage: node src/cli.js <command> [args]

  radar [--offline]              Fetch live data, score markets, write data/radar.json
                                 + regenerate the dashboard. --offline uses the
                                 bundled sample snapshot instead of live APIs.
  check                          Health-check every data source + Drift freshness
  drift [--limit N]              List decoded Drift PerpMarket accounts (on-chain)
  paper open SYM long|short LEV NOTIONAL [--price P]
                                 Open a virtual position (default $10,000 bankroll)
  paper close ID [--price P]     Close a position at the live price (or --price)
  paper list | status | reset    Show positions / portfolio / wipe the paper account
  backtest --coin solana --days 90 [--leverage 1]
                                 Run all strategies over CoinGecko daily history
  dashboard                      Regenerate dashboard/index.html from data/*.json
  liq ENTRY long|short LEV       Quick liquidation-price calculator
  help                           This text

Examples:
  node src/cli.js radar
  node src/cli.js paper open SOL long 5 2000
  node src/cli.js paper status
  node src/cli.js backtest --coin solana --days 90
`);
}

function flag(args, name, def = null) {
  const i = args.indexOf(name);
  if (i === -1) return def;
  return args[i + 1] ?? def;
}

async function livePrice(symbol, override) {
  if (override != null) return Number(override);
  const coinId = SYMBOL_TO_COIN[symbol.toUpperCase()];
  if (!coinId) throw new Error(`no live price for ${symbol} — pass --price, or use one of: ${Object.keys(SYMBOL_TO_COIN).join(', ')}`);
  const spot = await spotPrices([coinId]);
  return spot[coinId].price;
}

async function cmdRadar(args) {
  const offline = args.includes('--offline');
  console.log(offline ? 'Building radar from bundled sample data…' : 'Fetching live data (CoinGecko + Drift on-chain)…');
  const snapshot = await buildRadar({ live: !offline });
  const out = saveRadar(snapshot);
  console.log(`\nRadar ${snapshot.live ? 'LIVE' : 'SAMPLE'} — generated ${snapshot.generatedAt}`);
  if (snapshot.errors.length) console.log(`Warnings: ${snapshot.errors.join(' · ')}`);
  console.log(`Drift snapshot: ${snapshot.driftSnapshotAt ?? 'n/a'} (${snapshot.driftMarketsTotal} markets)`);
  console.log('\nSymbol  Price        24h      Avg funding  Risk score  Max lev');
  for (const m of snapshot.markets) {
    const r = m.risk;
    console.log(
      `${m.symbol.padEnd(6)}  ${fmtUsd(m.price).padEnd(11)}  ${fmtPct(m.change24hPct).padEnd(8)}  ${(m.avgFundingRate * 100).toFixed(4).padStart(7)}%  ${(r.score ?? '—').toString().padStart(5)} · ${r.band.padEnd(7)}  ≤ ${r.suggestedMaxLeverage}x`,
    );
  }
  console.log('\nTop funding extremes:');
  for (const e of snapshot.extremes.slice(0, 5)) {
    console.log(`  ${e.exchange.padEnd(18)} ${e.symbol.padEnd(14)} funding ${(e.fundingRate * 100).toFixed(4)}% (${fmtPct(e.dailyPct, 0)}/day)`);
  }
  const dash = buildDashboard();
  console.log(`\nWrote ${out}\nDashboard: ${dash}`);
}

async function cmdCheck() {
  console.log('PerpGuard source health-check\n');
  // CoinGecko
  try {
    const t0 = Date.now();
    const says = await ping();
    console.log(`✓ CoinGecko ping: ${says} (${Date.now() - t0}ms)`);
  } catch (e) { console.log(`✗ CoinGecko ping: ${e.message}`); }
  try {
    const t0 = Date.now();
    const tickers = await derivativesTickers();
    const sols = tickers.filter((t) => t.coinId === 'solana');
    console.log(`✓ CoinGecko derivatives: ${tickers.length} perp contracts (${sols.length} SOL), ${Date.now() - t0}ms`);
    const worst = [...tickers].sort((a, b) => Math.abs(b.fundingRate) - Math.abs(a.fundingRate))[0];
    console.log(`  most extreme funding now: ${worst.exchange} ${worst.symbol} ${(worst.fundingRate * 100).toFixed(4)}%`);
  } catch (e) { console.log(`✗ CoinGecko derivatives: ${e.message}`); }
  try {
    const spot = await spotPrices(['solana', 'bitcoin', 'ethereum']);
    console.log(`✓ CoinGecko spot: SOL ${fmtUsd(spot.solana.price)} (${fmtPct(spot.solana.change24hPct)} 24h) · BTC ${fmtUsd(spot.bitcoin.price)} · ETH ${fmtUsd(spot.ethereum.price)}`);
  } catch (e) { console.log(`✗ CoinGecko spot: ${e.message}`); }
  // Solana RPC
  try {
    const slot = await fetchSlot();
    console.log(`✓ Solana RPC ${DEFAULT_RPC_URL}: slot ${slot}`);
  } catch (e) { console.log(`✗ Solana RPC: ${e.message}`); }
  // Drift on-chain + freshness vs CoinGecko spot
  try {
    const t0 = Date.now();
    const drift = await fetchDriftMarkets();
    const sol = drift.markets.find((m) => m.name === 'SOL-PERP');
    const spot = await spotPrices(['solana']);
    const fresh = freshnessCheck(sol, spot.solana.price);
    console.log(`✓ Drift on-chain: ${drift.count} PerpMarket accounts decoded (${Date.now() - t0}ms)`);
    console.log(`  SOL-PERP oracle ${fmtUsd(sol.oraclePrice)} as of ${sol.oracleUpdatedAt} — freshness: ${fresh.verdict.toUpperCase()} (${fmtPct(fresh.diffPct)} vs CoinGecko spot ${fmtUsd(spot.solana.price)}, oracle age ${fresh.ageHours}h)`);
    if (fresh.verdict === 'stale') {
      console.log('  → RPC is serving a frozen snapshot; Drift numbers are labelled as such everywhere. Set DRIFT_RPC_URL to a live RPC for fresh accounts.');
    }
  } catch (e) { console.log(`✗ Drift on-chain: ${e.message}`); }
  console.log('\nDone.');
}

async function cmdDrift(args) {
  const limit = Number(flag(args, '--limit', '15'));
  console.log('Fetching Drift PerpMarket accounts from Solana RPC…');
  const drift = await fetchDriftMarkets();
  console.log(`\n${drift.count} markets (fetched ${drift.fetchedAt}). Top by open interest:\n`);
  console.log('Market            Oracle     Funding/h  Long OI      Short OI     24h vol');
  for (const m of drift.markets.slice(0, limit)) {
    console.log(
      `${m.name.padEnd(17)} ${fmtUsd(m.oraclePrice).padEnd(10)} ${(m.fundingRate * 100).toFixed(4).padStart(7)}%  ${Math.round(m.longOi).toLocaleString().padStart(10)}  ${Math.round(m.shortOi).toLocaleString().padStart(10)}  ${fmtUsd(m.volume24hUsd, 0)}`,
    );
  }
  console.log(`\nNote: public RPCs serve a frozen 2026-04-01 snapshot from this environment — see 'check'.`);
}

async function cmdPaper(args) {
  const sub = args[0];
  const state = loadState();
  if (sub === 'open') {
    const [symbol, side, lev, notional] = args.slice(1);
    if (!symbol || !side || !lev || !notional) throw new Error('usage: paper open SYM long|short LEV NOTIONAL [--price P]');
    const price = await livePrice(symbol, flag(args, '--price'));
    const pos = openPosition(state, {
      symbol, side, leverage: Number(lev), notionalUsd: Number(notional), price,
    });
    saveState(state);
    console.log(`Opened ${pos.id}: ${side.toUpperCase()} ${symbol.toUpperCase()} ${lev}x $${Number(notional).toLocaleString()} @ ${fmtUsd(price)}`);
    console.log(`  margin locked ${fmtUsd(pos.marginUsd)} · liquidation ${fmtUsd(pos.liquidationPrice)} · free balance ${fmtUsd(state.balance)}`);
  } else if (sub === 'close') {
    const id = args[1];
    if (!id) throw new Error('usage: paper close ID [--price P]');
    const pos = state.positions.find((p) => p.id === id);
    if (!pos) throw new Error(`no open position ${id}`);
    const price = await livePrice(pos.symbol, flag(args, '--price'));
    const trade = closePosition(state, id, price);
    saveState(state);
    console.log(`Closed ${id}: ${trade.side.toUpperCase()} ${trade.symbol} @ ${fmtUsd(price)} — realised PnL ${fmtUsd(trade.realisedPnlUsd)} (${fmtPct(trade.roePct)} ROE)`);
    console.log(`  balance ${fmtUsd(state.balance)}`);
  } else if (sub === 'list' || sub === 'status') {
    const priceMap = {};
    for (const sym of [...new Set(state.positions.map((p) => p.symbol))]) {
      try { priceMap[sym] = await livePrice(sym); } catch { /* leave unmarked */ }
    }
    settleLiquidations(state, priceMap);
    saveState(state);
    const s = portfolioSummary(state, priceMap);
    console.log(`Paper portfolio — equity ${fmtUsd(s.equity)} (total return ${fmtPct(s.totalReturnPct)})`);
    console.log(`  balance ${fmtUsd(s.balance)} · locked margin ${fmtUsd(s.lockedMargin)} · unrealised ${fmtUsd(s.unrealisedPnlUsd)} · realised ${fmtUsd(s.realisedPnlUsd)}`);
    console.log(`  closed trades: ${s.closedTrades} (${s.wins} wins)`);
    if (s.openPositions.length === 0) console.log('  no open positions');
    for (const p of s.openPositions) {
      console.log(`  ${p.id} ${p.side.toUpperCase()} ${p.symbol} ${p.leverage}x $${p.notionalUsd.toLocaleString()} @ ${fmtUsd(p.entryPrice)} → ${p.currentPrice ? fmtUsd(p.currentPrice) : 'unmarked'} · liq ${fmtUsd(p.liquidationPrice)} · PnL ${fmtUsd(p.netPnlUsd ?? 0)} (${fmtPct(p.roePct ?? 0)})`);
    }
  } else if (sub === 'reset') {
    saveState({ version: 1, startingBalance: STARTING_BALANCE, balance: STARTING_BALANCE, positions: [], trades: [], createdAt: new Date().toISOString() });
    console.log(`Paper account reset to virtual $${STARTING_BALANCE.toLocaleString()}.`);
  } else {
    throw new Error('paper subcommand: open | close | list | status | reset');
  }
}

async function cmdBacktest(args) {
  const coin = flag(args, '--coin', 'solana');
  const days = Number(flag(args, '--days', '90'));
  const leverage = Number(flag(args, '--leverage', '1'));
  if (leverage > 3) console.log('⚠ leverage > 3x in a close-only backtest understates liquidation risk (no intraday wicks in free history).');
  console.log(`Fetching ${days}d daily history for ${coin}…`);
  const history = await marketChart(coin, days);
  const closes = history.map((h) => h.price);
  const results = runAllStrategies(closes, { leverage });
  console.log(`\nBacktest ${coin} — ${closes.length} daily closes, ${flag(args, '--leverage', '1')}x leverage, $10,000 start\n`);
  console.log('Strategy      Final equity   Return    Max DD   Sharpe  Trades  Win%  Liqs');
  for (const r of results) {
    console.log(
      `${r.strategy.padEnd(13)} ${fmtUsd(r.finalEquity).padEnd(13)}  ${fmtPct(r.totalReturnPct, 1).padEnd(8)}  ${fmtPct(r.maxDrawdownPct, 1).padEnd(7)}  ${r.sharpe.toFixed(2).padEnd(6)}  ${String(r.trades).padEnd(6)}  ${fmtPct(r.winRatePct, 1).padEnd(5)}  ${r.liquidations}`,
    );
  }
  mkdirSync(DATA, { recursive: true });
  writeFileSync(join(DATA, 'backtest.json'), JSON.stringify({ coin, days, leverage, generatedAt: new Date().toISOString(), results }, null, 2));
  console.log('\nSaved data/backtest.json — regenerate the dashboard to include it.');
}

async function cmdDashboard() {
  const out = buildDashboard();
  console.log(`Dashboard regenerated: ${out}`);
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  try {
    if (!cmd || cmd === 'help') usage();
    else if (cmd === 'radar') await cmdRadar(args);
    else if (cmd === 'check') await cmdCheck();
    else if (cmd === 'drift') await cmdDrift(args);
    else if (cmd === 'paper') await cmdPaper(args);
    else if (cmd === 'backtest') await cmdBacktest(args);
    else if (cmd === 'dashboard') cmdDashboard();
    else if (cmd === 'liq') {
      // quick calculator: node src/cli.js liq <entry> <long|short> <lev>
      const [entry, side, lev] = args;
      console.log(`Liquidation price: ${fmtUsd(liquidationPrice({ entryPrice: Number(entry), leverage: Number(lev), side }))}`);
    } else {
      console.error(`Unknown command: ${cmd}`);
      usage();
      process.exitCode = 1;
    }
  } catch (e) {
    console.error(`Error: ${e.message}`);
    process.exitCode = 1;
  }
}

main();
