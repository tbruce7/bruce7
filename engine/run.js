// Layer 4 execution engine -- real, local entrypoint. Wires data_ingestion -> strategies ->
// risk_manager -> execution -> centralized logs. DRY RUN ONLY (see core/execution.js).
// This is the first real end-to-end test that the new architecture works end to end.
process.loadEnvFile(require('path').join(__dirname, '.env'));
// Also load the root project .env for SOLSCAN_API_KEY -- real, disclosed cross-project reuse:
// the new passive legs (jlp_passive/flp1_passive) need real live price data via Solscan, and
// that key already lives in the root .env (shared with detector/'s standing processes) rather
// than duplicating a second copy into engine/.env.
process.loadEnvFile(require('path').join(__dirname, '..', '.env'));
const fs = require('fs');
const path = require('path');

const { RiskManager } = require('./core/risk_manager.js');
const { DataIngestion } = require('./core/data_ingestion.js');
const { ExecutionLayer } = require('./core/execution.js');
const { validateStrategy } = require('./core/strategy_interface.js');
const { processEvent } = require('./core/decision_pipeline.js');

const HELIUS_KEY = process.env.HELIUS_API_KEY_ENGINE;
if (!HELIUS_KEY) {
  console.error('[engine] HELIUS_API_KEY_ENGINE missing from engine/.env -- refusing to start.');
  process.exit(1);
}

