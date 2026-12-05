# PerpGuard — demo script (≤ 3 minutes)

Goal of the demo: a perps trader watches this and thinks "I would open this every morning before trading". Show the risk read, then the trade, then the proof it works. Run everything live; the sample data is only a fallback.

Total: ~2 min 45 s. Commands assume the repo root and `NODE_USE_ENV_PROXY=1` on this VM (proxy env vars are needed for Node fetches here).

## 0:00–0:20 — The problem (radar)

```bash
node src/cli.js radar
```

Say: "It's a crash day — SOL is down 13% in 24 hours. PerpGuard scores every major perp for liquidation risk." Point at the output: **SOL 95 Extreme, max leverage 3x**; BTC/ETH High. "The score is funding, basis, volatility and long/short imbalance — the drivers are printed, not a black box."

## 0:20–0:50 — The data is real (check)

```bash
node src/cli.js check
```

Say: "Every number is verified against a second source." Point at: CoinGecko live (300 contracts), Solana RPC slot, and the Drift freshness line — "the public RPC serves a frozen April snapshot, so PerpGuard flags it STALE instead of pretending it's live. That honesty is a feature — bad data kills traders."

Then one line:

```bash
node src/cli.js drift --limit 5
```

Say: "And the Drift numbers come straight from chain — decoded PerpMarket accounts, oracle, funding, long/short open interest. No API key, no Drift REST dependency."

## 0:50–1:40 — Paper trade the read

The radar says SOL is Extreme, max 3x. Show discipline — small size, low leverage:

```bash
node src/cli.js paper open SOL short 3 1500
node src/cli.js paper status
```

Say: "Virtual $10,000. Short SOL, 3x, $1,500 notional — inside the suggested max leverage. Liquidation price is printed before you commit." Point at the liquidation price and the free-balance line.

Then: "And if you're wrong, the math is exact:"

```bash
node src/cli.js liq 57.79 long 5
```

## 1:40–2:25 — Backtest: does the read make money?

```bash
node src/cli.js backtest --coin solana --days 90
```

Say: "Same read, tested on 90 days of real SOL history — a market that fell 52%. Buy-and-hold lost 52%. The trend-short strategy that follows the same signal the radar uses gained 51%. All four strategies are shown — nothing cherry-picked — and the limits are stated: liquidation is checked on daily closes only, no intraday wicks in free data."

## 2:25–2:45 — Dashboard (the daily habit)

```bash
node src/cli.js dashboard
# open dashboard/index.html
```

Say: "Everything lands in one static page — radar, funding extremes, Drift snapshot with freshness, your paper portfolio, backtest. No server. This is the page a trader bookmarks." Close on the STALE badge: "and when data goes stale, it says so."

## If the network is down

```bash
node src/cli.js radar --offline
```

Say: "Bundled sample data — a real snapshot from this morning — so the demo still runs. The dashboard is labelled SAMPLE DATA, never silently stale."

## Fallback lines (if a command fails live)

- CoinGecko 429 (shared-IP rate limit): "Free tier, shared IP — the client retries with backoff; run `check` again in a minute."
- Drift RPC slow: "The radar still completes on CoinGecko data and marks Drift as unavailable."
