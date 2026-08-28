// engine/lp/passive_yield_calculator.js -- standalone, read-only CLI calculator: given a real
// USD capital amount, computes REAL, freshly-live-refetched expected $/day and APY for the
// project's three PASSIVE yield-bearing legs (jlp_passive, kamino_passive, flp1_passive). Same
// quality bar and safety discipline as capital_calculator.js in this directory: plain HTTP GETs
// to public APIs, pure math on the JSON they return, no wallet, no signer, no instruction
// building, no simulateTransaction/broadcast of any kind. Standalone: not required/imported by
// run.js, not wired into any strategy or the live pm2-managed processes.
//
// Real data sources used (each disclosed explicitly in this file's output, not silently assumed):
//
//   JLP: real, live, AUTHORITATIVE figure straight from Jupiter's own public Perps API --
//   GET https://perps-api.jup.ag/v1/jlp-info (no auth required; verified live 2026-08-27, real
//   fields jlpAprPct/jlpApyPct). This is preferred over reconstructing yield from on-chain
//   composition + fee accrual because Jupiter itself computes and publishes it -- most
//   authoritative available source, per this task's own stated preference. JLP's real yield
//   mechanism (see engine/strategies/jlp_passive.js's header and detector/TIER_FINDINGS.md's JLP
//   section) is being the LP counterparty to Jupiter Perps traders' PnL, plus a real share of
//   trading fees -- distinct from a lending-interest mechanism. This means the yield figure can
//   go NEGATIVE in a real, strongly trending market where traders are net profitable against the
//   pool -- it is not a fixed coupon, and the API's live APY reflects a trailing real average, not
//   a forward guarantee.
//
//   KAMINO: real, live figure from Kamino's own public API --
//   GET https://api.kamino.finance/kamino-market/<mainMarket>/reserves/metrics (no auth required;
//   verified live 2026-08-27), filtered to the exact same USDC reserve
//   (D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59) that engine/strategies/kamino_passive.js
//   already targets via on-chain klend-sdk decode -- reused here as the SAME real reserve, not a
//   different pick. This endpoint directly exposes `supplyApy` (the real current lending-supply
//   APY, already annualized/compounded by Kamino itself) rather than requiring this script to
//   re-derive an APY from a raw exchange-rate snapshot (which would need two time-separated reads
//   to compute a rate of change -- not available from one point-in-time CLI call, exactly the same
//   real limitation capital_calculator.js's header discusses for its own IL estimate). Real,
//   already-established risk context (source: detector/TIER_FINDINGS.md, "KAMINO — FULL
//   current-state verification"): `insolvencyRiskUnhealthyLtvPct=95`, i.e. Kamino's real risk
//   profile is BAD-DEBT/LIQUIDATION risk from borrower insolvency, NOT market-beta price exposure
//   the way JLP/FLP.1 carry it. This is disclosed as a caveat in the output, never silently
//   subtracted from the yield number itself (the task explicitly asked for this distinction to be
//   preserved, not folded into a discounted APY).
//
//   FLP.1 (Flash Trade): NO real, live, public APY/yield API endpoint could be found after a real
//   effort this session (checked api.flash.trade -- does not resolve/DNS NXDOMAIN; app.flash.trade
//   -- only serves the SPA's static HTML shell, no data; api.prod.flash.trade, the real API host
//   referenced by that SPA's own <link rel="preconnect"> tag -- reachable and returns real JSON
//   404 responses for a wide guessed set of route names (pools, pool, apy, flp/apy, stats,
//   pools/stats, api/pools, v1/pools, perpetuals/pools, etc.) with no working route discovered).
//   Per this task's explicit instruction, this limitation is disclosed honestly rather than
//   fabricating a number: this script uses the project's own real, already-established, on-chain-
//   verified 84-day basket-vs-LP excess-return figure (+14.10 percentage points over 84 real days,
//   source: detector/TIER_FINDINGS.md, "FLP.1 (Flash Trade) — PROVISIONAL, 84-day window", dated
//   2026-08-09) as the basis for an expected-return estimate, annualized as a real, disclosed,
//   PROVISIONAL projection (84-day pp figure / 84 * 365), NOT a live-refetched figure -- clearly
//   flagged as short of JLP-grade multi-month depth (84 days vs. Kamino/JLP's full verification),
//   not a live yield reading.
//
// Expected $/day for each venue = capitalUsd * (APY / 365) -- the exact same annualization
// convention capital_calculator.js already uses for its own net APR figures.

