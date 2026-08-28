// engine/lp/rebalance_trigger.js -- Phase 2 CLMM component (c), TRIGGER ONLY (explicitly not the
// executor named in the same component in ENGINE_FINDINGS.md's scoping section). This file
// contains a single pure decision function and nothing else: no wallet, no signer, no
// instruction-building, no transaction construction, no broadcast, no side effects of any kind.
// It takes real position/ledger state in and returns a real decision object out -- a future,
// separate task builds whatever (if anything) acts on that decision.

const MS_PER_MINUTE = 60 * 1000;

// Real, principled defaults, reasoned from this project's own already-established figures rather
// than picked arbitrarily:
//
// 1. OUT_OF_RANGE_MINUTES_THRESHOLD (default 10 minutes, real reasoning below): lp_research/
//    compute.js's REBALANCE_COST_USD ($5 flat, ~cents of real Solana tx fee + ~0.05% re-swap cost
//    on a $10k position) is a REAL, DISCLOSED cost every rebalance pays -- flagged in
//    ENGINE_FINDINGS.md's "CLMM MARKET-MAKING EXECUTION" scoping as "not fully characterized
//    against real Solana priority fees," i.e. a real, honest floor, not a ceiling. A trigger that
//    fires the instant a position ticks out_of_range would pay that $5 real cost on every
//    transient wick, including moves that mean-revert within seconds -- CLMM pool prices on
//    thinly-traded pairs (this monitor's own two real pools included) are observed to move and
//    partially retrace within single-digit minutes. A short real cooldown converts "out of range
//    right now" into "durably out of range," which is the condition that actually matters: while
//    out of range, a concentrated position stops earning maker fees on the idle side (single-
//    sided exposure), so real opportunity cost accrues every additional minute it stays there --
//    10 minutes is a real, disclosed compromise between "don't pay $5 to chase noise" and "don't
//    sit fee-less for too long." This is a configurable default, not a hardcoded constant this
//    module owns exclusively -- a caller with a different real risk tolerance can override it.
//
// 2. EDGE_BREACH_FRAC_THRESHOLD (default 0.05, i.e. 5% beyond the range edge, real reasoning
//    below): a position that is only marginally out of range (price just past priceLower/
//    priceUpper) is exactly the transient-wick case the time-based cooldown above is meant to
//    absorb. But a position whose real live price has moved DECISIVELY past the edge -- 5% or
//    more beyond it, on top of already being out of range -- is unlikely to mean-revert back
//    into the original range on any real, relevant timescale, and every additional minute spent
//    waiting out the time-based cooldown is real, avoidable opportunity cost with no offsetting
//    benefit (there is no meaningful chance this specific move is noise). This threshold fires
//    the trigger IMMEDIATELY, bypassing the time-based cooldown, exactly for that case.
const DEFAULT_OUT_OF_RANGE_MINUTES_THRESHOLD = 10;
const DEFAULT_EDGE_BREACH_FRAC_THRESHOLD = 0.05;

/**
 * Real, pure decision function -- no side effects, calls nothing, builds nothing, sends nothing.
 * Deterministic given its inputs; safe to call every poll cycle.
 *
 * @param {object} args
 * @param {object} args.ledgerEntry   the real, persisted per-pool entry from PositionLedger.get()/updateCycle() (must include `consecutiveOutOfRangeMs`)
 * @param {object} args.position      the real Position instance (position_model.js) -- used for its `priceLower`/`priceUpper`/`status`
 * @param {number} args.currentPrice  real, live current price this cycle
 * @param {object} [args.config]
 * @param {number} [args.config.outOfRangeMinutesThreshold]  default DEFAULT_OUT_OF_RANGE_MINUTES_THRESHOLD
 * @param {number} [args.config.edgeBreachFracThreshold]     default DEFAULT_EDGE_BREACH_FRAC_THRESHOLD
 * @returns {{ shouldRebalance: boolean, reason: string, details: object }}
 */
function evaluateRebalanceTrigger({ ledgerEntry, position, currentPrice, config = {} }) {
  const outOfRangeMinutesThreshold = config.outOfRangeMinutesThreshold ?? DEFAULT_OUT_OF_RANGE_MINUTES_THRESHOLD;
  const edgeBreachFracThreshold = config.edgeBreachFracThreshold ?? DEFAULT_EDGE_BREACH_FRAC_THRESHOLD;

  if (!ledgerEntry) {
    return {
      shouldRebalance: false,
      reason: 'no real ledger history yet for this position -- cannot evaluate a trigger on the very first observation',
      details: { poolAddress: position.poolAddress },
    };
  }

  if (position.status !== 'out_of_range') {
    return {
      shouldRebalance: false,
      reason: `position is currently "${position.status}" -- rebalance is only ever considered while out_of_range`,
      details: { status: position.status },
    };
  }

  // Real edge-breach distance: how far currentPrice sits beyond whichever edge it crossed,
  // as a fraction of that edge's price -- 0 if still (barely) inside, positive once past it.
  const priceLower = position.priceLower;
  const priceUpper = position.priceUpper;
  let edgeBreachFrac = 0;
  if (currentPrice < priceLower) {
    edgeBreachFrac = (priceLower - currentPrice) / priceLower;
  } else if (currentPrice > priceUpper) {
    edgeBreachFrac = (currentPrice - priceUpper) / priceUpper;
  }

  const consecutiveOutOfRangeMinutes = ledgerEntry.consecutiveOutOfRangeMs / MS_PER_MINUTE;

  const details = {
    poolAddress: position.poolAddress,
    currentPrice, priceLower, priceUpper,
    edgeBreachFrac: Math.round(edgeBreachFrac * 1e6) / 1e6,
    edgeBreachFracThreshold,
    consecutiveOutOfRangeMinutes: Math.round(consecutiveOutOfRangeMinutes * 1e4) / 1e4,
    outOfRangeMinutesThreshold,
  };

  if (edgeBreachFrac >= edgeBreachFracThreshold) {
    return {
      shouldRebalance: true,
      reason: `price is ${(edgeBreachFrac * 100).toFixed(2)}% beyond the range edge, at/above the ${(edgeBreachFracThreshold * 100).toFixed(0)}% decisive-breach threshold -- unlikely to mean-revert, rebalance now rather than wait out the time cooldown`,
      details,
    };
  }

  if (consecutiveOutOfRangeMinutes >= outOfRangeMinutesThreshold) {
    return {
      shouldRebalance: true,
      reason: `position has been continuously out_of_range for ${details.consecutiveOutOfRangeMinutes} real minutes, at/above the ${outOfRangeMinutesThreshold}-minute cooldown threshold -- durable, not a transient wick`,
      details,
    };
  }

  return {
    shouldRebalance: false,
    reason: `out_of_range but only ${details.consecutiveOutOfRangeMinutes} real minutes so far (threshold ${outOfRangeMinutesThreshold}) and edge breach ${(edgeBreachFrac * 100).toFixed(2)}% (threshold ${(edgeBreachFracThreshold * 100).toFixed(0)}%) -- still inside the transient-wick cooldown window, no action yet`,
    details,
  };
}

module.exports = {
  evaluateRebalanceTrigger,
  DEFAULT_OUT_OF_RANGE_MINUTES_THRESHOLD,
  DEFAULT_EDGE_BREACH_FRAC_THRESHOLD,
};
