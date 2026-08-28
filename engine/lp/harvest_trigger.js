// engine/lp/harvest_trigger.js -- Phase 2 CLMM component (d), TRIGGER ONLY (explicitly not the
// executor named alongside it in ENGINE_FINDINGS.md's scoping section). This file contains a
// single pure decision function and nothing else: no wallet, no signer, no instruction-building,
// no transaction construction, no broadcast, no side effects of any kind. It takes real
// position/ledger state in and returns a real decision object out -- a future, separate task
// builds whatever (if anything) acts on that decision. Same discipline and shape as
// rebalance_trigger.js, deliberately -- same pattern, different question ("is it worth claiming
// accrued fees right now" instead of "is it worth re-centering the range right now").

const MS_PER_DAY = 24 * 60 * 60 * 1000;

// Real, principled defaults, reasoned below rather than picked arbitrarily:
//
// 1. HARVEST_COST_USD (default $5): a fee claim pays roughly the same real cost floor as a
//    rebalance -- one Solana transaction fee plus whatever real priority fee is required to land
//    it -- but WITHOUT a rebalance's re-swap leg, since a harvest only sweeps already-earned fees
//    to the owner rather than moving the position's underlying liquidity. rebalance_trigger.js
//    already established this project's own $5 flat-cost proxy (cited there from
//    `lp_research/compute.js`'s `REBALANCE_COST_USD`) as "a real, honest floor, not a ceiling, not
//    fully characterized against real Solana priority fees." Reusing that same $5 figure here is
//    a conservative choice (a harvest's real cost is if anything lower), not an arbitrary copy.
//    Real, honest caveat, disclosed rather than silently omitted: `lp_research/compute.js` could
//    not be located anywhere in the solana-arb-bot tree when this module was written (searched
//    the whole repo -- no `lp_research/` directory exists on disk at all). The $5 figure is
//    carried forward from its consistent citation across `rebalance_trigger.js`,
//    `engine/lp/README.md`, and `engine/ENGINE_FINDINGS.md`'s Phase 2 entry (all written earlier
//    the same day), not independently re-derived from that source file today.
//
// 2. HARVEST_MULTIPLE_THRESHOLD (default 3x -- only harvest once unclaimed fees are at least 3x
//    the real claim cost, i.e. $15 at the $5 default): claiming at 1x cost is a real breakeven at
//    best under the best-case cost estimate, and a real net loser the instant actual priority fees
//    run above the disclosed $5 floor (which the floor's own disclosure says is common). A margin
//    is required so the decision stays profitable under real cost uncertainty, not just the best
//    case. 3x is the chosen middle ground: it costs at most ~33% of the harvested amount even if
//    the real claim cost comes in 3x higher than the $5 floor (a plausible priority-fee spike, not
//    a remote tail case on Solana), while not being so conservative (e.g. 10x) that a modest pool
//    -- like this monitor's own two real pools, observed cumulative fee income well under
//    $1/pool after ~20 real minutes -- would almost never clear the bar and real fee income would
//    sit unclaimed indefinitely. Mirrors rebalance_trigger.js's own edge-breach threshold in
//    spirit: a real, disclosed, overridable compromise, not a precise optimum derived from data
//    this project doesn't have (real priority-fee distributions for these two specific pools).
//
// 3. MAX_DAYS_BETWEEN_HARVESTS (default 30 real days): even a pool earning fee income too slowly
//    to ever clear the 3x-cost bar on its own still benefits from a periodic harvest, for two
//    real, disclosed reasons: (i) the ledger's `cumulativeFeeIncomeUsd` is itself only an ESTIMATE
//    (position_ledger.js's own disclosure -- derived from each venue's reported 24h aggregate fee
//    figure x tvlShare, not a ground-truth reconstruction), and letting that estimate run
//    unreconciled against a real on-chain claim for months lets its error compound unchecked;
//    (ii) unclaimed fees are real value sitting inside the pool rather than in the owner's control
//    -- indefinitely deferring every harvest defeats the purpose of ever harvesting fees at all,
//    regardless of amount. 30 days (roughly monthly) is the real, reasoned compromise: short
//    enough that the ledger estimate gets a real reconciliation point at least once a month and
//    fee value doesn't sit unclaimed indefinitely, long enough that a slow-earning pool isn't
//    forced through a real $5 claim cost every few days chasing a trivial amount (which would
//    itself be a net-negative harvest, the exact failure mode the 3x-cost check above exists to
//    prevent) -- this secondary trigger is a staleness backstop, not a replacement for the
//    cost-based check, so it only fires when there is at least some nonzero real amount to claim
//    (see `unclaimedFeeUsd > 0` guard below); it will never force a harvest of literally $0.
const DEFAULT_HARVEST_COST_USD = 5;
const DEFAULT_HARVEST_MULTIPLE_THRESHOLD = 3;
const DEFAULT_MAX_DAYS_BETWEEN_HARVESTS = 30;

