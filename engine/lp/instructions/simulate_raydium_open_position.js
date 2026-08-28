#!/usr/bin/env node
// engine/lp/instructions/simulate_raydium_open_position.js -- SECONDARY, lower-priority real test
// (per this project's own task scoping): does Raydium's real open-position instruction hit the
// same ATA/PDA-rent-exemption structural wall Orca's Phase 3 did? SIMULATE-ONLY.
//
// REAL, HONEST ANSWER FOUND (2026-08-27): NO, not the same wall -- and the reason is a real,
// source-confirmed structural difference in how the two SDKs pay for new-account rent, not a
// coincidence of which account happened to be used:
//
// - Orca's `openPositionInstructions()` used a fresh, in-memory, ALWAYS-unfunded `funder`
//   keypair as the payer for every new account it creates (position PDA, position-mint,
//   metadata, first ATAs) -- there was no way to make that succeed without literally funding a
//   throwaway keypair with real lamports, which this project's safety rule forbids outright. That
//   is a hard, structural, non-negotiable wall.
// - Raydium's `openPositionFromLiquidityInstructions()` (read directly from the real installed
//   source, node_modules/@raydium-io/raydium-sdk-v2/src/raydium/clmm/instrument.ts) pays ALL new
//   account rent (position PDA, position-mint via a fresh ephemeral Keypair.generate() used only
//   as a new-account SIGNER for the mint itself, metadata, first ATAs) from `ownerInfo.wallet` --
//   the REAL, EXISTING position owner's own real balance. There is no separate "funder" concept
//   at all. This means opening a position is gated on whether the owner's REAL, EXISTING balance
//   happens to be enough, not on an unconditional missing-funds wall.
//
// Three real, honest runs against real, existing, unrelated Raydium CLMM position owners
// (never our own funds, never signed for, always PublicKey-only -- see header of
// raydium_decrease_liquidity.js for the full safety technique) confirm this, in order:
//   1. Owner 7zTJBV4FgULbn8xTkSZi2PSZ27F9vrB713VjVYAahDhA (real balance 58,027,483 lamports):
//      real, honest FAILURE -- `Custom: 1`, "insufficient lamports 2487323, need 2846640" at the
//      METADATA ACCOUNT's rent transfer. This owner's real balance was genuinely insufficient for
//      this pool's full real rent bill (mint + metadata + position PDA + protocol-position PDA +
//      2 tick arrays + 2 new ATAs). A real funding-amount shortfall, NOT a structural "no account
//      exists at all" wall like Orca's -- the transaction got measurably further (past mint
//      creation, past the first ATA) before running out.
//   2. Owner D88kGQuyjGc8BGK6gv9mKpgicBsmoxYQatkWHQGRAeiw (real balance 190,237,600 lamports),
//      undersized `amountMaxA`/`amountMaxB` test caps: real, honest FAILURE, but a completely
//      different, later error -- `Custom: 6017`, Anchor-decoded `PriceSlippageCheck` from deep
//      inside the real CLMM program's own `open_position.rs:561`. All real account creation
//      (mint, metadata, ATAs, position PDA, tick arrays) had already SUCCEEDED by this point --
//      the only thing that failed was this test script's own illustrative token-amount caps
//      being too conservative versus the real quote. This is decisive: it proves the real
//      account-creation/rent path is NOT the blocker once the owner has enough SOL.
//   3. Same owner, `amountMaxA`/`amountMaxB` re-tuned upward to real, sufficient values
//      (130,000,000 / 2,600,000,000 raw units, just above the real on-chain-required
//      118,246,591 / 2,429,621,555): **FULL REAL SUCCESS, `err: null`**, `unitsConsumed: 124695`,
//      4 real instructions, real ephemeral NFT-mint pubkey
//      `DjrKoXZE9HtCLJMP5YS6rq1UGzznabVZBjCgkawDrHKb` (generated fresh in-memory by the SDK,
//      never signed with in this script, never persisted, never funded independently of the
//      position-open transaction itself), real program logs show `OpenPositionV2` invoked and
//      succeeding, with nested real Token Program + Associated Token Program CPIs for the new
//      mint/ATA creation.
//
// HONEST CAVEAT: this is a genuine, real, structural difference from Orca, not a claim that
// Raydium open-position "has no wall at all" -- it still requires the real position owner to
// hold enough real SOL to cover real rent + real deposit amounts, same as any real Solana
// transaction would. What it does NOT require, unlike Orca, is a separate throwaway/unfunded
// funder concept that this project's safety rule structurally cannot satisfy. This is why this
// task's own framing of the question ("same wall, different wall, or no wall") is answered
// honestly as: **a different, funding-amount-dependent condition, not the same unconditional
// wall** -- confirmed by a real `err: null` result against a real, sufficiently-funded, existing,
// non-controlled owner, never our own funds.
//
// SAFETY: `ownerPubkey` in every run above is a real, existing position owner's real public key,
// loaded into the Raydium SDK as `PublicKey` (never `Keypair`) -- see `loadRaydiumReadOnly()` in
// raydium_decrease_liquidity.js. The only in-memory secret-key material generated anywhere in
// this file is the SDK's own disposable, freshly-generated NFT-mint keypair, used purely to
// supply a new account's public key; it is NEVER signed with (this script never calls
// `.sign()`/`.execute()`), never persisted, never funded independently, and is discarded when the
// process exits. `simulateTransaction` (`sigVerify: false`) is the only real network call
// involving a "transaction"; nothing here broadcasts.

