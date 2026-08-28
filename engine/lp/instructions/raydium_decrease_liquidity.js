// engine/lp/instructions/raydium_decrease_liquidity.js -- SIMULATE-ONLY Raydium CLMM
// decrease-liquidity instruction construction for an ALREADY-EXISTING, real, open position.
// Direct Raydium port of engine/lp/instructions/orca_decrease_liquidity.js (Phase 4), following
// the same safety discipline: real Solana instructions built, never signed with a real funded
// keypair, never broadcast. There is no broadcast path in this file, not even a stubbed one.
//
// Real, current SDK used: @raydium-io/raydium-sdk-v2 0.1.126-alpha (already present in this
// repo's node_modules, confirmed real/official -- package.json `repository` field points to
// https://github.com/raydium-io/raydium-sdk-V2, Raydium's own real GitHub org).
//
// REAL, VERIFIED STRUCTURAL DIFFERENCE FROM ORCA (read source, not assumed -- see
// node_modules/@raydium-io/raydium-sdk-v2/src/raydium/clmm/instrument.ts's
// `decreaseLiquidityInstructions()`, and clmm.ts's `decreaseLiquidity()`):
// Raydium's CLMM program has NO separate "collect fees" instruction at all. A single
// `decreaseLiquidityInstruction` (called "DecreaseLiquidityV2" on-chain) both removes the
// requested liquidity AND transfers ALL currently-owed fees (tokenFeesOwedA/B) to the owner's
// token accounts in the same instruction -- confirmed directly from the real instrument source,
// which passes the position's owner token accounts into the same single instruction regardless
// of the `liquidity` amount requested, and the real, live on-chain position layout
// (`PositionInfoLayout`) shows `tokenFeesOwedA`/`tokenFeesOwedB` as the position's own accrued,
// claimable fee balance, independent of the liquidity value being withdrawn. Passing
// `liquidity: new BN(0)` is a real, valid, non-assertion-failing call (confirmed by reading the
// instruction builder -- no zero-check exists) that removes zero liquidity but still collects
// 100% of the currently-owed fees: this is Raydium's real "collect fees only" pattern, and is
// exactly what `raydium_collect_fees.js` in this directory calls into. This is materially
// different from Orca, which exposes `harvestPositionInstructions()` as a genuinely separate
// instruction-set builder from `decreaseLiquidityInstructions()`.
//
// SAFETY: `ownerPubkey` is a real, existing, on-chain position owner's REAL PUBLIC KEY, used
// purely as an unsigned instruction input (and as the nominal ATA-creation-rent payer, same as
// Orca Phase 4's real owner). This module is passed to @raydium-io/raydium-sdk-v2's `Raydium`
// facade as `owner: new PublicKey(ownerPubkey)` -- NOT a `Keypair` -- which the SDK's own `Owner`
// wrapper class (common/owner.ts) recognizes as public-key-only: its `.signer` getter returns
// `undefined` in that case, so there is structurally no private key material anywhere in this
// module, and the SDK itself cannot produce a real signature from it. The resulting transaction
// is built and returned UNSIGNED; this module never calls `.sign()`/`.execute()` and never
// broadcasts.

const fs = require('fs');
const path = require('path');
const { Connection, PublicKey } = require('@solana/web3.js');
const BN = require('bn.js');
const { Raydium, TxVersion, PositionInfoLayout } = require('@raydium-io/raydium-sdk-v2');

const CLMM_PROGRAM_ID = new PublicKey('CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK');

/**
 * Real, minimal loader for a Raydium SDK facade instance in READ-ONLY / public-key-only owner
 * mode -- no Keypair, no private key, ever. Reused by decrease/collect/close modules so each
 * caller doesn't reimplement the same load call.
 * @param {object} params
 * @param {Connection} params.connection real @solana/web3.js Connection (read + simulate use only)
 * @param {string} params.ownerPubkey real base58 public key of the position's real owner
 * @returns {Promise<Raydium>}
 */
async function loadRaydiumReadOnly({ connection, ownerPubkey }) {
  return Raydium.load({
    connection,
    owner: new PublicKey(ownerPubkey), // PublicKey-only, NOT a Keypair -- Owner.signer is undefined
    disableLoadToken: true, // real perf-only flag, skips loading the full token list; irrelevant to safety
  });
}