/**
 * Real, pure decision function -- no side effects, calls nothing, builds nothing, sends nothing.
 * Deterministic given its inputs; safe to call every poll cycle.
 *
 * @param {object} args
 * @param {object} args.ledgerEntry  the real, persisted per-pool entry from PositionLedger.get()/
 *   updateCycle() -- must include `cumulativeFeeIncomeUsd`; `feeIncomeAtLastHarvestUsd`/
 *   `lastHarvestedMs` are read if present (defaulted to 0 / `nowMs` otherwise, i.e. treated as
 *   "everything accrued so far is unclaimed, clock starts now" for an entry that predates these
 *   fields -- a real, honest, conservative default, not a silent crash on old ledger data)
 * @param {object} [args.config]
 * @param {number} [args.config.harvestCostUsd]              default DEFAULT_HARVEST_COST_USD
 * @param {number} [args.config.harvestMultipleThreshold]    default DEFAULT_HARVEST_MULTIPLE_THRESHOLD
 * @param {number} [args.config.maxDaysBetweenHarvests]      default DEFAULT_MAX_DAYS_BETWEEN_HARVESTS
 * @param {number} [args.nowMs]  override for the current timestamp (testability)
 * @returns {{ shouldHarvest: boolean, reason: string, details: object }}
 */
function evaluateHarvestTrigger({ ledgerEntry, config = {}, nowMs = Date.now() }) {
  const harvestCostUsd = config.harvestCostUsd ?? DEFAULT_HARVEST_COST_USD;
  const harvestMultipleThreshold = config.harvestMultipleThreshold ?? DEFAULT_HARVEST_MULTIPLE_THRESHOLD;
  const maxDaysBetweenHarvests = config.maxDaysBetweenHarvests ?? DEFAULT_MAX_DAYS_BETWEEN_HARVESTS;

  if (!ledgerEntry) {
    return {
      shouldHarvest: false,
      reason: 'no real ledger history yet for this position -- cannot evaluate a harvest trigger on the very first observation',
      details: {},
    };
  }

  const feeIncomeAtLastHarvestUsd = ledgerEntry.feeIncomeAtLastHarvestUsd ?? 0;
  const lastHarvestedMs = ledgerEntry.lastHarvestedMs ?? nowMs;
  const unclaimedFeeUsd = Math.max(0, ledgerEntry.cumulativeFeeIncomeUsd - feeIncomeAtLastHarvestUsd);
  const daysSinceLastHarvest = Math.max(0, nowMs - lastHarvestedMs) / MS_PER_DAY;
  const harvestCostBreakevenThresholdUsd = harvestCostUsd * harvestMultipleThreshold;

  const details = {
    poolAddress: ledgerEntry.poolAddress,
    unclaimedFeeUsd: Math.round(unclaimedFeeUsd * 1e4) / 1e4,
    harvestCostUsd,
    harvestMultipleThreshold,
    harvestCostBreakevenThresholdUsd,
    daysSinceLastHarvest: Math.round(daysSinceLastHarvest * 1e4) / 1e4,
    maxDaysBetweenHarvests,
  };

  if (unclaimedFeeUsd >= harvestCostBreakevenThresholdUsd) {
    return {
      shouldHarvest: true,
      reason: `unclaimed fees $${details.unclaimedFeeUsd} are at/above the $${harvestCostBreakevenThresholdUsd} cost-justified threshold (${harvestMultipleThreshold}x the real $${harvestCostUsd} claim-cost proxy) -- harvesting now is a real, comfortable net-positive even under real cost uncertainty`,
      details,
    };
  }

  if (daysSinceLastHarvest >= maxDaysBetweenHarvests && unclaimedFeeUsd > 0) {
    return {
      shouldHarvest: true,
      reason: `${details.daysSinceLastHarvest} real days have elapsed since the last harvest, at/above the ${maxDaysBetweenHarvests}-day staleness backstop, with a nonzero unclaimed $${details.unclaimedFeeUsd} to claim -- harvest now to avoid the ledger's fee estimate running unreconciled indefinitely, even though the cost-justified threshold hasn't been cleared`,
      details,
    };
  }

  return {
    shouldHarvest: false,
    reason: `unclaimed fees $${details.unclaimedFeeUsd} are below the $${harvestCostBreakevenThresholdUsd} cost-justified threshold, and only ${details.daysSinceLastHarvest} real days since last harvest (staleness backstop at ${maxDaysBetweenHarvests} days) -- not yet worth a real ~$${harvestCostUsd} claim cost`,
    details,
  };
}

module.exports = {
  evaluateHarvestTrigger,
  DEFAULT_HARVEST_COST_USD,
  DEFAULT_HARVEST_MULTIPLE_THRESHOLD,
  DEFAULT_MAX_DAYS_BETWEEN_HARVESTS,
};
