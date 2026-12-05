# 🛡 PerpGuard — Solana Perps Liquidation-Risk Radar

**A liquidation-risk radar + paper-trading simulator that a real perps trader would actually use.**

PerpGuard watches Solana perps (Drift Protocol first) and answers the one question that matters before you open a leveraged position: **how close is this market to a liquidation cascade?** It combines live funding rates, basis, open-interest imbalance and volatility into one explainable 0–100 risk score — then lets you practice trading that read with a virtual $10,000 and backtest it on real history.

Built for the **Solana Perps and Prediction Markets Hackathon** (Dec 2026). No server, no API keys, no wallet, no transactions — paper trading only.

## What it does

| Feature | How it works |
|---|---|
| **Live risk radar** | CoinGecko derivatives feed (funding, basis, OI, 24h change) for BTC/SOL/ETH perps + a composite risk score with documented weights and drivers |
| **Drift on-chain decoder** | Reads Drift `PerpMarket` accounts straight from Solana RPC and decodes oracle price, funding rate, long/short OI, volume — with a hand-verified 1216-byte layout (see below) |
| **Freshness check** | Every Drift snapshot is checked against CoinGecko spot; stale data is labelled STALE, never presented as live |
| **Paper trading** | Virtual $10,000, long/short with 1–20x leverage, real liquidation-price math, funding settlements, PnL/ROE tracking, liquidation settlement |
| **Backtester** | 4 strategies (hold / trend / trend-short / mean-revert) over CoinGecko daily history, reported side by side with return, max drawdown, Sharpe, win rate |
| **Static dashboard** | One self-contained `dashboard/index.html`, regenerated from JSON — open it in a browser, no server needed |

## Quick start

```bash
node --version   # needs Node 20+
npm run radar    # fetch live data, score markets, regenerate dashboard
open dashboard/index.html

node src/cli.js check     # health-check every data source
node src/cli.js drift --limit 10   # decoded Drift markets from chain
node src/cli.js paper open SOL long 5 2000   # virtual long, 5x, $2k notional
node src/cli.js paper status
node src/cli.js paper close <id>
node src/cli.js backtest --coin solana --days 90
node src/cli.js liq 57.79 long 5   # liquidation price calculator
```

No install step: zero dependencies, Node's built-in test runner only.

## The risk score (0–100)

```
score = 0.30 × funding    + 0.15 × basis
      + 0.30 × volatility + 0.25 × imbalance
```

- **funding** — |funding rate| per period. 0.10%/period scores 50, 0.20%+ scores 100. Extreme funding = one side paying hard to hold = crowded trade.
- **basis** — |mark − index| / index. 0.5% scores 100. Wide basis snaps back violently.
- **volatility** — |24h change| (15% = 100), or realised vol when history is available.
- **imbalance** — |long − short| / (long + short) open interest. A one-sided book liquidates one-sidedly.

Bands: **0–25 Calm · 25–50 Watch · 50–75 High · 75–100 Extreme**. Suggested max leverage follows the band (20x / 10x / 5x / 3x). Missing components are dropped and the remaining weights renormalised, so a market with only CoinGecko data still gets a fair score (coverage % is shown).

## The Drift decoder — verified, not assumed

Drift's public REST API is unreachable from several sandboxes, so PerpGuard reads the chain directly: `getProgramAccounts` on the Drift program with the `PerpMarket` discriminator, then decodes the 1216-byte accounts by hand.

Two things the official IDL gets wrong for the deployed program, found by decoding real accounts and cross-checking every field:

