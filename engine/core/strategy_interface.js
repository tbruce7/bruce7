// Layer 4 execution engine -- strategy contract. Built FIRST, on purpose: every other core
// module (risk_manager, price_feed, data_ingestion, execution) and every strategy module
// is written against this shape. Changing this later means touching every strategy file,
// so it stays deliberately small and stable.
//
// A strategy module must export:
//   name        : string, unique, used as the key in risk_manager's per-strategy ledger
//   init(ctx)   : optional. Called once at startup with { riskManager, priceFeed, logger }.
//   onEvent(event, ctx) : called for every normalized event this strategy is subscribed to.
//                         Must return: null (no action), a single Decision (see createDecision),
//                         or an array of Decisions -- a single real transaction can contain
//                         multiple real legs (e.g. a token-to-token swap resolved into two
//                         separate SOL-denominated legs), so the contract must allow more than one.
//   getState()  : optional. Returns whatever internal state the strategy wants surfaced for
//                 status reporting -- not used for risk accounting (risk_manager owns that).
//
// A normalized `event` (produced by data_ingestion.js / price_feed.js) always has at least:
//   { source: 'wallet_swap' | 'price_tick', ts: <ISO string>, ... source-specific fields }
// Strategies must not assume any field beyond `source`/`ts` without checking `source` first --
// this is what lets one engine run many unrelated strategy shapes without core changes.

const VALID_ACTIONS = ['buy', 'sell', 'hold'];

/**
 * Build a Decision object -- the ONLY thing a strategy is allowed to hand back to the engine.
 * A strategy never touches capital, never calls execution.js directly, never mutates shared
 * state -- it just describes what it would like to happen, and risk_manager.js decides whether
 * and how much of it actually happens.
 */
function createDecision({ action, mint = null, sizeUsd = 0, urgency = 'normal', meta = {} }) {
  if (!VALID_ACTIONS.includes(action)) {
    throw new Error(`strategy_interface: invalid action "${action}", must be one of ${VALID_ACTIONS.join('/')}`);
  }
  if (action !== 'hold' && (typeof sizeUsd !== 'number' || sizeUsd <= 0)) {
    throw new Error(`strategy_interface: action "${action}" requires a real positive sizeUsd, got ${sizeUsd}`);
  }
  return { action, mint, sizeUsd, urgency, meta, decidedAt: new Date().toISOString() };
}

/**
 * Real, minimal shape validation -- fails loudly and immediately at load time rather than
 * letting a malformed strategy silently produce garbage decisions once live data starts flowing.
 */
function validateStrategy(mod) {
  const errors = [];
  if (!mod || typeof mod !== 'object') errors.push('strategy module did not export an object');
  if (!mod.name || typeof mod.name !== 'string') errors.push('strategy module missing a string `name`');
  if (typeof mod.onEvent !== 'function') errors.push(`strategy "${mod.name || '?'}" missing required onEvent(event, ctx) function`);
  if (mod.init && typeof mod.init !== 'function') errors.push(`strategy "${mod.name}" has a non-function \`init\``);
  if (mod.getState && typeof mod.getState !== 'function') errors.push(`strategy "${mod.name}" has a non-function \`getState\``);
  if (errors.length) {
    throw new Error('strategy_interface validation failed:\n  - ' + errors.join('\n  - '));
  }
  return true;
}

module.exports = { createDecision, validateStrategy, VALID_ACTIONS };