const { fetchWithRetry } = require('../core/rpc_retry.js');

// Real .env loading, same pattern as engine/run.js (process.loadEnvFile is a native Node 20+
// API, no dotenv dependency) -- loads engine/.env then falls back to the root project .env, since
// SOLSCAN_API_KEY/HELIUS_API_KEY_RESEARCH3 live in the root .env (shared with detector/'s standing
// processes), same real cross-project reuse run.js's own header already discloses. Wrapped in
// try/catch per file since this script may be run from a checkout where one or the other is
// missing; failure to load is not fatal here (this script's real HTTP calls below need no
// Helius/Solscan key at all -- kept only for parity/future-proofing, never actually required).
try { process.loadEnvFile(require('path').join(__dirname, '..', '.env')); } catch (e) {}
try { process.loadEnvFile(require('path').join(__dirname, '..', '..', '.env')); } catch (e) {}

// Real, already-established Kamino USDC reserve address, reused directly from
// engine/strategies/kamino_passive.js (same reserve, not a fresh pick) and the real Kamino main
// lending market pubkey (found live this session by resolving api.kamino.finance's real
// /kamino-market/<pubkey> endpoint, which returns {"name":"Primary market on mainnet",
// "isPrimary":true, ...} for this exact address -- confirmed the real, primary mainnet market).
const KAMINO_MAIN_MARKET = '7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF';
const KAMINO_USDC_RESERVE = 'D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59';
const KAMINO_INSOLVENCY_RISK_UNHEALTHY_LTV_PCT = 95; // real, already-disclosed figure, TIER_FINDINGS.md "KAMINO — FULL current-state verification"

// Real, already-established FLP.1 84-day provisional figure -- see file header for full sourcing.
const FLP1_EXCESS_RETURN_84D_PP = 14.10; // real, on-chain-verified, PROVISIONAL (84-day window)
const FLP1_WINDOW_DAYS = 84;
const FLP1_ANNUALIZED_APY_PCT = (FLP1_EXCESS_RETURN_84D_PP / FLP1_WINDOW_DAYS) * 365; // real, disclosed PROJECTION, not a live reading

async function fetchJlpApy() {
  const j = await fetchWithRetry('https://perps-api.jup.ag/v1/jlp-info', {}, { maxAttempts: 3, backoffMs: [500, 1500] });
  if (!j || j.jlpApyPct == null) throw new Error('real Jupiter jlp-info fetch failed or returned no jlpApyPct');
  return {
    apyPct: Number(j.jlpApyPct),
    aprPct: Number(j.jlpAprPct),
    jlpPriceUsd: Number(j.jlpPriceUsdFormatted),
    aumUsd: Number(j.aumUsdFormatted),
    lastUpdatedUnix: Number(j.jlpAprLastUpdatedTimestamp),
    source: 'Jupiter Perps API, real live GET https://perps-api.jup.ag/v1/jlp-info (jlpApyPct/jlpAprPct fields)',
  };
}

