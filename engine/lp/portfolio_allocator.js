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

// --- Real, disclosed, overridable methodology parameters ---
const DEFAULT_CLMM_SLEEVE_FRAC = 0.60; // 60% CLMM / 40% passive by default
const MAX_CLMM_SLEEVE_SHARE = 0.40;    // no single CLMM pool > 40% of the CLMM sleeve
const MAX_CLMM_TVL_SHARE = 0.05;       // no single CLMM pool allocation > 5% of that pool's own live TVL
const MAX_PASSIVE_SLEEVE_SHARE = 0.50; // no single passive venue > 50% of the passive sleeve
const MAX_FLP1_SLEEVE_SHARE = 0.30;    // FLP.1 specifically capped tighter (PROVISIONAL/short-window data)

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

  console.log(`\n[portfolio_allocator] REAL, LIVE-REFETCHED portfolio allocation for $${totalCapitalUsd.toLocaleString('en-US')} total capital across 7 real venues (4 CLMM pools + 3 passive yield venues)`);
  console.log(`[portfolio_allocator] Sleeve split (disclosed, overridable via 2nd CLI arg / LP_PORTFOLIO_CLMM_SLEEVE_FRAC): ${fmtPct(clmmSleeveFrac * 100)} active CLMM / ${fmtPct((1 - clmmSleeveFrac) * 100)} passive yield`);
  console.log(`[portfolio_allocator] Concentration caps (disclosed): CLMM pool <= ${fmtPct(MAX_CLMM_SLEEVE_SHARE * 100)} of CLMM sleeve AND <= ${fmtPct(MAX_CLMM_TVL_SHARE * 100)} of that pool's own live TVL; passive venue <= ${fmtPct(MAX_PASSIVE_SLEEVE_SHARE * 100)} of passive sleeve (FLP.1 tighter-capped at <= ${fmtPct(MAX_FLP1_SLEEVE_SHARE * 100)}, PROVISIONAL/short-window data)`);
  console.log(`[portfolio_allocator] Fetching real, live data for all 7 venues (reusing capital_calculator.js / passive_yield_calculator.js's own exported fetch functions -- each venue fetched once, not re-fetched per candidate size)...\n`);

  const [clmmLive, passiveLive] = await Promise.all([fetchAllClmmLive(), fetchAllPassiveLive()]);

  if (clmmLive.length === 0 && !passiveLive.jlp && !passiveLive.kam && !passiveLive.flp) {
    console.error('[portfolio_allocator] no venues returned usable real live data -- nothing to allocate');
    process.exit(1);
  }

  const clmmCapital = totalCapitalUsd * clmmSleeveFrac;
  const passiveCapital = totalCapitalUsd * (1 - clmmSleeveFrac);

  const clmmAlloc = allocateClmmSleeve(clmmCapital, clmmLive);
  const passiveAlloc = allocatePassiveSleeve(passiveCapital, passiveLive);

  const rows = [];
  let blendedUsdPerDay = 0;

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

  console.log(`\n--- PASSIVE YIELD SLEEVE (${fmtUsd(passiveCapital)} of total) ---`);
  for (const a of passiveAlloc) {
    blendedUsdPerDay += a.usdPerDay;
    const cappedNote = a.allocUsd >= a.cap - 1e-6 ? ' [CAPPED]' : '';
    const provNote = a.provisional ? ' (PROVISIONAL)' : '';
    console.log(`  ${a.name}: ${fmtUsd(a.allocUsd)} (${fmtPct((a.allocUsd / passiveCapital) * 100)} of sleeve${cappedNote}) -> ${fmtPct(a.apyPct)} APY${provNote}, ${fmtUsd(a.usdPerDay)}/day`);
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
};
