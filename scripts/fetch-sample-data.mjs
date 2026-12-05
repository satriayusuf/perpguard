// Regenerates the bundled sample data from LIVE sources. Run before a demo
// or before shipping so the offline fallback is fresh:
//   NODE_USE_ENV_PROXY=1 node scripts/fetch-sample-data.mjs
// Writes:
//   data/sample-radar.json     — full live radar snapshot (served when offline)
//   data/drift-markets.json    — all 86 decoded Drift PerpMarkets (Apr-2026 snapshot
//                               as served by public RPCs from this environment;
//                               labelled with its fetch date)
//   data/sample-history.json  — 90d daily closes for SOL/BTC/ETH (offline backtest)
import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRadar } from '../src/radar.js';
import { fetchDriftMarkets } from '../src/drift.js';
import { marketChart } from '../src/coingecko.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DATA = join(ROOT, 'data');

const radar = await buildRadar({ live: true });
writeFileSync(join(DATA, 'sample-radar.json'), JSON.stringify(radar, null, 2));
console.log(`sample-radar.json: live=${radar.live} markets=${radar.markets.length} extremes=${radar.extremes.length} driftAt=${radar.driftSnapshotAt}`);

const drift = await fetchDriftMarkets();
const slim = {
  fetchedAt: drift.fetchedAt,
  rpcUrl: drift.rpcUrl,
  count: drift.count,
  note: 'On-chain snapshot as served by the public RPC from this build environment. Oracle timestamps show the snapshot date; the freshness field in the radar flags it. Point DRIFT_RPC_URL at a live RPC for fresh accounts.',
  markets: drift.markets.map((m) => {
    const { amm, ...rest } = m;
    return { ...rest, amm: { lastFundingRateRaw: String(amm.lastFundingRate), fundingOracleTwapRaw: String(amm.lastFundingOracleTwap) } };
  }),
};
const bigIntSafe = (v) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x), 2);
writeFileSync(join(DATA, 'drift-markets.json'), bigIntSafe(slim));
console.log(`drift-markets.json: ${drift.count} markets`);

const history = {};
for (const coin of ['solana', 'bitcoin', 'ethereum']) {
  history[coin] = await marketChart(coin, 90);
  console.log(`${coin}: ${history[coin].length} daily closes`);
}
writeFileSync(join(DATA, 'sample-history.json'), JSON.stringify({ fetchedAt: new Date().toISOString(), days: 90, history }, null, 2));
console.log('done.');