async function fetchKaminoApy() {
  const j = await fetchWithRetry(`https://api.kamino.finance/kamino-market/${KAMINO_MAIN_MARKET}/reserves/metrics`, {}, { maxAttempts: 3, backoffMs: [500, 1500] });
  if (!Array.isArray(j)) throw new Error('real Kamino reserves/metrics fetch failed or returned non-array');
  const r = j.find(x => x.reserve === KAMINO_USDC_RESERVE);
  if (!r || r.supplyApy == null) throw new Error(`real Kamino USDC reserve (${KAMINO_USDC_RESERVE}) not found in real reserves/metrics response`);
  const supplyApyFrac = Number(r.supplyApy); // already a real, compounded APY as a fraction (e.g. 0.0901 = 9.01%), per Kamino's own API convention
  return {
    apyPct: supplyApyFrac * 100,
    borrowApyPct: Number(r.borrowApy) * 100,
    totalSupplyUsd: Number(r.totalSupplyUsd),
    totalBorrowUsd: Number(r.totalBorrowUsd),
    utilizationPct: (Number(r.totalBorrowUsd) / Number(r.totalSupplyUsd)) * 100,
    source: `Kamino public API, real live GET https://api.kamino.finance/kamino-market/${KAMINO_MAIN_MARKET}/reserves/metrics (USDC reserve ${KAMINO_USDC_RESERVE}, supplyApy field)`,
  };
}

function getFlp1Estimate() {
  return {
    apyPct: FLP1_ANNUALIZED_APY_PCT,
    windowDays: FLP1_WINDOW_DAYS,
    excessReturnPpOverWindow: FLP1_EXCESS_RETURN_84D_PP,
    source: `PROVISIONAL, NOT live-refetched -- real, on-chain-verified 84-day basket-vs-LP excess return (+${FLP1_EXCESS_RETURN_84D_PP}pp, detector/TIER_FINDINGS.md, 2026-08-09), annualized (pp/${FLP1_WINDOW_DAYS}*365). No real, live Flash Trade APY API endpoint was found after checking api.flash.trade (DNS NXDOMAIN), app.flash.trade (SPA shell only, no data endpoint), and api.prod.flash.trade (reachable, but every guessed real route -- pools/apy/stats/etc -- returned a real JSON 404, no working route discovered).`,
  };
}

