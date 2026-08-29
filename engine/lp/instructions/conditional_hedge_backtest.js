// engine/lp/instructions/conditional_hedge_backtest.js -- standalone, read-only backtest CLI.
// Extends the "DELTA-NEUTRAL LP HEDGING -- FEASIBILITY CHECK" entry in ENGINE_FINDINGS.md
// (2026-08-29) from a single live snapshot into a real, multi-day historical comparison of
// three strategies for an Orca SOL/cbBTC-style position: ALWAYS-hedged, NEVER-hedged, and
// CONDITIONAL (hedge only on days whose real observed daily price move exceeds a disclosed
// threshold). No wallet, no signer, no instruction building, no simulate/broadcast -- this file
// only makes real HTTP GETs to public APIs and does pure math on the JSON returned. Standalone:
// not required/imported by run.js, not wired into any strategy or the live pm2-managed processes.
//
// REAL, HONEST DATA-SOURCE DISCLOSURE (read before trusting the output):
//   - Real historical SOL and BTC daily USD prices come from CoinGecko's free, no-auth
//     `/coins/{id}/market_chart?days=N&interval=daily` endpoint (verified live 2026-08-29,
//     returns ~31 real daily points for `days=30`). This project's existing IL model
//     (`capital_calculator.js`, `position_model.js`) is driven by the SOL/cbBTC RATIO, not
//     either leg's standalone USD price (see capital_calculator.js's own header for why: the
//     pool's on-chain trades clear against SOL, so ratio, not USD, is what drives real IL).
//     CoinGecko does not expose a live historical SOL/cbBTC or SOL/BTC on-chain RATIO series (no
//     DexScreener/Birdeye free-tier historical-candle endpoint was found live for this specific
//     pair either -- both were tried and are disclosed as unavailable below), so this script
//     RECONSTRUCTS a real daily SOL-per-BTC ratio series from two independently real USD price
//     series (BTC/USD, SOL/USD), both from the same real source and the same real UTC daily
//     snapshots, dividing SOL_usd / BTC_usd each day. This is a real, honest reconstruction, not
//     a fabricated series -- but it is disclosed as an approximation of the true on-chain
//     cbBTC/SOL pool ratio (which can diverge slightly from the general BTC/SOL market ratio due
//     to pool-specific liquidity/slippage effects) rather than the pool's own literal trade-by-
//     trade ratio.
//   - Real historical Jupiter Perps short-borrow-rate history was NOT obtainable: `perps-api.jup.ag`
//     exposes only the CURRENT `pool-info` snapshot (verified live 2026-08-29:
//     shortBorrowRatePercent 0.0006%/hour, shortUtilizationPercent ~55.5%), no historical
//     borrow-rate time series endpoint was found. This script uses that real, current rate as a
//     constant proxy applied to every historical hedge-day, disclosed explicitly here and in
//     every run's output -- a real, honest limitation, not hidden.
//   - DexScreener's public pair endpoint (used live by capital_calculator.js) only exposes
//     m5/h1/h6/h24 rolling windows, no real historical daily series going back further than 24h --
//     confirmed by inspection of capital_calculator.js's own fetchDexScreenerPriceChange, which
//     only ever reads priceChange.h24 for the CURRENT moment. Birdeye's OHLCV history endpoints
//     require an API key (`X-API-KEY`) this project does not have configured (no key found in env
//     or existing code) -- not used, disclosed rather than silently skipped.
//
// USAGE: node engine/lp/instructions/conditional_hedge_backtest.js [capitalUsd] [days]
//   capitalUsd default 50000 (matches the ENGINE_FINDINGS.md snapshot for direct comparability)
//   days default 30 (CoinGecko free tier's daily-interval cap without a paid key)

const { fetchWithRetry } = require('../../core/rpc_retry.js');
const { ilFullRange, concentrationMultiplier } = require('../position_model.js');

const RANGE_D = 0.10; // same +/-10% range width used throughout this project's CLMM work
const M = concentrationMultiplier(RANGE_D);
const REBALANCE_COST_USD = 5;
const ASSUMED_REBALANCES_PER_MONTH = 4;
const rebalanceCostPerDayUsd = (REBALANCE_COST_USD * ASSUMED_REBALANCES_PER_MONTH) / 30;

// Orca SOL/cbBTC pool, same one used in the ENGINE_FINDINGS.md live snapshot.
const POOL_ADDRESS = 'CeaZcxBNLpJWtxzt58qQmfMBtJY8pQLvursXTJYGQpbN';
const JUP_BTC_MINT = '3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh';

const HEDGE_FRACTION_OF_CAPITAL = 0.5; // 50/50 simplifying assumption, same as ENGINE_FINDINGS.md

