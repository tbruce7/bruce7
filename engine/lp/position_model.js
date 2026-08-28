// engine/lp/position_model.js -- Phase 1 CLMM position-lifecycle model. Read-only: this file
// has no wallet, no signer, no instruction-building code, and cannot move real funds under any
// configuration. See engine/lp/README.md for what this phase does and does not cover.
//
// Real design note on the range representation: a real CLMM position is bounded by two tick
// indices (Orca Whirlpool) or an equivalent sqrtPrice pair (Raydium CLMM), and tick math differs
// slightly by venue (tick spacing, base, decimals handling). This phase deliberately represents
// the range as a plain PRICE band (`priceLower`/`priceUpper`) instead of raw ticks -- the
// venue-specific tick <-> price conversion is real, non-trivial math that belongs with the real
// instruction builder (component c, out of scope this phase, see ENGINE_FINDINGS.md), not baked
// into the lifecycle model early. `priceLower`/`priceUpper` is venue-agnostic and is exactly what
// `lp_research/compute.js`'s own IL model operates on (a price ratio band, not ticks), so reusing
// that same representation here keeps the IL math a direct port rather than a reimplementation.

const VALID_STATUSES = ['pending_open', 'in_range', 'out_of_range', 'closed'];

// Real, direct port of lp_research/compute.js's IL model -- NOT reimplemented. Two pieces:
//   ilFullRange(r): the standard, textbook full-range (Uniswap v2-style) impermanent-loss
//     formula for a price ratio r = currentPrice/entryPrice, in [-1, 0] (always <=0, a loss
//     or breakeven, never a gain -- IL by definition never turns a two-sided LP position's
//     value UP relative to simply holding the two assets).
//   concentrationMultiplier(rangeWidthFrac): the amplification factor a CONCENTRATED range of
//     +/-rangeWidthFrac around entry applies on top of the full-range IL figure -- a tighter
//     range earns more fees per dollar of capital but also amplifies IL faster as price moves,
//     which is exactly why compute.js computed this multiplier rather than using full-range IL
//     directly for a CLMM position.
function ilFullRange(r) {
  return (2 * Math.sqrt(r)) / (1 + r) - 1;
}

function concentrationMultiplier(rangeWidthFrac) {
  // Same formula as compute.js's `M`, generalized from the hardcoded +/-10% case to any width:
  // M = 1 / (1 - sqrt((1-d)/(1+d))) where d = rangeWidthFrac.
  const d = rangeWidthFrac;
  return 1 / (1 - Math.sqrt((1 - d) / (1 + d)));
}

/**
 * Real, minimal shape validation -- fails loudly at construction rather than letting a
 * malformed position silently produce garbage status/IL reads later, same discipline as
 * strategy_interface.js's validateStrategy() and risk_manager.js's fail-loud-on-corrupt-ledger.
 */
function validatePositionInput(p) {
  const errors = [];
  if (!p.poolAddress || typeof p.poolAddress !== 'string') errors.push('missing string `poolAddress`');
  if (!p.venue || !['orca', 'raydium', 'meteora'].includes(p.venue)) errors.push('`venue` must be "orca", "raydium", or "meteora"');
  if (!p.tokenA || !p.tokenB) errors.push('missing `tokenA`/`tokenB` symbols');
  if (typeof p.priceLower !== 'number' || typeof p.priceUpper !== 'number' || p.priceLower <= 0 || p.priceUpper <= p.priceLower) {
    errors.push('`priceLower`/`priceUpper` must be positive numbers with priceUpper > priceLower');
  }
  if (typeof p.entryPrice !== 'number' || p.entryPrice <= 0) errors.push('missing positive numeric `entryPrice`');
  if (typeof p.depositUsd !== 'number' || p.depositUsd <= 0) errors.push('missing positive numeric `depositUsd`');
  if (errors.length) {
    throw new Error('position_model: invalid position input:\n  - ' + errors.join('\n  - '));
  }
}

class Position {
  /**
   * @param {object} p
   * @param {string} p.poolAddress   real pool address on-chain
   * @param {'orca'|'raydium'} p.venue
   * @param {string} p.tokenA        symbol of token A (as ordered by the venue's own pool def)
   * @param {string} p.tokenB        symbol of token B
   * @param {number} p.priceLower    lower bound of the position's price range (tokenB per tokenA, or whatever unit entryPrice/currentPrice use -- must be internally consistent)
   * @param {number} p.priceUpper    upper bound of the position's price range
   * @param {number} p.entryPrice    real price at position open, same unit as priceLower/priceUpper
   * @param {number} p.depositUsd    real (or simulated) USD value deposited at open, both tokens combined
   * @param {boolean} [p.simulated]  true for a hypothetical/paper position (this phase's monitor only ever creates simulated positions -- no real position has ever actually been opened by this codebase)
   * @param {object} [p.meta]        free-form extra data (e.g. which strategy/basket this belongs to)
   */
  constructor(p) {
    validatePositionInput(p);
    this.poolAddress = p.poolAddress;
    this.venue = p.venue;
    this.tokenA = p.tokenA;
    this.tokenB = p.tokenB;
    this.priceLower = p.priceLower;
    this.priceUpper = p.priceUpper;
    this.entryPrice = p.entryPrice;
    this.depositUsd = p.depositUsd;
    this.simulated = p.simulated !== false; // real, explicit default: assume simulated unless the caller affirmatively says otherwise -- this phase has no real-open code path at all
    this.meta = p.meta || {};

    // Real range-width fraction, derived (not passed in) so it always stays consistent with
    // priceLower/priceUpper rather than risking a caller passing a mismatched value. Assumes a
    // roughly-symmetric range around entryPrice, same assumption compute.js's hardcoded
    // RANGE_D made -- disclosed here since an asymmetric range would need a different IL model.
    this.rangeWidthFrac = (this.priceUpper - this.priceLower) / (2 * this.entryPrice);
    this.M = concentrationMultiplier(this.rangeWidthFrac);

    this.status = 'pending_open';
    this.openedAt = null;
    this.closedAt = null;
    this.createdAt = new Date().toISOString();
    this.lastCheckedAt = null;
    // Real history of status transitions -- kept small (status name + ts), not a full tick log,
    // useful for a future rebalance-trigger component to see how long a position has been
    // out-of-range without re-deriving it from the raw poll log.
    this.statusHistory = [{ status: 'pending_open', ts: this.createdAt }];
  }

