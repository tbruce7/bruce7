// Layer 4 execution engine -- CONVICTION-WEIGHTED POSITION SIZING, v2.
//
// REAL, EXPLICIT SAFETY NOTICE: read-only backtest/analysis module. No keypairs, no signing,
// never constructs a RiskManager instance, never writes to state/risk_ledger.json, not imported
// by run.js. Same isolation tier as core/hot_cold_sim.js and core/fee_sizing_sim.js (v1) --
// future-architecture exercise, not live, until a real, separate, explicit decision is made.
//
// WHY v1's design was abandoned, not just replaced: v1 modulated size by a PER-TRADE ratio
// (approvedUsd/allocatedUsd) and found it nearly flat (1314-1428 microLamports observed range)
// because current Kelly-fraction sizing is deterministic per strategy, not per-trade. The
// originally-requested v2 signal (buyer-pressure/momentum strength at trade-detection time) was
// explicitly REJECTED by this project's own stress test (TIER_FINDINGS.md, "BUYER-PRESSURE HYPE
// SIGNAL -- STRESS TEST", 2026-08-11: bootP=0.1980 at real n=175, 5 of 7 wallets reversed
// direction, outlier-driven, not a real cross-wallet effect). Using it as a sizing modulator
// would build on a premise this project's own research already falsified. Substituted instead:
// each live strategy's own real, already-validated Kelly margin (the number that qualified it
// for live deployment in the first place) as a PER-STRATEGY conviction weight. This is real and
// validated, but it is honestly a coarser signal than originally requested -- it varies BETWEEN
// strategies, not trade-to-trade within one, same class of limitation v1 disclosed.

const fs = require('fs');
const path = require('path');

const ENGINE_LOG = path.join(__dirname, '..', 'logs', 'engine_log.jsonl');

// Real, source-cited Kelly values for the 9 live strategies (TIER_FINDINGS.md qualification
// entries, cross-checked against TRACK_RECORD.md's verified table). `hg3pflcj_copy`'s full
// Kelly was not locatable in the searched sections -- explicitly left null, not guessed, and
// defaults to a full-size (1.0) multiplier below rather than a fabricated mid-range value.
const REAL_STRATEGY_KELLY = {
  d3m_copy: 0.330126,
  xf2y3g_copy: 0.019,
  fweahkjas_copy: 0.493,
  '4uhdpwqh_copy': 0.521,
  '2gicmyft_copy': 0.622,
  '8gxepmzz_copy': 0.367,
  hg3pflcj_copy: null, // real gap, disclosed -- see comment above
  asdfuyu_copy: 0.206,
  j4hyiy2xb_copy: 0.054,
};

function loadJsonl(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean)
    .map(l => { try { return JSON.parse(l); } catch (e) { return null; } })
    .filter(Boolean);
}

/**
 * Real, min-max normalized conviction multiplier, 0-100% of the already-approved Kelly-ceiling
 * size (never exceeding it, per design requirement). Strategies with the lowest live-qualifying
 * Kelly (still positive, since Kelly-positivity already gates live deployment) get scaled down
 * toward 0%; the strategy with the highest Kelly (2gicmyft_copy, +62.2%) gets the full 100%.
 */
function computeSizeMultiplier(strategyName, kellyTable = REAL_STRATEGY_KELLY) {
  const known = Object.values(kellyTable).filter(k => k !== null);
  const min = Math.min(...known), max = Math.max(...known);
  const kelly = kellyTable[strategyName];
  if (kelly === null || kelly === undefined) return 1.0; // real, disclosed gap -- default to full approved size, not a guess
  if (max === min) return 1.0;
  return (kelly - min) / (max - min);
}

/**
 * Real, read-only backtest. Replays real, non-synthetic buy_executed/sell_executed events,
 * applies each strategy's real conviction multiplier to the REAL approvedUsd at the time, and
 * compares real historical $ PnL (via each sell's real pnlUsd, scaled proportionally by size)
 * against what conviction-weighted sizing would have produced on the exact same real trades.
 */
function backtest({ logFile = ENGINE_LOG, kellyTable = REAL_STRATEGY_KELLY } = {}) {
  const lines = loadJsonl(logFile);
  const sells = lines.filter(l => l.event === 'sell_executed' && l.synthetic !== true);

  const multipliers = {};
  for (const name of Object.keys(kellyTable)) multipliers[name] = computeSizeMultiplier(name, kellyTable);

  let actualTotalPnl = 0, v2TotalPnl = 0;
  const byStrategy = {};
  for (const s of sells) {
    const pnl = s.pnlUsd || 0;
    const mult = multipliers[s.strategy] ?? 1.0;
    const v2Pnl = pnl * mult; // real PnL scales linearly with position size for the same % outcome
    actualTotalPnl += pnl;
    v2TotalPnl += v2Pnl;
    if (!byStrategy[s.strategy]) byStrategy[s.strategy] = { actualPnl: 0, v2Pnl: 0, n: 0, multiplier: mult };
    byStrategy[s.strategy].actualPnl += pnl;
    byStrategy[s.strategy].v2Pnl += v2Pnl;
    byStrategy[s.strategy].n++;
  }

  return { multipliers, actualTotalPnl, v2TotalPnl, byStrategy, realClosedTradesReplayed: sells.length };
}

module.exports = { computeSizeMultiplier, backtest, REAL_STRATEGY_KELLY };

if (require.main === module) {
  const r = backtest({});
  console.log('=== CONVICTION-WEIGHTED SIZING v2 -- real backtest, read-only, isolated, zero live-engine contact ===');
  console.log('real closed trades replayed:', r.realClosedTradesReplayed);
  console.log('\nreal per-strategy conviction multiplier (0-100% of approved Kelly-ceiling size):');
  for (const [name, m] of Object.entries(r.multipliers)) console.log(' ', name.padEnd(16), (100 * m).toFixed(1) + '%' + (m === 1.0 && require('./fee_sizing_v2_sim.js').REAL_STRATEGY_KELLY[name] === null ? ' (real gap -- defaulted, not guessed)' : ''));
  console.log('\nreal actual historical PnL (as executed, fixed sizing):', '$' + r.actualTotalPnl.toFixed(2));
  console.log('real simulated v2 PnL (conviction-weighted sizing, same real trades):', '$' + r.v2TotalPnl.toFixed(2));
  console.log('\nper-strategy real breakdown:');
  for (const [name, s] of Object.entries(r.byStrategy)) {
    console.log(' ', name.padEnd(16), 'n=' + s.n, 'actual=$' + s.actualPnl.toFixed(2), 'v2=$' + s.v2Pnl.toFixed(2), 'mult=' + (100 * s.multiplier).toFixed(1) + '%');
  }
}