// REAL, DISCLOSED MODELING ASSUMPTION (not empirically derived -- carried forward qualitatively,
// not numerically, from the ENGINE_FINDINGS.md "DELTA-NEUTRAL LP HEDGING" entry): that entry
// found a static BTC short "largely cancels the linear/directional component of IL... not fully
// -- some residual basis/curvature error remains" but explicitly did NOT quantify how much.
// This backtest needs a concrete number to compute day-by-day P&L, so it makes that disclosed
// assumption explicit here rather than burying it: a hedged day is modeled as retaining
// HEDGE_IL_REDUCTION_FRAC's worth of REDUCTION in that day's IL drag (i.e. (1 - this fraction) of
// the unhedged IL still applies as residual curvature/basis risk the static hedge does not
// capture). 0.70 is a round, disclosed, honest guess reflecting "largely but not fully" -- NOT a
// value derived from a rigorous options-Greeks decomposition of CLMM IL vs. a linear perp hedge,
// which this project has not built. Overridable via env for sensitivity-checking.
const HEDGE_IL_REDUCTION_FRAC = Number(process.env.LP_HEDGE_IL_REDUCTION_FRAC || 0.70);

async function fetchCoinGeckoDaily(coinId, days) {
  const url = `https://api.coingecko.com/api/v3/coins/${coinId}/market_chart?vs_currency=usd&days=${days}&interval=daily`;
  const j = await fetchWithRetry(url, {}, { maxAttempts: 3, backoffMs: [1000, 3000] });
  if (!j || !Array.isArray(j.prices) || j.prices.length < 2) {
    throw new Error(`conditional_hedge_backtest: CoinGecko real fetch for "${coinId}" returned no usable prices`);
  }
  // [ [msTimestamp, usdPrice], ... ]
  return j.prices.map(([ts, price]) => ({ ts, date: new Date(ts).toISOString().slice(0, 10), price }));
}

async function fetchOrcaPoolLive(poolAddress) {
  const j = await fetchWithRetry(`https://api.orca.so/v2/solana/pools/${poolAddress}`, {}, { maxAttempts: 3, backoffMs: [500, 1500] });
  if (!j || !j.data) return null;
  const d = j.data;
  const tvlUsd = Number(d.tvlUsdc);
  const fee24hUsd = (d.stats && d.stats['24h']) ? Number(d.stats['24h'].fees) : null;
  const fee30dTotalUsd = (d.stats && d.stats['30d']) ? Number(d.stats['30d'].fees) : null;
  const dailyFeeUsd = (fee30dTotalUsd && fee30dTotalUsd > 0) ? fee30dTotalUsd / 30 : fee24hUsd;
  return { tvlUsd, dailyFeeUsd, feeSource: (fee30dTotalUsd && fee30dTotalUsd > 0) ? '30d-avg (stats.30d.fees/30)' : '24h (stats.24h.fees)' };
}

async function fetchJupiterCurrentShortBorrowRate(mint) {
  const j = await fetchWithRetry(`https://perps-api.jup.ag/v1/pool-info?mint=${mint}`, {}, { maxAttempts: 3, backoffMs: [500, 1500] });
  if (!j || j.shortBorrowRatePercent == null) throw new Error('conditional_hedge_backtest: Jupiter Perps real live pool-info fetch failed');
  return { shortBorrowRatePercentPerHour: Number(j.shortBorrowRatePercent), shortUtilizationPercent: Number(j.shortUtilizationPercent) };
}

function computeFeeShare(capitalUsd, poolTvlUsd) {
  return capitalUsd / (poolTvlUsd + capitalUsd);
}

/**
 * Given a day's real |ratio move| (fraction, e.g. 0.05 = 5%) relative to the PRIOR day's ratio,
 * return that day's IL drag in USD for `capitalUsd`, using this project's own established
 * ilFullRange/concentrationMultiplier CLMM model (direct port, not reimplemented), amortized as
 * a single-day mark-to-market change (not divided by 30, unlike capital_calculator.js's 24h-move
 * amortized-over-30-days convention -- here each row IS a real distinct day, so the IL swing is
 * applied for that day directly).
 */
function dailyIlUsd(capitalUsd, dailyMoveFrac) {
  const r = 1 + dailyMoveFrac; // signed move applied to yesterday's ratio baseline
  const rClamped = Math.max(1 - RANGE_D, Math.min(1 + RANGE_D, r));
  const ilFrac = M * ilFullRange(rClamped); // <= 0
  return capitalUsd * ilFrac;
}

/**
 * Real hedge cost for one day: notional = HEDGE_FRACTION_OF_CAPITAL * capitalUsd, at the given
 * hourly borrow rate (percent, e.g. 0.0006 = 0.0006%), for 24 hours.
 */
function dailyHedgeCostUsd(capitalUsd, shortBorrowRatePercentPerHour) {
  const notional = capitalUsd * HEDGE_FRACTION_OF_CAPITAL;
  return notional * (shortBorrowRatePercentPerHour / 100) * 24;
}

