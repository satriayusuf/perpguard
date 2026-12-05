// Drift Protocol PerpMarket decoder + on-chain fetch.
//
// The deployed Drift program's PerpMarket account is 1216 bytes. Its layout
// matches the public Drift IDL (v2.x) EXCEPT PoolBalance, which is 24 bytes
// on-chain (scaled_balance u128 + market_index u16 + 6 padding bytes) instead
// of the 32 bytes in the current IDL. That 8-byte difference is why a naive
// Anchor IDL decode fails on live accounts.
//
// Layout validated 2026-12-05 against CoinGecko history: the SOL-PERP
// account fetched from public RPC decodes to oracle $83.9452 with
// last_oracle_price_twap_ts = 2026-04-01T18:31:47Z, and CoinGecko's hourly
// SOL price for that exact minute is $83.9-84.0. Funding period decodes to
// 3600, order step to 0.01 SOL, mark TWAP to $84.32 — all coherent.
//
// NOTE ON FRESHNESS (2026-12-05): the public RPC endpoints reachable from
// this build environment return a FROZEN snapshot of Drift accounts dated
// 2026-04-01 (verified: two independent fetches 90 minutes apart returned
// byte-identical accounts, while CoinGecko spot SOL had moved to ~$57).
// PerpGuard therefore treats Drift on-chain data as a labelled snapshot and
// verifies freshness on every fetch (see freshnessCheck). Point
// DRIFT_RPC_URL at a live RPC (e.g. Helius) and the same decoder reads fresh
// accounts — no code change needed.

import { createHash } from 'node:crypto';

export const DRIFT_PROGRAM_ID = 'dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH';
// Point DRIFT_RPC_URL at a live RPC (e.g. Helius) for fresh accounts; the
// public endpoints reachable from some sandboxes serve a frozen snapshot.
export const DEFAULT_RPC_URL = process.env.DRIFT_RPC_URL || 'https://api.mainnet-beta.solana.com';
export const PERP_MARKET_ACCOUNT_SIZE = 1216;

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function base58Encode(buf) {
  let n = BigInt('0x' + buf.toString('hex'));
  let s = '';
  while (n > 0n) {
    s = BASE58_ALPHABET[Number(n % 58n)] + s;
    n /= 58n;
  }
  for (const byte of buf) {
    if (byte === 0) s = '1' + s;
    else break;
  }
  return s || '1';
}

/** Anchor account discriminator for `account:PerpMarket`. */
export function perpMarketDiscriminator() {
  return createHash('sha256').update('account:PerpMarket').digest().subarray(0, 8);
}

/**
 * Decode one 1216-byte Drift PerpMarket account buffer into plain fields.
 * Numbers that exceed JS safe integers stay BigInt; prices/rates are also
 * exposed as plain USD decimals.
 */
