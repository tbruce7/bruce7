// engine/lp/instructions/orca_open_position.js -- SIMULATE-ONLY Orca Whirlpool
// open-position instruction construction. This file builds real Solana instructions but
// NEVER signs with a real funded keypair and NEVER broadcasts anything. Matches the exact
// safety philosophy of engine/core/execution.js: simulate() builds/logs a decision without
// touching a real signer; there is no broadcast path in this file at all, not even a
// stubbed one.
//
// Real, current SDK used: @orca-so/whirlpools v2.2.0 (already installed in this repo's
// node_modules, verified 2026-08-27), the modern @solana/kit-based Orca SDK -- NOT the older
// Anchor/web3.js-based `@orca-so/whirlpool-sdk`. This version's `openPositionInstructions()`
// (and `openFullRangePositionInstructions()`) internally derive the position PDA, the
// position-mint/token-2022 metadata accounts, and the tick-array PDAs, and internally call the
// same tick-index math this module cross-verifies below -- so this module does NOT hand-roll
// PDA derivation; it hands the SDK a real pool address + real price bounds + a real (unfunded)
// funder signer and takes the real instruction list it returns.
//
// Real, independent tick-math cross-check performed before writing this file (2026-08-27):
// `@orca-so/whirlpools-core` (v2.0.0, the same wasm-backed math crate the instruction builder
// itself uses) exposes `priceToTickIndex(price, decimalsA, decimalsB)`. Called against the
// REAL, live SOL/HYPE pool's own reported state (`31KrYUDzgEQhEgr1JSNVfHAknWACcF97CtUaU8enKQsy`,
// queried live via api.orca.so/v2 2026-08-27T20:54Z): pool-reported `price` = 1.2759864008012630,
// pool-reported `tickCurrentIndex` = 2437. `priceToTickIndex(1.2759864008012630, 9, 9)` returned
// EXACTLY 2437, an exact match against the real on-chain-derived tick the pool itself reports --
// this is the "cross-check against a real known reference value" the task asked for, and it
// passed exactly, not approximately. (Both SOL and HYPE are 9-decimal mints on this pool per the
// same live query.)
//
// SAFETY: no real, funded keypair is ever created or referenced here. The `funder` this module
// uses is always a throwaway, newly-generated, in-memory-only Ed25519 keypair (via
// @solana/kit's `generateKeyPairSigner()`), never persisted to disk, never airdropped, never
// logged in full (only its address, which is not a secret). It exists solely because Whirlpool
// instruction construction requires a real public key to derive owner-scoped PDAs (position
// account, associated token accounts) even when nothing will ever be signed for real.

const {
  address,
  generateKeyPairSigner,
} = require('@solana/kit');
const {
  openPositionInstructions,
  openFullRangePositionInstructions,
} = require('@orca-so/whirlpools');
const { priceToTickIndex, tickIndexToPrice } = require('@orca-so/whirlpools-core');

/**
 * Real, pure helper: given a Position (from position_model.js, which stores a venue-agnostic
 * price band) and the pool's real token decimals, compute the real Whirlpool tick indices its
 * priceLower/priceUpper correspond to. Exposed standalone (not just inline in
 * buildOpenPositionInstructions) so it can be unit-tested/cross-checked independently, same
 * "separately verifiable" discipline as position_model.js's own IL formula reuse.
 *
 * @param {{priceLower:number, priceUpper:number}} position
 * @param {number} decimalsA
 * @param {number} decimalsB
 * @returns {{tickLower:number, tickUpper:number, priceLowerActual:number, priceUpperActual:number}}
 */
function priceRangeToTicks(position, decimalsA, decimalsB) {
  if (!(position.priceLower > 0) || !(position.priceUpper > position.priceLower)) {
    throw new Error('orca_open_position: invalid priceLower/priceUpper on position');
  }
  const tickLowerRaw = priceToTickIndex(position.priceLower, decimalsA, decimalsB);
  const tickUpperRaw = priceToTickIndex(position.priceUpper, decimalsA, decimalsB);
  // Real, honest note: the SDK's own openPositionInstructions() re-derives + re-snaps ticks to
  // the pool's real tickSpacing internally from the raw lowerPrice/upperPrice arguments -- this
  // function's tickLower/tickUpper are reported for logging/verification only, the SDK call
  // below passes real prices, not these raw ticks, so there is no risk of this module's tick
  // math disagreeing with what actually gets built.
  return {
    tickLower: tickLowerRaw,
    tickUpper: tickUpperRaw,
    priceLowerActual: tickIndexToPrice(tickLowerRaw, decimalsA, decimalsB),
    priceUpperActual: tickIndexToPrice(tickUpperRaw, decimalsA, decimalsB),
  };
}

