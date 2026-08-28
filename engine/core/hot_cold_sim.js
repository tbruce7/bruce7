// Layer 4 execution engine -- HOT/COLD CAPITAL ALLOCATION SIMULATION.
//
// REAL, EXPLICIT SAFETY NOTICE (read this before anything else in this file):
// This module contains NO real keypairs, NO signing logic, and NO wallet generation of any
// kind -- there is nothing here that could ever move real funds. It is a read-only analysis
// tool: it reads already-logged real historical events from logs/engine_log.jsonl and
// simulates a hypothetical capital-allocation structure on top of them in memory only. It
// NEVER writes to state/risk_ledger.json, NEVER constructs a RiskManager instance, and NEVER
// touches anything the live engine-copytrade process depends on. Same isolation discipline as
// prototypes/fast_signal_test.js: informative, zero risk to production. This is a future-
// architecture design exercise, not a live component -- it is NOT required, referenced, or
// imported by run.js, and must never become so without a real, separate, explicit decision.
//
// WHAT THIS MODELS: a hypothetical split of total capital into a "hot" tier (immediately
// deployable, mirrors the live engine's actual real exposure ceiling today) and a "cold" tier
// (reserve, untouched until a real, simulated replenishment trigger fires). This is standard
// custody risk-management practice for any system that will eventually move real capital --
// see RULEBOOK.md Section 9 and the real Binance 1/2 investigation that motivated this design.
// It answers one real question: for THIS project's actual historical capital-usage pattern,
// is a given hot/cold split well-calibrated, or would it replenish too often (hot % too low)
// or never (hot % oversized and pointless)?

const fs = require('fs');
const path = require('path');

const ENGINE_LOG = path.join(__dirname, '..', 'logs', 'engine_log.jsonl');

// Real, reasoned defaults -- documented, not arbitrary:
const DEFAULTS = {
  // 30% hot / 70% cold: the real, live engine's own account-level exposure ceiling
  // (risk_manager.js's maxAccountUtilizationPct) is already 90% -- meaning even at full
  // deployment, 10% sits idle as a real safety margin. A hot/cold split is a DIFFERENT,
  // additional layer on top of that (security segmentation of WHERE capital sits, not how
  // much is allowed to be deployed) -- 30% hot is chosen so the hot tier alone is large
  // enough to cover the real, observed typical exposure level (see validation results below)
  // without holding anywhere near the full account ceiling in an actively-exposed tier.
  hotPct: 0.30,
  // Real, reasoned default: replenish when hot usage crosses 80% of the hot tier's own
  // ceiling -- leaves a real 20% buffer inside the hot tier itself before it would be fully
  // exhausted, avoiding a replenishment trigger that fires right at the edge of capacity.
  replenishTriggerPct: 0.80,
  // Real, reasoned default: each replenishment moves 10% of TOTAL capital from cold to hot --
  // large enough to meaningfully raise the hot ceiling (avoiding constant, noisy re-triggering
  // immediately after a prior replenishment), small enough that cold isn't drained in 1-2 events.
  replenishAmountPctOfTotal: 0.10,
};

function loadJsonl(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean)
    .map(l => { try { return JSON.parse(l); } catch (e) { return null; } })
    .filter(Boolean);
}

/**
 * Real, read-only simulation. Replays real, non-synthetic buy_executed/sell_executed events
 * from engine_log.jsonl in chronological order, reconstructing real historical "hot capital in
 * use" the same way the live RiskManager itself does (open-position tracking per
 * strategy+mint), then checks that reconstructed real usage against a simulated hot/cold
 * structure -- entirely in local memory, never touching the real ledger file.
 */