export function decodePerpMarket(buf, pubkey = null) {
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf);
  if (buf.length !== PERP_MARKET_ACCOUNT_SIZE) {
    throw new Error(`PerpMarket account must be ${PERP_MARKET_ACCOUNT_SIZE} bytes, got ${buf.length}`);
  }
  const i64 = (o) => buf.readBigInt64LE(o);
  const u64 = (o) => buf.readBigUint64LE(o);
  const i128 = (o) => {
    const lo = buf.readBigUint64LE(o);
    const hi = buf.readBigInt64LE(o + 8);
    return hi * (2n ** 64n) + lo;
  };
  const u128 = (o) => {
    const lo = buf.readBigUint64LE(o);
    const hi = buf.readBigUint64LE(o + 8);
    return hi * (2n ** 64n) + lo;
  };

  let o = 8; // discriminator
  const marketPubkey = buf.subarray(o, o + 32).toString('hex');
  o += 32;
  // ---- AMM ----
  const amm = {};
  amm.oracle = buf.subarray(o, o + 32).toString('hex');
  o += 32;
  amm.lastOraclePrice = i64(o); o += 8;
  amm.lastOracleConf = u64(o); o += 8;
  amm.lastOracleDelay = i64(o); o += 8;
  amm.lastOraclePriceTwap = i64(o); o += 8;
  amm.lastOraclePriceTwap5Min = i64(o); o += 8;
  amm.lastOraclePriceTwapTs = i64(o); o += 8;
  amm.baseAssetAmountPerLp = i128(o); o += 16;
  amm.quoteAssetAmountPerLp = i128(o); o += 16;
  // fee_pool: PoolBalance is 24 bytes on-chain (NOT 32 as in the current IDL)
  amm.feePoolScaledBalance = u128(o); o += 16;
  amm.feePoolMarketIndex = buf.readUInt16LE(o); o += 2;
  o += 6; // padding
  amm.baseAssetReserve = u128(o); o += 16;
  amm.quoteAssetReserve = u128(o); o += 16;
  amm.concentrationCoef = u128(o); o += 16;
  amm.minBaseAssetReserve = u128(o); o += 16;
  amm.maxBaseAssetReserve = u128(o); o += 16;
  amm.sqrtK = u128(o); o += 16;
  amm.pegMultiplier = u128(o); o += 16;
  amm.terminalQuoteAssetReserve = u128(o); o += 16;
  amm.baseAssetAmountLong = i128(o); o += 16;
  amm.baseAssetAmountShort = i128(o); o += 16;
  amm.baseAssetAmountWithAmm = i128(o); o += 16;
  amm.baseAssetAmountWithUnsettledLp = i128(o); o += 16;
  amm.maxOpenInterest = u128(o); o += 16;
  amm.quoteAssetAmount = i128(o); o += 16;
  amm.quoteEntryAmountLong = i128(o); o += 16;
  amm.quoteEntryAmountShort = i128(o); o += 16;
  amm.quoteBreakEvenAmountLong = i128(o); o += 16;
  amm.quoteBreakEvenAmountShort = i128(o); o += 16;
  amm.userLpShares = u128(o); o += 16;
  amm.lastFundingRate = i64(o); o += 8;
  amm.lastFundingRateLong = i64(o); o += 8;
  amm.lastFundingRateShort = i64(o); o += 8;
  amm.last24hAvgFundingRate = i64(o); o += 8;
  amm.totalFee = i128(o); o += 16;
  amm.totalMmFee = i128(o); o += 16;
  amm.totalExchangeFee = u128(o); o += 16;
  amm.totalFeeMinusDistributions = i128(o); o += 16;
  amm.totalFeeWithdrawn = u128(o); o += 16;
  amm.totalLiquidationFee = u128(o); o += 16;
  amm.cumulativeFundingRateLong = i128(o); o += 16;
  amm.cumulativeFundingRateShort = i128(o); o += 16;
  amm.totalSocialLoss = u128(o); o += 16;
  amm.askBaseAssetReserve = u128(o); o += 16;
  amm.askQuoteAssetReserve = u128(o); o += 16;
  amm.bidBaseAssetReserve = u128(o); o += 16;
  amm.bidQuoteAssetReserve = u128(o); o += 16;
  amm.lastOracleNormalisedPrice = i64(o); o += 8;
  amm.lastOracleReservePriceSpreadPct = i64(o); o += 8;
  amm.lastBidPriceTwap = u64(o); o += 8;
  amm.lastAskPriceTwap = u64(o); o += 8;
  amm.lastMarkPriceTwap = u64(o); o += 8;
  amm.lastMarkPriceTwap5Min = u64(o); o += 8;
  amm.lastUpdateSlot = u64(o); o += 8;
  amm.lastOracleConfPct = u64(o); o += 8;
  amm.netRevenueSinceLastFunding = i64(o); o += 8;
  amm.lastFundingRateTs = i64(o); o += 8;
  amm.fundingPeriod = i64(o); o += 8;
  amm.orderStepSize = u64(o); o += 8;
  amm.orderTickSize = u64(o); o += 8;
  amm.minOrderSize = u64(o); o += 8;
  amm.mmOracleSlot = u64(o); o += 8;
  amm.volume24h = u64(o); o += 8;
  amm.longIntensityVolume = u64(o); o += 8;
  amm.shortIntensityVolume = u64(o); o += 8;
  amm.lastTradeTs = i64(o); o += 8;
  amm.markStd = u64(o); o += 8;
  amm.oracleStd = u64(o); o += 8;
  amm.lastMarkPriceTwapTs = i64(o); o += 8;
  amm.baseSpread = buf.readUInt32LE(o); o += 4;
  amm.maxSpread = buf.readUInt32LE(o); o += 4;
  amm.longSpread = buf.readUInt32LE(o); o += 4;
  amm.shortSpread = buf.readUInt32LE(o); o += 4;
  amm.mmOraclePrice = i64(o); o += 8;
  amm.maxFillReserveFraction = buf.readUInt16LE(o); o += 2;
  amm.maxSlippageRatio = buf.readUInt16LE(o); o += 2;
  amm.curveUpdateIntensity = buf.readUInt8(o); o += 1;
  amm.ammJitIntensity = buf.readUInt8(o); o += 1;
  amm.oracleSource = buf.readUInt8(o); o += 1;
  amm.lastOracleValid = buf.readUInt8(o) !== 0; o += 1;
  amm.targetBaseAssetAmountPerLp = buf.readInt32LE(o); o += 4;
  amm.perLpBase = buf.readInt8(o); o += 1;
  amm.oracleLowRiskSlotDelayOverride = buf.readInt8(o); o += 1;
  amm.ammSpreadAdjustment = buf.readInt8(o); o += 1;
  amm.oracleSlotDelayOverride = buf.readInt8(o); o += 1;
  amm.mmOracleSequenceId = u64(o); o += 8;
  amm.netUnsettledFundingPnl = i64(o); o += 8;
  amm.quoteAssetAmountWithUnsettledLp = i64(o); o += 8;
  amm.referencePriceOffset = buf.readInt32LE(o); o += 4;
  amm.ammInventorySpreadAdjustment = buf.readInt8(o); o += 1;
  amm.referencePriceOffsetDeadbandPct = buf.readUInt8(o); o += 1;
  o += 2; // padding
  amm.lastFundingOracleTwap = i64(o); o += 8;
  if (o !== 976) throw new Error(`AMM layout drift: ended at ${o}, expected 976`);
  // ---- pnl_pool (24-byte PoolBalance on-chain, like fee_pool) ----
  const pnlPoolScaledBalance = u128(o); o += 16;
  const pnlPoolMarketIndex = buf.readUInt16LE(o); o += 2;
  o += 6; // padding to 1000
  // ---- name ----
  const name = buf.subarray(o, o + 32).toString('utf8').replace(/\0/g, '').trim();
  o += 32;
  // ---- tail ----
  const insuranceClaim = {};
  insuranceClaim.revenueWithdrawSinceLastSettle = i64(o); o += 8;
  insuranceClaim.maxRevenueWithdrawPerPeriod = u64(o); o += 8;
  insuranceClaim.quoteMaxInsurance = u64(o); o += 8;
  insuranceClaim.quoteSettledInsurance = u64(o); o += 8;
  insuranceClaim.lastRevenueWithdrawTs = i64(o); o += 8;
  const unrealizedPnlMaxImbalance = u64(o); o += 8;
  const expiryTs = i64(o); o += 8;
  const expiryPrice = i64(o); o += 8;
  const nextFillRecordId = u64(o); o += 8;
  const nextFundingRateRecordId = u64(o); o += 8;
  const nextCurveRecordId = u64(o); o += 8;
  const imfFactor = buf.readUInt32LE(o); o += 4;
  const unrealizedPnlImfFactor = buf.readUInt32LE(o); o += 4;
  const liquidatorFee = buf.readUInt32LE(o); o += 4;
  const ifLiquidationFee = buf.readUInt32LE(o); o += 4;
  const marginRatioInitial = buf.readUInt32LE(o); o += 4;
  const marginRatioMaintenance = buf.readUInt32LE(o); o += 4;
  const unrealizedPnlInitialAssetWeight = buf.readUInt32LE(o); o += 4;
  const unrealizedPnlMaintenanceAssetWeight = buf.readUInt32LE(o); o += 4;
  // NOTE: bytes show number_of_users (3359 for SOL-PERP) BEFORE
  // number_of_users_with_base (2396) — the deployed order is the reverse
  // of the current IDL's listing; read in deployed order so the subset
  // (with base) is never larger than the total.
  const numberOfUsers = buf.readUInt32LE(o); o += 4;
  const numberOfUsersWithBase = buf.readUInt32LE(o); o += 4;
  const marketIndex = buf.readUInt16LE(o); o += 2;
  const status = buf.readUInt8(o); o += 1;
  const contractType = buf.readUInt8(o); o += 1;
  const contractTier = buf.readUInt8(o); o += 1;
  const pausedOperations = buf.readUInt8(o); o += 1;
  const quoteSpotMarketIndex = buf.readUInt16LE(o); o += 2;
  const feeAdjustment = buf.readInt16LE(o); o += 2;
  // o is now 1170; the remaining 46 bytes are fuel-boost / pool / padding
  // fields the radar does not need. The offsets above are the ones the
  // radar relies on, and they are covered by test/drift.test.js.
  if (o !== 1170) throw new Error(`PerpMarket tail layout drift: ended at ${o}, expected 1170`);

  // ---- derived, trader-friendly values ----
  // Funding-rate units (from the Drift SDK, math/market.ts getLastFundingBasis):
  // the stored lastFundingRate is NOT a dimensionless rate — it is the funding
  // payment per 1 base asset, in quote-precision units. The dimensionless
  // per-period rate is raw * PRICE_PRECISION / lastFundingOracleTwap, in
  // FUNDING_RATE_PRECISION (1e9) units. Dividing by 1e9 gives the rate.
  // (Naively dividing the raw value by 1e9 gives nonsense: SOL would read
  // -0.10%/h and BTC -55%/h; the correct conversion gives -0.0012%/h and
  // -0.0008%/h, consistent with the tiny mark-oracle gaps on 2026-04-01.)
  const fundingOracleTwap = Number(amm.lastFundingOracleTwap);
  const toFundingRate = (raw) =>
    fundingOracleTwap > 0 ? (Number(raw) * 1e6) / fundingOracleTwap / 1e9 : null;
  const oraclePrice = Number(amm.lastOraclePrice) / 1e6;
  const markPrice = Number(amm.lastMarkPriceTwap) / 1e6;
  const fundingRate = toFundingRate(amm.lastFundingRate); // per funding period
  const fundingRate24hAvg = toFundingRate(amm.last24hAvgFundingRate);
  const longOi = Number(amm.baseAssetAmountLong) / 1e9;
  const shortOi = Math.abs(Number(amm.baseAssetAmountShort)) / 1e9;
  const volume24hUsd = Number(amm.volume24h) / 1e6;
  const openInterestUsd = (longOi + shortOi) * oraclePrice;
  const longShortRatio = shortOi > 0 ? longOi / shortOi : null;

  return {
    pubkey,
    marketPubkey,
    name,
    marketIndex,
    status, // 0 = initialised, 1 = active, 2 = reduce-only, 3 = expired, 4 = paused...
    contractType,
    oraclePrice,
    markPrice,
    oracleTwap: Number(amm.lastOraclePriceTwap) / 1e6,
    oracleTwap5Min: Number(amm.lastOraclePriceTwap5Min) / 1e6,
    oracleUpdatedAt: new Date(Number(amm.lastOraclePriceTwapTs) * 1000).toISOString(),
    fundingRate, // per period (fundingPeriod seconds)
    fundingRate24hAvg,
    fundingPeriodSeconds: Number(amm.fundingPeriod),
    lastFundingAt: new Date(Number(amm.lastFundingRateTs) * 1000).toISOString(),
    longOi,
    shortOi,
    openInterestUsd,
    longShortRatio,
    volume24hUsd,
    maxOpenInterestUsd: Number(amm.maxOpenInterest) / 1e9 * oraclePrice,
    lastUpdateSlot: amm.lastUpdateSlot,
    marginRatioInitial: marginRatioInitial / 1e4,
    marginRatioMaintenance: marginRatioMaintenance / 1e4,
    numberOfUsers,
    numberOfUsersWithBase,
    expiryTs: Number(expiryTs),
    amm, // raw decoded fields for power users
    pnlPoolScaledBalance,
    pnlPoolMarketIndex,
    unrealizedPnlMaxImbalance,
    _decodedAt: new Date().toISOString(),
  };
}

