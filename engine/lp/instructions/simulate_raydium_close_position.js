#!/usr/bin/env node
// engine/lp/instructions/simulate_raydium_close_position.js -- SIMULATE-ONLY entry point. Builds
// real Raydium CLMM decrease-liquidity (which also collects fees, see raydium_decrease_liquidity.js
// header), collect-fees-only, and close-position instructions for a real, already-open,
// real-liquidity position found live on-chain, and calls the real `simulateTransaction` RPC
// method with `sigVerify: false`. Same safety posture as Orca's simulate_decrease_and_collect.js /
// simulate_close_position.js: no real funded keypair created/loaded, no real signature, no
// broadcast anywhere in this file.
//
// Real position used (found live via a real getProgramAccounts scan against the real Raydium
// CLMM program, filtered to the real WSOL/PUMP pool this directory already monitors -- see
// engine/lp/instructions/_tmp_find_raydium_position.js / _tmp_find_raydium_owner.js, real scan
// run 2026-08-27):
//   pool:                 45ssPkUQs1ssbeDqxD2mZrMdJYAXF7GyQyhS5xDXuWC5 (real Raydium WSOL/PUMP CLMM pool)
//   position account:     BdvSXngfyckACNK6QjWbUJeSqMxKgRveQGZY2dkFqmLN
//   position NFT mint:    35s4qra9gGaQnzZfXpeNMrzmqRrhkVuMqvry4L5Lk9ux
//   real liquidity (getProgramAccounts-confirmed, decoded from live account data): 940409497830
//   real tokenFeesOwedA (WSOL, raw): 601249   real tokenFeesOwedB (PUMP, raw): 19128338
//   real owner/authority (via getTokenLargestAccounts -> getParsedAccountInfo on the NFT token account):
//     7zTJBV4FgULbn8xTkSZi2PSZ27F9vrB713VjVYAahDhA (real, System-Program-owned, 58027483 lamports
//     as of the scan -- confirmed live, not assumed)
// This owner's real WSOL ATA and real PUMP ATA BOTH do NOT already exist (confirmed live) -- a
// real, harder stress test than Orca Phase 4's position (which only needed to create one new
// ATA): this run's decrease-liquidity instructions will need to create TWO new ATAs, whose rent
// (2x 2039280 = 4078560 lamports) is paid by the real owner account above, which really does hold
// enough real lamports to cover it (58027483 > 4078560) -- reported honestly below, not assumed.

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

const { Connection, PublicKey, VersionedTransaction } = require('@solana/web3.js');
const BN = require('bn.js');

const { buildDecreaseLiquidityInstructions } = require('./raydium_decrease_liquidity.js');
const { buildCollectFeesInstructions } = require('./raydium_collect_fees.js');
const { buildClosePositionInstructions, buildDecreaseToZeroAndClose } = require('./raydium_close_position.js');

// Real, existing, well-funded, System-Program-owned mainnet account -- the SAME real fee payer
// this project's Orca phases (3b/3c/4/5) independently verified and reused, used ONLY as the
// outer transaction-level nominal fee payer. Never signed for: this run never calls
// signTransaction/sendTransaction anywhere, and sigVerify:false means no signature is verified
// for ANY account in this simulate-only run.
const REAL_KNOWN_FUNDED_NONSIGNING_FEE_PAYER = '5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1';

const POOL_ID = '45ssPkUQs1ssbeDqxD2mZrMdJYAXF7GyQyhS5xDXuWC5';
const POSITION_ACCOUNT = 'BdvSXngfyckACNK6QjWbUJeSqMxKgRveQGZY2dkFqmLN';
const REAL_OWNER = '7zTJBV4FgULbn8xTkSZi2PSZ27F9vrB713VjVYAahDhA';
// Real, illustrative partial-withdraw amount: withdraw a small slice (1%) of the position's real
// live liquidity, not the full amount -- an honest, conservative "partial decrease" test, same
// convention as Orca Phase 4.
const REAL_LIQUIDITY = new BN('940409497830');
const WITHDRAW_LIQUIDITY = REAL_LIQUIDITY.divn(100);

