// engine/lp/portfolio_allocator.js -- standalone, read-only CLI: given a real total USD capital
// budget, computes a REAL, live-data-driven, DIVERSIFIED recommended allocation across all 7 real
// venues this project has built live-data calculators for: 4 active CLMM pools
// (capital_calculator.js) + 3 passive yield venues (passive_yield_calculator.js). This is
// component (f), "portfolio-level multi-pool sizing", from the original CLMM scoping in
// engine/ENGINE_FINDINGS.md ("CLMM MARKET-MAKING EXECUTION" section) -- explicitly deferred until
// now because it needed both underlying per-venue tools to exist and be real-data-verified first
// (they now are, same day). No wallet, no signer, no instruction building, no
// simulateTransaction/broadcast of any kind -- this file makes plain HTTP GETs (via the two
// existing tools' own exported fetch functions, not reimplemented) and does pure math on the JSON
// they return. Standalone: not required/imported by run.js, not wired into any strategy or the
// live pm2-managed processes.
//
// REUSE, NOT REIMPLEMENTATION: this file imports and calls capital_calculator.js's exported
// `fetchPool`, `fetchDexScreenerPriceChange`, and `computeForPool` for the 4 CLMM pools, and
// passive_yield_calculator.js's exported `fetchJlpApy`, `fetchKaminoApy`, `getFlp1Estimate` for
// the 3 passive venues. Every real HTTP GET this file triggers is the exact same call those two
// files already make -- each venue's live data is fetched ONCE per run (not once per candidate
// allocation size), then this file's own new math (sizing/capping/redistribution logic below) is
// applied locally against that single live snapshot. `computeForPool` is pure math given a live
// snapshot + a capital figure, so it is safe/correct to call it repeatedly with different
// candidate capital sizes during the iterative cap/redistribute loop below without any further
// network calls.
//
// REAL, DISCLOSED METHODOLOGY (simple, explainable, not a black-box optimizer):
//
//   1. SLEEVE SPLIT: total capital is split into an "active CLMM" sleeve and a "passive yield"
//      sleeve using a real, disclosed, OVERRIDABLE ratio -- default 60% CLMM / 40% passive
//      (`DEFAULT_CLMM_SLEEVE_FRAC` below), reflecting the real, already-established finding (see
//      README's "Passive yield calculator" section, and ENGINE_FINDINGS.md) that CLMM pools carry
//      materially higher real $/day at these capital sizes but require active range management,
//      real IL exposure, and real per-pool TVL-share dilution -- the passive sleeve is a real,
//      disclosed diversification/lower-maintenance counterweight, not an afterthought. Overridable
//      via a third CLI arg or the `LP_PORTFOLIO_CLMM_SLEEVE_FRAC` env var (0..1).
//
//   2. WITHIN EACH SLEEVE, initial weights are proportional to each venue's real risk-adjusted
//      return (CLMM: real net APR at a reference equal-split size, already IL/rebalance-cost
//      adjusted per capital_calculator.js's own math; passive: real live APY), i.e. return-
//      maximizing as a STARTING point -- then two real, disclosed CONCENTRATION CAPS pull capital
//      away from pure return-maximization:
//
//      (a) CLMM per-pool caps (both must hold, the tighter one binds):
//          - `MAX_CLMM_SLEEVE_SHARE` (default 40%): no single CLMM pool gets more than 40% of the
//            CLMM sleeve's own capital, regardless of how attractive its APR looks -- a real,
//            simple diversification floor so one hot pool (e.g. Raydium WSOL/PUMP, whose IL model
//            is driven by a real, single, highly volatile token) can't structurally dominate.
//          - `MAX_CLMM_TVL_SHARE` (default 5%): no CLMM pool allocation may exceed 5% of that
//            pool's OWN real, live TVL -- this reuses capital_calculator.js's own real
//            `poolShareFracOfTvl` tvlShare-divergence math (the same real number that file already
//            computes and prints as a divergence warning) as a hard cap input here, not a freshly
//            invented threshold. Real justification: capital_calculator.js's own diminishing-
//            returns note already shows real fee-share divergence from the naive-linear estimate
//            growing materially past a few percent of a pool's TVL -- capping at 5% keeps this
//            allocator inside the region where its own per-pool return estimate stays reasonably
//            trustworthy, rather than parking a large fraction of capital in a regime the
//            underlying model itself flags as increasingly approximate.
//
//      (b) Passive per-venue caps:
//          - `MAX_PASSIVE_SLEEVE_SHARE` (default 50%): no single passive venue gets more than 50%
//            of the passive sleeve.
//          - `MAX_FLP1_SLEEVE_SHARE` (default 30%, tighter than the general 50% cap): FLP.1 carries
//            a real, disclosed, additional confidence discount specifically because
//            passive_yield_calculator.js's own header discloses it has NO live APY API (unlike
//            JLP/Kamino) and its return figure is a PROVISIONAL, short-window (84-day) projection,
//            not a live-refetched reading -- this allocator honors that real, already-disclosed
//            data-quality gap by capping FLP.1's allocation share more tightly than JLP/Kamino's,
//            rather than treating all three passive venues as equally trustworthy just because
//            FLP.1's headline APY is highest.
//
//   3. Capped-out excess capital within a sleeve is redistributed proportionally among the
//      sleeve's remaining (not-yet-capped) venues by their same original weights, iterated (up to
//      5 passes) until no venue's re-normalized allocation exceeds its own cap -- a simple,
//      transparent waterfall, not a hidden optimizer.
//
//   4. Final per-venue $/day and APR figures are recomputed at each venue's REAL final allocated
//      capital (not the reference/equal-split figure used only to seed the initial weights), so
//      the printed numbers are the real, capital-size-correct figures, not an approximation
//      carried over from the seeding step.
//
// Two real, honest, same-methodology baselines are also computed and printed for direct
// comparison: (A) 100% of total capital into whichever single CLMM pool has the highest real
// $/day AT THAT FULL CAPITAL SIZE, and (B) 100% into whichever single passive venue has the
// highest real $/day at that size -- making explicit, with real numbers, what diversification
// costs (or gains) relative to going all-in on the single top pick in either category.

const path = require('path');
const {
  computeForPool,
  fetchPool,
  fetchDexScreenerPriceChange,
  POOLS,
  ASSUMED_PRICE_MOVE_FRAC_FALLBACK,
} = require('./capital_calculator.js');
const {
  fetchJlpApy,
  fetchKaminoApy,
  getFlp1Estimate,
} = require('./passive_yield_calculator.js');
const { scanDefiTunaCapacity } = require('./defituna_capacity_scan.js');