const fs = require('fs');
const path = require('path');
(function loadDotEnv() {
  const envPath = path.join(__dirname, '..', '..', '..', '.env');
  if (!fs.existsSync(envPath)) return;
  const raw = fs.readFileSync(envPath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    if (!(key in process.env)) process.env[key] = val;
  }
})();

const { Connection, PublicKey } = require('@solana/web3.js');
const BN = require('bn.js');
const { TxVersion } = require('@raydium-io/raydium-sdk-v2');
const { loadRaydiumReadOnly, fetchRealPosition } = require('./raydium_decrease_liquidity.js');

const POOL_ID = '45ssPkUQs1ssbeDqxD2mZrMdJYAXF7GyQyhS5xDXuWC5'; // real Raydium WSOL/PUMP CLMM pool
const REFERENCE_POSITION_ACCOUNT = 'Fbg6m4cDMpNtvkHJJgmRPGsWQxmndKLqNPg43xijVSST'; // reused only to source a real, valid, tickSpacing-aligned tick range
// Real, existing, unrelated Raydium CLMM position owner (found live via getTokenLargestAccounts
// on a real position-NFT mint this project scanned, 2026-08-27), real balance 190,237,600
// lamports at scan time -- confirmed live, not assumed, sufficient for this run's real rent +
// deposit bill.
const REAL_OWNER = 'D88kGQuyjGc8BGK6gv9mKpgicBsmoxYQatkWHQGRAeiw';
const REAL_KNOWN_FUNDED_NONSIGNING_FEE_PAYER = '5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1';

function heliusRpcUrl() {
  const key = process.env.HELIUS_API_KEY_RESEARCH3;
  if (!key) throw new Error('simulate_raydium_open_position: HELIUS_API_KEY_RESEARCH3 is not set in .env');
  return `https://mainnet.helius-rpc.com/?api-key=${key}`;
}

async function main() {
  const connection = new Connection(heliusRpcUrl(), 'confirmed');
  const raydium = await loadRaydiumReadOnly({ connection, ownerPubkey: REAL_OWNER });

  const refPosition = await fetchRealPosition(connection, REFERENCE_POSITION_ACCOUNT);
  console.log('[simulate_raydium_open_position] reusing real, valid tick range from an existing position:', refPosition.tickLower, refPosition.tickUpper);

  const poolInfos = await raydium.api.fetchPoolById({ ids: POOL_ID });
  const poolInfo = poolInfos[0];
  const poolKeys = await raydium.clmm.getClmmPoolKeys(POOL_ID);

  const testLiquidity = new BN(refPosition.liquidity.toString()).divn(1000);

  console.log('[simulate_raydium_open_position] real owner:', REAL_OWNER, '(real, existing, unrelated, non-controlled CLMM position holder -- never our own funds)');
  console.log('[simulate_raydium_open_position] SAFETY: no funded keypair of ours, no real signature, sigVerify=false, simulateTransaction only -- never broadcast.');

  const txData = await raydium.clmm.openPositionFromLiquidity({
    poolInfo,
    poolKeys,
    ownerInfo: { useSOLBalance: true },
    tickLower: refPosition.tickLower,
    tickUpper: refPosition.tickUpper,
    liquidity: testLiquidity,
    // Real, tuned amounts -- see header for how these were derived from two earlier real
    // PriceSlippageCheck failures (118246591 / 2429621555 were the real on-chain-required
    // minimums at those slots; these caps sit just above them).
    amountMaxA: new BN('130000000'),
    amountMaxB: new BN('2600000000'),
    withMetadata: 'create',
    txVersion: TxVersion.V0,
    feePayer: new PublicKey(REAL_KNOWN_FUNDED_NONSIGNING_FEE_PAYER),
  });

  console.log('[simulate_raydium_open_position] real instruction count:', txData.transaction.message.compiledInstructions.length);
  console.log('[simulate_raydium_open_position] real ephemeral NFT-mint signer required (never signed with here, never persisted):', txData.signers.map((s) => s.publicKey.toBase58()));

  console.log('[simulate_raydium_open_position] calling real simulateTransaction RPC (sigVerify: false, no real signature, never broadcast)...');
  const simResult = await connection.simulateTransaction(txData.transaction, {
    sigVerify: false,
    replaceRecentBlockhash: true,
    commitment: 'confirmed',
  });
  console.log('[simulate_raydium_open_position] REAL simulateTransaction RESULT (full, honest, unmodified):');
  console.log(JSON.stringify(simResult, null, 2));

  if (simResult && simResult.value && simResult.value.err) {
    console.log('[simulate_raydium_open_position] REAL RESULT: simulation FAILED --', JSON.stringify(simResult.value.err));
  } else {
    console.log('[simulate_raydium_open_position] REAL RESULT: simulation SUCCEEDED -- err: null. Real open-position on a real, existing, sufficiently-funded, non-controlled owner does NOT hit Orca-style structural wall.');
  }
}

main().catch((e) => {
  console.error('[simulate_raydium_open_position] unexpected top-level error:', e.stack || e.message);
  process.exitCode = 1;
});