/**
 * Real, live fetch + decode of an existing Raydium CLMM position account, by its real position
 * account address (the PDA holding `PositionInfoLayout`, NOT the NFT mint). Mirrors Orca Phase
 * 4's live re-confirmation of position state at run time rather than trusting a stale scan.
 * @param {Connection} connection
 * @param {string} positionAccountAddress
 */
async function fetchRealPosition(connection, positionAccountAddress) {
  const info = await connection.getAccountInfo(new PublicKey(positionAccountAddress));
  if (!info) throw new Error(`raydium_decrease_liquidity: real position account ${positionAccountAddress} not found on-chain`);
  return PositionInfoLayout.decode(info.data);
}

/**
 * Real Raydium CLMM decrease-liquidity instruction builder -- SIMULATE-ONLY. Operates on a real,
 * already-open position (identified by its real position-account address), owned by a real
 * (non-signing, unfunded-by-us) authority public key.
 *
 * @param {object} params
 * @param {Connection} params.connection      real @solana/web3.js Connection
 * @param {string} params.poolId               real Raydium CLMM pool id (e.g. WSOL/PUMP pool)
 * @param {string} params.positionAccountAddress real position PDA address (from getProgramAccounts, NOT the NFT mint)
 * @param {string} params.ownerPubkey          real public key of the position's real owner/authority (never signed for)
 * @param {import('bn.js')} params.liquidity   real BN amount of liquidity to withdraw (0 == "collect fees only", see header)
 * @param {boolean} [params.closePosition]     if true, bundles the real ClosePosition instruction as an end-instruction (see raydium_close_position.js header for why this matters -- Raydium's standalone closePosition does NOT auto-decrease-to-zero, unlike Orca's)
 * @param {string} [params.feePayer]           real, existing, funded, non-controlled fee-payer pubkey for the outer transaction (never signed for)
 * @returns {Promise<{txData: object, ownerPosition: object, poolInfo: object}>}
 */
async function buildDecreaseLiquidityInstructions({
  connection,
  poolId,
  positionAccountAddress,
  ownerPubkey,
  liquidity,
  amountMinA = new BN(0),
  amountMinB = new BN(0),
  closePosition = false,
  feePayer,
}) {
  if (!connection) throw new Error('raydium_decrease_liquidity: connection is required');
  if (!poolId) throw new Error('raydium_decrease_liquidity: poolId is required');
  if (!positionAccountAddress) throw new Error('raydium_decrease_liquidity: positionAccountAddress is required');
  if (!ownerPubkey) throw new Error('raydium_decrease_liquidity: ownerPubkey is required');
  if (!liquidity || !BN.isBN(liquidity)) throw new Error('raydium_decrease_liquidity: liquidity (BN) is required (use new BN(0) for collect-fees-only)');

  const raydium = await loadRaydiumReadOnly({ connection, ownerPubkey });

  const ownerPosition = await fetchRealPosition(connection, positionAccountAddress);
  if (ownerPosition.poolId.toBase58() !== poolId) {
    throw new Error(`raydium_decrease_liquidity: real position's poolId (${ownerPosition.poolId.toBase58()}) does not match supplied poolId (${poolId})`);
  }

  const poolInfos = await raydium.api.fetchPoolById({ ids: poolId });
  const poolInfo = poolInfos[0];
  if (!poolInfo) throw new Error(`raydium_decrease_liquidity: real pool ${poolId} not found via Raydium v3 API`);
  const poolKeys = await raydium.clmm.getClmmPoolKeys(poolId);

  const txData = await raydium.clmm.decreaseLiquidity({
    poolInfo,
    poolKeys,
    ownerPosition,
    ownerInfo: {
      useSOLBalance: true, // real convention: wrap/unwrap native SOL rather than requiring a WSOL-only path
      closePosition,
    },
    liquidity,
    amountMinA,
    amountMinB,
    txVersion: TxVersion.V0,
    feePayer: feePayer ? new PublicKey(feePayer) : undefined,
  });

  return { txData, ownerPosition, poolInfo, poolKeys };
}

module.exports = {
  loadRaydiumReadOnly,
  fetchRealPosition,
  buildDecreaseLiquidityInstructions,
  CLMM_PROGRAM_ID,
};
