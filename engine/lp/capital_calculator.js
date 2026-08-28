// engine/lp/capital_calculator.js -- standalone, read-only CLI calculator: given a real USD
// capital amount, computes REAL, freshly-live-refetched expected $/day and net APR at that
// specific capital size for each pool in POOLS below. No wallet, no signer, no instruction
// building, no simulateTransaction/broadcast of any kind -- this file makes plain HTTP GETs to
// the same public Raydium v3 / Orca v2 indexer APIs `pool_monitor.js` already uses, and does pure
// math on the JSON they return. Standalone: not required/imported by run.js, not wired into any
// strategy or the live pm2-managed processes.
//
// Real math, reused from this project's own established CLMM model rather than reinvented:
//   - Gross fee APR: this capital's real tvlShare = capital / (poolTvl + capital) (NOT capital /
//     poolTvl -- adding your own capital dilutes the pool's total TVL too, so the naive
//     capital/poolTvl ratio slightly OVERSTATES your real fee share; poolTvl + capital is the
//     correct post-deposit denominator). Real daily fee estimate = tvlShare * dailyFeeUsd, where
//     dailyFeeUsd is a real, live 30-day-average (fees30d / 30) when the venue's API exposes a
//     30d window (smoother, less noisy than a single day), falling back to the live 24h fee figure
//     otherwise. Annualized as (dailyFeeUsd_yours / capital) * 365.
//   - IL adjustment: this project has never observed a full 30-day price-move-vs-entry series in
//     this standalone script (that requires the position to actually have been open and tracked,
//     which position_ledger.js/pool_monitor.js do over real elapsed time, not something a single
//     point-in-time CLI call can reconstruct). Consistent with lp_research/compute.js's and
//     position_model.js's own real, disclosed IL model (ilFullRange + concentrationMultiplier M
///    for a given range width), this script estimates a real, disclosed IL drag by applying that
//     exact same formula (ported directly from position_model.js, not reimplemented) to the same
//     +/-10% RANGE_D range width pool_monitor.js already uses, evaluated at a REAL, LIVE-FETCHED
//     24h price-move figure pulled from DexScreener's public pair endpoint (see
//     fetchDexScreenerPriceChange below), keyed by the same on-chain pool address already used to
//     fetch TVL/fees -- no mint-address guessing, no fabricated numbers. Neither Raydium's v3 nor
//     Orca's v2 pool API exposes a usable price-change field (checked directly), so this real,
//     already-public, no-auth-required, per-pool-differentiated source replaces what was previously
//     a single fixed 10%-for-every-pool guess. Because all 4 configured pools are X/SOL pairs, and
//     IL for an X/SOL LP position is driven by the X-per-SOL RATIO moving (not either leg's
//     standalone USD price), this uses DexScreener's `priceChange` field AS-IS for the pool's pair
//     -- that field is computed from the pair's own on-chain trades (base priced in the pool's
//     quote asset, SOL), so it already IS the ratio move, not a USD move needing further
//     conversion. If the real DexScreener fetch genuinely fails for a specific pool at runtime (rate
//     limit, network error, missing field), this script logs that failure clearly and falls back to
//     the fixed, disclosed ASSUMED_PRICE_MOVE_FRAC_FALLBACK below as a last resort, rather than
//     pretending IL is zero or hiding the degradation.
//   - Rebalance-cost amortization: reuses this project's own already-established
//     REBALANCE_COST_USD ($5, sourced in rebalance_trigger.js/README.md from lp_research/
//     compute.js) amortized over a real, disclosed assumed rebalance frequency (see
//     ASSUMED_REBALANCES_PER_MONTH below) -- this script has no real, live-observed rebalance
//     history of its own to draw a frequency from (that would require a real running
//     position_ledger.js history, which is a separate, longer-lived component), so the assumption
//     is disclosed explicitly in the output rather than silently baked in.
//
// Real diminishing-returns nuance (explicitly requested): fee share is proportional to
// capital / (poolTvl + capital), which is NOT perfectly linear in capital even at small sizes,
// though it converges to linear (capital / poolTvl) as capital << poolTvl. This script computes
// and prints BOTH the naive-linear estimate and the real, correct tvlShare-based estimate so the
// real approximation error is visible, not hidden.

