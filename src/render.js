// Static HTML dashboard generator — reads data/radar.json (+ paper.json and
// backtest.json when present) and writes a single self-contained HTML file.
// No server, no JS framework, no external assets: open dashboard/index.html
// in any browser, or serve the dashboard/ folder statically.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadState, portfolioSummary } from './paper.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const fmtUsd = (n, dp = 2) =>
  n == null || !Number.isFinite(n) ? '—' : '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
const fmtPct = (n, dp = 2) => (n == null || !Number.isFinite(n) ? '—' : `${n >= 0 ? '+' : ''}${n.toFixed(dp)}%`);
const fmtFunding = (n) => (n == null || !Number.isFinite(n) ? '—' : `${(n * 100).toFixed(4)}%`);

function bandClass(band) {
  return { Calm: 'calm', Watch: 'watch', High: 'high', Extreme: 'extreme', Unknown: '' }[band] ?? '';
}

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function renderDashboard({ radar, paper, backtest }) {
  const liveBadge = radar.live
    ? '<span class="badge live">● LIVE</span>'
    : '<span class="badge sample">● SAMPLE DATA (offline)</span>';
  const marketRows = (radar.markets ?? []).map((m) => {
    const r = m.risk ?? {};
    const drift = m.drift;
    const driftCell = drift
      ? drift.freshness?.verdict === 'fresh'
        ? `${fmtUsd(drift.oraclePrice)} · funding ${fmtFunding(drift.fundingRate)}`
        : `${fmtUsd(drift.oraclePrice)} · <span class="stale">snapshot ${esc(drift.oracleUpdatedAt.slice(0, 10))} — STALE</span>`
      : '—';
    return `<tr>
      <td><strong>${esc(m.symbol)}</strong></td>
      <td>${fmtUsd(m.price)}</td>
      <td>${fmtPct(m.change24hPct)}</td>
      <td>${fmtFunding(m.avgFundingRate)}</td>
      <td>${m.basisPct == null ? '—' : fmtPct(m.basisPct)}</td>
      <td>${fmtUsd(m.openInterestUsd, 0)}</td>
      <td><span class="pill ${bandClass(r.band)}">${r.score ?? '—'} · ${esc(r.band ?? 'Unknown')}</span></td>
      <td>${r.suggestedMaxLeverage ? `≤ ${r.suggestedMaxLeverage}x` : '—'}</td>
      <td>${driftCell}</td>
    </tr>`;
  }).join('\n');

  const extremeRows = (radar.extremes ?? []).map((e) => `<tr>
      <td>${esc(e.exchange)}</td><td><strong>${esc(e.symbol)}</strong></td>
      <td>${fmtFunding(e.fundingRate)}</td><td>${fmtPct(e.dailyPct, 1)} / day</td>
      <td>${fmtUsd(e.price)}</td><td>${fmtPct(e.change24hPct)}</td>
    </tr>`).join('\n');

  const driftRows = (radar.markets ?? [])
    .filter((m) => m.drift)
    .map((m) => {
      const d = m.drift;
      return `<tr>
        <td><strong>${esc(d.name)}</strong></td>
        <td>${fmtUsd(d.oraclePrice)}</td>
        <td>${fmtFunding(d.fundingRate)}</td>
        <td>${d.longOi?.toLocaleString('en-US', { maximumFractionDigits: 0 })} / ${d.shortOi?.toLocaleString('en-US', { maximumFractionDigits: 0 })}</td>
        <td>${d.longShortRatio ? d.longShortRatio.toFixed(2) : '—'}</td>
        <td>${fmtUsd(d.volume24hUsd, 0)}</td>
        <td>${esc(d.oracleUpdatedAt.slice(0, 10))}</td>
        <td>${d.freshness ? `<span class="${d.freshness.verdict === 'fresh' ? 'fresh' : 'stale'}">${d.freshness.verdict.toUpperCase()} (${fmtPct(d.freshness.diffPct)} vs spot)</span>` : '—'}</td>
      </tr>`;
    }).join('\n');

  const paperSection = paper ? (() => {
    const posRows = (paper.openPositions ?? []).map((p) => `<tr>
        <td>${esc(p.id)}</td><td><strong>${esc(p.symbol)}</strong></td><td>${esc(p.side)}</td>
        <td>${p.leverage}x</td><td>${fmtUsd(p.notionalUsd, 0)}</td><td>${fmtUsd(p.entryPrice)}</td>
        <td>${p.currentPrice ? fmtUsd(p.currentPrice) : '—'}</td><td>${fmtUsd(p.liquidationPrice)}</td>
        <td>${p.netPnlUsd != null ? fmtUsd(p.netPnlUsd) : '—'}</td>
      </tr>`).join('\n') || '<tr><td colspan="9">No open positions — run <code>perpguard paper open …</code></td></tr>';
    return `<section>
      <h2>Paper portfolio — virtual $10,000</h2>
      <p>Equity <strong>${fmtUsd(paper.equity)}</strong> · balance ${fmtUsd(paper.balance)} · locked margin ${fmtUsd(paper.lockedMargin)} · unrealised ${fmtUsd(paper.unrealisedPnlUsd)} · realised ${fmtUsd(paper.realisedPnlUsd)} · total return ${fmtPct(paper.totalReturnPct)} · closed trades ${paper.closedTrades} (${paper.wins} wins)</p>
      <table><thead><tr><th>ID</th><th>Symbol</th><th>Side</th><th>Lev</th><th>Notional</th><th>Entry</th><th>Mark</th><th>Liq. price</th><th>Net PnL</th></tr></thead><tbody>${posRows}</tbody></table>
    </section>`;
  })() : '';

  const backtestSection = backtest ? (() => {
    const rows = (backtest.results ?? []).map((r) => `<tr>
        <td><strong>${esc(r.strategy)}</strong></td><td>${r.leverage}x</td>
        <td>${fmtUsd(r.finalEquity)}</td><td>${fmtPct(r.totalReturnPct)}</td>
        <td>${fmtPct(r.maxDrawdownPct)}</td><td>${r.sharpe}</td>
        <td>${r.trades}</td><td>${fmtPct(r.winRatePct, 1)}</td><td>${r.liquidations}</td>
      </tr>`).join('\n');
    return `<section>
      <h2>Backtest — ${esc(backtest.coin)} (${backtest.days} days, daily closes)</h2>
      <p>Strategies trade at the daily close; liquidation checked on closes only (no intraday wicks in free history — see README).</p>
      <table><thead><tr><th>Strategy</th><th>Lev</th><th>Final equity</th><th>Return</th><th>Max DD</th><th>Sharpe</th><th>Trades</th><th>Win rate</th><th>Liqs</th></tr></thead><tbody>${rows}</tbody></table>
    </section>`;
  })() : '';

  const errors = (radar.errors ?? []).length
    ? `<p class="warn">⚠ ${esc(radar.errors.join(' · '))}</p>` : '';

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>PerpGuard — Solana Perps Liquidation-Risk Radar</title>
<style>
  body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#0d1117;color:#e6edf3;margin:0;padding:24px;line-height:1.5}
  h1{font-size:26px;margin:0 0 4px} h2{font-size:19px;margin-top:32px;border-bottom:1px solid #30363d;padding-bottom:6px}
  p.muted{color:#8b949e} .warn{color:#f0883e} .stale{color:#f0883e;font-weight:600} .fresh{color:#3fb950;font-weight:600}
  .badge{font-size:12px;padding:2px 8px;border-radius:10px;font-weight:700}
  .badge.live{background:#238636;color:#fff} .badge.sample{background:#9e6a03;color:#fff}
  table{border-collapse:collapse;width:100%;margin-top:8px;font-size:14px}
  th,td{border:1px solid #30363d;padding:7px 10px;text-align:left}
  th{background:#161b22} tr:nth-child(even){background:#161b22}
  .pill{padding:2px 9px;border-radius:12px;font-weight:700;font-size:13px}
  .pill.calm{background:#238636;color:#fff}.pill.watch{background:#9e6a03;color:#fff}
  .pill.high{background:#da3633;color:#fff}.pill.extreme{background:#82071e;color:#fff}
  code{background:#161b22;padding:1px 5px;border-radius:4px}
  footer{margin-top:36px;color:#8b949e;font-size:13px}
</style></head><body>
<h1>🛡 PerpGuard — Solana Perps Liquidation-Risk Radar</h1>
<p class="muted">Generated ${esc(radar.generatedAt)} ${liveBadge} · Drift snapshot: ${esc(radar.driftSnapshotAt ?? 'n/a')} (${radar.driftMarketsTotal ?? 0} markets decoded on-chain)</p>
${errors}
<section><h2>Risk radar — BTC / SOL / ETH perps</h2>
<p class="muted">Score 0–100 from funding (30%), basis (15%), volatility (30%), long/short imbalance (25%). Higher = closer to a liquidation cascade. Suggested max leverage follows the score.</p>
<table><thead><tr><th>Coin</th><th>Price</th><th>24h</th><th>Avg funding</th><th>Basis</th><th>Open interest</th><th>Risk score</th><th>Max lev</th><th>Drift oracle / funding</th></tr></thead>
<tbody>${marketRows}</tbody></table></section>
<section><h2>Funding extremes — liquidation watchlist</h2>
<p class="muted">Most extreme funding rates across all tracked perpetual contracts (CoinGecko, live). Crowded shorts pay crowded longs here — and vice versa.</p>
<table><thead><tr><th>Exchange</th><th>Contract</th><th>Funding / period</th><th>Cost / day</th><th>Price</th><th>24h</th></tr></thead>
<tbody>${extremeRows}</tbody></table></section>
<section><h2>Drift Protocol — on-chain snapshot</h2>
<p class="muted">Decoded directly from Drift PerpMarket accounts via Solana RPC (1216-byte layout, validated against CoinGecko history). Public RPCs reachable from this build environment serve a frozen 2026-04-01 snapshot — the freshness column says so honestly. Point DRIFT_RPC_URL at a live RPC for fresh accounts.</p>
<table><thead><tr><th>Market</th><th>Oracle</th><th>Funding / h</th><th>Long / Short OI</th><th>L/S ratio</th><th>24h volume</th><th>Oracle as of</th><th>Freshness</th></tr></thead>
<tbody>${driftRows}</tbody></table></section>
${paperSection}
${backtestSection}
<footer>PerpGuard 0.1.0 — paper trading only. Not financial advice. Data: CoinGecko public API (live), Drift Protocol on-chain accounts (snapshot), Solana RPC. Built for the Solana Perps &amp; Prediction Markets Hackathon, Dec 2026.</footer>
</body></html>`;
}

export function buildDashboard({ outPath } = {}) {
  const radarPath = join(ROOT, 'data', 'radar.json');
  const radar = JSON.parse(readFileSync(existsSync(radarPath) ? radarPath : SAMPLE_PATH, 'utf8'));
  const paperPath = join(ROOT, 'data', 'paper.json');
  const backtestPath = join(ROOT, 'data', 'backtest.json');
  const backtest = existsSync(backtestPath) ? JSON.parse(readFileSync(backtestPath, 'utf8')) : null;
  // Mark the paper portfolio to the radar's live prices for the dashboard.
  let paperSummary = null;
  if (existsSync(paperPath)) {
    const state = loadState(paperPath);
    const priceMap = Object.fromEntries((radar.markets ?? []).map((m) => [m.symbol, m.price]));
    paperSummary = portfolioSummary(state, priceMap);
  }
  const html = renderDashboard({ radar, paper: paperSummary, backtest });
  const out = outPath ?? join(ROOT, 'dashboard', 'index.html');
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, html);
  return out;
}