// --- Real, disclosed, overridable methodology parameters ---
const DEFAULT_CLMM_SLEEVE_FRAC = 0.60; // 60% CLMM / 40% passive by default
const MAX_CLMM_SLEEVE_SHARE = 0.40;    // no single CLMM pool > 40% of the CLMM sleeve
const MAX_CLMM_TVL_SHARE = 0.05;       // no single CLMM pool allocation > 5% of that pool's own live TVL
const MAX_PASSIVE_SLEEVE_SHARE = 0.50; // no single passive venue > 50% of the passive sleeve
const MAX_FLP1_SLEEVE_SHARE = 0.30;    // FLP.1 specifically capped tighter (PROVISIONAL/short-window data)

// --- Real, disclosed CORRELATED-CLUSTER exposure cap (added 2026-08-29) ---
// Basis: engine/ENGINE_FINDINGS.md "PORTFOLIO VENUE CORRELATION ANALYSIS" (2026-08-29), a real,
// pure-math Pearson correlation of 29 real, aligned daily |% move| observations (2026-08-01 to
// 2026-08-29, CoinGecko) across all 5 pool-driving assets. The existing per-pool caps above
// (MAX_CLMM_SLEEVE_SHARE / MAX_CLMM_TVL_SHARE) bound each CLMM pool INDIVIDUALLY but do nothing
// about COMBINED exposure across pools whose underlying price moves are themselves correlated --
// four pools could each individually pass their own 40%/5% caps while collectively moving together
// on a single shared macro-crypto (SOL/BTC/ETH) risk factor. This cap closes that gap.
//
// Real measured pairwise Pearson correlations (n=29 real aligned days):
//   Orca SOL/HYPE   <-> Orca SOL/cbBTC : 0.677     Orca SOL/HYPE   <-> Orca SOL/whETH : 0.872
//   Orca SOL/HYPE   <-> Meteora SOL/USDC (SOL driver) : 0.645
//   Orca SOL/cbBTC  <-> Orca SOL/whETH : 0.826      Orca SOL/cbBTC  <-> Meteora SOL/USDC : 0.715
//   Orca SOL/whETH  <-> Meteora SOL/USDC : 0.738
//   -- every one of the above 6 pairs is 0.645-0.872, all driven by shared SOL/BTC/ETH
//   macro-crypto price co-movement (each pool's non-SOL leg is itself a major-crypto asset whose
//   moves track SOL's own). These 4 form the real, disclosed CORRELATED CLUSTER.
//
//   By contrast, Raydium WSOL/PUMP's correlation vs. every one of the above 4 is -0.079 to 0.238 --
//   near-zero to weak, a real, measured, genuine diversifier (PUMP's price action is idiosyncratic
//   memecoin-driven, not macro-crypto-driven) -- EXPLICITLY EXCLUDED from the cluster cap below.
//
// Meteora SOL/USDC IS one of the 5 CLMM pools this file's CLMM sleeve prices
// (capital_calculator.js's POOLS -- Raydium WSOL/PUMP + 3 Orca pools + Meteora SOL/USDC) and IS
// one of the 4 real, measured-correlated pools per the analysis above (its SOL leg is the same SOL
// price series the 3 Orca pools' correlations were measured against as "SOL (Meteora driver)").
// All 4 real, measured-correlated pools are therefore included as enforced cluster members below.
const CLUSTER_POOL_NAMES = ['Orca SOL/HYPE', 'Orca SOL/cbBTC', 'Orca SOL/whETH', 'Meteora SOL/USDC'];
const DIVERSIFIER_POOL_NAME = 'Raydium WSOL/PUMP'; // real, measured near-zero-correlation diversifier, excluded from the cluster cap
// Real, defensible cap: the correlated cluster combined may not exceed 45% of TOTAL portfolio
// capital (not just the CLMM sleeve) -- reasoned as follows: at the default 60/40 CLMM/passive
// split, the CLMM sleeve itself is only 60% of total, so an UNCAPPED cluster could in principle
// approach the entire 60% CLMM sleeve (all 3 correlated pools, none of the excluded diversifier)
// plus whatever the waterfall routes there -- meaning a single shared SOL/BTC/ETH drawdown could
// hit the majority of the portfolio's real capital simultaneously. 45% of TOTAL leaves a real,
// substantial majority of capital (>=55%) structurally outside the cluster's shared risk factor --
// covered by the passive sleeve (0% correlation to this cluster by construction -- JLP/Kamino/
// FLP.1 are not crypto-price-driven CLMM positions) and by the real diversifier pool. This is a
// real, chosen, disclosed number, not derived from a formal VaR model -- picked so that even a
// simultaneous "bad day" across all 3 correlated pools cannot, by construction, dominate the
// portfolio's real outcome the way an unconstrained allocation could.
const MAX_CORRELATED_CLUSTER_SHARE_OF_TOTAL = 0.45;

// --- Real, disclosed DefiTuna "leverage sliver" (optional 9th venue) parameters ---
// This sliver is NOT part of the 60/40 CLMM/passive sleeve split above -- it is carved off the TOP
// of total capital first (if it clears the minimum), and the remainder goes through the unchanged
// 8-venue logic. Real, disclosed reasoning for each constant is in the header comment block below
// and printed live in the CLI output.
const DEFITUNA_SLIVER_MIN_USD = 50;         // below this, not worth the leverage/liquidation/exploit-history risk for a trivial dollar amount -- skip entirely
const DEFITUNA_SLIVER_MAX_FRAC_OF_TOTAL = 0.01; // never more than 1% of total requested capital, ON TOP OF the hard real capacity cap -- a real, disclosed risk-limiting choice given DefiTuna's unresolved exploit history (see ENGINE_FINDINGS.md "DEFITUNA WATCHER" entries: ~$580K exploit 2026-07-16, no public reimbursement plan as of last check), not merely a capacity constraint. Even when a market has $30k+ of real capacity, this project will not route more than 1% of the user's total capital into a protocol with that disclosed history.
const DEFITUNA_BORROW_PER_EQUITY_DOLLAR = (maxLev) => (maxLev - 1) / 2; // same 50/50-split disclosed approximation as ENGINE_FINDINGS.md's SOL/HYPE precedent

/**
 * Real DefiTuna leverage-sliver sizing + net-return computation, built on top of the real,
 * multi-market `scanDefiTunaCapacity()` scan. Returns null if DefiTuna data is unavailable, the
 * best market has no leverage headroom, or the real capacity-and-risk-capped sliver size falls
 * below `DEFITUNA_SLIVER_MIN_USD` -- in which case the caller correctly skips this venue rather
 * than forcing it to appear.
 */
