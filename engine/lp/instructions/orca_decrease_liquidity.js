// engine/lp/instructions/orca_decrease_liquidity.js -- SIMULATE-ONLY Orca Whirlpool
// decrease-liquidity instruction construction for an ALREADY-EXISTING, real, open position.
// Matches the safety philosophy of orca_open_position.js: builds real Solana instructions,
// never signs with a real funded keypair, never broadcasts. There is no broadcast path in this
// file at all, not even a stubbed one.
//
// Real, structural difference from open-position (see engine/ENGINE_FINDINGS.md's "CLMM
// INSTRUCTION-SIMULATION CEILING" entry): decreasing liquidity on a position that already
// exists does NOT need to create the position account or the position-mint/token-2022 metadata
// accounts -- those were already created (for real, by someone else, on a real prior
// transaction) when the position was originally opened. The only account-creation this path can
// still trigger is an Associated Token Account for the withdrawn tokens if the position's real
// owner doesn't already hold one for tokenMintA/tokenMintB -- and unlike open-position's
// throwaway, never-funded in-memory keypair, the "authority" here is a REAL, already-existing,
// presumably-funded wallet (they are actively holding a real CLMM position), so that ATA-rent
// payment has a real chance of succeeding in simulation rather than hitting the same structural
// wall Phase 3b/3c hit.
//
// Real, current SDK used: @orca-so/whirlpools v2.2.0's decreaseLiquidityInstructions(), same
// package/version orca_open_position.js already uses -- not reimplemented, not hand-rolled.
//
// SAFETY: the `authority` this module builds is a real, existing, on-chain position owner's
// REAL PUBLIC KEY, used purely as an unsigned instruction input (positionAuthority account role,
// and as the nominal ATA-creation payer if needed) -- exactly the technique this task's own
// safety framing pre-approves: a real known account used as an unsigned simulation input is
// safe because simulation never produces or requires a real signature. This module NEVER holds,
// derives, or references that owner's private key, NEVER signs anything with it, and NEVER
// broadcasts. It is passed here as a plain `{ address }` stub object (not a real
// `TransactionSigner`) precisely so it is structurally incapable of producing a signature --
// unlike open_position.js's throwaway keypair, there is no in-memory secret key backing this
// object at all.

const { address: toAddress, createNoopSigner } = require('@solana/kit');
const { decreaseLiquidityInstructions } = require('@orca-so/whirlpools');

/**
 * Real, minimal signer-shaped stub for a real position owner's public key -- built with
 * @solana/kit's own `createNoopSigner()`, NOT a hand-rolled `{ address }` object. This matters:
 * a first attempt at this module used a plain `{ address }` object, and its real, honest
 * simulateTransaction result was a `MissingRequiredSignature` error from the System Program's
 * inner transfer instruction -- because the SDK's instruction builders (codama-generated) only
 * assign the WritableSigner account role to arguments that are recognized, real
 * `TransactionSigner`-shaped objects (checked via `isTransactionSigner()`-style branding, not
 * just presence of `.address`); a plain object silently downgrades to a non-signer role, and
 * the compiled transaction then has no signer slot for that account at all -- a real, structural
 * bug in the test harness, not a wall in Orca's programs. `createNoopSigner()` is @solana/kit's
 * own sanctioned no-secret-key signer: its `signMessages`/`signTransactions` methods return
 * empty/no-op signatures (no cryptographic material, no key generation, nothing to persist or
 * leak) while still being recognized by the role-assignment logic as a real signer -- giving the
 * correct WritableSigner account role without ever holding or deriving any private key for the
 * real owner. `sigVerify: false` on the simulateTransaction call is what makes the resulting
 * (uncryptographic, empty) "signature" acceptable to the RPC.
 * @param {string} ownerPubkey real base58 public key of the position's real owner/authority
 */
function asUnsigningAuthority(ownerPubkey) {
  return createNoopSigner(toAddress(ownerPubkey));
}

/**
 * Real Orca Whirlpool decrease-liquidity instruction builder -- SIMULATE-ONLY. Operates on a
 * real, already-open position (identified by its real position-NFT mint address), owned by a
 * real (non-signing, unfunded-by-us) authority public key.
 *
 * @param {object} params
 * @param {import('@solana/kit').Rpc} params.rpc     real @solana/kit RPC client (read use only)
 * @param {string} params.positionMintAddress         real position-NFT mint address (identifies the real, existing position)
 * @param {string} params.ownerPubkey                 real public key of the position's real owner/authority (never signed for)
 * @param {object} params.liquidityParam               real SDK quote-input param, e.g. `{ liquidity: <bigint-as-string> }` or `{ tokenA: <bigint> }` / `{ tokenB: <bigint> }` -- see @orca-so/whirlpools DecreaseLiquidityQuoteParam; caller picks how the withdrawal is sized
 * @param {number} [params.slippageToleranceBps]       default 100 (1%), same convention as orca_open_position.js
 * @returns {Promise<{instructions: object[], quote: object, authority: object}>}
 */
async function buildDecreaseLiquidityInstructions({
  rpc,
  positionMintAddress,
  ownerPubkey,
  liquidityParam,
  slippageToleranceBps = 100,
}) {
  if (!rpc) throw new Error('orca_decrease_liquidity: rpc is required');
  if (!positionMintAddress) throw new Error('orca_decrease_liquidity: positionMintAddress is required');
  if (!ownerPubkey) throw new Error('orca_decrease_liquidity: ownerPubkey is required');
  if (!liquidityParam || typeof liquidityParam !== 'object') throw new Error('orca_decrease_liquidity: liquidityParam is required');

  const authority = asUnsigningAuthority(ownerPubkey);

  const result = await decreaseLiquidityInstructions(
    rpc,
    toAddress(positionMintAddress),
    liquidityParam,
    slippageToleranceBps,
    authority,
  );

  return {
    instructions: result.instructions, // real, full instruction list from the SDK, not trimmed
    quote: result.quote, // real quote (liquidityDelta, tokenMinA/tokenMinB, tokenEstA/tokenEstB, ...)
    authority, // real owner pubkey, non-signing stub -- .address safe to log
  };
}

module.exports = {
  buildDecreaseLiquidityInstructions,
  asUnsigningAuthority,
};
