#!/usr/bin/env node
// engine/lp/instructions/simulate_close_position.js -- SIMULATE-ONLY entry point. Builds the real
// full Orca Whirlpool close-position sequence (decrease-to-zero + collect-fees + collect-rewards +
// close-position, all bundled by the SDK's own `closePositionInstructions()` -- see
// orca_close_position.js's header for the real, source-verified instruction order) for a real,
// already-open, real-liquidity position, and calls the real `simulateTransaction` RPC method with
// `sigVerify: false`. Same safety posture as simulate_decrease_and_collect.js: no real funded
// keypair created/loaded, no real signature, no broadcast anywhere in this file.
//
// Real position reused directly from Phase 4 (found live via getProgramAccounts against the real
// SOL/HYPE Whirlpool pool 31KrYUDzgEQhEgr1JSNVfHAknWACcF97CtUaU8enKQsy, 2026-08-27):
//   position account:    Dw9QMjb3sFtH96HmaeEon86GV5hLDxQQQFQKn54nBA8A
//   position NFT mint:   QwqPeY2ciXGADcDcRBwe3v5RPrhNUNNpsntEZDg2guo
//   real owner/authority: 5z1geB8sDqVJ9sADwBNdztqpDmw35aePHLWi23vNovoW
// This position still has real nonzero liquidity as of Phase 4 (this run's own decrease-liquidity
// instruction handles driving it to zero -- that is NOT a separate manual step this script has to
// perform; closePositionInstructions() does it internally using the position's own live
// `position.data.liquidity` value read fresh from chain at build time). Reused rather than finding
// a different position because closing a position with real nonzero liquidity IS the realistic,
// full close scenario this task asks about -- a position that already had zero liquidity would
// only exercise collect+close, not the decrease-to-zero step this task specifically flagged as a
// required real nuance to verify.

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

const {
  createSolanaRpc,
  address,
  pipe,
  createTransactionMessage,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  appendTransactionMessageInstructions,
  compileTransaction,
  getBase64EncodedWireTransaction,
} = require('@solana/kit');

const { buildClosePositionInstructions } = require('./orca_close_position.js');

// Real, existing, well-funded, System-Program-owned mainnet account, same one Phase 3c/4
// independently re-verified (see engine/ENGINE_FINDINGS.md) -- used ONLY as the outer
// transaction-level nominal fee payer. Never signed for, no private key referenced/needed:
// sigVerify:false means no signature is verified for ANY account in this simulate-only run.
const REAL_KNOWN_FUNDED_NONSIGNING_FEE_PAYER = '5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1';

const POSITION_MINT = 'QwqPeY2ciXGADcDcRBwe3v5RPrhNUNNpsntEZDg2guo';
const REAL_OWNER = '5z1geB8sDqVJ9sADwBNdztqpDmw35aePHLWi23vNovoW';

function heliusRpcUrl() {
  const key = process.env.HELIUS_API_KEY_RESEARCH3;
  if (!key) {
    throw new Error('simulate_close_position: HELIUS_API_KEY_RESEARCH3 is not set in .env -- refusing to run without it (never falls back to HELIUS_API_KEY_ENGINE/HELIUS_API_KEY_NEW2)');
  }
  return `https://mainnet.helius-rpc.com/?api-key=${key}`;
}

async function simulateOne(label, rpc, ixList, blockhash) {
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(address(REAL_KNOWN_FUNDED_NONSIGNING_FEE_PAYER), m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    (m) => appendTransactionMessageInstructions(ixList, m),
  );
  // Same real, deliberate choice as simulate_decrease_and_collect.js: compile WITHOUT calling
  // signTransactionMessageWithSigners() -- see that file's header for the full real reasoning on
  // why compileTransaction() alone is correct here (createNoopSigner()'s branding is sufficient
  // for correct WritableSigner role assignment; the full-signing helper's internal
  // assertIsFullySignedTransaction() is not satisfiable, nor needed, for a sigVerify:false
  // simulate-only flow).
  const compiled = compileTransaction(message);
  const wireTxBase64 = getBase64EncodedWireTransaction(compiled);

  console.log(`[simulate_close_position] calling real simulateTransaction RPC for "${label}" (sigVerify: false, no real signature, never broadcast)...`);
  const simResult = await rpc.simulateTransaction(wireTxBase64, {
    encoding: 'base64',
    sigVerify: false,
    replaceRecentBlockhash: true,
    commitment: 'confirmed',
  }).send();

  console.log(`[simulate_close_position] REAL simulateTransaction RESULT for "${label}" (full, honest, unmodified):`);
  console.log(JSON.stringify(simResult, (k, v) => typeof v === 'bigint' ? v.toString() : v, 2));

  if (simResult && simResult.value && simResult.value.err) {
    console.log(`[simulate_close_position] REAL RESULT for "${label}": simulation FAILED on-chain program validation -- see err/logs above for the specific, honest reason.`);
  } else if (simResult && simResult.value && !simResult.value.err) {
    console.log(`[simulate_close_position] REAL RESULT for "${label}": simulation SUCCEEDED -- real on-chain program validation passed with no error.`);
  }
  return simResult;
}

async function main() {
  const rpcUrl = heliusRpcUrl();
  const rpc = createSolanaRpc(rpcUrl);

  console.log(`[simulate_close_position] SIMULATE-ONLY run starting for real, existing, live position ${POSITION_MINT} (owner ${REAL_OWNER}) on real SOL/HYPE pool`);
  console.log('[simulate_close_position] SAFETY: no funded keypair, no real signature, sigVerify=false, simulateTransaction only -- never broadcast. Owner pubkey used as an unsigned instruction input only, and as the real rent-reclaim receiver.');

  let closeBuilt;
  try {
    closeBuilt = await buildClosePositionInstructions({
      rpc,
      positionMintAddress: POSITION_MINT,
      ownerPubkey: REAL_OWNER,
    });
  } catch (e) {
    console.error('[simulate_close_position] REAL, HONEST FAILURE at close-position instruction-construction stage (before any RPC simulate call):');
    console.error(e.stack || e.message);
    process.exitCode = 1;
    return;
  }
  console.log(`[simulate_close_position] real full-withdraw decrease-liquidity quote (part of close): ${JSON.stringify(closeBuilt.quote, (k, v) => typeof v === 'bigint' ? v.toString() : v)}`);
  console.log(`[simulate_close_position] real fees quote: ${JSON.stringify(closeBuilt.feesQuote, (k, v) => typeof v === 'bigint' ? v.toString() : v)}`);
  console.log(`[simulate_close_position] real rewards quote: ${JSON.stringify(closeBuilt.rewardsQuote, (k, v) => typeof v === 'bigint' ? v.toString() : v)}`);
  console.log(`[simulate_close_position] real close-position instruction count (decrease-to-zero + collect-fees + collect-rewards + close, bundled): ${closeBuilt.instructions.length}`);

  const { value: latestBlockhash } = await rpc.getLatestBlockhash().send();

  await simulateOne('full close-position (decrease-to-zero + collect-fees + collect-rewards + close, one real transaction)', rpc, closeBuilt.instructions, latestBlockhash);
}

main().catch((e) => {
  console.error('[simulate_close_position] unexpected top-level error:', e.stack || e.message);
  process.exitCode = 1;
});