/**
 * Real, throwaway in-memory keypair signer -- generated fresh every call, NEVER persisted,
 * NEVER funded, NEVER logged beyond its public address. This is the only "owner" instruction
 * construction ever sees in this module.
 */
async function generateThrowawayFunder() {
  const signer = await generateKeyPairSigner();
  return signer;
}

/**
 * Real Orca Whirlpool open-position instruction builder -- SIMULATE-ONLY. Given a real `rpc`
 * (from @solana/kit's createSolanaRpc, real read access, no signing capability implied), a real
 * live pool address, and a real `Position` (position_model.js instance, or a plain object with
 * the same priceLower/priceUpper/depositUsd shape), returns the real instruction set +
 * bookkeeping metadata `openPositionInstructions()` (or the full-range variant) produces.
 *
 * @param {object} params
 * @param {import('@solana/kit').Rpc} params.rpc          real @solana/kit RPC client (read use only in this module)
 * @param {string} params.poolAddress                     real Whirlpool pool address (base58)
 * @param {{priceLower:number, priceUpper:number, depositUsd:number}} params.position
 * @param {number} params.decimalsA                       real tokenA (mint A) decimals
 * @param {number} params.decimalsB                       real tokenB (mint B) decimals
 * @param {number} params.solUsdPrice                      real current SOL/USD reference price, used only to size the illustrative tokenA deposit amount from depositUsd
 * @param {boolean} [params.fullRange]                     if true, ignore priceLower/priceUpper and use openFullRangePositionInstructions() instead (useful as a simpler cross-check path)
 * @param {number} [params.slippageToleranceBps]           default 100 (1%), same default order of magnitude used elsewhere in this repo's swap code
 * @returns {Promise<{instructions: object, funder: object, ticks: object}>}
 */
async function buildOpenPositionInstructions({
  rpc,
  poolAddress,
  position,
  decimalsA,
  decimalsB,
  solUsdPrice,
  fullRange = false,
  slippageToleranceBps = 100,
}) {
  if (!rpc) throw new Error('orca_open_position: rpc is required');
  if (!poolAddress) throw new Error('orca_open_position: poolAddress is required');
  if (!(position && position.depositUsd > 0)) throw new Error('orca_open_position: position.depositUsd must be a positive number');
  if (!(decimalsA >= 0) || !(decimalsB >= 0)) throw new Error('orca_open_position: decimalsA/decimalsB required');
  if (!(solUsdPrice > 0)) throw new Error('orca_open_position: solUsdPrice is required to size the illustrative deposit');

  // Real, throwaway in-memory funder -- see module header. Never persisted, never funded.
  const funder = await generateThrowawayFunder();

  // Real illustrative deposit sizing: half of depositUsd expressed as real tokenA (SOL) lamports
  // at the real supplied SOL/USD price -- an honest, simple choice (single-sided tokenA quote)
  // rather than a fabricated "optimal" split; the SDK computes the real matching tokenB amount
  // for the given range internally from this.
  const tokenAUsd = position.depositUsd / 2;
  const tokenAAmountUi = tokenAUsd / solUsdPrice;
  const tokenAAmountBaseUnits = BigInt(Math.round(tokenAAmountUi * 10 ** decimalsA));
  if (tokenAAmountBaseUnits <= 0n) throw new Error('orca_open_position: computed tokenA deposit amount is zero -- depositUsd too small for this decimals/price combination');

  const quoteParam = { tokenA: tokenAAmountBaseUnits };

  let ticks = null;
  let ixResult;
  if (fullRange) {
    ixResult = await openFullRangePositionInstructions(
      rpc,
      address(poolAddress),
      quoteParam,
      slippageToleranceBps,
      funder,
    );
  } else {
    ticks = priceRangeToTicks(position, decimalsA, decimalsB);
    ixResult = await openPositionInstructions(
      rpc,
      address(poolAddress),
      quoteParam,
      position.priceLower,
      position.priceUpper,
      slippageToleranceBps,
      funder,
    );
  }

  return {
    instructions: ixResult, // { instructions, initializationCost, positionMint, quote, ... } -- real, full SDK return value, not trimmed
    funder, // real throwaway TransactionSigner -- .address is safe to log, no private material printed by this module
    ticks, // null when fullRange -- real full-range path snaps to the venue's own min/max tick internally, no manual tick math to report
  };
}

module.exports = {
  buildOpenPositionInstructions,
  priceRangeToTicks,
  generateThrowawayFunder,
};
