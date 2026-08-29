// engine/lp/defituna_standalone_calculator.js -- real, standalone, read-only CLI that computes what
// depositing an ENTIRE requested capital amount directly into DefiTuna leverage would look like --
// NO portfolio, NO diversification, NO 1% concentration cap. Built at the user's explicit, informed
// request as a differently-configured ALTERNATIVE to `portfolio_allocator.js`'s
// `computeDefiTunaSliver()`, which deliberately caps DefiTuna exposure at 1% of total portfolio
// capital given DefiTuna's real, unresolved ~$580K exploit (2026-07-16, no public reimbursement
// plan as of last check -- see ENGINE_FINDINGS.md "DEFITUNA WATCHER" entries). This tool does NOT
// change or remove that cap logic anywhere -- it is a new, separate, standalone tool that answers
// "what would 100% into DefiTuna look like," not a replacement or a recommendation.
//
// REUSE, NOT REIMPLEMENTATION: imports and calls `scanDefiTunaCapacity()` from
// `defituna_capacity_scan.js` unmodified -- same real, live, multi-market scan (all live DefiTuna
// markets, real available borrow headroom, real implied max new equity at real max leverage) used
// by the portfolio-allocator integration. Net-return methodology (gross fee APR proxy from the
// underlying pool's real live 24h fees/TVL ratio, minus real borrow cost at real live per-side
// vault borrow APYs, 50/50-by-USD split approximation) is the same disclosed methodology as
// `computeDefiTunaSliver()` and the earlier "DEFITUNA -- ILLUSTRATIVE LEVERAGED RETURN MATH" entry.
//
// SAFETY: no wallet, keypair, signer, instruction-building, or simulateTransaction/broadcast code.
// Pure HTTP GET (via scanDefiTunaCapacity's own fetch, not reimplemented) plus pure arithmetic.
// Does not touch engine/run.js, engine/strategies/*.js, or any live pm2-managed process. Does not
// modify portfolio_allocator.js's existing 1% cap logic.

const { scanDefiTunaCapacity } = require('./defituna_capacity_scan.js');
const { fetchDexScreenerPriceChange, ASSUMED_PRICE_MOVE_FRAC_FALLBACK } = require('./capital_calculator.js');

const DEFITUNA_BORROW_PER_EQUITY_DOLLAR = (maxLev) => (maxLev - 1) / 2; // same disclosed 50/50-split approximation as ENGINE_FINDINGS.md's SOL/HYPE precedent and portfolio_allocator.js