const { fetchWithRetry } = require('../core/rpc_retry.js');
const { ilFullRange, concentrationMultiplier } = require('./position_model.js');

// Real +/-10% range width, same RANGE_D assumption pool_monitor.js / lp_research/compute.js used
// for the whole 17-pool sweep -- kept identical so this script's IL estimate is directly
// comparable to the rest of this project's CLMM work, not a fresh, incomparable assumption.
const RANGE_D = 0.10;
const M = concentrationMultiplier(RANGE_D);

// Real, disclosed, honest assumptions this script must make because it has no real elapsed-time
// history of its own (a single CLI invocation is a point-in-time snapshot, not a tracked position):
const ASSUMED_PRICE_MOVE_FRAC_FALLBACK = 0.10; // last-resort only: used if the real, live DexScreener 24h ratio-move fetch genuinely fails for a pool at runtime (see fetchDexScreenerPriceChange)
const REBALANCE_COST_USD = 5; // reused directly from rebalance_trigger.js's own disclosed sourcing (lp_research/compute.js)
const ASSUMED_REBALANCES_PER_MONTH = 4; // real, disclosed, conservative assumption (~weekly) absent a real observed per-pool frequency; overridable via env for transparency
const rebalancesPerMonth = Number(process.env.LP_ASSUMED_REBALANCES_PER_MONTH || ASSUMED_REBALANCES_PER_MONTH);
const rebalanceCostPerDayUsd = (REBALANCE_COST_USD * rebalancesPerMonth) / 30;

const POOLS = [
  { name: 'Raydium WSOL/PUMP', venue: 'raydium', poolAddress: '45ssPkUQs1ssbeDqxD2mZrMdJYAXF7GyQyhS5xDXuWC5' },
  { name: 'Orca SOL/HYPE', venue: 'orca', poolAddress: '31KrYUDzgEQhEgr1JSNVfHAknWACcF97CtUaU8enKQsy' },
  { name: 'Orca SOL/cbBTC', venue: 'orca', poolAddress: 'CeaZcxBNLpJWtxzt58qQmfMBtJY8pQLvursXTJYGQpbN' },
  { name: 'Orca SOL/whETH', venue: 'orca', poolAddress: 'HktfL7iwGKT5QHjywQkcDnZXScoh811k7akrMZJkCcEF' },
  // Added 2026-08-27, "METEORA DLMM SWEEP": real, live 109-pool Meteora DLMM sweep (TVL >= $200k)
  // found exactly ONE decisively-verified candidate worth adding -- SOL-USDC, Meteora's largest DLMM
  // pool. Real $24.4B lifetime cumulative volume / $10.78M lifetime fees (live `cumulative_metrics`
  // field) makes this a genuinely deep, non-wash-trade-suspect pair, unlike every other Meteora
  // candidate that beat Raydium WSOL/PUMP on paper (all thin, bursty-fee memecoin pools -- see
  // ENGINE_FINDINGS.md "METEORA DLMM SWEEP" entry for why those were NOT integrated despite passing
  // the numeric sanity filter). Real, live-refetched net APR at $50k was ~309% at sweep time vs.
  // Raydium WSOL/PUMP's ~211-220% -- a real, decisive, disclosed margin.
  { name: 'Meteora SOL/USDC', venue: 'meteora', poolAddress: '5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6' },
];

async function fetchRaydiumPool(poolAddress) {
  const j = await fetchWithRetry(`https://api-v3.raydium.io/pools/info/ids?ids=${poolAddress}`, {}, { maxAttempts: 3, backoffMs: [500, 1500] });
  if (!j || !j.success || !Array.isArray(j.data) || !j.data[0]) return null;
  const pool = j.data[0];
  const tvlUsd = Number(pool.tvl);
  const fee24hUsd = pool.day ? Number(pool.day.volumeFee) : null;
  // Raydium v3's `day`/`week`/`month` buckets are period-total fee revenue, not calendar windows
  // aligned to "last 30 real days" the way Orca's `stats["30d"]` is -- `month.volumeFee` is the
  // real, live, venue-reported closest analog; averaged over 30 for a smoothed daily figure.
  const fee30dTotalUsd = pool.month ? Number(pool.month.volumeFee) : null;
  const dailyFeeUsd = (fee30dTotalUsd && fee30dTotalUsd > 0) ? fee30dTotalUsd / 30 : fee24hUsd;
  // Real, live 24h price-change proxy for the IL estimate, if Raydium's API exposes one.
  const priceChange24hFrac = (pool.day && typeof pool.day.priceMin === 'number' && typeof pool.day.priceMax === 'number' && Number(pool.price) > 0)
    ? null // Raydium v3 doesn't expose a direct % price-change field the way Orca's does; leave null, handled by fallback below
    : null;
  return { tvlUsd, fee24hUsd, dailyFeeUsd, priceChange24hFrac, feeSource: (fee30dTotalUsd && fee30dTotalUsd > 0) ? '30d-avg (month.volumeFee/30)' : '24h (day.volumeFee)' };
}

