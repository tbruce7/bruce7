// engine/lp/instructions/raydium_collect_fees.js -- SIMULATE-ONLY Raydium CLMM "collect fees"
// builder. Raydium CLMM has NO standalone collect-fees instruction on-chain or in the SDK (see
// the detailed, source-verified explanation in raydium_decrease_liquidity.js's header): the real
// `decreaseLiquidityInstruction` ("DecreaseLiquidityV2") always transfers 100% of the position's
// currently-owed fees regardless of the liquidity amount being withdrawn. This module is a thin,
// honest wrapper around `buildDecreaseLiquidityInstructions()` with `liquidity: new BN(0)` --
// real "collect fees only" on Raydium, not a reimplementation of anything.
//
// SAFETY: identical posture to raydium_decrease_liquidity.js -- `ownerPubkey` is a real,
// existing, on-chain position owner's real public key, loaded into the Raydium SDK as a
// PublicKey-only (never Keypair) `owner`, never signed, never broadcast.

const BN = require('bn.js');
const { buildDecreaseLiquidityInstructions, fetchRealPosition } = require('./raydium_decrease_liquidity.js');

/**
 * Real Raydium CLMM "collect fees only" builder -- SIMULATE-ONLY. Calls decreaseLiquidity with
 * liquidity=0, which the real, source-verified on-chain instruction still uses to transfer 100%
 * of the position's currently-owed fees (tokenFeesOwedA/tokenFeesOwedB) to the owner.
 *
 * @param {object} params  same shape as buildDecreaseLiquidityInstructions, minus `liquidity`/`closePosition`
 * @returns {Promise<{txData: object, ownerPosition: object, poolInfo: object, feesOwedABeforeCall: {a: string, b: string}}>}
 */
async function buildCollectFeesInstructions(params) {
  // Real, honest, live re-read of the position's currently-owed fees immediately before building
  // the instruction, for reporting purposes only (the instruction itself always claims 100% of
  // whatever is owed at execution time -- this snapshot documents what that "100%" was expected
  // to be at build time, same disclosure spirit as Orca Phase 4's live fee re-confirmation).
  const preOwed = await fetchRealPosition(params.connection, params.positionAccountAddress);

  const result = await buildDecreaseLiquidityInstructions({
    ...params,
    liquidity: new BN(0),
    closePosition: false, // collecting fees never implies closing; caller must ask for that explicitly elsewhere
  });

  return {
    ...result,
    feesOwedABeforeCall: {
      a: preOwed.tokenFeesOwedA.toString(),
      b: preOwed.tokenFeesOwedB.toString(),
    },
  };
}

module.exports = {
  buildCollectFeesInstructions,
};