function fmtUsd(n) {
  if (n == null || !isFinite(n)) return 'n/a';
  return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function fmtPct(n) {
  if (n == null || !isFinite(n)) return 'n/a';
  return n.toFixed(2) + '%';
}

/**
 * Real, standalone, NO-CAP computation: given a requested capital amount and the real live
 * `scanDefiTunaCapacity()` result, computes what depositing the FULL requested amount directly
 * into DefiTuna's best-capacity market would look like -- capacity-limited by REAL, LIVE market
 * constraints only (not by any portfolio policy cap), with the honest disclosure that any
 * requested-but-undeployed excess simply sits unused since this standalone tool has no other venue
 * to redirect it to.
 */
async function computeDefiTunaStandalone(requestedCapitalUsd, defiTunaScan, priceMoveInfo) {
  if (!(requestedCapitalUsd > 0)) throw new Error('requestedCapitalUsd must be > 0');
  if (!defiTunaScan || !defiTunaScan.best) {
    return { error: 'No usable real DefiTuna market found in the live scan (none enabled with leverage > 1x).' };
  }
  const best = defiTunaScan.best;

  // REAL, HONEST: no 1%-of-total cap, no portfolio requirement -- the only limit is the market's
  // own real, live, current available capacity. Whatever the requested amount exceeds this by is
  // NOT deployed (this is a standalone DefiTuna-only tool, not a diversified allocator that can
  // redirect excess elsewhere).
  const deployedEquityUsd = Math.min(requestedCapitalUsd, best.maxNewEquityUsd);
  const capacityLimited = best.maxNewEquityUsd < requestedCapitalUsd;
  const undeployedUsd = Math.max(0, requestedCapitalUsd - deployedEquityUsd);

  const positionUsd = deployedEquityUsd * best.maxLeverage;

  // Real gross fee return: same simple proxy as computeDefiTunaSliver() -- underlying pool's own
  // real live 24h fee/TVL ratio, applied to the real leveraged position size.
  let grossFeeAprPct = null;
  if (best.poolTvlUsd > 0 && best.poolFees24hUsd != null) {
    grossFeeAprPct = (best.poolFees24hUsd / best.poolTvlUsd) * 365 * 100;
  }
  const grossUsdPerDay = (grossFeeAprPct != null && deployedEquityUsd > 0) ? positionUsd * (grossFeeAprPct / 100) / 365 : null;

  // Real borrow cost: (L-1)/2 x equity borrowed per side x that side's real live borrow APY.
  const borrowPerSideUsd = DEFITUNA_BORROW_PER_EQUITY_DOLLAR(best.maxLeverage) * deployedEquityUsd;
  const borrowApyA = best.borrowApyA ?? best.blendedBorrowApyPct ?? 0;
  const borrowApyB = best.borrowApyB ?? best.blendedBorrowApyPct ?? 0;
  const borrowCostUsdPerDay = borrowPerSideUsd * (borrowApyA / 100) / 365 + borrowPerSideUsd * (borrowApyB / 100) / 365;

  const netUsdPerDay = (grossUsdPerDay != null && deployedEquityUsd > 0) ? grossUsdPerDay - borrowCostUsdPerDay : null;
  const netAprPct = (netUsdPerDay != null && deployedEquityUsd > 0) ? (netUsdPerDay / deployedEquityUsd) * 365 * 100 : null;

  // Real, honest, NO-CAP risk numbers -- same liquidation-distance methodology as the
  // ENGINE_FINDINGS.md SOL/HYPE precedent: LTV0 = (L-1)/L, T = real liquidation threshold,
  // adverse-move-to-liquidation = 1 - LTV0/T (disclosed single-factor approximation of DefiTuna's
  // real two-sided getLpPositionLiquidationPrices(), not invoked here to stay in pure-math scope).
  const L = best.maxLeverage;
  const T = best.liquidationThreshold;
  const ltv0 = (L - 1) / L;
  const adverseMoveToLiquidationFrac = 1 - (ltv0 / T);

  const realVolFrac = priceMoveInfo && priceMoveInfo.priceChange24hFrac != null ? Math.abs(priceMoveInfo.priceChange24hFrac) : null;
  const volSource = realVolFrac != null ? 'real, live 24h DexScreener price-ratio move' : `fallback assumption (fixed ${(ASSUMED_PRICE_MOVE_FRAC_FALLBACK * 100).toFixed(0)}%, live fetch unavailable)`;
  const volFracUsed = realVolFrac != null ? realVolFrac : ASSUMED_PRICE_MOVE_FRAC_FALLBACK;
  const liquidationBufferMultiple = volFracUsed > 0 ? adverseMoveToLiquidationFrac / volFracUsed : null;

  return {
    requestedCapitalUsd,
    marketAddress: best.marketAddress,
    poolAddress: best.poolAddress,
    mintA: best.mintA,
    mintB: best.mintB,
    maxLeverage: L,
    liquidationThreshold: T,
    capacityMaxEquityUsd: best.maxNewEquityUsd,
    deployedEquityUsd,
    capacityLimited,
    undeployedUsd,
    positionUsd,
    grossFeeAprPct,
    grossUsdPerDay,
    borrowApyA,
    borrowApyB,
    borrowCostUsdPerDay,
    netUsdPerDay,
    netAprPct,
    adverseMoveToLiquidationFrac,
    realVolFrac,
    volSource,
    volFracUsed,
    liquidationBufferMultiple,
  };
}

function printResult(r) {
  if (r.error) {
    console.log(`\n[defituna_standalone_calculator] ERROR: ${r.error}`);
    return;
  }
  console.log(`\n${'='.repeat(78)}`);
  console.log(`REQUESTED CAPITAL: ${fmtUsd(r.requestedCapitalUsd)} -- 100% DIRECT INTO DEFITUNA (NO PORTFOLIO, NO CAP)`);
  console.log(`${'='.repeat(78)}`);
  console.log(`Best real, live-capacity DefiTuna market right now: ${r.marketAddress}`);
  console.log(`  Pool: ${r.poolAddress}  (${(r.mintA||'').slice(0,4)}../${(r.mintB||'').slice(0,4)}..)`);
  console.log(`  Real max leverage: ${r.maxLeverage.toFixed(2)}x   Real liquidation threshold: ${fmtPct(r.liquidationThreshold*100)}`);
  console.log(`  Real, live current available capacity (max new equity openable right now): ${fmtUsd(r.capacityMaxEquityUsd)}`);
  console.log(`\n--- DEPLOYMENT (real, live capacity-limited, NOT policy-capped) ---`);
  if (r.capacityLimited) {
    console.log(`  CAPACITY-LIMITED: requested ${fmtUsd(r.requestedCapitalUsd)} exceeds this market's real, current available capacity.`);
    console.log(`  Deployed: ${fmtUsd(r.deployedEquityUsd)} (the real max the market can actually support right now)`);
    console.log(`  UNDEPLOYED / UNUSED: ${fmtUsd(r.undeployedUsd)} -- this standalone tool does NOT redirect excess capital anywhere.`);
    console.log(`    (unlike portfolio_allocator.js, which routes leftover capital through 8 other diversified venues, this`);
    console.log(`     tool is DefiTuna-only -- the undeployed portion simply sits idle, uninvested, earning nothing here.)`);
  } else {
    console.log(`  FULLY DEPLOYABLE: requested ${fmtUsd(r.requestedCapitalUsd)} is within real, current available capacity.`);
    console.log(`  Deployed: ${fmtUsd(r.deployedEquityUsd)} (100% of requested capital)`);
  }
  console.log(`  Real leveraged position size (equity x ${r.maxLeverage.toFixed(2)}x): ${fmtUsd(r.positionUsd)}`);
  console.log(`\n--- REAL NET RETURN (on deployed equity, real live rates) ---`);
  console.log(`  Gross fee APR proxy (pool's real live 24h fees/TVL x 365): ${fmtPct(r.grossFeeAprPct)}   Gross $/day: ${fmtUsd(r.grossUsdPerDay)}`);
  console.log(`  Real live borrow APY -- side A: ${fmtPct(r.borrowApyA)}  side B: ${fmtPct(r.borrowApyB)}   Borrow cost $/day: ${fmtUsd(r.borrowCostUsdPerDay)}`);
  console.log(`  => NET: ${fmtPct(r.netAprPct)} APR   ${fmtUsd(r.netUsdPerDay)}/day`);
  console.log(`\n--- ⚠️  REAL RISK -- NOT SOFTENED BY ANY CAP ⚠️  ---`);
  console.log(`  Real leverage: ${r.maxLeverage.toFixed(2)}x   Real liquidation threshold: ${fmtPct(r.liquidationThreshold*100)}`);
  console.log(`  Real adverse price move that triggers liquidation: ${fmtPct(r.adverseMoveToLiquidationFrac*100)}`);
  console.log(`  Volatility context (${r.volSource}): |move| = ${fmtPct(r.volFracUsed*100)}`);
  console.log(`  Real liquidation buffer: ${r.liquidationBufferMultiple != null ? r.liquidationBufferMultiple.toFixed(2)+'x' : 'n/a'} the observed recent move`);
  console.log(`  *** Because this is a STANDALONE, NON-DIVERSIFIED tool, if 100% of the requested capital is deployed`);
  console.log(`      here, a liquidation event OR a repeat of DefiTuna's real, unresolved ~$580K exploit (2026-07-16,`);
  console.log(`      no public reimbursement plan as of last check) would put 100% of the DEPLOYED capital at risk --`);
  console.log(`      not a small percentage, as it would be under the risk-capped portfolio_allocator.js integration.`);
  console.log(`${'='.repeat(78)}\n`);
}

module.exports = { computeDefiTunaStandalone, DEFITUNA_BORROW_PER_EQUITY_DOLLAR, fmtUsd, fmtPct };

if (require.main === module) {
  (async () => {
    const capitalUsd = Number(process.argv[2]);
    if (!(capitalUsd > 0)) {
      console.error('Usage: node engine/lp/defituna_standalone_calculator.js <capitalUsd>');
      console.error('Example: node engine/lp/defituna_standalone_calculator.js 10000');
      process.exit(1);
    }
    console.log('[defituna_standalone_calculator] Real, live DefiTuna full-capital standalone calculator -- NO portfolio requirement, NO 1% cap.');
    console.log('[defituna_standalone_calculator] This is a differently-configured CALCULATOR, not a recommendation. The standing recommendation');
    console.log('[defituna_standalone_calculator] (do not fund DefiTuna given its unresolved exploit and thin scale) is UNCHANGED.');
    const scan = await scanDefiTunaCapacity();
    let priceMoveInfo = null;
    if (scan.best && scan.best.poolAddress) {
      try {
        priceMoveInfo = await fetchDexScreenerPriceChange(scan.best.poolAddress);
      } catch (e) {
        console.error(`[defituna_standalone_calculator] real DexScreener volatility fetch failed (${e.message}) -- using fallback assumption`);
      }
    }
    const result = await computeDefiTunaStandalone(capitalUsd, scan, priceMoveInfo);
    printResult(result);
  })().catch(e => { console.error('ERROR', e.stack || e.message); process.exitCode = 1; });
}