async function rpcCall(rpcUrl, method, params, timeoutMs = 30000) {
  const res = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`RPC ${method} HTTP ${res.status}`);
  const json = await res.json();
  if (json.error) throw new Error(`RPC ${method}: ${json.error.message}`);
  return json.result;
}

/** Fetch every Drift PerpMarket account and decode it. Returns { slot, markets, fetchedAt }. */
export async function fetchDriftMarkets(rpcUrl = DEFAULT_RPC_URL) {
  const disc = base58Encode(perpMarketDiscriminator());
  const result = await rpcCall(rpcUrl, 'getProgramAccounts', [
    DRIFT_PROGRAM_ID,
    { encoding: 'base64', filters: [{ memcmp: { offset: 0, bytes: disc } }] },
  ], 60000);
  const accounts = result?.value ?? result ?? [];
  const markets = accounts
    .map((a) => {
      try {
        return decodePerpMarket(Buffer.from(a.account.data[0], 'base64'), a.pubkey);
      } catch (e) {
        return { pubkey: a.pubkey, name: '(undecodable)', error: e.message };
      }
    })
    .filter((m) => !m.error)
    .sort((a, b) => b.openInterestUsd - a.openInterestUsd);
  return {
    slot: result?.context?.slot ?? null,
    fetchedAt: new Date().toISOString(),
    rpcUrl,
    count: markets.length,
    markets,
  };
}

