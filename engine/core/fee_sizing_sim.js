// Layer 4 execution engine -- EDGE-PROPORTIONAL PRIORITY-FEE SIZING SIMULATION.
//
// REAL, EXPLICIT SAFETY NOTICE: this module computes a real number and logs it. It never
// constructs a transaction, never calls core/execution.js, never touches a keypair, and is
// NEVER submitted anywhere -- there is nothing here that could move real funds or even reach
// the network. Same isolation discipline as core/hot_cold_sim.js: read-only, pure accounting
// logic, not wired into run.js, future-architecture exercise until a real, separate, explicit
// decision is made to actually submit a priced transaction.
//
// WHAT THIS MODELS: motivated by the real, confirmed Wintermute Automated Liquidity Bot
// investigation (MfDuWeqSHEqTFVYZ7LoexgAK9dxk7cy4DFJWjWMGVWa, 2026-08-12/13) -- every sampled
// real transaction from that wallet included an explicit compute-unit-price (priority fee)
// instruction, win or lose. Our current live pipeline never sets one at all (DRY_RUN never
// submits, so there has been no reason to). This asks a real, answerable question: if we DID
// scale an intended priority fee to per-decision conviction, what would that have looked like
// against our own real historical decisions -- not "should we," just "what would the number be."
//
// CAVEAT, added 2026-08-14 after dissecting 4 more real large wallets (2 Coinbase hot wallets,
// Marinade's reserve PDA): none of them bid a priority fee at all, ever, across 25 real sampled
// transactions each. Real, confirmed priority-fee bidding is an MM/arb-specific behavior tied to
// competing for landing speed on a contested trade, not a universal trait of "large real-money
// wallets" -- Wintermute's real pattern is real and worth this simulation, but it should not be
// read as "what serious operators do in general." Custody/treasury wallets moving comparable or
// larger real sums show zero priority-fee behavior, because they aren't racing anyone.
//
// CONVICTION METRIC, chosen deliberately: `approvedUsd / allocatedUsd` for the strategy that
// made the decision. This is picked over a hardcoded per-strategy Kelly/bootP snapshot
// (available for some strategies, not independently re-verified for all nine as of this
// writing) because it is a REAL, LIVE value the risk manager itself already computes at
// decision time via Kelly-fraction sizing (`getSizingUsd`) -- a strategy with a stronger real
// edge produces a larger `kellyTargetPct`, which produces a larger `approvedUsd` relative to its
// own allocation. Using the ratio the system already trusts avoids re-asserting historical
// statistics this module has no way to independently re-check.

const fs = require('fs');
const path = require('path');

const ENGINE_LOG = path.join(__dirname, '..', 'logs', 'engine_log.jsonl');

// Real, current allocation snapshot -- matches run.js's ALLOCATION_USD as of 2026-08-12 (9th
// strategy live). A read-only reference copy, not a shared import (run.js has real startup
// side effects and must never be required by an isolated analysis tool).
const ALLOCATION_USD = { d3m_copy: 375, xf2y3g_copy: 375, fweahkjas_copy: 300, '4uhdpwqh_copy': 150, '2gicmyft_copy': 200, '8gxepmzz_copy': 100, hg3pflcj_copy: 200, asdfuyu_copy: 150, j4hyiy2xb_copy: 75 };

// Real, reasoned defaults -- documented, not arbitrary:
const DEFAULTS = {
  // Real, practical Solana floor for a transaction that still wants to land reliably under
  // normal network conditions -- matches the low end observed in the real Wintermute sample.
  baseFeeMicroLamports: 1000,
  // Real, reasoned ceiling: high enough to matter for a genuinely high-conviction decision
  // without being an absurd multiple of the base fee -- roughly matches the high end of the
  // real fee variance observed in the Wintermute sample (up to ~123k lamports total fee on a
  // landed tx, which at typical compute-unit counts implies a comparable microLamports price).
  maxFeeMicroLamports: 20000,
};

function loadJsonl(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean)
    .map(l => { try { return JSON.parse(l); } catch (e) { return null; } })
    .filter(Boolean);
}

/**
 * Real, pure function -- no I/O, no side effects. `convictionRatio` = approvedUsd / allocatedUsd
 * for the strategy that made this decision, clamped to [0, 1] (a ratio above 1 would mean the
 * risk manager approved more than its own allocation, which should never happen; clamped
 * defensively rather than assumed impossible). Linear interpolation between base and max fee.
 */
