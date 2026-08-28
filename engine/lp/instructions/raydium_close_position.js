// engine/lp/instructions/raydium_close_position.js -- SIMULATE-ONLY Raydium CLMM close-position
// instruction construction.
//
// REAL, SOURCE-VERIFIED STRUCTURAL DIFFERENCE FROM ORCA (the exact nuance this task asked to be
// verified, not assumed): Orca's Whirlpool SDK's `closePositionInstructions()` (see Phase 5,
// engine/lp/README.md) internally checks the position's real, live liquidity and automatically
// builds a full `DecreaseLiquidityV2` instruction first if it is nonzero -- "decrease to zero" is
// sequenced FOR you. Raydium's SDK does NOT do this. Reading the real installed source directly
// (node_modules/@raydium-io/raydium-sdk-v2/src/raydium/clmm/clmm.ts's `closePosition()` method,
// and instrument.ts's `closePositionInstructions()`): the standalone close call builds ONLY the
// real `ClosePosition` instruction (burns the position NFT, closes its token account and the
// position PDA, reclaiming their rent to the real owner) -- there is no liquidity check, no
// conditional decrease step, nothing. Calling real standalone `closePosition()` against a
// position that still has real nonzero liquidity would be expected to fail on-chain (the program
// itself is expected to reject closing a PDA that still represents undistributed liquidity/fees --
// this module does not assume that failure mode without a real simulation to confirm it; see
// simulate_raydium_close_position.js's "close-without-decrease" test for the real, honest result).
//
// The REAL, correct way to close a still-liquid Raydium position in one flow is the SAME
// `decreaseLiquidity()` call as raydium_decrease_liquidity.js, with `ownerInfo.closePosition:
// true` -- confirmed directly from clmm.ts's `decreaseLiquidity()` method, which appends the real
// `ClosePosition` instruction as `endInstructions` in the SAME transaction when that flag is set,
// AFTER building the real full-withdrawal decrease instruction. This module exposes BOTH real
// paths: `buildClosePositionInstructions()` (standalone close, for an already-zero-liquidity
// position) and `buildDecreaseToZeroAndClose()` (the combined, one-transaction flow for a
// still-liquid position, mirroring what Orca's SDK does automatically but here done explicitly
// because Raydium's SDK requires it).
//
// SAFETY: identical posture to raydium_decrease_liquidity.js -- `ownerPubkey` is a real,
// existing, on-chain position owner's real public key, loaded into the Raydium SDK as a
// PublicKey-only (never Keypair) `owner`, never signed, never broadcast. The real reclaimed rent
// (position-NFT token account + position PDA) flows TO the real owner (a destination, not a
// signer) -- same "SOL flows toward the owner, never away from a zero-balance account" pattern
// Orca Phase 5 confirmed.

const { Connection, PublicKey } = require('@solana/web3.js');
const BN = require('bn.js');
const { TxVersion } = require('@raydium-io/raydium-sdk-v2');
const {
  loadRaydiumReadOnly,
  fetchRealPosition,
  buildDecreaseLiquidityInstructions,
} = require('./raydium_decrease_liquidity.js');

/**
 * Real, standalone Raydium CLMM close-position instruction builder -- SIMULATE-ONLY. Only valid
 * (per the real on-chain program's own expectations, per the header above) against a position
 * whose real, live liquidity is already zero -- this module does NOT check that for you; it
 * builds exactly what was asked, honestly, and lets the real simulateTransaction result report
 * whether the on-chain program accepts or rejects it.
 *
 * @param {object} params
 * @param {Connection} params.connection
 * @param {string} params.poolId
 * @param {string} params.positionAccountAddress
 * @param {string} params.ownerPubkey
 * @param {string} [params.feePayer]
 * @returns {Promise<{txData: object, ownerPosition: object, poolInfo: object}>}
 */
async function buildClosePositionInstructions({ connection, poolId, positionAccountAddress, ownerPubkey, feePayer }) {
  if (!connection) throw new Error('raydium_close_position: connection is required');
  if (!poolId) throw new Error('raydium_close_position: poolId is required');
  if (!positionAccountAddress) throw new Error('raydium_close_position: positionAccountAddress is required');
  if (!ownerPubkey) throw new Error('raydium_close_position: ownerPubkey is required');

  const raydium = await loadRaydiumReadOnly({ connection, ownerPubkey });
  const ownerPosition = await fetchRealPosition(connection, positionAccountAddress);
  if (ownerPosition.poolId.toBase58() !== poolId) {
    throw new Error(`raydium_close_position: real position's poolId (${ownerPosition.poolId.toBase58()}) does not match supplied poolId (${poolId})`);
  }

  const poolInfos = await raydium.api.fetchPoolById({ ids: poolId });
  const poolInfo = poolInfos[0];
  if (!poolInfo) throw new Error(`raydium_close_position: real pool ${poolId} not found via Raydium v3 API`);
  const poolKeys = await raydium.clmm.getClmmPoolKeys(poolId);

  const txData = await raydium.clmm.closePosition({
    poolInfo,
    poolKeys,
    ownerPosition,
    txVersion: TxVersion.V0,
    feePayer: feePayer ? new PublicKey(feePayer) : undefined,
  });

  return { txData, ownerPosition, poolInfo, poolKeys };
}

/**
 * Real, combined "decrease full remaining liquidity + close" flow -- SIMULATE-ONLY. The correct
 * real path for a position that still has nonzero liquidity, per the header above. Thin wrapper
 * around raydium_decrease_liquidity.js's builder with `liquidity` set to the position's real,
 * live full remaining amount and `closePosition: true`.
 *
 * @param {object} params  same shape as buildDecreaseLiquidityInstructions, minus `liquidity`/`closePosition`
 * @returns {Promise<{txData: object, ownerPosition: object, poolInfo: object}>}
 */
async function buildDecreaseToZeroAndClose(params) {
  const currentPosition = await fetchRealPosition(params.connection, params.positionAccountAddress);
  const fullLiquidity = new BN(currentPosition.liquidity.toString());
  return buildDecreaseLiquidityInstructions({
    ...params,
    liquidity: fullLiquidity,
    closePosition: true,
  });
}

module.exports = {
  buildClosePositionInstructions,
  buildDecreaseToZeroAndClose,
};