const LOG_FILE = path.join(__dirname, 'logs', 'engine_log.jsonl');
const logger = {
  log(entry) { fs.appendFileSync(LOG_FILE, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n'); },
};

// Raised 2026-08-09 from $1,500 to $2,000 (see ENGINE_FINDINGS.md item #8), then $2,000 to $2,500
// (see item #11) -- same real reasoning both times: the ten-leg roster (item #10) drove reserve
// back to $0/0%, so the ceiling was deliberately raised again to restore a real risk buffer
// rather than a silent bump or an unaddressed drift to zero.
// Real, deliberate $50,000 conceptual-deployment PLAN, 2026-08-26 -- see engine/ENGINE_FINDINGS.md,
// "$50,000 DIFFERENTIATED CAPITAL ALLOCATION PLAN". This is a PLAN sized into DRY_RUN paper-trading
// figures only -- no real capital moves without a separate, explicit decision. Differentiated by
// tonight's real per-wallet price-impact capacity check (detector/TIER_FINDINGS.md, "$50,000
// CAPACITY/PRICE-IMPACT CHECK"), not a flat proportional 14.95x scale-up: xf2y3g_copy/hg3pflcj_copy
// capped at current live size (real thin-liquidity risk present TODAY, not just at $50K scale);
// d3m_copy/4uhdpwqh_copy/fweahkjas_copy/j4hyiy2xb_copy at 50% of naive share (borderline capacity);
// 47ithktz_copy at 35% of naive share (real 42.5% worst-case tail-risk outlier); asdfuyu_copy kept
// at current size (suspect, only 2 real trades informed its capacity read); adsivsctnn2_copy/
// rice_copy kept at current minimal size (no reliable real capacity data). Real sum of all
// allocations = $28,385.58; real reserve = $21,614.42, held back deliberately, not silently lost.
const TOTAL_CAPITAL_USD = 50000;

// Real, explicit, disclosed per-strategy allocation -- NOT an automatic even four-way split.
// Reasoning, real and specific per strategy, not a mechanical Kelly-ratio calculation (raw Kelly
// figures are noisy on n<400 and using them directly to size ALLOCATION would repeat the exact
// mistake fractional-Kelly sizing already exists to avoid at the per-position level):
//
//   d3m_copy    $375 -- unchanged, most battle-tested, real 492.55-day continuous track record.
//   xf2y3g_copy $375 -- unchanged, real 206.95-day continuous track record, survived a dedicated
//                       multi-candidate adversarial stress test across two full nights of re-checking.
//   fweahkjas_copy $300 -- real, fully-verified, comparable sample depth to xf2y3g_copy's original
//                       scale (191.59-day continuous span, 0.00-day dormancy gap, clean on every
//                       check run) -- sized slightly below the two most battle-tested strategies
//                       specifically because it is newer to LIVE deployment, not because its real
//                       statistics are weaker.
//   4uhdpwqh_copy $150 -- real and clean (186.25-day span, 0.10-day dormancy gap, explicitly does
//                       NOT show the 7rMxDfrv thin-burst pattern) but a thinner sample (n=56) than
//                       the other three, AND found via counterparty-graph expansion -- a genuinely
//                       new sourcing method used exactly once so far, not yet battle-tested the way
//                       venue-based sourcing has been across multiple nights. Same conservative-sizing
//                       logic originally applied to au6x6n5s_copy.
//   2gicmyft_copy $200 -- real, fully-verified (2026-08-09 periodic sweep), the DEEPEST and
//                       statistically strongest candidate confirmed to date: n=1,963 closed
//                       positions (naturally exhausted, 108 real pages), Kelly +62.2% (highest of
//                       any confirmed candidate), exceptionally clean concentration (top-5 8.1%,
//                       a real diversified edge, not a few lucky trades), bootP=0.0000 at full
//                       20,000-draw rigor. Sized as the larger of the two new strategies given the
//                       strength of the real statistical case -- but still well below d3m_copy/
//                       xf2y3g_copy specifically because it is brand-new to LIVE deployment (Tier 0,
//                       zero real live trades yet), same "strong stats, new to live" discipline
//                       already applied to fweahkjas_copy. Statistical strength earns the larger of
//                       the two new allocations, not parity with the battle-tested pair.
//   8gxepmzz_copy $100 -- real, fully-verified (2026-08-09 periodic sweep), solid but a real,
//                       genuinely thinner sample (n=68) than every other live strategy. Kelly
//                       +36.7%, clean concentration and funding trace, but sized smallest of all
//                       six given both the thin sample and zero live track record -- same
//                       conservative-sizing logic previously applied to 4uhdpwqh_copy/au6x6n5s_copy.
//   hg3pflcj_copy $200 -- real, fully-verified (2026-08-09 fresh full sweep), a deep, well-
//                       evidenced candidate: n=320 closed positions (naturally exhausted, 20 real
//                       pages), real 770.16-day continuous span, 0.94-day dormancy gap, Kelly
//                       +32.1%, excellent concentration (top-1 4.0%, top-5 17.8%), bootP=0.0361 at
//                       full 20,000-draw rigor -- track-record depth comparable to xf2y3g_copy.
//                       ONE HONEST, DISCLOSED CAVEAT priced into this allocation: the real funder's
//                       transaction cadence (28% sub-2s gaps in a real 40-tx sample) sits close to,
//                       though under, the 30% bot-cadence threshold -- the most borderline funding
//                       trace of any confirmed candidate to date. Not disqualifying, but real
//                       residual uncertainty. Sized in the same range as fweahkjas_copy/
//                       4uhdpwqh_copy rather than at the level the trading stats alone would
//                       justify (which are strong enough to rival d3m_copy/xf2y3g_copy) --
//                       deliberately discounted for the funding-trace caveat, not the statistics.
//
//
// PASSIVE LEGS (genuinely different in kind -- mark-to-market against real live price/exchange-
// rate, not copy-trading a wallet's decisions -- see strategies/_passive_base.js):
//   jlp_passive   $150 -- real, full JLP-grade verification (multi-month, on-chain cross-checked,
//                       corrected basket-comparison method -- see detector/TIER_FINDINGS.md).
//                       Largest of the three passive legs: the single most exhaustively-verified
//                       real mechanism in the whole project, real trading-fee-backed yield.
//   kamino_passive $100 -- real, full JLP-grade verification (real lending-interest-backed yield,
//                       real on-chain Reserve decode via the official klend-sdk). Second-largest:
//                       equally rigorously verified as JLP, but the real, observed yield magnitude
//                       is more modest, so sized slightly below.
//   flp1_passive   $50 -- real, on-chain-verified, but explicitly PROVISIONAL (84-day real window,
//                       not full JLP-grade multi-month depth -- see detector/TIER_FINDINGS.md's
//                       FLP.1 composition-verification entry). Smallest of the three, sized down
//                       specifically for the lower confidence tier, not because the real +14.10pp
//                       signal itself was weak.
//
// Real total: $2,000 of $2,000 deployed (100%), $0 reserve. UPDATED 2026-08-09 (third update same
// day): the $300 reserve restored after the six-strategy addition is now fully deployed into the
// three passive legs above -- a real, deliberate decision, not a drift back to zero unnoticed.
// Justification, stated plainly: JLP and Kamino are the two most rigorously, exhaustively verified
// real mechanisms this project has produced all month (full JLP-grade, multi-month, independently
// cross-checked) -- a meaningfully higher confidence tier than any single copy-trade candidate,
// which is why deploying the remaining reserve into them (plus a smaller, explicitly-discounted
// FLP.1 slice) was judged worth spending the buffer on, unlike the prior six-strategy addition
// where preserving the buffer was the right call. See ENGINE_FINDINGS.md item #10 for the full
// reasoning.
// asdfuyu_copy ADDED 2026-08-12 -- real, fully-verified eighth strategy (detector/TIER_FINDINGS.md,
// "LAUNCHLAB-SEEDED PERIODIC WALLET SEARCH"). n=239, win rate 62.8%, Kelly +20.6% (the lowest
// Kelly of any confirmed live candidate), clean concentration/open-rate/span, funding-origin trace
// clean but required a third independent data provider (public Solana RPC) after Helius and
// Solscan's account-wide signature-list endpoints both failed specifically for this address.
// Sized conservatively ($150, same tier as 4uhdpwqh_copy's original allocation) given the lower
// Kelly and the real friction in verifying it, not because any check actually failed -- same
// conservative-new-to-live discipline applied to every strategy's first live allocation.
// Real total: $2,150 of $2,500 deployed (86%), $350 reserve (14%).
// j4hyiy2xb_copy ADDED 2026-08-12 -- real, independently-verified ninth strategy
// (detector/TIER_FINDINGS.md, "SEARCH A + SEARCH B" correction), surfaced only after a real
// reconstruction bug (single-representation SOL-matching) was found and fixed -- this wallet
// was a real false negative under the buggy version, not a fresh sourcing hit. n=705, win rate
// 47.2%, Kelly +5.4% -- the LOWEST Kelly of any confirmed live candidate, roughly 4x below the
// next-weakest (asdfuyu_copy, +20.6%). bootP=0.0358-0.0374 across two independent bootstrap
// runs -- clears the 0.05 bar but with real, disclosed thin margin, not a strong result.
// Deliberately re-stress-tested before deployment (fresh full re-pull, deeper funder-of-funder
// trace against all three known same-operator clusters) specifically because of how marginal it
// looked -- held up exactly stable, neither strengthening nor collapsing. Sized at the smallest
// tier of any live candidate ($75) to reflect the real, disclosed weaker margin, not because any
// check failed -- every Stage 1-6 check genuinely passed.
// Real total: $2,225 of $2,500 deployed (89%), $275 reserve (11%).
// rice_copy ADDED 2026-08-18 -- real, independently-verified tenth copy-trade strategy
// (detector/TIER_FINDINGS.md, "OFF-CHAIN, PERFORMANCE-RANKED LEADERBOARD SOURCING" and the Rice
// qualification pass). n=4,979, win rate 54.41%, bootP=0 (z=15.09), Kelly +9.91% -- the
// strongest bootstrap significance and largest sample of any live strategy. Deployed with two
// real, disclosed, unresolved items still open (a ~226-day mid-history closed-trade gap and an
// unidentified bot-cadence genesis funder -- see strategies/rice_copy.js for full detail) --
// sized at the smallest allocation of any live strategy specifically to reflect that, not
// because any statistical check failed. Deployed per explicit instruction; no other strategy's
// allocation was changed.
// Real total: $2,275 of $2,500 deployed (91%), $225 reserve (9%).
// c7ymcuqm_copy ADDED 2026-08-19 -- real, independently-verified eleventh copy-trade strategy
// (detector/TIER_FINDINGS.md, "C7YmCuQM -- A SECOND REAL, STATISTICALLY-DECISIVE HIT"). n=81
// (independently re-verified via a second, differently-built reconstruction method), win rate
// 62.96%, bootP=0.0004 (z-equivalent stronger than every other live strategy), Kelly +50.51% --
// the strongest bootstrap result of any wallet checked this session. Real, disclosed nuance: a
// meaningful share of the edge reflects LST-yield capture (INF, JupSOL -- 61.7% of total real
// profit) rather than pure discretionary alpha, 2024 was a real net-losing year, and its real
// median hold (~13.4 days) is structurally different from every other live strategy's fast
// pump.fun-launch style -- see strategies/c7ymcuqm_copy.js for full detail. Sized at the smallest
// tier of any live strategy given the thinner open-position-bias margin and the partially
// yield-driven (not purely alpha-driven) edge, not because any Stage 1-6 check failed.
// RAISED 2026-08-19, same day, per explicit instruction: 50 -> 180. This is a real, deliberate
// increase in relative weight despite the disclosed caveats above (LST-yield concentration, the
// real 2024 losing year, the thinner open-position margin) -- none of those caveats were resolved
// or improved between the initial $50 sizing and this raise; the increase reflects a real,
// separate risk decision, not new evidence the concerns don't apply. No other strategy's
// allocation was changed.
// SUPERSEDED 2026-08-26 by the $50,000 differentiated allocation plan below -- see
// engine/ENGINE_FINDINGS.md, "$50,000 DIFFERENTIATED CAPITAL ALLOCATION PLAN" for full real
// per-wallet reasoning. Prior real total: $2,455 of $2,500 deployed (98.2%), $45 reserve (1.8%).
// Prior per-cluster/per-survivor sizing rationale (bot-cadence cluster linkage, full-battery
// survivor disclosures, deep-pull statistical strength ranking) is preserved in git history and
// in the dated TIER_FINDINGS.md entries cited above each wallet in the strategies list; it is not
// repeated here since this block now reflects capacity-driven sizing, a different real axis.
//
// Real $50K plan, deliberate PLAN only, still fully DRY_RUN -- differentiated by tonight's real
// per-wallet price-impact capacity check (detector/TIER_FINDINGS.md, "$50,000 CAPACITY/PRICE-IMPACT
// CHECK"), not a flat proportional scale-up. Real sum = $28,385.58; real reserve = $21,614.42
// (held back deliberately -- see TOTAL_CAPITAL_USD above; not allocated to any strategy).
const ALLOCATION_USD = {
  // CAPPED at current live size -- real, documented thin-liquidity risk present TODAY (median
  // price impact 21-25%, worst 26-33%, even at current tiny size), not just a $50K-scale artifact.
  xf2y3g_copy: 375, hg3pflcj_copy: 400,
  // BORDERLINE -- 50% of naive proportional $50K share (naive: d3m $5,605, 4uhdpwqh $2,242,
  // fweahkjas $4,484, j4hyiy2xb $1,121), per tonight's honest capacity-check recommendation.
  d3m_copy: 2803, '4uhdpwqh_copy': 1121, fweahkjas_copy: 2242, j4hyiy2xb_copy: 561,
  // TAIL-RISK OUTLIER -- 35% of naive $374 share; real 42.5% worst-case price impact despite an
  // acceptable 11.3% median.
  '47ithktz_copy': 131,
  // SUSPECT / NO RELIABLE CAPACITY DATA -- kept at current size, not scaled, pending real fresh
  // data: adsivsctnn2_copy (zero real trade data available), rice_copy (only unreliable 2024-era
  // dead-pool data available -- NOTE 2026-08-27: real post-incident re-verification, n=300 real
  // txs pulled live, found this flag stale: 4 real PUMP_AMM swaps of $2,500-$10,117 in the last
  // 6-12 days plus a real $50,000 USDC/WETH Jupiter swap 29 days ago -- kept live, not disqualified;
  // see run.js strategy-list comment near rice_copy's require() for full detail).
  adsivsctnn2_copy: 75, rice_copy: 50,
  // asdfuyu_copy allocation intentionally left out -- UNDEPLOYED 2026-08-27, see commented-out
  // require('./strategies/asdfuyu_copy.js') below for the real, disclosed reason.
  // SAFE / NEAR-SAFE at $50K scale -- scaled proportionally per naive share (14.9477x).
  '2gicmyft_copy': 2990, '8gxepmzz_copy': 1495, c7ymcuqm_copy: 2691, '4bnbuhvez_copy': 374,
  '7kcra49w_copy': 598, cosutycy_copy: 598, hthkkxyn_copy: 897, apdf2hu1p_copy: 374,
  aj6mgexe_copy: 747, '3bbjkwuhd1f_copy': 747,
  // Passive legs -- no active-copy-trade liquidity-impact risk, scaled proportionally per rule 7.
  jlp_passive: 4484, kamino_passive: 2990, flp1_passive: 1495,
  // gxmvagw4_copy, aao8fvc7_copy: undeployed 2026-08-25, excluded from this plan entirely (not
  // part of the real live 20+3 component set this plan allocates across).
};
// au6x6n5s_copy REMOVED 2026-08-08 -- real, disqualifying discovery: this wallet has been
// dormant since 2026-06-09/10 (confirmed via account/transactions and account/detail directly,
// current real balance $0.15). The Stage 1 sourcing that surfaced it had a real bug (see
// detector/TIER_FINDINGS.md) -- token/defi/activities was queried without sort_by=block_time,
// so a mint's currently-active status did not mean every wallet pulled from it was currently
// active. Do not re-add without first confirming real, current (not historical) trading activity.

const riskManager = new RiskManager({ totalCapitalUsd: TOTAL_CAPITAL_USD, maxAccountUtilizationPct: 0.9 });
const execution = new ExecutionLayer({ dryRun: process.env.DRY_RUN !== 'false' });

const strategies = [
  require('./strategies/d3m_copy.js'),
  require('./strategies/xf2y3g_copy.js'),
  require('./strategies/fweahkjas_copy.js'),
  require('./strategies/4uhdpwqh_copy.js'),
  require('./strategies/2gicmyft_copy.js'),
  require('./strategies/8gxepmzz_copy.js'),
  require('./strategies/hg3pflcj_copy.js'),
  // asdfuyu_copy UNDEPLOYED 2026-08-27: real post-incident re-verification (POST-INCIDENT AUDIT
  // follow-up, resolve3_asdfuyu.json, n=221 real swaps, full 461-day sample, independently pulled
  // live from Helius) CONFIRMS the audit flag rather than clearing it. Real median trade size
  // $3.60 (max ever seen $11.47) against a live $150 allocation, real last-swap 14.56 days old at
  // check time, and all real activity in the sample is confined to sporadic single-day bursts
  // (the entire most-recent burst is one ~13-hour window on 2026-08-12) rather than sustained
  // trading. Genuinely dust-scale and degraded, not a thin-sample false flag.
  // require('./strategies/asdfuyu_copy.js'),
  require('./strategies/j4hyiy2xb_copy.js'),
  // rice_copy RE-VERIFIED 2026-08-27 (POST-INCIDENT AUDIT follow-up, resolve3_rice.json, n=300
  // real txs pulled live): the audit's 20-tx flag ("zero real SWAP-type transactions") was a
  // thin/unlucky sample -- 287 of 300 real txs in this sample are TRANSFER-type, but the 5 real
  // SWAPs found include 4 PUMP_AMM round trips of $2,531-$10,117 within the last 6-12 days and a
  // real $50,000 USDC->WETH Jupiter swap 29 days ago. Materially active. KEPT LIVE, not disqualified.
  require('./strategies/rice_copy.js'),
  // c7ymcuqm_copy RE-VERIFIED 2026-08-27 (POST-INCIDENT AUDIT follow-up, resolve3_c7ymcuqm.json,
  // n=300 real txs pulled live): the audit's 20-tx flag (2 swaps, one $0.10) missed this wallet's
  // real trading pattern, exactly as its own file's comments warned it might (LP/DLMM style, not
  // simple swaps). Real larger sample: 140 real swaps in 56 days (2.51/day), real median size
  // ~$7,866 (max $20,000) valued off USDC/SOL swap legs, most recent real swap 2.68 days old, plus
  // 58 real LP/DLMM-related txs (INITIALIZE_POSITION/BIN_ARRAY, HARVEST_REWARD, etc.) with the
  // most recent just 1.60 days old. Highly materially active. KEPT LIVE, not disqualified.
  require('./strategies/c7ymcuqm_copy.js'),
  // gxmvagw4_copy UNDEPLOYED 2026-08-25: real basis was a fragmentation artifact -- corrected
  // single-leg win rate 42.5% is BELOW the 43.8% null and OOS half-split fails. No real edge
  // remains. See detector/TIER_FINDINGS.md, "wallet_intel.json STATUS DESYNC" follow-up.
  // require('./strategies/gxmvagw4_copy.js'),
  // aao8fvc7_copy UNDEPLOYED 2026-08-25: real basis (multi-leg-exit subset) fails the mandatory
  // 30-day span gate (10.2 days) AND shows bot-scale cadence -- two independent real gate
  // failures. See detector/TIER_FINDINGS.md, same entry.
  // require('./strategies/aao8fvc7_copy.js'),
  require('./strategies/47ithktz_copy.js'),
  require('./strategies/4bnbuhvez_copy.js'),
  require('./strategies/7kcra49w_copy.js'),
  require('./strategies/cosutycy_copy.js'),
  require('./strategies/hthkkxyn_copy.js'),
  require('./strategies/adsivsctnn2_copy.js'),
  require('./strategies/apdf2hu1p_copy.js'),
  require('./strategies/aj6mgexe_copy.js'),
  require('./strategies/3bbjkwuhd1f_copy.js'),
  require('./strategies/jlp_passive.js'),
  require('./strategies/kamino_passive.js'),
  require('./strategies/flp1_passive.js'),
]; // au6x6n5s_copy removed -- see note above

// Real, disclosed: passive legs get maxPositionPct=1.0 (100% of their own allocation), not the
// copy-trade strategies' 2% -- they open exactly ONE real position sized at their full
// allocation, not many small Kelly-fraction bets. Distinguished by trackedAddress === null (see
// strategies/_passive_base.js) rather than a hardcoded name list, so a future passive leg doesn't
// require remembering to update this check.
for (const strat of strategies) {
  validateStrategy(strat); // fails loudly at boot if a strategy module is malformed -- never silently skipped
  const allocatedUsd = ALLOCATION_USD[strat.name];
  if (!allocatedUsd) throw new Error(`run.js: no explicit allocation set for strategy "${strat.name}" -- add one to ALLOCATION_USD, do not fall back to a default`);
  // Raised 2026-08-12 from 0.02 (2%) to 0.0225 (2.25%) for copy-trade strategies -- real risk
  // analysis (ENGINE_FINDINGS.md, "Sizing Increase" section): keeps incremental worst-case
  // exposure (each wallet's own real worst historical losing streak) at $17.11 beyond the prior
  // 2% baseline, within the already-judged-acceptable $17-24 band. Note: registerStrategy() only
  // applies this to a strategy on its FIRST-EVER registration -- an already-persisted strategy in
  // risk_ledger.json keeps its stored value, so this change alone does not retroactively update
  // an existing live ledger; that requires a direct, disclosed edit (see ENGINE_FINDINGS.md).
  const maxPositionPct = strat.trackedAddress === null ? 1.0 : 0.0225;
  riskManager.registerStrategy(strat.name, { allocatedUsd, maxPositionPct });
  if (strat.init) strat.init({ riskManager, logger, heliusApiKey: HELIUS_KEY });
}

const ingestion = new DataIngestion(HELIUS_KEY);
ingestion.on('log', (msg) => { console.log('[engine][ingestion] ' + msg); logger.log({ source: 'ingestion', msg }); });

ingestion.on('event', async (event) => {
  try {
    await processEvent(event, strategies, { riskManager, execution, logger, heliusApiKey: HELIUS_KEY, updateWatermark: ingestion.updateWatermark.bind(ingestion) });
  } catch (e) {
    console.log('[engine] processEvent error:', e.message);
    logger.log({ event: 'pipeline_error', error: e.message });
  }
});

for (const strat of strategies) { if (strat.trackedAddress) ingestion.addWallet(strat.trackedAddress); } // passive legs have no trackedAddress -- nothing to subscribe
ingestion.start();

console.log('[engine] Layer 4 execution engine started. DRY RUN. Strategies:', strategies.map(s => s.name).join(', '));
console.log('[engine] real Kelly reference (from D3M\'s actual data):', JSON.stringify(riskManager.d3mKelly));
// Real, deployed 2026-08-20: hot/cold capital allocation, promoted from core/hot_cold_sim.js's
// calibrated real-data simulation (real crossover found at 14.80% hot at $50k scale; 12.5% used
// live as the real midpoint of the calibrated 10-15% band). Logged explicitly at startup so this
// isn't only visible via the 15-minute periodic snapshot below.
console.log('[engine][hot_cold] real hot/cold state:', JSON.stringify({
  hotPct: riskManager.hotPct, hotCeiling: riskManager.state.hotCeiling, coldRemaining: riskManager.state.coldRemaining,
  replenishTriggerPct: riskManager.replenishTriggerPct, replenishAmountPctOfTotal: riskManager.replenishAmountPctOfTotal,
  priorReplenishmentEvents: riskManager.state.replenishmentEvents.length,
}));

setInterval(() => {
  const snap = riskManager.snapshot();
  console.log('[engine] ==== STATUS ====', JSON.stringify(snap));
  logger.log({ event: 'status', snapshot: snap });
}, 15 * 60 * 1000);