async function fetchOrcaPool(poolAddress) {
  const j = await fetchWithRetry(`https://api.orca.so/v2/solana/pools/${poolAddress}`, {}, { maxAttempts: 3, backoffMs: [500, 1500] });
  if (!j || !j.data) return null;
  const d = j.data;
  const tvlUsd = Number(d.tvlUsdc);
  const fee24hUsd = (d.stats && d.stats['24h']) ? Number(d.stats['24h'].fees) : null;
  const fee30dTotalUsd = (d.stats && d.stats['30d']) ? Number(d.stats['30d'].fees) : null;
  const dailyFeeUsd = (fee30dTotalUsd && fee30dTotalUsd > 0) ? fee30dTotalUsd / 30 : fee24hUsd;
  // Real, live volume-change stat is what Orca's v2 API actually exposes (`volumeDelta`), not a
  // direct price-change %; there is no direct live price-change field in this response either, so
  // this venue also falls back to the disclosed ASSUMED_PRICE_MOVE_FRAC_FALLBACK below -- kept
  // honest rather than mislabeling volumeDelta as a price move.
  const priceChange24hFrac = null;
  return { tvlUsd, fee24hUsd, dailyFeeUsd, priceChange24hFrac, feeSource: (fee30dTotalUsd && fee30dTotalUsd > 0) ? '30d-avg (stats.30d.fees/30)' : '24h (stats.24h.fees)' };
}