/** Current chain slot (liveness probe). */
export async function fetchSlot(rpcUrl = DEFAULT_RPC_URL) {
  return rpcCall(rpcUrl, 'getSlot', []);
}

/**
 * Freshness check: compare the Drift oracle price in a decoded market
 * against a live reference price (e.g. CoinGecko spot). Returns an object
 * with a verdict — 'fresh' when within tolerance, 'stale' otherwise.
 * A stale verdict means the RPC is serving old state: do NOT present the
 * Drift numbers as live.
 */
export function freshnessCheck(decodedMarket, referencePriceUsd, tolerancePct = 2) {
  const driftPrice = decodedMarket.oraclePrice;
  const diffPct = ((driftPrice - referencePriceUsd) / referencePriceUsd) * 100;
  const ageMs = Date.now() - new Date(decodedMarket.oracleUpdatedAt).getTime();
  return {
    market: decodedMarket.name,
    driftOraclePrice: driftPrice,
    referencePrice: referencePriceUsd,
    diffPct: Number(diffPct.toFixed(2)),
    oracleUpdatedAt: decodedMarket.oracleUpdatedAt,
    ageHours: Number((ageMs / 3_600_000).toFixed(1)),
    verdict: Math.abs(diffPct) <= tolerancePct && ageMs < 24 * 3_600_000 ? 'fresh' : 'stale',
  };
}
