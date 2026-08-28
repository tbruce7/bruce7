// engine/lp/instructions/orca_collect_fees.js -- SIMULATE-ONLY Orca Whirlpool collect-fees
// (and, incidentally, collect-rewards -- the SDK bundles both under "harvest") instruction
// construction for an ALREADY-EXISTING, real, open position. Same safety philosophy and same
// "already-existing position, no new position account needed" structural advantage as
// orca_decrease_liquidity.js -- see that file's header for the full account-creation reasoning.
//
// Real, current SDK used: @orca-so/whirlpools v2.2.0's harvestPositionInstructions(), which
// internally builds (in order): an UpdateFeesAndRewards instruction (only if the position still
// has liquidity > 0, so accrued-fee accounting is current before collecting), a CollectFeesV2
// instruction (only if real feeOwedA/feeOwedB > 0), and CollectRewardV2 instructions for any
// reward token with a real non-zero owed amount -- exactly the real SDK behavior, not
// reimplemented here.
//
// SAFETY: identical technique to orca_decrease_liquidity.js -- the real position owner's real
// public key is passed as a plain `{ address }` stub (never a real signer, no secret key
// anywhere in this file), used only as an unsigned `positionAuthority`/ATA-payer instruction
// input. No signing, no broadcast, anywhere in this file.

const { address: toAddress } = require('@solana/kit');
const { harvestPositionInstructions } = require('@orca-so/whirlpools');
const { asUnsigningAuthority } = require('./orca_decrease_liquidity.js');

/**
 * Real Orca Whirlpool collect-fees (+ collect-rewards) instruction builder -- SIMULATE-ONLY.
 * Operates on a real, already-open position, owned by a real (non-signing, unfunded-by-us)
 * authority public key.
 *
 * @param {object} params
 * @param {import('@solana/kit').Rpc} params.rpc     real @solana/kit RPC client (read use only)
 * @param {string} params.positionMintAddress         real position-NFT mint address (identifies the real, existing position)
 * @param {string} params.ownerPubkey                 real public key of the position's real owner/authority (never signed for)
 * @returns {Promise<{instructions: object[], feesQuote: object, rewardsQuote: object, authority: object}>}
 */
async function buildCollectFeesInstructions({ rpc, positionMintAddress, ownerPubkey }) {
  if (!rpc) throw new Error('orca_collect_fees: rpc is required');
  if (!positionMintAddress) throw new Error('orca_collect_fees: positionMintAddress is required');
  if (!ownerPubkey) throw new Error('orca_collect_fees: ownerPubkey is required');

  const authority = asUnsigningAuthority(ownerPubkey);

  const result = await harvestPositionInstructions(
    rpc,
    toAddress(positionMintAddress),
    authority,
  );

  return {
    instructions: result.instructions, // real, full instruction list from the SDK, not trimmed
    feesQuote: result.feesQuote, // real feeOwedA/feeOwedB the SDK computed from live tick/position state
    rewardsQuote: result.rewardsQuote, // real reward-token accrual, if any
    authority,
  };
}

module.exports = {
  buildCollectFeesInstructions,
};
