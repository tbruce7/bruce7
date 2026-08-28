// engine/lp/instructions/orca_close_position.js -- SIMULATE-ONLY Orca Whirlpool close-position
// instruction construction for an ALREADY-EXISTING, real, open position. Phase 5 direct follow-on
// to Phase 4 (decrease-liquidity + collect-fees on a still-open position). Closing REQUIRES the
// position's liquidity to already be zero and additionally burns/closes the position-NFT token
// account and the position PDA itself, reclaiming their rent -- a real, different code path from
// Phase 4 (which left the position open) and from Phase 3's open-position wall (which CREATED new
// accounts). This module verified, by reading the real installed SDK source
// (node_modules/@orca-so/whirlpools/dist/index.js, v2.2.0) before writing any code here, that
// `closePositionInstructions()` already bundles the full real sequence in one call:
//   1. decreaseLiquidity for the position's full remaining `position.data.liquidity` (skipped if
//      already 0) -- this IS the required "decrease to zero first" step, done automatically by the
//      SDK itself, not something this module has to sequence manually.
//   2. collectFeesV2 (if feeOwedA/feeOwedB > 0)
//   3. collectRewardV2 per reward slot with nonzero owed amount
//   4. ClosePosition (or ClosePositionWithTokenExtensions for a Token-2022 position mint) --
//      passing `receiver: authority.address`, i.e. the REAL POSITION OWNER, not a throwaway
//      funder -- this is the real, verified answer to this phase's "does closing need a throwaway
//      funder" question: it does not, because closing RECLAIMS rent (from the position PDA and the
//      position-NFT token account) TO the existing owner, rather than requiring new rent to be
//      paid out by anyone. The owner's own already-existing lamport balance is not even debited
//      for this instruction; SOL flows toward them, not away.
//
// SAFETY: identical technique to orca_decrease_liquidity.js / orca_collect_fees.js -- the real
// position owner's real public key is passed as a `createNoopSigner()`-wrapped authority, never a
// real private key. No signing, no broadcast, anywhere in this file.

const { address: toAddress } = require('@solana/kit');
const { closePositionInstructions } = require('@orca-so/whirlpools');
const { asUnsigningAuthority } = require('./orca_decrease_liquidity.js');

/**
 * Real Orca Whirlpool close-position instruction builder -- SIMULATE-ONLY. Operates on a real,
 * already-open position (identified by its real position-NFT mint address), owned by a real
 * (non-signing, unfunded-by-us) authority public key. Internally decreases the position's full
 * remaining liquidity to zero, collects fees/rewards, and closes the position account -- see
 * this file's header for the real, source-verified instruction sequence.
 *
 * @param {object} params
 * @param {import('@solana/kit').Rpc} params.rpc     real @solana/kit RPC client (read use only)
 * @param {string} params.positionMintAddress         real position-NFT mint address (identifies the real, existing position)
 * @param {string} params.ownerPubkey                 real public key of the position's real owner/authority (never signed for) -- also the real rent-reclaim `receiver`
 * @param {number} [params.slippageToleranceBps]       default 100 (1%), same convention as the other builders in this directory
 * @returns {Promise<{instructions: object[], quote: object, feesQuote: object, rewardsQuote: object, authority: object}>}
 */
async function buildClosePositionInstructions({
  rpc,
  positionMintAddress,
  ownerPubkey,
  slippageToleranceBps = 100,
}) {
  if (!rpc) throw new Error('orca_close_position: rpc is required');
  if (!positionMintAddress) throw new Error('orca_close_position: positionMintAddress is required');
  if (!ownerPubkey) throw new Error('orca_close_position: ownerPubkey is required');

  const authority = asUnsigningAuthority(ownerPubkey);

  const result = await closePositionInstructions(
    rpc,
    toAddress(positionMintAddress),
    slippageToleranceBps,
    authority,
  );

  return {
    instructions: result.instructions, // real, full instruction list from the SDK, not trimmed -- decrease(-to-zero) + collect-fees + collect-rewards + close-position, in order
    quote: result.quote, // real full-withdraw decrease-liquidity quote (liquidityDelta should equal the position's full remaining liquidity)
    feesQuote: result.feesQuote,
    rewardsQuote: result.rewardsQuote,
    authority, // real owner pubkey, non-signing stub -- .address safe to log; also the real rent `receiver`
  };
}

module.exports = {
  buildClosePositionInstructions,
};