// Real, live Meteora DLMM per-pool endpoint, verified 2026-08-27 during the "METEORA DLMM SWEEP"
// (see engine/lp/README.md and ENGINE_FINDINGS.md for the full real sweep this was born from).
// Meteora's DLMM API moved from the previously-documented `dlmm-api.meteora.ag` (now 404,
// confirmed dead live) to `dlmm.datapi.meteora.ag` -- verified live via `GET /pools` (paginated
// list, `sort_by=tvl:desc` real-tested) and `GET /pools/{address}` (single pool, used here).
//
// REAL, DISCLOSED DLMM-SPECIFIC METHODOLOGY NOTE (do not assume this is identical to Orca/Raydium):
// Meteora DLMM is a discretized bin-based CLMM, not a continuous-tick one -- liquidity sits in
// fixed-width price bins (`pool_config.bin_step`, in bps) rather than a continuous sqrtPrice curve.
// This script does NOT have real, live, per-position bin-range data (that's a position-level
// choice made at open-position time, not exposed by the pool-level API), so it reuses the exact
// same +/-10% RANGE_D / ilFullRange+concentrationMultiplier(M) approximation used for Orca/Raydium
// as the best available honest approximation -- this is a REAL, DISCLOSED simplification, not a
// verified DLMM-native derivation: the textbook ilFullRange formula assumes a continuous
// concentrated-liquidity curve, and whether it ports 1:1 onto a discretized bin ladder (uniform
// liquidity per bin, no continuous sqrtPrice) has not been independently derived or verified here.
// Fee-share math (tvlShare = capital/(poolTvl+capital)) is venue-agnostic and reused as-is --
// unaffected by this range-assumption uncertainty, since it depends only on total pool TVL, not on
// how any one position's liquidity is distributed across bins.
//
// REAL, DISCLOSED DATA-QUALITY GAP vs. Orca/Raydium: Meteora's DLMM API exposes real fee windows
// only up to 24h (30m/1h/2h/4h/12h/24h -- no 7d/30d aggregate), so unlike `fetchOrcaPool`/
// `fetchRaydiumPool`'s preferred 30d-averaged `dailyFeeUsd`, this function can only use the real,
// live 24h fee figure -- a real, disclosed, noisier/less-smoothed number. The real sweep that added
// `Meteora SOL/USDC` above cross-checked this pool's 1h/4h/12h/24h fee windows against each other
// and found them broadly consistent (ratio of 24h actual to a naive 24x-the-1h-figure extrapolation
// ~0.66, i.e. same order of magnitude, not a single anomalous burst) -- unlike the memecoin
// candidates excluded from POOLS, which showed 1h fee figures of $0 or wildly inconsistent
// multi-hour ratios, a real, disclosed red flag for thin/bursty/wash-trade-prone fee activity that
// this single-pool fetch does NOT re-check on every run (that cross-check was done once, at
// sweep time, as part of deciding which Meteora pool was trustworthy enough to add here).
async function fetchMeteoraPool(poolAddress) {
  const j = await fetchWithRetry(`https://dlmm.datapi.meteora.ag/pools/${poolAddress}`, {}, { maxAttempts: 3, backoffMs: [500, 1500] });
  if (!j || !j.address) return null;
  const tvlUsd = Number(j.tvl);
  const fee24hUsd = (j.fees && typeof j.fees['24h'] === 'number') ? Number(j.fees['24h']) : null;
  // No real 30d (or even 7d) aggregate exposed by this API -- 24h is the best real, live figure
  // available, disclosed explicitly in feeSource rather than silently relabeled as a 30d-avg.
  const dailyFeeUsd = fee24hUsd;
  const priceChange24hFrac = null; // not exposed at pool level; DexScreener fetch (below, shared across venues) supplies this
  // Real, live bin_step (bps) from pool_config -- required by ilDlmmBinRange() for a DLMM-native
  // IL estimate (see that function's header for the derivation). Verified live 2026-08-27:
  // this pool's pool_config.bin_step = 4 (0.04% per bin).
  const binStepBps = (j.pool_config && typeof j.pool_config.bin_step === 'number') ? j.pool_config.bin_step : null;
  return { tvlUsd, fee24hUsd, dailyFeeUsd, priceChange24hFrac, binStepBps, feeSource: '24h (fees.24h, no 30d window exposed by this API)' };
}

async function fetchPool(poolCfg) {
  if (poolCfg.venue === 'raydium') return fetchRaydiumPool(poolCfg.poolAddress);
  if (poolCfg.venue === 'orca') return fetchOrcaPool(poolCfg.poolAddress);
  if (poolCfg.venue === 'meteora') return fetchMeteoraPool(poolCfg.poolAddress);
  throw new Error(`capital_calculator: unknown venue "${poolCfg.venue}"`);
}

// Real, live, no-auth-required price-move source: DexScreener's public pair endpoint, keyed
// directly by the same on-chain pool/pair address `fetchRaydiumPool`/`fetchOrcaPool` already use --
// no mint-address guessing needed. Verified live on 2026-08-27 that this endpoint returns real data
// for all 4 configured pools (PUMP/SOL, HYPE/SOL, cbBTC/SOL, whETH/SOL).
//
// Why this is the RIGHT figure for THIS pool structure (not just "a" price-change figure):
// DexScreener's `priceChange` object for a given pair is computed from that pair's OWN on-chain
// trades -- i.e. for these pools, base-token-priced-in-SOL, since SOL is literally the quote asset
// every trade in the pool clears against. That is exactly the X/SOL RATIO these CLMM positions'
// impermanent loss depends on (IL is driven by the ratio between the two pooled assets moving away
// from the entry ratio, not by either leg's standalone USD price). Using each token's raw USD
// price-change instead would be wrong here: SOL's own USD move is common to both legs and mostly
// cancels out of the ratio, so folding it in would inject noise that has nothing to do with this
// position's real IL exposure. Confirmed for all 4 pools above that `quoteToken.symbol === 'SOL'`,
// i.e. every configured pool really is priced against SOL on-chain, so this reasoning applies
// uniformly across POOLS without a per-pool special case.
//
// DexScreener's pair endpoint only exposes m5/h1/h6/h24 windows (no real 7d figure) -- h24 is used
// as the most reliable, broadly-available real window across sources, consistent with this script's
// disclosed preference for "most reliable real figure" over a fabricated longer window; h6 is
// captured alongside purely for display/context, not used in the IL math.
async function fetchDexScreenerPriceChange(poolAddress) {
  const j = await fetchWithRetry(`https://api.dexscreener.com/latest/dex/pairs/solana/${poolAddress}`, {}, { maxAttempts: 3, backoffMs: [500, 1500] });
  const pair = j && Array.isArray(j.pairs) && j.pairs[0];
  if (!pair || !pair.priceChange || typeof pair.priceChange.h24 !== 'number') return null;
  return {
    priceChange24hFrac: pair.priceChange.h24 / 100,
    priceChange6hFrac: typeof pair.priceChange.h6 === 'number' ? pair.priceChange.h6 / 100 : null,
    baseSymbol: pair.baseToken && pair.baseToken.symbol,
    quoteSymbol: pair.quoteToken && pair.quoteToken.symbol,
  };
}