1. **`PoolBalance` is 24 bytes on-chain, not 32** (scaled_balance u128 + market_index u16 + 6 padding). The current IDL's 32-byte version shifts every later field by 8 and makes Anchor's IDL decode fail.
2. **The stored funding rate is not a dimensionless rate.** It is the funding payment per 1 base asset (quote-precision units). The dimensionless per-period rate is `raw × PRICE_PRECISION / lastFundingOracleTwap / FUNDING_RATE_PRECISION` (from the SDK's `getLastFundingBasis`). Dividing the raw value by 1e9 gives nonsense: SOL would read −0.10%/h and BTC −55%/h; the correct conversion gives −0.0012%/h and −0.0008%/h.

Verification (2026-12-05): the SOL-PERP account decodes to oracle **$83.9452** with `lastOraclePriceTwapTs = 2026-04-01T18:31:47Z`, and CoinGecko's hourly SOL price for that exact minute is $83.9–84.0. Funding period decodes to 3600, order step to 0.01 SOL, margins to 5%/3% — all coherent. The decoder test pins these values (`test/drift.test.js`).

## Data honesty: the frozen-RPC problem

While building this, I found that the public Solana RPC endpoints reachable from this environment return a **frozen Drift snapshot dated 2026-04-01** (two fetches 90 minutes apart returned byte-identical accounts, while CoinGecko spot SOL had moved to ~$57). PerpGuard does not hide that:

- `perpguard check` reports the freshness verdict per market (oracle price vs CoinGecko spot, oracle age in hours).
- The radar and dashboard label Drift numbers **STALE** with the snapshot date whenever the oracle disagrees with spot by > 2%.
- The live risk score uses CoinGecko data (verified live) and only uses Drift long/short imbalance when the snapshot is fresh.
- Set `DRIFT_RPC_URL` to a live RPC (e.g. Helius) and the same decoder reads fresh accounts — no code change needed.

Pyth Hermes price endpoints return `unauthorized` from this environment, so Pyth is not used. CoinGecko is the live source throughout.

## Paper trading

- Virtual $10,000 bankroll, persisted in `data/paper.json` (plain JSON, human-readable).
- `paper open SYM long|short LEV NOTIONAL [--price P]` — price defaults to live CoinGecko spot.
- Liquidation price uses isolated-margin math with 1% maintenance margin: long `entry × (1 − 1/lev + 0.01)`, short mirrored.
- `paper status` marks positions to live prices, settles liquidations, and shows equity / return / win rate.
- `paper close ID` realises PnL (net of funding paid) and unlocks margin.
- Funding can be applied per period with the engine's `applyFunding` (longs pay when the rate is positive).

## Backtester — honest limits

- Strategies trade at the daily close, one position at a time, full equity per trade.
- Liquidation is checked on daily closes only — free CoinGecko history has no intraday high/low, so intraday wicks are **not** simulated. The CLI warns at leverage > 3x, and the README and dashboard say so.
- All four strategies are always reported side by side; nothing is cherry-picked. On SOL's last 90 days (a −52% drawdown), hold lost −52.4% while trend-short gained +51.5% — the tool shows both.

## Project layout

```
src/
  math.js        liquidation price, PnL, margin, funding, vol, drawdown
  drift.js       Drift PerpMarket decoder + RPC fetch + freshness check
  coingecko.js   CoinGecko public API (spot, derivatives, history)
  risk.js        composite liquidation-risk score
  paper.js       paper-trading engine (positions, funding, settlement)
  backtest.js    4-strategy backtester on daily closes
  radar.js       snapshot builder (live + Drift snapshot + scores)
  render.js      static HTML dashboard generator
  cli.js         CLI: radar, check, drift, paper, backtest, dashboard, liq
test/            node:test suites (unit + live smoke)
  fixtures/      real Drift account bytes (SOL/BTC-PERP, 2026-04-01 snapshot)
data/
  sample-radar.json    live radar snapshot (offline fallback)
  drift-markets.json   all 86 decoded Drift markets
  sample-history.json  90d daily closes, SOL/BTC/ETH
  radar.json           latest live radar (regenerated)
  backtest.json        latest backtest (regenerated)
  paper.json           demo paper-trading state
dashboard/index.html   generated static dashboard
```

## Tests

```bash
npm test          # unit (57) + live smoke (6)
npm run test:unit # unit only, no network
npm run test:live # live smoke: CoinGecko, Solana RPC, Drift on-chain
```

Unit tests pin real decoded values (SOL-PERP oracle $83.9452, funding −0.0012%/h, margins 5%/3%). Live tests assert reachability and sane shapes, not specific prices.

## What's new (built during the hackathon)

- Drift `PerpMarket` decoder with the corrected 24-byte `PoolBalance` layout and the correct funding-rate unit conversion (both verified against CoinGecko history).
- Composite liquidation-risk score with documented weights, drivers and suggested max leverage.
- Paper-trading engine with liquidation-price math, funding settlement and liquidation handling.
- 4-strategy backtester with honest close-only liquidation limits.
- Static dashboard + offline sample data so the demo works even if an API is briefly down.
- Freshness checking: the tool detects and labels stale on-chain data instead of presenting it as live.

## Limitations (stated plainly)

- Public RPCs serve a frozen Drift snapshot from this environment (see above); live Drift funding needs `DRIFT_RPC_URL` pointed at a fresh RPC.
- Backtest liquidation is close-only (no intraday wicks in free history).
- Risk radar covers BTC/SOL/ETH perps; the derivatives feed pages at 300 contracts.
- Paper trading only — nothing here trades real money or touches a chain.

## License

MIT — see LICENSE.