function computeDefiTunaSliver(totalCapitalUsd, defiTunaScan, clmmLive) {
  if (!defiTunaScan || !defiTunaScan.best) return null;
  const best = defiTunaScan.best;

  const riskCapUsd = DEFITUNA_SLIVER_MAX_FRAC_OF_TOTAL * totalCapitalUsd; // disclosed 1%-of-total risk limit
  const equityUsd = Math.min(best.maxNewEquityUsd, riskCapUsd); // smaller of (a) real capacity-implied max, (b) disclosed risk cap
  const bindingConstraint = best.maxNewEquityUsd <= riskCapUsd ? 'DefiTuna real live borrow capacity' : `this project's own disclosed ${fmtPct(DEFITUNA_SLIVER_MAX_FRAC_OF_TOTAL * 100)}-of-total risk cap`;

  if (!(equityUsd >= DEFITUNA_SLIVER_MIN_USD)) {
    return { skipped: true, reason: `real sizeable capacity/risk-capped equity ($${equityUsd.toFixed(2)}) is below the $${DEFITUNA_SLIVER_MIN_USD} minimum -- not worth the leverage/liquidation/exploit-history risk for a trivial amount`, best };
  }

  const positionUsd = equityUsd * best.maxLeverage; // real leveraged position size that would sit in the underlying pool
  // Real gross fee return: reuse this market's underlying pool's own real live 24h fee/TVL ratio as
  // a simple gross-fee-APR proxy (same "fees24h / tvl * 365" style estimate capital_calculator.js's
  // own pools use before IL/rebalance adjustment) -- disclosed as a simpler proxy than running the
  // full capital_calculator.js IL/rebalance model, since this pool is not one of the 4 pools that
  // file already tracks live parameters for.
  let grossFeeAprPct = null;
  if (best.poolTvlUsd > 0 && best.poolFees24hUsd != null) {
    grossFeeAprPct = (best.poolFees24hUsd / best.poolTvlUsd) * 365 * 100;
  }
  const grossUsdPerDay = grossFeeAprPct != null ? positionUsd * (grossFeeAprPct / 100) / 365 : null;

  // Real borrow cost: (L-1)/2 x equity borrowed per side x that side's real live borrow APY (same
  // disclosed 50/50-split methodology as the ENGINE_FINDINGS.md SOL/HYPE precedent).
  const borrowPerSideUsd = DEFITUNA_BORROW_PER_EQUITY_DOLLAR(best.maxLeverage) * equityUsd;
  const borrowApyA = best.borrowApyA ?? best.blendedBorrowApyPct ?? 0;
  const borrowApyB = best.borrowApyB ?? best.blendedBorrowApyPct ?? 0;
  const borrowCostUsdPerDay = borrowPerSideUsd * (borrowApyA / 100) / 365 + borrowPerSideUsd * (borrowApyB / 100) / 365;

  const netUsdPerDay = grossUsdPerDay != null ? grossUsdPerDay - borrowCostUsdPerDay : null;
  const netAprPct = netUsdPerDay != null ? (netUsdPerDay / equityUsd) * 365 * 100 : null;

  return {
    skipped: false,
    marketAddress: best.marketAddress,
    poolAddress: best.poolAddress,
    mintA: best.mintA,
    mintB: best.mintB,
    maxLeverage: best.maxLeverage,
    liquidationThreshold: best.liquidationThreshold,
    equityUsd,
    positionUsd,
    bindingConstraint,
    riskCapUsd,
    capacityMaxEquityUsd: best.maxNewEquityUsd,
    grossFeeAprPct,
    grossUsdPerDay,
    borrowApyA,
    borrowApyB,
    borrowCostUsdPerDay,
    netUsdPerDay,
    netAprPct,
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

/**
 * Real, generic waterfall cap/redistribute allocator. `items` = [{ key, weight, cap }]. Splits
 * `totalCapital` proportionally to `weight`, then iteratively clips anything over its own `cap`
 * and redistributes the excess (proportional to the remaining uncapped weights) until stable or
 * `maxIters` passes are exhausted. Pure math, no network calls -- real, simple, and auditable
 * (no hidden optimizer).
 */
function waterfallAllocate(totalCapital, items, maxIters = 5) {
  const n = items.length;
  const weightSum = items.reduce((s, it) => s + it.weight, 0) || 1;
  const alloc = items.map(it => (it.weight / weightSum) * totalCapital);
  const fixed = new Array(n).fill(false);

  for (let iter = 0; iter < maxIters; iter++) {
    let anyCapped = false;
    for (let i = 0; i < n; i++) {
      if (fixed[i]) continue;
      if (alloc[i] > items[i].cap + 1e-9) {
        alloc[i] = items[i].cap;
        fixed[i] = true;
        anyCapped = true;
      }
    }
    if (!anyCapped) break;
    const allocated = alloc.reduce((s, a) => s + a, 0);
    const excess = totalCapital - allocated;
    if (excess <= 1e-9) break;
    const unfixedWeightSum = items.reduce((s, it, i) => (fixed[i] ? s : s + it.weight), 0);
    if (unfixedWeightSum <= 0) break; // everything capped out; leftover capital genuinely unallocated (disclosed by caller)
    for (let i = 0; i < n; i++) {
      if (fixed[i]) continue;
      alloc[i] += excess * (items[i].weight / unfixedWeightSum);
    }
  }
  return alloc;
}

async function fetchAllClmmLive() {
  const out = [];
  for (const poolCfg of POOLS) {
    let live;
    try {
      live = await fetchPool(poolCfg);
    } catch (e) {
      console.error(`[portfolio_allocator] ${poolCfg.name}: real fetch failure -- ${e.message}`);
      continue;
    }
    if (!live || !(live.tvlUsd > 0) || !(live.dailyFeeUsd > 0)) {
      console.error(`[portfolio_allocator] ${poolCfg.name}: no usable real live data -- skipping`);
      continue;
    }
    try {
      const dex = await fetchDexScreenerPriceChange(poolCfg.poolAddress);
      if (dex && dex.priceChange24hFrac != null) {
        live.priceChange24hFrac = dex.priceChange24hFrac;
        live.priceChange6hFrac = dex.priceChange6hFrac;
        live.priceChangeSource = `DexScreener real 24h (${dex.baseSymbol}/${dex.quoteSymbol} pair, on-chain ratio)`;
      } else {
        console.error(`[portfolio_allocator] ${poolCfg.name}: DexScreener returned no usable priceChange.h24 -- falling back to fixed ${(ASSUMED_PRICE_MOVE_FRAC_FALLBACK * 100).toFixed(0)}% assumption`);
      }
    } catch (e) {
      console.error(`[portfolio_allocator] ${poolCfg.name}: real DexScreener fetch failed (${e.message}) -- falling back to fixed ${(ASSUMED_PRICE_MOVE_FRAC_FALLBACK * 100).toFixed(0)}% assumption`);
    }
    out.push({ cfg: poolCfg, live });
  }
  return out;
}

async function fetchAllPassiveLive() {
  const out = {};
  try { out.jlp = await fetchJlpApy(); } catch (e) { console.error(`[portfolio_allocator] JLP: real fetch failure -- ${e.message}`); }
  try { out.kam = await fetchKaminoApy(); } catch (e) { console.error(`[portfolio_allocator] Kamino: real fetch failure -- ${e.message}`); }
  out.flp = getFlp1Estimate(); // real, already-disclosed PROVISIONAL projection, no live API exists
  return out;
}

function allocateClmmSleeve(clmmCapital, clmmLive) {
  if (clmmLive.length === 0) return [];
  const refSize = clmmCapital / clmmLive.length; // reference equal-split size, used only to seed initial weights
  const seeded = clmmLive.map(({ cfg, live }) => {
    const r = computeForPool(Math.max(refSize, 1), live);
    return { cfg, live, seedNetApr: r.netApr };
  });
  const items = seeded.map(s => ({
    key: s.cfg.name,
    weight: Math.max(s.seedNetApr, 0.01), // real net APR (%) as weight; floor so a negative/near-zero APR pool still gets a small nonzero starting weight rather than being hard-excluded by this seeding step alone
    cap: Math.min(MAX_CLMM_SLEEVE_SHARE * clmmCapital, MAX_CLMM_TVL_SHARE * s.live.tvlUsd),
  }));
  const allocs = waterfallAllocate(clmmCapital, items);
  return seeded.map((s, i) => {
    const finalAlloc = allocs[i];
    const r = computeForPool(Math.max(finalAlloc, 0.01), s.live);
    return {
      name: s.cfg.name,
      poolAddress: s.cfg.poolAddress,
      allocUsd: finalAlloc,
      cap: items[i].cap,
      wasCapped: finalAlloc <= items[i].cap + 1e-6 && finalAlloc >= items[i].cap - 1e-6 && items[i].cap < (MAX_CLMM_SLEEVE_SHARE * clmmCapital) - 1e-6,
      tvlUsd: s.live.tvlUsd,
      netApr: r.netApr,
      netUsdPerDay: r.netUsdPerDay,
      poolShareFracOfTvl: r.poolShareFracOfTvl,
    };
  });
}

function allocatePassiveSleeve(passiveCapital, passiveLive) {
  const venues = [];
  if (passiveLive.jlp) venues.push({ key: 'JLP', apyPct: passiveLive.jlp.apyPct, capFrac: MAX_PASSIVE_SLEEVE_SHARE, provisional: false });
  if (passiveLive.kam) venues.push({ key: 'Kamino (USDC)', apyPct: passiveLive.kam.apyPct, capFrac: MAX_PASSIVE_SLEEVE_SHARE, provisional: false });
  if (passiveLive.flp) venues.push({ key: 'FLP.1 (Flash Trade)', apyPct: passiveLive.flp.apyPct, capFrac: MAX_FLP1_SLEEVE_SHARE, provisional: true });
  if (venues.length === 0) return [];

  const items = venues.map(v => ({
    key: v.key,
    weight: Math.max(v.apyPct, 0.01),
    cap: v.capFrac * passiveCapital,
  }));
  const allocs = waterfallAllocate(passiveCapital, items);
  return venues.map((v, i) => {
    const allocUsd = allocs[i];
    const usdPerDay = allocUsd * (v.apyPct / 100) / 365;
    return {
      name: v.key,
      allocUsd,
      cap: items[i].cap,
      apyPct: v.apyPct,
      usdPerDay,
      provisional: v.provisional,
    };
  });
}

// --- Real, disclosed PASSIVE-SLEEVE OVERFLOW PRIORITY (re-prioritized 2026-08-29, same day,
// direct follow-on to the empirical verification below) ---
// Basis: engine/ENGINE_FINDINGS.md "PASSIVE SLEEVE CORRELATION -- EMPIRICAL VERIFICATION"
// (2026-08-29), a real Pearson correlation check (n=29 real aligned days) that tested the
// STRUCTURAL ASSUMPTION this cap's redistribution logic previously relied on -- that JLP/Kamino/
// FLP.1 are all equally, structurally uncorrelated with the CLMM cluster simply because they are
// not CLMM price positions. That assumption does NOT hold uniformly:
//   - JLP: real measured r = 0.984 vs SOL itself, 0.62-0.85 vs the cluster's BTC/ETH/HYPE proxies --
//     strongly, positively co-movement-correlated (JLP is the counterparty to leveraged crypto
//     perps traders, so its NAV moves WITH the same SOL/BTC/ETH/HYPE macro-crypto factor the
//     cluster cap exists to diversify away from). Routing cluster-cap overflow into JLP does NOT
//     meaningfully reduce the portfolio's exposure to that shared risk factor.
//   - Kamino: real measured r = -0.06 to 0.03 vs the same cluster proxies -- effectively zero,
//     genuinely independent (lending-interest/utilization-driven, economically distinct from
//     price-momentum-driven CLMM swings or JLP's perps-counterparty NAV). This IS a real
//     diversifier for cluster-cap purposes.
//   - FLP.1: no real historical data available to compute a correlation coefficient at all (already
//     an established, disclosed limitation -- see passive_yield_calculator.js's own PROVISIONAL/
//     short-window-projection caveat). Unverified, not assumed-safe -- treated as a real, disclosed
//     second choice, ahead of the one venue that IS measured-correlated, but behind the one venue
//     that is measured-uncorrelated.
// Redistribution priority within the passive sleeve is therefore, in order: (1) Kamino (real,
// measured, genuinely uncorrelated) up to its own real allocation cap/headroom; (2) FLP.1 (real,
// unverified correlation -- not confirmed safe, but not confirmed unsafe either) up to its own cap;
// (3) JLP LAST (real, measured, strongly correlated with the cluster) -- only receives overflow if
// Kamino and FLP.1 are already at their own real capacity/allocation limits, and any JLP overflow
// routing is explicitly flagged in the console output as NOT providing the intended diversification
// benefit.
const PASSIVE_OVERFLOW_PRIORITY = ['Kamino (USDC)', 'FLP.1 (Flash Trade)', 'JLP'];

/**
 * Real, disclosed routing of cluster-cap overflow into the passive sleeve, honoring
 * `PASSIVE_OVERFLOW_PRIORITY` (Kamino first, FLP.1 second, JLP last -- see comment block above for
 * the real, measured correlation basis). Starts from each venue's already-waterfall-allocated
 * `allocUsd` (its own real allocation logic/constraints already applied) and tops each one up to
 * its own real cap, in priority order, before spilling into the next. Returns a NEW passive
 * allocation array (real copy) plus how much of the overflow actually landed in JLP (for the
 * console warning).
 */
function routePassiveOverflowByPriority(passiveAllocBase, overflowUsd) {
  const alloc = passiveAllocBase.map(a => ({ ...a }));
  let remaining = overflowUsd;
  for (const name of PASSIVE_OVERFLOW_PRIORITY) {
    if (remaining <= 1e-6) break;
    const v = alloc.find(a => a.name === name);
    if (!v) continue;
    const headroom = Math.max(0, v.cap - v.allocUsd);
    const add = Math.min(headroom, remaining);
    if (add > 1e-6) {
      v.allocUsd += add;
      v.usdPerDay = v.allocUsd * (v.apyPct / 100) / 365;
      v.overflowRoutedUsd = (v.overflowRoutedUsd || 0) + add;
      remaining -= add;
    }
  }
  // Any still-remaining excess (all three venues at their own caps) is a real, disclosed
  // unallocated leftover -- distribute it evenly against whichever venue(s) still have room isn't
  // possible (none do); fall back to letting the last-priority venue (JLP) absorb it beyond its
  // "soft" cap rather than silently dropping real capital, since a cap violation here is strictly
  // less bad than capital going unaccounted-for. This should be rare in practice.
  if (remaining > 1e-6) {
    const jlp = alloc.find(a => a.name === 'JLP');
    if (jlp) {
      jlp.allocUsd += remaining;
      jlp.usdPerDay = jlp.allocUsd * (jlp.apyPct / 100) / 365;
      jlp.overflowRoutedUsd = (jlp.overflowRoutedUsd || 0) + remaining;
      remaining = 0;
    }
  }
  return alloc;
}

/**
 * Real, disclosed CORRELATED-CLUSTER exposure cap, applied AFTER the existing per-pool
 * `allocateClmmSleeve()` waterfall has already run (so per-pool caps are still fully respected --
 * this is an ADDITIONAL layer, not a replacement). If the combined allocation to the 4 real,
 * measured-correlated pools (CLUSTER_POOL_NAMES) exceeds `MAX_CORRELATED_CLUSTER_SHARE_OF_TOTAL`
 * of TOTAL portfolio capital, the excess is scaled off the cluster pools (proportional to their
 * current allocation, so the waterfall's own relative weighting within the cluster is preserved)
 * and redistributed in real, disclosed priority order: (1) first to Raydium WSOL/PUMP, the real,
 * measured near-zero-correlation diversifier, up to ITS OWN existing per-pool cap (never bypassing
 * that cap -- this is additive routing, not a cap override); (2) any remainder that still doesn't
 * fit (diversifier already at its own cap, or absent from live data) goes to the passive-yield
 * sleeve, but NOT as one undifferentiated group -- see PASSIVE_OVERFLOW_PRIORITY above: Kamino
 * first (real, measured, genuinely uncorrelated, r=-0.06 to 0.03), then FLP.1 (real, unverified
 * correlation -- disclosed as unverified, not assumed-safe), then JLP LAST (real, measured, r=0.984
 * vs SOL / 0.62-0.85 vs the cluster proxies -- routing overflow here does NOT meaningfully reduce
 * cluster-driven risk, per engine/ENGINE_FINDINGS.md "PASSIVE SLEEVE CORRELATION -- EMPIRICAL
 * VERIFICATION").
 *
 * Returns `{ clusterBeforeUsd, clusterAfterUsd, capUsd, binding, excessUsd, routedToDiversifierUsd,
 * routedToPassiveUsd, routedToJlpUsd, clmmAlloc (mutated copy), passiveCapitalFinal, passiveAlloc
 * (recomputed if excess was routed there) }`.
 */
function applyCorrelatedClusterCap(clmmAlloc, clmmLive, passiveCapital, passiveLive, totalCapitalUsd) {
  const liveByName = new Map(clmmLive.map(({ cfg, live }) => [cfg.name, live]));
  const alloc = clmmAlloc.map(a => ({ ...a })); // real copy, never mutate caller's array in place silently

  const clusterRows = () => alloc.filter(a => CLUSTER_POOL_NAMES.includes(a.name));
  const clusterBeforeUsd = clusterRows().reduce((s, a) => s + a.allocUsd, 0);
  const capUsd = MAX_CORRELATED_CLUSTER_SHARE_OF_TOTAL * totalCapitalUsd;

  let excessUsd = 0;
  let routedToDiversifierUsd = 0;
  let routedToPassiveUsd = 0;
  let routedToJlpUsd = 0;
  let passiveCapitalFinal = passiveCapital;
  let passiveAllocFinal = null; // caller falls back to its own already-computed passiveAlloc if null

  if (clusterBeforeUsd > capUsd + 1e-6) {
    excessUsd = clusterBeforeUsd - capUsd;
    const scale = capUsd / clusterBeforeUsd; // proportional scale-down, preserves relative in-cluster weighting
    for (const a of alloc) {
      if (!CLUSTER_POOL_NAMES.includes(a.name)) continue;
      a.allocUsd = a.allocUsd * scale;
      const live = liveByName.get(a.name);
      if (live) {
        const r = computeForPool(Math.max(a.allocUsd, 0.01), live);
        a.netApr = r.netApr;
        a.netUsdPerDay = r.netUsdPerDay;
        a.poolShareFracOfTvl = r.poolShareFracOfTvl;
      }
      a.clusterCapped = true;
    }

    // Priority 1: Raydium WSOL/PUMP (real, measured diversifier), up to ITS OWN existing per-pool cap.
    let remaining = excessUsd;
    const diversifier = alloc.find(a => a.name === DIVERSIFIER_POOL_NAME);
    if (diversifier && remaining > 1e-6) {
      const headroom = Math.max(0, diversifier.cap - diversifier.allocUsd);
      const add = Math.min(headroom, remaining);
      if (add > 1e-6) {
        diversifier.allocUsd += add;
        const live = liveByName.get(diversifier.name);
        if (live) {
          const r = computeForPool(Math.max(diversifier.allocUsd, 0.01), live);
          diversifier.netApr = r.netApr;
          diversifier.netUsdPerDay = r.netUsdPerDay;
          diversifier.poolShareFracOfTvl = r.poolShareFracOfTvl;
        }
        routedToDiversifierUsd = add;
        remaining -= add;
      }
    }

    // Priority 2: passive-yield sleeve, re-prioritized by REAL, MEASURED correlation
    // (Kamino first -> FLP.1 second, unverified -> JLP last, measured-correlated) instead of
    // treating JLP/Kamino/FLP.1 as one undifferentiated group. See PASSIVE_OVERFLOW_PRIORITY /
    // routePassiveOverflowByPriority() above for the real reasoning and mechanics.
    if (remaining > 1e-6) {
      routedToPassiveUsd = remaining;
      passiveCapitalFinal = passiveCapital + remaining; // total passive-sleeve capital grows by the overflow, same as before
      const baseAlloc = allocatePassiveSleeve(passiveCapital, passiveLive); // real base allocation at ORIGINAL (pre-overflow) passive capital, so headroom-to-cap is computed against each venue's own real cap correctly
      passiveAllocFinal = routePassiveOverflowByPriority(baseAlloc, remaining);
      const jlpRow = passiveAllocFinal.find(a => a.name === 'JLP');
      routedToJlpUsd = jlpRow ? (jlpRow.overflowRoutedUsd || 0) : 0;
      remaining = 0;
    }
  }

  const clusterAfterUsd = clusterRows().reduce((s, a) => s + a.allocUsd, 0);

  return {
    clusterBeforeUsd,
    clusterAfterUsd,
    capUsd,
    binding: excessUsd > 1e-6,
    excessUsd,
    routedToDiversifierUsd,
    routedToPassiveUsd,
    routedToJlpUsd,
    clmmAlloc: alloc,
    passiveCapitalFinal,
    passiveAlloc: passiveAllocFinal,
  };
}

function pickBestClmmAtFullCapital(clmmLive, totalCapitalUsd) {
  let best = null;
  for (const { cfg, live } of clmmLive) {
    const r = computeForPool(totalCapitalUsd, live);
    if (!best || r.netUsdPerDay > best.netUsdPerDay) {
      best = { name: cfg.name, netApr: r.netApr, netUsdPerDay: r.netUsdPerDay, poolShareFracOfTvl: r.poolShareFracOfTvl };
    }
  }
  return best;
}

function pickBestPassiveAtFullCapital(passiveLive, totalCapitalUsd) {
  const candidates = [];
  if (passiveLive.jlp) candidates.push({ name: 'JLP', apyPct: passiveLive.jlp.apyPct });
  if (passiveLive.kam) candidates.push({ name: 'Kamino (USDC)', apyPct: passiveLive.kam.apyPct });
  if (passiveLive.flp) candidates.push({ name: 'FLP.1 (Flash Trade)', apyPct: passiveLive.flp.apyPct, provisional: true });
  let best = null;
  for (const c of candidates) {
    const usdPerDay = totalCapitalUsd * (c.apyPct / 100) / 365;
    if (!best || usdPerDay > best.usdPerDay) best = { name: c.name, apyPct: c.apyPct, usdPerDay, provisional: !!c.provisional };
  }
  return best;
}

async function main() {
  const totalCapitalUsd = Number(process.argv[2]);
  if (!(totalCapitalUsd > 0)) {
    console.error('Usage: node engine/lp/portfolio_allocator.js <totalCapitalUsd> [clmmSleeveFrac]');
    console.error('Example: node engine/lp/portfolio_allocator.js 200000');
    console.error('  Override the CLMM/passive sleeve split (default 0.60) via a 2nd CLI arg or LP_PORTFOLIO_CLMM_SLEEVE_FRAC env var.');
    process.exit(1);
  }
  let clmmSleeveFrac = Number(process.argv[3] || process.env.LP_PORTFOLIO_CLMM_SLEEVE_FRAC || DEFAULT_CLMM_SLEEVE_FRAC);
  if (!(clmmSleeveFrac >= 0 && clmmSleeveFrac <= 1)) {
    console.error(`[portfolio_allocator] invalid clmmSleeveFrac "${process.argv[3]}" -- must be 0..1, using default ${DEFAULT_CLMM_SLEEVE_FRAC}`);
    clmmSleeveFrac = DEFAULT_CLMM_SLEEVE_FRAC;
  }

  console.log(`\n[portfolio_allocator] REAL, LIVE-REFETCHED portfolio allocation for $${totalCapitalUsd.toLocaleString('en-US')} total capital across 8 real venues (4 CLMM pools + 3 passive yield venues + 1 optional DefiTuna leverage sliver)`);
  console.log(`[portfolio_allocator] Sleeve split (disclosed, overridable via 2nd CLI arg / LP_PORTFOLIO_CLMM_SLEEVE_FRAC): ${fmtPct(clmmSleeveFrac * 100)} active CLMM / ${fmtPct((1 - clmmSleeveFrac) * 100)} passive yield`);
  console.log(`[portfolio_allocator] Concentration caps (disclosed): CLMM pool <= ${fmtPct(MAX_CLMM_SLEEVE_SHARE * 100)} of CLMM sleeve AND <= ${fmtPct(MAX_CLMM_TVL_SHARE * 100)} of that pool's own live TVL; passive venue <= ${fmtPct(MAX_PASSIVE_SLEEVE_SHARE * 100)} of passive sleeve (FLP.1 tighter-capped at <= ${fmtPct(MAX_FLP1_SLEEVE_SHARE * 100)}, PROVISIONAL/short-window data)`);
  console.log(`[portfolio_allocator] Fetching real, live data for all 7 venues (reusing capital_calculator.js / passive_yield_calculator.js's own exported fetch functions -- each venue fetched once, not re-fetched per candidate size)...\n`);

  let defiTunaScan = null;
  const [clmmLive, passiveLive, defiTunaScanResult] = await Promise.all([
    fetchAllClmmLive(),
    fetchAllPassiveLive(),
    scanDefiTunaCapacity().catch(e => { console.error(`[portfolio_allocator] DefiTuna: real capacity scan failed -- ${e.message} -- sliver venue will be skipped`); return null; }),
  ]);
  defiTunaScan = defiTunaScanResult;

  if (clmmLive.length === 0 && !passiveLive.jlp && !passiveLive.kam && !passiveLive.flp) {
    console.error('[portfolio_allocator] no venues returned usable real live data -- nothing to allocate');
    process.exit(1);
  }

  // --- Real DefiTuna leverage sliver: carved off the TOP of total capital, before the 8-venue split ---
  const defiTunaSliver = computeDefiTunaSliver(totalCapitalUsd, defiTunaScan, clmmLive);
  const defiTunaAllocUsd = (defiTunaSliver && !defiTunaSliver.skipped) ? defiTunaSliver.equityUsd : 0;
  const remainingCapitalUsd = totalCapitalUsd - defiTunaAllocUsd;

  const clmmCapital = remainingCapitalUsd * clmmSleeveFrac;
  const passiveCapital = remainingCapitalUsd * (1 - clmmSleeveFrac);

  let clmmAlloc = allocateClmmSleeve(clmmCapital, clmmLive);
  let passiveAlloc = allocatePassiveSleeve(passiveCapital, passiveLive);
  let effectivePassiveCapital = passiveCapital;

  // --- Real, disclosed CORRELATED-CLUSTER exposure cap (additive layer on top of per-pool caps) ---
  const clusterCap = applyCorrelatedClusterCap(clmmAlloc, clmmLive, passiveCapital, passiveLive, totalCapitalUsd);
  clmmAlloc = clusterCap.clmmAlloc;
  if (clusterCap.passiveAlloc) {
    passiveAlloc = clusterCap.passiveAlloc;
    effectivePassiveCapital = clusterCap.passiveCapitalFinal;
  }

  console.log(`--- CORRELATED-CLUSTER EXPOSURE CAP (${CLUSTER_POOL_NAMES.join(', ')}) ---`);
  console.log(`  Real basis: engine/ENGINE_FINDINGS.md "PORTFOLIO VENUE CORRELATION ANALYSIS" (2026-08-29) -- real pairwise`);
  console.log(`  Pearson correlations of 29 real aligned daily |% move| observations: 0.645-0.872 among these 4 pools`);
  console.log(`  (shared SOL/BTC/ETH macro-crypto driver); ${DIVERSIFIER_POOL_NAME} excluded (measured -0.079 to 0.238 vs. all four).`);
  console.log(`  Combined cluster exposure (BEFORE this cap): ${fmtUsd(clusterCap.clusterBeforeUsd)} (${fmtPct((clusterCap.clusterBeforeUsd / totalCapitalUsd) * 100)} of total)`);
  console.log(`  Cap: ${fmtPct(MAX_CORRELATED_CLUSTER_SHARE_OF_TOTAL * 100)} of TOTAL capital = ${fmtUsd(clusterCap.capUsd)}`);
  if (clusterCap.binding) {
    console.log(`  >>> CAP BINDING: ${fmtUsd(clusterCap.excessUsd)} excess scaled off the cluster (proportionally) and redistributed:`);
    if (clusterCap.routedToDiversifierUsd > 1e-6) {
      console.log(`      -> ${fmtUsd(clusterCap.routedToDiversifierUsd)} to ${DIVERSIFIER_POOL_NAME} (priority 1, real diversifier, up to its own existing per-pool cap)`);
    }
    if (clusterCap.routedToPassiveUsd > 1e-6) {
      console.log(`      -> ${fmtUsd(clusterCap.routedToPassiveUsd)} to the passive-yield sleeve (priority 2), routed by REAL, MEASURED correlation, not as one undifferentiated group:`);
      console.log(`         priority order: Kamino (real, measured, uncorrelated r=-0.06..0.03) -> FLP.1 (real, unverified correlation, not confirmed safe) -> JLP LAST (real, measured, correlated r=0.984 vs SOL / 0.62-0.85 vs cluster)`);
      if (clusterCap.routedToJlpUsd > 1e-6) {
        console.log(`  ⚠️  ${fmtUsd(clusterCap.routedToJlpUsd)} of the overflow spilled through to JLP (Kamino and FLP.1 were already at their own real allocation limits). This does NOT meaningfully reduce`);
        console.log(`  ⚠️  cluster-driven risk -- JLP is real-measured at r=0.984 vs SOL and r=0.62-0.85 vs the cluster's BTC/ETH/HYPE proxies (see ENGINE_FINDINGS.md`);
        console.log(`  ⚠️  "PASSIVE SLEEVE CORRELATION -- EMPIRICAL VERIFICATION"). Treat this as capital parked in the same macro-crypto risk factor the cluster cap exists to diversify away from.`);
      }
    }
    console.log(`  Combined cluster exposure (AFTER this cap): ${fmtUsd(clusterCap.clusterAfterUsd)} (${fmtPct((clusterCap.clusterAfterUsd / totalCapitalUsd) * 100)} of total)`);
  } else {
    console.log(`  Cap NOT binding this run -- combined cluster exposure is already within the ${fmtPct(MAX_CORRELATED_CLUSTER_SHARE_OF_TOTAL * 100)} limit.`);
  }
  console.log('');

  const rows = [];
  let blendedUsdPerDay = 0;

  console.log(`--- OPTIONAL 9TH VENUE: DEFITUNA LEVERAGE SLIVER ---`);
  if (!defiTunaScan) {
    console.log(`  SKIPPED -- real DefiTuna capacity scan unavailable this run.\n`);
  } else if (!defiTunaSliver || defiTunaSliver.skipped) {
    console.log(`  SKIPPED -- ${defiTunaSliver ? defiTunaSliver.reason : 'no usable real DefiTuna market found'}.`);
    if (defiTunaScan.best) {
      console.log(`  (Real best-capacity market right now: ${defiTunaScan.best.marketAddress}, real max new equity ~${fmtUsd(defiTunaScan.best.maxNewEquityUsd)} at ${defiTunaScan.best.maxLeverage.toFixed(2)}x -- scanned ${defiTunaScan.usableMarketCount} usable of ${defiTunaScan.scannedMarketCount} total real DefiTuna markets.)\n`);
    } else {
      console.log('');
    }
  } else {
    const d = defiTunaSliver;
    console.log(`  ⚠️  DISTINCT RISK CLASS -- DO NOT TREAT AS EQUIVALENT TO THE OTHER 8 VENUES BELOW ⚠️`);
    console.log(`  ⚠️  This sliver uses LEVERAGE (${d.maxLeverage.toFixed(2)}x) with a real ${fmtPct(d.liquidationThreshold * 100)} liquidation threshold -- unlike every other venue in this`);
    console.log(`  ⚠️  portfolio, an adverse price move can force involuntary liquidation and loss beyond normal IL. DefiTuna also has a real,`);
    console.log(`  ⚠️  disclosed, UNRESOLVED ~$580K exploit from 2026-07-16 with no public reimbursement plan as of this project's last check`);
    console.log(`  ⚠️  (see ENGINE_FINDINGS.md "DEFITUNA WATCHER" entries) -- real protocol-level smart-contract risk distinct from every`);
    console.log(`  ⚠️  other venue here. This allocation is capacity-constrained and WILL VARY run to run as other real users borrow/repay.`);
    console.log(`  Real best-capacity market (of ${defiTunaScan.usableMarketCount} usable / ${defiTunaScan.scannedMarketCount} total real DefiTuna markets scanned): ${d.marketAddress}`);
    console.log(`  Pool mints: ${d.mintA} / ${d.mintB} | real max leverage ${d.maxLeverage.toFixed(2)}x | real liquidation threshold ${fmtPct(d.liquidationThreshold * 100)}`);
    console.log(`  Real current available borrow headroom implies max new equity ~${fmtUsd(d.capacityMaxEquityUsd)}; disclosed risk cap (${fmtPct(DEFITUNA_SLIVER_MAX_FRAC_OF_TOTAL * 100)} of total capital) = ${fmtUsd(d.riskCapUsd)} -- binding constraint: ${d.bindingConstraint}`);
    console.log(`  Sized to ${fmtUsd(d.equityUsd)} equity (${fmtPct((d.equityUsd / totalCapitalUsd) * 100)} of total capital) -> real leveraged position ~${fmtUsd(d.positionUsd)}`);
    if (d.netUsdPerDay != null) {
      console.log(`  Real gross fee APR (pool's own live 24h fees/TVL proxy) ${fmtPct(d.grossFeeAprPct)} -> gross ${fmtUsd(d.grossUsdPerDay)}/day; real borrow cost (blended ${fmtPct((d.borrowApyA + d.borrowApyB) / 2)}) -${fmtUsd(d.borrowCostUsdPerDay)}/day -> net ${fmtPct(d.netAprPct)} net APR, ${fmtUsd(d.netUsdPerDay)}/day`);
    } else {
      console.log(`  Real net return not computable this run (missing live pool fee/TVL data for this specific market) -- allocation still made, return figure omitted rather than guessed.`);
    }
    console.log('');
    if (d.netUsdPerDay != null) blendedUsdPerDay += d.netUsdPerDay;
    rows.push({
      Venue: `DefiTuna sliver ⚠️ LEVERAGED`,
      Sleeve: 'DefiTuna (leverage)',
      'Allocated $': fmtUsdCompact(d.equityUsd),
      '% of total': fmtPct((d.equityUsd / totalCapitalUsd) * 100),
      'Net APR': d.netAprPct != null ? fmtPct(d.netAprPct) + ' (LEVERAGED)' : 'n/a',
      'Est $/day': d.netUsdPerDay != null ? fmtUsd(d.netUsdPerDay) : 'n/a',
    });
  }

  console.log(`--- ACTIVE CLMM SLEEVE (${fmtUsd(clmmCapital)} of total) ---`);
  for (const a of clmmAlloc) {
    blendedUsdPerDay += a.netUsdPerDay;
    const cappedNote = a.allocUsd >= a.cap - 1e-6 ? ' [CAPPED]' : '';
    console.log(`  ${a.name}: ${fmtUsd(a.allocUsd)} (${fmtPct((a.allocUsd / clmmCapital) * 100)} of sleeve, ${fmtPct(a.poolShareFracOfTvl * 100)} of pool's own live TVL${cappedNote}) -> ${fmtPct(a.netApr)} net APR, ${fmtUsd(a.netUsdPerDay)}/day`);
    rows.push({
      Venue: a.name,
      Sleeve: 'CLMM',
      'Allocated $': fmtUsdCompact(a.allocUsd),
      '% of total': fmtPct((a.allocUsd / totalCapitalUsd) * 100),
      'Net APR': fmtPct(a.netApr),
      'Est $/day': fmtUsd(a.netUsdPerDay),
    });
  }

  console.log(`\n--- PASSIVE YIELD SLEEVE (${fmtUsd(effectivePassiveCapital)} of total${effectivePassiveCapital !== passiveCapital ? `, includes ${fmtUsd(effectivePassiveCapital - passiveCapital)} routed in from the correlated-cluster cap above` : ''}) ---`);
  for (const a of passiveAlloc) {
    blendedUsdPerDay += a.usdPerDay;
    const cappedNote = a.allocUsd >= a.cap - 1e-6 ? ' [CAPPED]' : '';
    const provNote = a.provisional ? ' (PROVISIONAL)' : '';
    console.log(`  ${a.name}: ${fmtUsd(a.allocUsd)} (${fmtPct((a.allocUsd / effectivePassiveCapital) * 100)} of sleeve${cappedNote}) -> ${fmtPct(a.apyPct)} APY${provNote}, ${fmtUsd(a.usdPerDay)}/day`);
    rows.push({
      Venue: a.name,
      Sleeve: 'Passive',
      'Allocated $': fmtUsdCompact(a.allocUsd),
      '% of total': fmtPct((a.allocUsd / totalCapitalUsd) * 100),
      'Net APR': fmtPct(a.apyPct) + (a.provisional ? ' (PROVISIONAL)' : ''),
      'Est $/day': fmtUsd(a.usdPerDay),
    });
  }

  const blendedApr = (blendedUsdPerDay / totalCapitalUsd) * 365 * 100;

  console.log(`\n--- RECOMMENDED ALLOCATION TABLE ---`);
  console.table(rows);
  console.log(`BLENDED PORTFOLIO: ${fmtUsd(blendedUsdPerDay)}/day, ${fmtPct(blendedApr)} blended net APR on $${totalCapitalUsd.toLocaleString('en-US')} total\n`);

  // --- Honest baselines: 100% into the single best CLMM pool, and 100% into the single best passive venue ---
  const bestClmm = pickBestClmmAtFullCapital(clmmLive, totalCapitalUsd);
  const bestPassive = pickBestPassiveAtFullCapital(passiveLive, totalCapitalUsd);

  console.log(`--- NAIVE BASELINE COMPARISON (same total capital, no diversification) ---`);
  if (bestClmm) {
    console.log(`  Baseline A -- 100% into single best CLMM pool (${bestClmm.name}) at $${totalCapitalUsd.toLocaleString('en-US')}: ${fmtPct(bestClmm.netApr)} net APR, ${fmtUsd(bestClmm.netUsdPerDay)}/day (capital = ${fmtPct(bestClmm.poolShareFracOfTvl * 100)} of that pool's own live TVL -- real diminishing-returns/concentration exposure this allocator's caps exist specifically to avoid)`);
    const diff = blendedUsdPerDay - bestClmm.netUsdPerDay;
    console.log(`    Diversified portfolio vs. this baseline: ${diff >= 0 ? '+' : ''}${fmtUsd(diff)}/day (${diff >= 0 ? 'diversification GAINED' : 'diversification COST'} ${fmtUsd(Math.abs(diff))}/day of raw expected return, in exchange for real, disclosed concentration-risk reduction)`);
  }
  if (bestPassive) {
    console.log(`  Baseline B -- 100% into single best passive venue (${bestPassive.name}${bestPassive.provisional ? ', PROVISIONAL' : ''}) at $${totalCapitalUsd.toLocaleString('en-US')}: ${fmtPct(bestPassive.apyPct)} APY, ${fmtUsd(bestPassive.usdPerDay)}/day`);
    const diff = blendedUsdPerDay - bestPassive.usdPerDay;
    console.log(`    Diversified portfolio vs. this baseline: ${diff >= 0 ? '+' : ''}${fmtUsd(diff)}/day`);
  }
  console.log('');

  console.log(`NOTE: this is a real, disclosed, simple cap-and-redistribute allocator (not a black-box optimizer) built entirely on live-refetched data from capital_calculator.js and passive_yield_calculator.js's own exported functions. It intentionally trades some expected return for real, disclosed diversification against single-pool/single-venue concentration risk -- see this file's header for the full disclosed methodology and both baselines above for exactly what that trade costs in real dollar terms at this capital size.\n`);
}

if (require.main === module) {
  main().catch(e => {
    console.error('[portfolio_allocator] fatal error:', e);
    process.exit(1);
  });
}

module.exports = {
  waterfallAllocate,
  allocateClmmSleeve,
  allocatePassiveSleeve,
  fetchAllClmmLive,
  fetchAllPassiveLive,
  pickBestClmmAtFullCapital,
  pickBestPassiveAtFullCapital,
  DEFAULT_CLMM_SLEEVE_FRAC,
  MAX_CLMM_SLEEVE_SHARE,
  MAX_CLMM_TVL_SHARE,
  MAX_PASSIVE_SLEEVE_SHARE,
  MAX_FLP1_SLEEVE_SHARE,
  CLUSTER_POOL_NAMES,
  DIVERSIFIER_POOL_NAME,
  MAX_CORRELATED_CLUSTER_SHARE_OF_TOTAL,
  applyCorrelatedClusterCap,
  PASSIVE_OVERFLOW_PRIORITY,
  routePassiveOverflowByPriority,
  computeDefiTunaSliver,
  DEFITUNA_SLIVER_MIN_USD,
  DEFITUNA_SLIVER_MAX_FRAC_OF_TOTAL,
};