async function buildRatioSeries(days) {
  const [sol, btc] = await Promise.all([
    fetchCoinGeckoDaily('solana', days),
    fetchCoinGeckoDaily('bitcoin', days),
  ]);
  // Align by date string (both from the same CoinGecko daily-snapshot cadence).
  const btcByDate = new Map(btc.map(p => [p.date, p.price]));
  // Real, disclosed dedup: CoinGecko's daily-interval response includes the current (incomplete)
  // UTC day as both an intra-day and an end-of-array point in some responses -- dedup by date,
  // keeping the LAST (most recent/complete) sample for that date, so no date is double-counted.
  const solByDate = new Map();
  for (const s of sol) solByDate.set(s.date, s.price);
  const rows = [];
  for (const [date, solUsd] of solByDate) {
    const btcPrice = btcByDate.get(date);
    if (btcPrice == null) continue;
    rows.push({ date, solUsd, btcUsd: btcPrice, ratioSolPerBtc: solUsd / btcPrice });
  }
  rows.sort((a, b) => (a.date < b.date ? -1 : 1));
  return rows;
}

async function runBacktest({ capitalUsd = 50000, days = 30, thresholds = [0.05, 0.08, 0.10] } = {}) {
  const [ratioRows, poolLive, jupRate] = await Promise.all([
    buildRatioSeries(days),
    fetchOrcaPoolLive(POOL_ADDRESS),
    fetchJupiterCurrentShortBorrowRate(JUP_BTC_MINT),
  ]);

  if (!poolLive || !(poolLive.tvlUsd > 0) || !(poolLive.dailyFeeUsd > 0)) {
    throw new Error('conditional_hedge_backtest: could not fetch real live Orca SOL/cbBTC pool data');
  }
  const tvlShare = computeFeeShare(capitalUsd, poolLive.tvlUsd);
  const grossFeeUsdPerDay = tvlShare * poolLive.dailyFeeUsd; // held constant across the backtest window --
  // real, disclosed simplification: this script has no real historical daily-fee time series for this
  // pool (Orca's v2 API only exposes rolling 24h/30d windows, not a per-day history), so the CURRENT
  // real live daily-fee figure is applied uniformly across all historical days. Fee income is usually
  // far less volatile day-to-day than price-driven IL/hedge-cost swings, so this is a reasonable but
  // disclosed approximation, not a claim that fees were literally constant on every historical day.

  const hedgeCostUsdPerDay = dailyHedgeCostUsd(capitalUsd, jupRate.shortBorrowRatePercentPerHour);

  const days_ = [];
  for (let i = 1; i < ratioRows.length; i++) {
    const prev = ratioRows[i - 1];
    const cur = ratioRows[i];
    const moveFrac = (cur.ratioSolPerBtc - prev.ratioSolPerBtc) / prev.ratioSolPerBtc;
    const ilUsd = dailyIlUsd(capitalUsd, moveFrac); // <= 0
    days_.push({ date: cur.date, moveFrac, absMovePct: Math.abs(moveFrac) * 100, ilUsd });
  }

  function summarize(dailyReturns) {
    const n = dailyReturns.length;
    const mean = dailyReturns.reduce((a, b) => a + b, 0) / n;
    const variance = dailyReturns.reduce((a, b) => a + (b - mean) ** 2, 0) / n;
    const stdev = Math.sqrt(variance);
    const min = Math.min(...dailyReturns);
    const max = Math.max(...dailyReturns);
    return { n, meanUsdPerDay: mean, stdevUsdPerDay: stdev, minUsdPerDay: min, maxUsdPerDay: max, totalUsd: dailyReturns.reduce((a, b) => a + b, 0) };
  }

  // Hedged-day IL: (1 - HEDGE_IL_REDUCTION_FRAC) of the unhedged IL remains (residual
  // basis/curvature risk the static hedge does not capture -- see disclosed assumption above).
  const hedgedIlUsd = d => d.ilUsd * (1 - HEDGE_IL_REDUCTION_FRAC);

  const alwaysHedged = days_.map(d => grossFeeUsdPerDay + hedgedIlUsd(d) - hedgeCostUsdPerDay - rebalanceCostPerDayUsd);
  const neverHedged = days_.map(d => grossFeeUsdPerDay + d.ilUsd - rebalanceCostPerDayUsd);

  const conditionalResults = {};
  for (const thresh of thresholds) {
    const series = days_.map(d => {
      const hedgeToday = d.absMovePct / 100 > thresh;
      const ilTerm = hedgeToday ? hedgedIlUsd(d) : d.ilUsd;
      return grossFeeUsdPerDay + ilTerm - rebalanceCostPerDayUsd - (hedgeToday ? hedgeCostUsdPerDay : 0);
    });
    const hedgedDayCount = days_.filter(d => d.absMovePct / 100 > thresh).length;
    conditionalResults[thresh] = { summary: summarize(series), hedgedDayCount, totalDays: days_.length };
  }

  return {
    dataSource: {
      priceSeries: 'CoinGecko free /coins/{id}/market_chart (real, live, no-auth), SOL and BTC vs USD, daily interval',
      windowRequestedDays: days,
      realDaysUsed: days_.length,
      dateRange: days_.length ? `${days_[0].date} to ${days_[days_.length - 1].date}` : null,
      ratioMethod: 'reconstructed SOL-per-BTC = solUsd/btcUsd per real UTC daily snapshot (proxy for on-chain SOL/cbBTC pool ratio; true pool-level historical ratio series not obtainable live -- see file header)',
      poolFeeSource: `Orca v2 live (${poolLive.feeSource}), held constant across backtest window (no historical per-day fee series available)`,
      hedgeCostSource: `Jupiter Perps CURRENT live shortBorrowRatePercent=${jupRate.shortBorrowRatePercentPerHour}%/hour, shortUtilizationPercent=${jupRate.shortUtilizationPercent}% -- used as a constant proxy for ALL historical days (no historical borrow-rate series obtainable live)`,
      hedgeIlReductionAssumption: `DISCLOSED, NOT empirically derived: a hedged day retains ${((1 - HEDGE_IL_REDUCTION_FRAC) * 100).toFixed(0)}% of that day's unhedged IL as residual basis/curvature risk (i.e. hedge removes ${(HEDGE_IL_REDUCTION_FRAC * 100).toFixed(0)}% of IL) -- see file header / LP_HEDGE_IL_REDUCTION_FRAC env override`,
    },
    capitalUsd,
    grossFeeUsdPerDay,
    hedgeCostUsdPerDay,
    rebalanceCostPerDayUsd,
    days: days_,
    alwaysHedged: summarize(alwaysHedged),
    neverHedged: summarize(neverHedged),
    conditional: conditionalResults,
  };
}