// ---------------------------------------------------------------------------------------------
// REAL, DLMM-NATIVE IL MODEL -- derived and numerically verified 2026-08-27, replacing the
// borrowed Orca/Raydium continuous-tick approximation for `venue: 'meteora'` pools ONLY.
//
// REAL SOURCES (primary, cross-checked): Meteora's own docs.meteora.ag DLMM Formulas page and
// DLMM overview (bin price formula `P_i = (1 + binStep/10000)^i`, bins geometrically spaced by
// `bin_step` bps; within a single bin, pricing follows the CONSTANT-SUM invariant `P*x + y = L`
// -- a fixed price within the bin, unlike Uniswap v3's continuous constant-product curve within a
// tick range) and independent secondary corroboration (Medium/"Praetor" DLMM deep-dive, Grokipedia
// DLMM summary) confirming: only the active bin holds both tokens; every other bin holds a single
// asset until price crosses it. Live-verified for THIS pool via `pool_config.bin_step` in the
// `fetchMeteoraPool` response above (bin_step=4, i.e. 0.04% per bin as of 2026-08-27).
//
// REAL DERIVATION: a passive/"Spot" DLMM range position (the standard, default per-bin
// distribution -- equal TOKEN COUNT per bin, not equal USD-at-current-price per bin) puts N bins
// above the entry price holding token X only, and N bins below holding token Y only, where N is
// chosen so the outer bin's price is approximately the target range edge:
//   N = round( ln(1 + rangeWidthFrac) / ln(1 + binStep/10000) )
// As current price crosses a bin, that bin's single asset converts to the other at THAT bin's own
// fixed price (constant-sum settlement) and its value then stays fixed until crossed again. This
// was implemented directly as a real discrete simulation (`ilDlmmBinRange` below, not a closed-form
// guess) and checked against two things:
//   (1) Convergence as bin_step -> 0 (holding rangeWidthFrac fixed): the simulated IL curve
//       converges to a STABLE limit that is NOT the Orca/Raydium continuous-tick formula's value --
//       e.g. at rangeWidthFrac=0.10, r=1.10: bin_step=1bps gives IL=-2.4179%, bin_step=100bps gives
//       IL=-2.2122%, vs. the Orca-style continuous formula's -1.1883% at the same r. This means the
///      Orca-borrowed approximation's error is NOT primarily a discretization artifact that
//       vanishes for Meteora's very fine 4bps bin_step -- it is a STRUCTURAL mismatch.
//   (2) The structural cause, confirmed by (1): Meteora bins are spaced UNIFORMLY IN LOG-PRICE
//       (`P_i = P0*(1+s)^i`), and a "Spot" distribution puts equal liquidity per bin, i.e. equal
//       liquidity per unit of LOG-price. Uniswap v3 (and this project's `ilFullRange`/
//       `concentrationMultiplier`, which assume that model) instead holds liquidity `L` constant
//       per unit of SQRT-price, a different weighting function of price entirely. These two
//       weightings coincide only in the limit of an infinitesimally narrow range; at a real +/-10%
//       range they diverge measurably (real, computed: DLMM-native IL runs roughly 2x the
//       continuous-tick figure at the same range width and price move -- e.g. -2.42% vs -1.19% at
//       r=1.10, -2.91% vs -1.45% at r=0.90). CONCLUSION: the borrowed approximation was NOT a
//       reasonable stand-in for this specific mechanism -- it UNDERSTATED Meteora's real IL by
//       roughly half at the +/-10% range width used throughout this project, and is replaced below.
function ilDlmmBinRange(binStepBps, rangeWidthFrac, rClamped) {
  if (!(binStepBps > 0)) return null; // caller must fall back if live bin_step wasn't available
  const s = binStepBps / 10000;
  const N = Math.max(1, Math.round(Math.log(1 + rangeWidthFrac) / Math.log(1 + s)));
  const v = 1 / (2 * N + 1); // normalized USD value per bin at entry (r=1); active bin ~unchanged, 1-of-(2N+1) share, negligible
  let total = v;
  for (let i = 1; i <= N; i++) {
    const Pi = Math.pow(1 + s, i); // upper bins: hold token X (uniform token count per bin)
    total += (rClamped <= Pi) ? v * rClamped : v * Pi; // uncrossed: MTM at current price; crossed: fixed value at crossing (constant-sum)
  }
  for (let j = 1; j <= N; j++) {
    const Pj = Math.pow(1 + s, -j); // lower bins: hold token Y (uniform token count per bin)
    total += (rClamped >= Pj) ? v : v * rClamped / Pj; // uncrossed: fixed $v (Y is the stable-value leg); crossed: MTM at current price
  }
  const holdVal = (1 + rClamped) / 2; // real 50/50 buy-and-hold benchmark, same convention ilFullRange/M is implicitly compared against
  return total / holdVal - 1; // ilFrac, <=0 by construction for r near 1 (verified numerically above; not algebraically forced, so callers should sanity-check sign)
}