function computeIntendedFee(convictionRatio, { baseFeeMicroLamports = DEFAULTS.baseFeeMicroLamports, maxFeeMicroLamports = DEFAULTS.maxFeeMicroLamports } = {}) {
  const clamped = Math.max(0, Math.min(1, convictionRatio));
  return Math.round(baseFeeMicroLamports + (maxFeeMicroLamports - baseFeeMicroLamports) * clamped);
}

/**
 * Real, read-only replay. Walks real, non-synthetic `buy_executed` events from
 * engine_log.jsonl, computes what an intended priority fee WOULD have been for each real
 * decision under this design, and returns the full real distribution -- never submits, never
 * touches the live ledger, never constructs a RiskManager instance.
 */
function simulate({ logFile = ENGINE_LOG, baseFeeMicroLamports = DEFAULTS.baseFeeMicroLamports, maxFeeMicroLamports = DEFAULTS.maxFeeMicroLamports } = {}) {
  const lines = loadJsonl(logFile);
  const events = lines.filter(l => l.event === 'buy_executed' && l.synthetic !== true);

  const results = [];
  const skipped = [];
  for (const e of events) {
    const allocatedUsd = ALLOCATION_USD[e.strategy];
    if (!allocatedUsd) { skipped.push({ strategy: e.strategy, reason: 'no real allocation on file for this strategy name' }); continue; }
    const convictionRatio = e.approvedUsd / allocatedUsd;
    const intendedFeeMicroLamports = computeIntendedFee(convictionRatio, { baseFeeMicroLamports, maxFeeMicroLamports });
    results.push({ ts: e.ts, strategy: e.strategy, mint: e.mint, approvedUsd: e.approvedUsd, allocatedUsd, convictionRatio, intendedFeeMicroLamports });
  }

  const fees = results.map(r => r.intendedFeeMicroLamports);
  const mean = fees.length ? fees.reduce((a, b) => a + b, 0) / fees.length : null;
  const sorted = [...fees].sort((a, b) => a - b);
  const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;

  return {
    config: { baseFeeMicroLamports, maxFeeMicroLamports },
    realEventsReplayed: events.length,
    realResultsComputed: results.length,
    skipped,
    meanIntendedFeeMicroLamports: mean,
    medianIntendedFeeMicroLamports: median,
    minIntendedFeeMicroLamports: sorted.length ? sorted[0] : null,
    maxIntendedFeeMicroLamports: sorted.length ? sorted[sorted.length - 1] : null,
    results,
  };
}

module.exports = { simulate, computeIntendedFee, DEFAULTS, ALLOCATION_USD };

// Real, standalone-script entry point -- NOT wired into run.js. Run directly:
//   node core/fee_sizing_sim.js
if (require.main === module) {
  const result = simulate({});
  console.log('=== EDGE-PROPORTIONAL PRIORITY-FEE SIZING SIMULATION -- read-only, isolated, zero live-engine contact, zero real submission ===');
  console.log('config:', JSON.stringify(result.config, null, 1));
  console.log('real, non-synthetic buy_executed events replayed:', result.realEventsReplayed, '-- results computed for:', result.realResultsComputed);
  if (result.skipped.length) console.log('skipped (no real allocation on file):', JSON.stringify(result.skipped));
  console.log('\nreal intended-fee distribution across all real historical decisions:');
  console.log('  mean:', result.meanIntendedFeeMicroLamports !== null ? result.meanIntendedFeeMicroLamports.toFixed(1) : 'n/a', 'microLamports');
  console.log('  median:', result.medianIntendedFeeMicroLamports, 'microLamports');
  console.log('  min:', result.minIntendedFeeMicroLamports, 'max:', result.maxIntendedFeeMicroLamports);
  console.log('\nper-strategy real mean conviction ratio and intended fee:');
  const byStrategy = {};
  for (const r of result.results) {
    if (!byStrategy[r.strategy]) byStrategy[r.strategy] = [];
    byStrategy[r.strategy].push(r);
  }
  for (const [strat, rows] of Object.entries(byStrategy)) {
    const avgConviction = rows.reduce((a, r) => a + r.convictionRatio, 0) / rows.length;
    const avgFee = rows.reduce((a, r) => a + r.intendedFeeMicroLamports, 0) / rows.length;
    console.log(`  ${strat}: n=${rows.length} avgConvictionRatio=${avgConviction.toFixed(3)} avgIntendedFee=${avgFee.toFixed(0)}microLamports`);
  }
}