  /** Real, explicit lifecycle transition -- marks the position live as of `openedAt`. */
  open(openedAt = new Date().toISOString()) {
    if (this.status !== 'pending_open') {
      throw new Error(`position_model: cannot open() a position already in status "${this.status}"`);
    }
    this.openedAt = openedAt;
    this._transitionTo(this.isInRange(this.entryPrice) ? 'in_range' : 'out_of_range');
  }

  /** Real, explicit lifecycle transition -- terminal state, no further status changes allowed. */
  close(closedAt = new Date().toISOString()) {
    if (this.status === 'closed') return; // idempotent, matches risk_manager's tolerance for repeated no-op calls
    this.closedAt = closedAt;
    this._transitionTo('closed');
  }

  _transitionTo(newStatus) {
    if (!VALID_STATUSES.includes(newStatus)) {
      throw new Error(`position_model: invalid status "${newStatus}", must be one of ${VALID_STATUSES.join('/')}`);
    }
    this.status = newStatus;
    this.statusHistory.push({ status: newStatus, ts: new Date().toISOString() });
  }

  /** Real range check -- does NOT mutate status, pure read, so a monitor can check freely without side effects. */
  isInRange(currentPrice) {
    return currentPrice >= this.priceLower && currentPrice <= this.priceUpper;
  }

  /**
   * Real status refresh given a real (or simulated-live) current price -- mutates `status`
   * (and appends to statusHistory only on an actual transition, not every poll) and returns
   * the resulting status string. `pending_open`/`closed` are left untouched -- only a live
   * (`in_range`/`out_of_range`) position tracks price movement; a caller must explicitly
   * open()/close() to leave those two states, same "explicit lifecycle transition" discipline
   * as risk_manager's open/close position calls.
   */
  updateStatus(currentPrice) {
    this.lastCheckedAt = new Date().toISOString();
    if (this.status !== 'in_range' && this.status !== 'out_of_range') return this.status;
    const nowInRange = this.isInRange(currentPrice);
    const newStatus = nowInRange ? 'in_range' : 'out_of_range';
    if (newStatus !== this.status) this._transitionTo(newStatus);
    return this.status;
  }

  /**
   * Real, live mark-to-market IL estimate at `currentPrice`, using the exact same
   * ilFullRange/M formula as lp_research/compute.js -- reused, not reinvented (see module
   * header). Clamps the effective price ratio to the position's own range bounds before
   * applying the formula, mirroring compute.js's `rClamped` step (a position that has moved
   * out of range stops accumulating ADDITIONAL IL from further price movement until it's
   * rebalanced, since it becomes single-sided and its exposure to the price freezes at the
   * range edge -- this is a real, disclosed simplification of the underlying AMM math, same
   * one the original research used).
   *
   * @param {number} currentPrice
   * @returns {{ r: number, rClamped: number, ilFrac: number, ilUsd: number }}
   *          ilFrac is <= 0 (a loss or breakeven, per ilFullRange's own contract); ilUsd is the
   *          real dollar-equivalent loss against this.depositUsd.
   */
  estimateIL(currentPrice) {
    if (typeof currentPrice !== 'number' || currentPrice <= 0) {
      throw new Error(`position_model: estimateIL requires a positive numeric currentPrice, got ${currentPrice}`);
    }
    const r = currentPrice / this.entryPrice;
    const rClamped = Math.max(this.priceLower / this.entryPrice, Math.min(this.priceUpper / this.entryPrice, r));
    const ilFrac = this.M * ilFullRange(rClamped);
    const ilUsd = this.depositUsd * ilFrac; // ilFrac <= 0, so ilUsd <= 0 (a loss), consistent with compute.js's ilDollarLoss sign convention (there stored as a positive magnitude; here signed -- see pool_monitor.js for the sign it logs)
    return { r, rClamped, ilFrac, ilUsd };
  }

  /** Plain-object snapshot for logging -- never logs anything beyond what's already public state. */
  toJSON() {
    return {
      poolAddress: this.poolAddress, venue: this.venue, tokenA: this.tokenA, tokenB: this.tokenB,
      priceLower: this.priceLower, priceUpper: this.priceUpper, entryPrice: this.entryPrice,
      rangeWidthFrac: this.rangeWidthFrac, depositUsd: this.depositUsd, simulated: this.simulated,
      status: this.status, openedAt: this.openedAt, closedAt: this.closedAt,
      createdAt: this.createdAt, lastCheckedAt: this.lastCheckedAt, meta: this.meta,
    };
  }
}

module.exports = { Position, VALID_STATUSES, ilFullRange, concentrationMultiplier };