function heliusRpcUrl() {
  const key = process.env.HELIUS_API_KEY_RESEARCH3;
  if (!key) {
    throw new Error('simulate_raydium_close_position: HELIUS_API_KEY_RESEARCH3 is not set in .env -- refusing to run without it (never falls back to HELIUS_API_KEY_ENGINE/HELIUS_API_KEY_NEW2)');
  }
  return `https://mainnet.helius-rpc.com/?api-key=${key}`;
}

function stringifyBn(v) {
  return JSON.stringify(v, (k, val) => {
    if (val && val.type === 'Buffer') return undefined; // real, deliberate: never dump raw buffers (no key material anywhere here anyway, just noise reduction)
    if (val && typeof val.toString === 'function' && val._bn !== undefined) return val.toString();
    if (typeof val === 'bigint') return val.toString();
    return val;
  }, 2);
}

/**
 * Real simulateTransaction runner for a Raydium SDK-built V0 (versioned) transaction. The
 * transaction returned by the Raydium SDK's `Owner`-as-PublicKey mode is structurally UNSIGNED
 * (no private key was ever available to it) -- this function never calls `.sign()`; it passes
 * the raw serialized wire bytes straight to `simulateTransaction` with `sigVerify: false`, the
 * only real network call involving a "transaction" this project's safety rule permits.
 */
async function simulateOne(label, connection, versionedTransaction) {
  console.log(`[simulate_raydium_close_position] calling real simulateTransaction RPC for "${label}" (sigVerify: false, no real signature, never broadcast)...`);
  const simResult = await connection.simulateTransaction(versionedTransaction, {
    sigVerify: false,
    replaceRecentBlockhash: true,
    commitment: 'confirmed',
  });

  console.log(`[simulate_raydium_close_position] REAL simulateTransaction RESULT for "${label}" (full, honest, unmodified):`);
  console.log(JSON.stringify(simResult, null, 2));

  if (simResult && simResult.value && simResult.value.err) {
    console.log(`[simulate_raydium_close_position] REAL RESULT for "${label}": simulation FAILED on-chain program validation -- see err/logs above for the specific, honest reason.`);
  } else if (simResult && simResult.value && !simResult.value.err) {
    console.log(`[simulate_raydium_close_position] REAL RESULT for "${label}": simulation SUCCEEDED -- real on-chain program validation passed with no error.`);
  }
  return simResult;
}