function fmtUsd(n) {
  const sign = n < 0 ? '-' : '';
  return sign + '$' + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

async function main() {
  const capitalUsd = Number(process.argv[2]) || 50000;
  const days = Number(process.argv[3]) || 30;

  console.log(`\n[conditional_hedge_backtest] REAL historical backtest -- Orca SOL/cbBTC, $${capitalUsd.toLocaleString('en-US')} capital, requesting up to ${days} real CoinGecko daily points`);
  const result = await runBacktest({ capitalUsd, days });

  console.log(`\nReal data source disclosure:`);
  for (const [k, v] of Object.entries(result.dataSource)) console.log(`  ${k}: ${v}`);

  console.log(`\nReal live constants applied uniformly across the backtest window:`);
  console.log(`  Gross fee income: ${fmtUsd(result.grossFeeUsdPerDay)}/day`);
  console.log(`  Hedge cost (if hedged that day): ${fmtUsd(result.hedgeCostUsdPerDay)}/day`);
  console.log(`  Rebalance amortization: ${fmtUsd(result.rebalanceCostPerDayUsd)}/day`);

  console.log(`\nReal per-day ratio moves and IL used (${result.days.length} real days):`);
  for (const d of result.days) {
    console.log(`  ${d.date}: move=${(d.moveFrac * 100).toFixed(2)}%  IL=${fmtUsd(d.ilUsd)}`);
  }

  function printStrategy(name, s) {
    console.log(`\n${name}: n=${s.n} days, total=${fmtUsd(s.totalUsd)}, avg=${fmtUsd(s.meanUsdPerDay)}/day, stdev=${fmtUsd(s.stdevUsdPerDay)}/day, min=${fmtUsd(s.minUsdPerDay)}, max=${fmtUsd(s.maxUsdPerDay)}`);
  }
  console.log('\n=== REAL, HONEST STRATEGY COMPARISON ===');
  printStrategy('ALWAYS-hedged', result.alwaysHedged);
  printStrategy('NEVER-hedged', result.neverHedged);
  for (const [thresh, r] of Object.entries(result.conditional)) {
    printStrategy(`CONDITIONAL (hedge if |move| > ${(Number(thresh) * 100).toFixed(0)}%, hedged ${r.hedgedDayCount}/${r.totalDays} real days)`, r.summary);
  }
  console.log('');
  return result;
}

if (require.main === module) {
  main().catch(e => {
    console.error('[conditional_hedge_backtest] fatal error:', e);
    process.exit(1);
  });
}

module.exports = { runBacktest, buildRatioSeries, dailyIlUsd, dailyHedgeCostUsd, fetchCoinGeckoDaily, fetchOrcaPoolLive, fetchJupiterCurrentShortBorrowRate, RANGE_D, M, HEDGE_FRACTION_OF_CAPITAL };