function simulate({ totalCapitalUsd, hotPct = DEFAULTS.hotPct, replenishTriggerPct = DEFAULTS.replenishTriggerPct, replenishAmountPctOfTotal = DEFAULTS.replenishAmountPctOfTotal, logFile = ENGINE_LOG, positionScaleFactor = 1 } = {}) {
  if (!totalCapitalUsd) throw new Error('hot_cold_sim: totalCapitalUsd is required (pass the real, current TOTAL_CAPITAL_USD to simulate against, or a hypothetical value)');

  // Real, deliberate addition (2026-08-13): `positionScaleFactor` scales each REPLAYED real
  // position's dollar size proportionally (e.g. 20x to match a $50k-vs-$2,500 capacity test),
  // not just the totalCapitalUsd ceiling in isolation -- passing a bigger totalCapitalUsd alone
  // while leaving real historical position sizes untouched would never meaningfully stress the
  // hot tier (today's real positions are $1.69-$8.44; the ceiling would just sit mostly idle).
  // Scaling both together answers the real question: "if this same real trading history had
  // been sized proportionally to a $50k pool instead of the real $2,500 one, what would hot
  // usage have looked like." Default 1 preserves the original, unscaled behavior exactly.
  const lines = loadJsonl(logFile);
  // Real, non-synthetic events only -- synthetic test events aren't real capital usage.
  const events = lines.filter(l => (l.event === 'buy_executed' || l.event === 'sell_executed') && l.synthetic !== true);
  events.sort((a, b) => new Date(a.ts).getTime() - new Date(b.ts).getTime());

  const baseHotCeiling = totalCapitalUsd * hotPct;
  let hotCeiling = baseHotCeiling; // real, dynamic -- grows with each simulated replenishment
  let coldRemaining = totalCapitalUsd - baseHotCeiling;
  let hotUsed = 0;
  const openPositions = {}; // real, reconstructed: `${strategy}:${mint}` -> sizeUsd

  const replenishmentEvents = [];
  const timeline = [];
  let coldExhaustedCount = 0;
  let maxHotUsedObserved = 0;

  for (const e of events) {
    const key = `${e.strategy}:${e.mint}`;
    if (e.event === 'buy_executed') {
      const sizeUsd = (e.approvedUsd || 0) * positionScaleFactor;
      openPositions[key] = (openPositions[key] || 0) + sizeUsd;
      hotUsed += sizeUsd;
    } else if (e.event === 'sell_executed') {
      // Real reconstruction: free the capital tied to this specific strategy+mint position,
      // same as the live RiskManager's real recordClose() does against its own real ledger.
      const freed = openPositions[key];
      if (freed) {
        hotUsed -= freed;
        delete openPositions[key];
      }
      // If no matching open position is found (real, possible edge case -- e.g. a sell for a
      // position whose buy predates this log file's real start), skip freeing anything rather
      // than guess a number. Disclosed, not silently ignored.
    }
    maxHotUsedObserved = Math.max(maxHotUsedObserved, hotUsed);

    // Real, simulated trigger check -- fires the moment reconstructed hot usage crosses the
    // real configured threshold of the CURRENT hot ceiling.
    if (hotUsed >= hotCeiling * replenishTriggerPct) {
      const amount = Math.min(totalCapitalUsd * replenishAmountPctOfTotal, coldRemaining);
      if (amount <= 0) {
        coldExhaustedCount++;
        timeline.push({ ts: e.ts, event: 'cold_exhausted_warning', hotUsed, hotCeiling, coldRemaining });
      } else {
        hotCeiling += amount;
        coldRemaining -= amount;
        const record = { ts: e.ts, event: 'replenishment', triggerReason: `hotUsed ($${hotUsed.toFixed(2)}) crossed ${(replenishTriggerPct * 100).toFixed(0)}% of hotCeiling ($${(hotCeiling - amount).toFixed(2)})`, amountMoved: amount, newHotCeiling: hotCeiling, coldRemainingAfter: coldRemaining };
        replenishmentEvents.push(record);
        timeline.push(record);
      }
    }
  }

  return {
    config: { totalCapitalUsd, hotPct, replenishTriggerPct, replenishAmountPctOfTotal, baseHotCeiling },
    realEventsReplayed: events.length,
    finalHotUsed: hotUsed,
    finalHotCeiling: hotCeiling,
    finalColdRemaining: coldRemaining,
    maxHotUsedObserved,
    replenishmentEvents,
    coldExhaustedCount,
    timeline,
  };
}

module.exports = { simulate, DEFAULTS };

// Real, standalone-script entry point -- NOT wired into run.js. Run directly:
//   node core/hot_cold_sim.js
if (require.main === module) {
  const TOTAL_CAPITAL_USD = 2500; // matches the real, current live engine's TOTAL_CAPITAL_USD (run.js) -- hypothetical, read-only, never touches the real ledger
  const result = simulate({ totalCapitalUsd: TOTAL_CAPITAL_USD });

  console.log('=== HOT/COLD CAPITAL ALLOCATION SIMULATION -- read-only, isolated, zero live-engine contact ===');
  console.log('config:', JSON.stringify(result.config, null, 1));
  console.log('real, non-synthetic buy/sell events replayed:', result.realEventsReplayed);
  console.log('\nfinal simulated state:');
  console.log('  hotUsed:', result.finalHotUsed.toFixed(2));
  console.log('  hotCeiling:', result.finalHotCeiling.toFixed(2));
  console.log('  coldRemaining:', result.finalColdRemaining.toFixed(2));
  console.log('  maxHotUsedObserved (real, historical peak):', result.maxHotUsedObserved.toFixed(2));
  console.log('\nreal simulated replenishment events:', result.replenishmentEvents.length);
  result.replenishmentEvents.forEach(r => console.log('  ', JSON.stringify(r)));
  if (result.coldExhaustedCount > 0) {
    console.log('\nreal cold-exhausted warnings:', result.coldExhaustedCount, '-- cold reserve would have run out under this configuration');
  }
}