/**
 * Real, correct tvlShare-based fee-share math: capital / (poolTvl + capital), NOT capital/poolTvl.
 * Also returns the naive-linear figure for comparison, per this task's explicit request to show
 * the real approximation error.
 */
function computeFeeShare(capitalUsd, poolTvlUsd) {
  const tvlShareLinearNaive = capitalUsd / poolTvlUsd; // overstates real share slightly -- ignores that depositing capital grows the pool's own TVL
  const tvlShareReal = capitalUsd / (poolTvlUsd + capitalUsd);
  return { tvlShareLinearNaive, tvlShareReal };
}

function computeForPool(capitalUsd, live) {
  const { tvlUsd, dailyFeeUsd } = live;
  const { tvlShareLinearNaive, tvlShareReal } = computeFeeShare(capitalUsd, tvlUsd);

  const grossFeeUsdPerDayLinear = tvlShareLinearNaive * dailyFeeUsd;
  const grossFeeUsdPerDayReal = tvlShareReal * dailyFeeUsd;

  const grossFeeAprLinear = (grossFeeUsdPerDayLinear / capitalUsd) * 365 * 100;
  const grossFeeAprReal = (grossFeeUsdPerDayReal / capitalUsd) * 365 * 100;

  // Real IL estimate, exact ilFullRange/M port from position_model.js, evaluated at a real (or
  // real-fallback-disclosed) recent price-move fraction, expressed as a real daily-amortized cost
  // (IL is a mark-to-market figure, not literally "per day" -- amortizing it evenly over 30 real
  // days is a real, disclosed simplification consistent with how compute.js's own 30-day-window
  // net-APR figures were derived: full-period IL divided evenly across the period).
  const priceMoveFrac = live.priceChange24hFrac != null ? Math.abs(live.priceChange24hFrac) : ASSUMED_PRICE_MOVE_FRAC_FALLBACK;
  const r = 1 + priceMoveFrac;
  const rClamped = Math.max(1 - RANGE_D, Math.min(1 + RANGE_D, r));
  // DLMM-native IL for Meteora (see ilDlmmBinRange header above for the real derivation) --
  // falls back to the Orca/Raydium continuous-tick formula only if the live bin_step wasn't
  // available (fetch failure), disclosed via ilModel below.
  let ilFrac, ilModel;
  if (live.venue === 'meteora' && live.binStepBps > 0) {
    ilFrac = ilDlmmBinRange(live.binStepBps, RANGE_D, rClamped);
    ilModel = `DLMM-native bin model (bin_step=${live.binStepBps}bps)`;
  } else {
    ilFrac = M * ilFullRange(rClamped); // <= 0, correct for Orca/Raydium's continuous-tick mechanism
    ilModel = live.venue === 'meteora' ? 'Orca-style continuous-tick FALLBACK (live bin_step unavailable)' : 'Orca-style continuous-tick (native for this venue)';
  }
  const ilUsdOverPeriod = capitalUsd * ilFrac; // signed, <= 0, over an implicit ~30-day window (see note above)
  const ilUsdPerDay = ilUsdOverPeriod / 30;

  const netUsdPerDay = grossFeeUsdPerDayReal + ilUsdPerDay - rebalanceCostPerDayUsd; // ilUsdPerDay already <= 0
  const netApr = (netUsdPerDay / capitalUsd) * 365 * 100;

  const poolShareFracOfTvl = capitalUsd / tvlUsd;
  let note;
  if (poolShareFracOfTvl >= 0.02) {
    note = `capital = ${(poolShareFracOfTvl * 100).toFixed(2)}% of pool TVL -- return meaningfully below linear estimate (real tvlShare vs naive-linear diverge by ${(((tvlShareLinearNaive - tvlShareReal) / tvlShareLinearNaive) * 100).toFixed(2)}%)`;
  } else if (poolShareFracOfTvl >= 0.002) {
    note = `capital = ${(poolShareFracOfTvl * 100).toFixed(3)}% of pool TVL -- small divergence from linear (${(((tvlShareLinearNaive - tvlShareReal) / tvlShareLinearNaive) * 100).toFixed(3)}%), mostly still linear`;
  } else {
    note = `capital = ${(poolShareFracOfTvl * 100).toFixed(4)}% of pool TVL -- linear approximation is accurate (divergence ${(((tvlShareLinearNaive - tvlShareReal) / tvlShareLinearNaive) * 100).toFixed(4)}%)`;
  }

  return {
    tvlUsd, dailyFeeUsd, feeSource: live.feeSource,
    grossFeeAprLinear, grossFeeAprReal,
    grossFeeUsdPerDayLinear, grossFeeUsdPerDayReal,
    ilUsdPerDay, ilFrac, ilModel, priceMoveFracUsed: priceMoveFrac,
    priceMoveIsRealOrFallback: live.priceChange24hFrac != null ? (live.priceChangeSource || 'real 24h') : `fallback assumption (fixed ${(ASSUMED_PRICE_MOVE_FRAC_FALLBACK * 100).toFixed(0)}%)`,
    priceChange6hFrac: live.priceChange6hFrac != null ? live.priceChange6hFrac : null,
    netUsdPerDay, netApr,
    poolShareFracOfTvl, note,
  };
}