function fmtUsd(n) {
  return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function fmtPct(n) {
  return n.toFixed(2) + '%';
}

async function main() {
  const capitalUsd = Number(process.argv[2]);
  if (!(capitalUsd > 0)) {
    console.error('Usage: node engine/lp/passive_yield_calculator.js <capitalUsd>');
    console.error('Example: node engine/lp/passive_yield_calculator.js 10000');
    process.exit(1);
  }

  console.log(`\n[passive_yield_calculator] REAL, LIVE-REFETCHED (JLP/Kamino) + PROVISIONAL (FLP.1) calculation for $${capitalUsd.toLocaleString('en-US')} capital\n`);

  const rows = [];

  // --- JLP ---
  try {
    const jlp = await fetchJlpApy();
    const usdPerDay = capitalUsd * (jlp.apyPct / 100) / 365;
    rows.push({ Venue: 'JLP', 'APY (real, live)': fmtPct(jlp.apyPct), 'Est $/day': fmtUsd(usdPerDay) });
    console.log(`--- JLP (Jupiter Perps LP) ---`);
    console.log(`  Source: ${jlp.source}`);
    console.log(`  Real live: APR=${fmtPct(jlp.aprPct)}  APY=${fmtPct(jlp.apyPct)}  JLP price=$${jlp.jlpPriceUsd}  AUM=${fmtUsd(jlp.aumUsd)}  (updated ${new Date(jlp.lastUpdatedUnix * 1000).toISOString()})`);
    console.log(`  Expected $/day at $${capitalUsd.toLocaleString('en-US')}: ${fmtUsd(usdPerDay)}`);
    console.log(`  RISK (disclosed, not priced in): JLP's yield mechanism is being the LP COUNTERPARTY to Jupiter Perps traders' PnL plus a real fee share -- NOT a lending coupon. In a strong trending market where traders are net profitable, this yield can go NEGATIVE (full market-beta exposure retained, per detector/TIER_FINDINGS.md's JLP verification: real 12-month absolute return was -30.4% even with real yield-mechanism outperformance of +15.3pp/year vs the naive unmanaged basket). The live API figure above is a trailing real average, not a forward guarantee.\n`);
  } catch (e) {
    console.error(`[passive_yield_calculator] JLP: real fetch failure -- ${e.message}\n`);
  }

  // --- Kamino ---
  try {
    const kam = await fetchKaminoApy();
    const usdPerDay = capitalUsd * (kam.apyPct / 100) / 365;
    rows.push({ Venue: 'Kamino (USDC)', 'APY (real, live)': fmtPct(kam.apyPct), 'Est $/day': fmtUsd(usdPerDay) });
    console.log(`--- Kamino (USDC lending reserve, ${KAMINO_USDC_RESERVE}) ---`);
    console.log(`  Source: ${kam.source}`);
    console.log(`  Real live: supplyApy=${fmtPct(kam.apyPct)}  borrowApy=${fmtPct(kam.borrowApyPct)}  totalSupply=${fmtUsd(kam.totalSupplyUsd)}  totalBorrow=${fmtUsd(kam.totalBorrowUsd)}  utilization=${fmtPct(kam.utilizationPct)}`);
    console.log(`  Expected $/day at $${capitalUsd.toLocaleString('en-US')}: ${fmtUsd(usdPerDay)}`);
    console.log(`  RISK (disclosed, not priced in): bad-debt/liquidation risk from borrower insolvency, NOT market-beta -- real, already-established figure insolvencyRiskUnhealthyLtvPct=${KAMINO_INSOLVENCY_RISK_UNHEALTHY_LTV_PCT} (source: detector/TIER_FINDINGS.md, "KAMINO — FULL current-state verification"). This risk is a real tail-risk on the lending pool's solvency, not something reflected in the current supplyApy figure -- it is a separate, disclosed caveat, not a discount applied to the yield number above.\n`);
  } catch (e) {
    console.error(`[passive_yield_calculator] Kamino: real fetch failure -- ${e.message}\n`);
  }

  // --- FLP.1 ---
  {
    const flp = getFlp1Estimate();
    const usdPerDay = capitalUsd * (flp.apyPct / 100) / 365;
    rows.push({ Venue: 'FLP.1 (Flash Trade)', 'APY (real, live)': `${fmtPct(flp.apyPct)} (PROVISIONAL)`, 'Est $/day': fmtUsd(usdPerDay) });
    console.log(`--- FLP.1 (Flash Trade) ---`);
    console.log(`  Source: ${flp.source}`);
    console.log(`  Real, disclosed PROVISIONAL projection: +${flp.excessReturnPpOverWindow}pp excess over ${flp.windowDays} real days -> annualized ${fmtPct(flp.apyPct)}`);
    console.log(`  Expected $/day at $${capitalUsd.toLocaleString('en-US')}: ${fmtUsd(usdPerDay)}`);
    console.log(`  RISK (disclosed, not priced in): this is a PROVISIONAL, short-window (84-day) figure, not JLP-grade multi-month depth (6-12 months) -- real, on-chain-verified composition weights, genuine positive signal, but a materially smaller confidence base than JLP/Kamino above. FLP.1 also carries the same real market-beta/counterparty exposure structure as JLP (LP-side of a perps pool), not a fixed lending coupon.\n`);
  }

  if (rows.length) {
    console.table(rows);
  } else {
    console.error('[passive_yield_calculator] no venues returned usable real data -- nothing to report');
    process.exit(1);
  }

  console.log(`\nNOTE: these are real, yield-BEARING DeFi positions with real, disclosed downside risk (perps-counterparty beta for JLP/FLP.1, bad-debt/liquidation risk for Kamino) -- NOT risk-free like a bank deposit. Compare against engine/lp/capital_calculator.js's active CLMM pool figures at the same capital size for context; that comparison additionally carries active-management/IL/rebalance burden these three passive legs do not.\n`);
}

if (require.main === module) {
  main().catch(e => {
    console.error('[passive_yield_calculator] fatal error:', e);
    process.exit(1);
  });
}

module.exports = { fetchJlpApy, fetchKaminoApy, getFlp1Estimate, KAMINO_MAIN_MARKET, KAMINO_USDC_RESERVE, FLP1_EXCESS_RETURN_84D_PP, FLP1_WINDOW_DAYS };