async function main() {
  const rpcUrl = heliusRpcUrl();
  const connection = new Connection(rpcUrl, 'confirmed');

  console.log(`[simulate_raydium_close_position] SIMULATE-ONLY run starting for real, existing, live Raydium CLMM position ${POSITION_ACCOUNT} (owner ${REAL_OWNER}) on real WSOL/PUMP pool ${POOL_ID}`);
  console.log('[simulate_raydium_close_position] SAFETY: no funded keypair, no real signature, sigVerify=false, simulateTransaction only -- never broadcast. Owner pubkey used as an unsigned instruction input only (loaded into the Raydium SDK as PublicKey, never Keypair).');

  const results = {};

  // --- 1. decrease-liquidity (partial withdraw, real 1% of real live liquidity) ---
  try {
    const dec = await buildDecreaseLiquidityInstructions({
      connection,
      poolId: POOL_ID,
      positionAccountAddress: POSITION_ACCOUNT,
      ownerPubkey: REAL_OWNER,
      liquidity: WITHDRAW_LIQUIDITY,
      feePayer: REAL_KNOWN_FUNDED_NONSIGNING_FEE_PAYER,
    });
    console.log(`[simulate_raydium_close_position] real decrease-liquidity instruction count: ${dec.txData.transaction.message.compiledInstructions.length}`);
    results.decrease = await simulateOne('decrease-liquidity (partial withdraw, also collects 100% of owed fees)', connection, dec.txData.transaction);
  } catch (e) {
    console.error('[simulate_raydium_close_position] REAL, HONEST FAILURE at decrease-liquidity instruction-construction stage (before any RPC simulate call):');
    console.error(e.stack || e.message);
    results.decrease = { constructionError: e.message };
  }

  // --- 2. collect-fees-only (liquidity=0, real Raydium pattern) ---
  try {
    const col = await buildCollectFeesInstructions({
      connection,
      poolId: POOL_ID,
      positionAccountAddress: POSITION_ACCOUNT,
      ownerPubkey: REAL_OWNER,
      feePayer: REAL_KNOWN_FUNDED_NONSIGNING_FEE_PAYER,
    });
    console.log(`[simulate_raydium_close_position] real fees owed at build time: a=${col.feesOwedABeforeCall.a} b=${col.feesOwedABeforeCall.b}`);
    results.collect = await simulateOne('collect-fees-only (liquidity=0)', connection, col.txData.transaction);
  } catch (e) {
    console.error('[simulate_raydium_close_position] REAL, HONEST FAILURE at collect-fees instruction-construction stage (before any RPC simulate call):');
    console.error(e.stack || e.message);
    results.collect = { constructionError: e.message };
  }

  // --- 3. standalone close-position WITHOUT decreasing first -- real, honest test of the real,
  // open question this task flagged: does Raydium's program accept closing a still-liquid
  // position the way Orca's SDK auto-handles, or does it reject it? Not assumed -- tested.
  try {
    const closeOnly = await buildClosePositionInstructions({
      connection,
      poolId: POOL_ID,
      positionAccountAddress: POSITION_ACCOUNT,
      ownerPubkey: REAL_OWNER,
      feePayer: REAL_KNOWN_FUNDED_NONSIGNING_FEE_PAYER,
    });
    results.closeWithoutDecrease = await simulateOne('standalone close-position (position still has real nonzero liquidity -- expected to test the real on-chain requirement)', connection, closeOnly.txData.transaction);
  } catch (e) {
    console.error('[simulate_raydium_close_position] REAL, HONEST FAILURE at standalone close-position instruction-construction stage (before any RPC simulate call):');
    console.error(e.stack || e.message);
    results.closeWithoutDecrease = { constructionError: e.message };
  }

  // --- 4. combined decrease-full-remaining-liquidity + close-position, real Raydium equivalent
  // of Orca Phase 5's full close flow ---
  try {
    const combined = await buildDecreaseToZeroAndClose({
      connection,
      poolId: POOL_ID,
      positionAccountAddress: POSITION_ACCOUNT,
      ownerPubkey: REAL_OWNER,
      feePayer: REAL_KNOWN_FUNDED_NONSIGNING_FEE_PAYER,
    });
    console.log(`[simulate_raydium_close_position] combined decrease-to-zero+close instruction count: ${combined.txData.transaction.message.compiledInstructions.length}`);
    results.decreaseToZeroAndClose = await simulateOne('combined decrease-full-remaining-liquidity + close-position (single real transaction)', connection, combined.txData.transaction);
  } catch (e) {
    console.error('[simulate_raydium_close_position] REAL, HONEST FAILURE at combined decrease-to-zero+close instruction-construction stage (before any RPC simulate call):');
    console.error(e.stack || e.message);
    results.decreaseToZeroAndClose = { constructionError: e.message };
  }

  console.log('[simulate_raydium_close_position] ALL RUNS COMPLETE. Summary:');
  for (const [label, res] of Object.entries(results)) {
    const status = res && res.constructionError
      ? `CONSTRUCTION ERROR: ${res.constructionError}`
      : (res && res.value && res.value.err)
        ? `SIMULATION FAILED: ${JSON.stringify(res.value.err)}`
        : 'SIMULATION SUCCEEDED (err: null)';
    console.log(`  - ${label}: ${status}`);
  }
}

main().catch((e) => {
  console.error('[simulate_raydium_close_position] unexpected top-level error:', e.stack || e.message);
  process.exitCode = 1;
});