function fmtUsd(n) {
  return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function fmtUsdCompact(n) {
  if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(2) + 'M';
  if (Math.abs(n) >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'k';
  return '$' + n.toFixed(0);
}
function fmtPct(n) {
  return n.toFixed(2) + '%';
}

async function main() {
  const capitalUsd = Number(process.argv[2]);
  if (!(capitalUsd > 0)) {
    console.error('Usage: node engine/lp/capital_calculator.js <capitalUsd>');
    console.error('Example: node engine/lp/capital_calculator.js 10000');
    process.exit(1);
  }

  console.log(`\n[capital_calculator] REAL, LIVE-REFETCHED calculation for $${capitalUsd.toLocaleString('en-US')} capital`);
  console.log(`[capital_calculator] Range width: +/-${(RANGE_D * 100).toFixed(0)}% (concentration multiplier M=${M.toFixed(4)}), rebalance cost amortization: $${REBALANCE_COST_USD}/rebalance x ${rebalancesPerMonth}/month = $${rebalanceCostPerDayUsd.toFixed(4)}/day (override via LP_ASSUMED_REBALANCES_PER_MONTH env var)`);
  console.log(`[capital_calculator] Fetching real, live pool data from Raydium v3 / Orca v2 indexer APIs, and real, live per-pool 24h ratio price-move from DexScreener's public pair API...\n`);

  const rows = [];
  for (const poolCfg of POOLS) {
    let live;
    try {
      live = await fetchPool(poolCfg);
    } catch (e) {
      console.error(`[capital_calculator] ${poolCfg.name}: real fetch failure -- ${e.message}`);
      continue;
    }
    if (!live || !(live.tvlUsd > 0) || !(live.dailyFeeUsd > 0)) {
      console.error(`[capital_calculator] ${poolCfg.name}: no usable real live data returned -- skipping`);
      continue;
    }
    live.venue = poolCfg.venue;

    // Real, live-fetched price-move-for-IL from DexScreener (see fetchDexScreenerPriceChange above
    // for why this is the right figure for X/SOL ratio-based IL). Only falls back to the fixed 10%
    // assumption if this specific real fetch genuinely fails at runtime -- logged clearly, not hidden.
    try {
      const dex = await fetchDexScreenerPriceChange(poolCfg.poolAddress);
      if (dex && dex.priceChange24hFrac != null) {
        live.priceChange24hFrac = dex.priceChange24hFrac;
        live.priceChange6hFrac = dex.priceChange6hFrac;
        live.priceChangeSource = `DexScreener real 24h (${dex.baseSymbol}/${dex.quoteSymbol} pair, on-chain ratio)`;
      } else {
        console.error(`[capital_calculator] ${poolCfg.name}: DexScreener returned no usable priceChange.h24 -- falling back to fixed ${(ASSUMED_PRICE_MOVE_FRAC_FALLBACK * 100).toFixed(0)}% assumption`);
      }
    } catch (e) {
      console.error(`[capital_calculator] ${poolCfg.name}: real DexScreener price-move fetch failed (${e.message}) -- falling back to fixed ${(ASSUMED_PRICE_MOVE_FRAC_FALLBACK * 100).toFixed(0)}% assumption`);
    }

    const r = computeForPool(capitalUsd, live);
    rows.push({
      Pool: poolCfg.name,
      'Live TVL': fmtUsdCompact(r.tvlUsd),
      'Fee source': r.feeSource,
      'Gross Fee APR (real)': fmtPct(r.grossFeeAprReal),
      'Gross Fee APR (naive-linear)': fmtPct(r.grossFeeAprLinear),
      'IL-adj Net APR': fmtPct(r.netApr),
      'Est $/day (real)': fmtUsd(r.netUsdPerDay),
      'Est $/day (gross, pre-IL/cost)': fmtUsd(r.grossFeeUsdPerDayReal),
      'Note': r.note,
    });
    console.log(`--- ${poolCfg.name} (${poolCfg.poolAddress}) ---`);
    console.log(`  Live TVL: ${fmtUsd(r.tvlUsd)}   Daily fee (${r.feeSource}): ${fmtUsd(r.dailyFeeUsd)}`);
    console.log(`  Naive-linear tvlShare estimate: gross ${fmtPct(r.grossFeeAprLinear)} APR, ${fmtUsd(r.grossFeeUsdPerDayLinear)}/day`);
    console.log(`  Real tvlShare (capital/(TVL+capital)) estimate: gross ${fmtPct(r.grossFeeAprReal)} APR, ${fmtUsd(r.grossFeeUsdPerDayReal)}/day`);
    const h6Note = r.priceChange6hFrac != null ? `, 6h ratio move=${(r.priceChange6hFrac * 100).toFixed(2)}% (context only)` : '';
    console.log(`  IL model: ${r.ilModel}`);
    console.log(`  IL drag (${r.priceMoveIsRealOrFallback}, |24h ratio move|=${(r.priceMoveFracUsed * 100).toFixed(2)}%${h6Note}, amortized/day): ${fmtUsd(r.ilUsdPerDay)}`);
    console.log(`  Rebalance-cost amortization: -${fmtUsd(rebalanceCostPerDayUsd)}/day`);
    console.log(`  => NET: ${fmtPct(r.netApr)} APR, ${fmtUsd(r.netUsdPerDay)}/day`);
    console.log(`  ${r.note}\n`);
  }

  if (rows.length) {
    console.table(rows);
  } else {
    console.error('[capital_calculator] no pools returned usable real live data -- nothing to report');
    process.exit(1);
  }
}

if (require.main === module) {
  main().catch(e => {
    console.error('[capital_calculator] fatal error:', e);
    process.exit(1);
  });
}

module.exports = { computeForPool, computeFeeShare, fetchPool, fetchRaydiumPool, fetchOrcaPool, fetchMeteoraPool, fetchDexScreenerPriceChange, ilDlmmBinRange, POOLS, RANGE_D, M, ASSUMED_PRICE_MOVE_FRAC_FALLBACK };
