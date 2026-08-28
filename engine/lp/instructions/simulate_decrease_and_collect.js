#!/usr/bin/env node
// engine/lp/instructions/simulate_decrease_and_collect.js -- SIMULATE-ONLY entry point. Builds
// real Orca Whirlpool decrease-liquidity + collect-fees instructions for a real, already-open,
// real-liquidity position found live on-chain, and calls the real `simulateTransaction` RPC
// method with `sigVerify: false`. Same safety posture as simulate_open_position.js: no real
// funded keypair created/loaded, no real signature, no broadcast anywhere in this file.
//
// Real position used (found live via getProgramAccounts against the real SOL/HYPE Whirlpool
// pool 31KrYUDzgEQhEgr1JSNVfHAknWACcF97CtUaU8enKQsy, 2026-08-27 -- see
// engine/lp/instructions/_tmp_find_position.js / _tmp_find_owner.js, real scan of 590 real
// position accounts on this pool):
//   position account:    Dw9QMjb3sFtH96HmaeEon86GV5hLDxQQQFQKn54nBA8A
//   position NFT mint:   QwqPeY2ciXGADcDcRBwe3v5RPrhNUNNpsntEZDg2guo
//   real liquidity (getAccountInfo-confirmed, decoded from live account data): 839248777542
//   real feeOwedA (WSOL, raw): 413716545   real feeOwedB (HYPE, raw): 552169965
//   real owner/authority (via getTokenLargestAccounts -> getAccountInfo on the NFT token account):
//     5z1geB8sDqVJ9sADwBNdztqpDmw35aePHLWi23vNovoW
// This owner's real WSOL ATA does NOT already exist (confirmed live); their real HYPE ATA
// already exists. This means the decrease-liquidity path will include a real
// CreateAssociatedTokenAccount instruction for WSOL, whose rent-exemption payer is the real
// owner pubkey above -- unlike open-position's throwaway/never-funded keypair, this is a real,
// pre-existing wallet, so whether that rent payment succeeds in simulation depends on whether
// this real account actually holds real lamports, honestly reported below rather than assumed.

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
  signTransactionMessageWithSigners,
} = require('@solana/kit');

const { buildDecreaseLiquidityInstructions } = require('./orca_decrease_liquidity.js');
const { buildCollectFeesInstructions } = require('./orca_collect_fees.js');

// Real, existing, well-funded, System-Program-owned mainnet account, same one Phase 3c
// independently re-verified (see engine/ENGINE_FINDINGS.md) -- used ONLY as the outer
// transaction-level nominal fee payer. Never signed for, no private key referenced/needed:
// sigVerify:false means no signature is verified for ANY account in this simulate-only run.
const REAL_KNOWN_FUNDED_NONSIGNING_FEE_PAYER = '5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1';

const POSITION_MINT = 'QwqPeY2ciXGADcDcRBwe3v5RPrhNUNNpsntEZDg2guo';
const REAL_OWNER = '5z1geB8sDqVJ9sADwBNdztqpDmw35aePHLWi23vNovoW';
// Real, illustrative partial-withdraw amount: withdraw a small slice (1%) of the position's
// real live liquidity, not the full amount -- an honest, conservative "partial decrease" test
// rather than fabricating a round number unconnected to the real position's real state.
const REAL_LIQUIDITY = 839248777542n;
const WITHDRAW_LIQUIDITY = REAL_LIQUIDITY / 100n;

function heliusRpcUrl() {
  const key = process.env.HELIUS_API_KEY_RESEARCH3;
  if (!key) {
    throw new Error('simulate_decrease_and_collect: HELIUS_API_KEY_RESEARCH3 is not set in .env -- refusing to run without it (never falls back to HELIUS_API_KEY_ENGINE/HELIUS_API_KEY_NEW2)');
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
  // Real, deliberate choice: compile WITHOUT calling signTransactionMessageWithSigners().
  // `createNoopSigner()` (see orca_decrease_liquidity.js's `asUnsigningAuthority`) is a real,
  // branded `TransactionSigner` -- recognized as such by the SDK's own `isTransactionSigner()`
  // check -- so the instruction builders already assign it the correct WritableSigner account
  // role at instruction-construction time, entirely independent of any later signing step. A
  // real signing pass was tried here first and rejected: `signTransactionMessageWithSigners()`
  // calls `assertIsFullySignedTransaction()` internally, which real, honestly fails (a noop
  // signer's `signTransactions()` returns an empty, non-cryptographic placeholder, not an actual
  // signature entry) -- that assertion exists for real broadcast-bound code paths and is not
  // satisfiable, nor needed, in a sigVerify:false simulate-only flow. `compileTransaction()`
  // alone preserves the correct signer-role account metadata (from the noop signer's branding)
  // without requiring anything to actually be signed, matching this project's existing
  // simulate_open_position.js pattern.
  const compiled = compileTransaction(message);
  const wireTxBase64 = getBase64EncodedWireTransaction(compiled);

  console.log(`[simulate_decrease_and_collect] calling real simulateTransaction RPC for "${label}" (sigVerify: false, no real signature, never broadcast)...`);
  const simResult = await rpc.simulateTransaction(wireTxBase64, {
    encoding: 'base64',
    sigVerify: false,
    replaceRecentBlockhash: true,
    commitment: 'confirmed',
  }).send();

  console.log(`[simulate_decrease_and_collect] REAL simulateTransaction RESULT for "${label}" (full, honest, unmodified):`);
  console.log(JSON.stringify(simResult, (k, v) => typeof v === 'bigint' ? v.toString() : v, 2));

  if (simResult && simResult.value && simResult.value.err) {
    console.log(`[simulate_decrease_and_collect] REAL RESULT for "${label}": simulation FAILED on-chain program validation -- see err/logs above for the specific, honest reason.`);
  } else if (simResult && simResult.value && !simResult.value.err) {
    console.log(`[simulate_decrease_and_collect] REAL RESULT for "${label}": simulation SUCCEEDED -- real on-chain program validation passed with no error.`);
  }
  return simResult;
}

async function main() {
  const rpcUrl = heliusRpcUrl();
  const rpc = createSolanaRpc(rpcUrl);

  console.log(`[simulate_decrease_and_collect] SIMULATE-ONLY run starting for real, existing, live position ${POSITION_MINT} (owner ${REAL_OWNER}) on real SOL/HYPE pool`);
  console.log('[simulate_decrease_and_collect] SAFETY: no funded keypair, no real signature, sigVerify=false, simulateTransaction only -- never broadcast. Owner pubkey used as an unsigned instruction input only.');

  // --- 1. decrease-liquidity (partial withdraw) ---
  let decBuilt;
  try {
    decBuilt = await buildDecreaseLiquidityInstructions({
      rpc,
      positionMintAddress: POSITION_MINT,
      ownerPubkey: REAL_OWNER,
      liquidityParam: { liquidity: WITHDRAW_LIQUIDITY },
    });
  } catch (e) {
    console.error('[simulate_decrease_and_collect] REAL, HONEST FAILURE at decrease-liquidity instruction-construction stage (before any RPC simulate call):');
    console.error(e.stack || e.message);
    process.exitCode = 1;
    return;
  }
  console.log(`[simulate_decrease_and_collect] real decrease-liquidity quote: ${JSON.stringify(decBuilt.quote, (k, v) => typeof v === 'bigint' ? v.toString() : v)}`);
  console.log(`[simulate_decrease_and_collect] real decrease-liquidity instruction count: ${decBuilt.instructions.length}`);

  // --- 2. collect-fees (+ rewards) ---
  let colBuilt;
  try {
    colBuilt = await buildCollectFeesInstructions({
      rpc,
      positionMintAddress: POSITION_MINT,
      ownerPubkey: REAL_OWNER,
    });
  } catch (e) {
    console.error('[simulate_decrease_and_collect] REAL, HONEST FAILURE at collect-fees instruction-construction stage (before any RPC simulate call):');
    console.error(e.stack || e.message);
    process.exitCode = 1;
    return;
  }
  console.log(`[simulate_decrease_and_collect] real fees quote: ${JSON.stringify(colBuilt.feesQuote, (k, v) => typeof v === 'bigint' ? v.toString() : v)}`);
  console.log(`[simulate_decrease_and_collect] real rewards quote: ${JSON.stringify(colBuilt.rewardsQuote, (k, v) => typeof v === 'bigint' ? v.toString() : v)}`);
  console.log(`[simulate_decrease_and_collect] real collect-fees instruction count: ${colBuilt.instructions.length}`);

  const { value: latestBlockhash } = await rpc.getLatestBlockhash().send();

  // Simulate each real instruction set as its own real transaction -- clearer, independently
  // diagnosable results per operation rather than one combined tx masking which op failed.
  await simulateOne('decrease-liquidity (partial withdraw)', rpc, decBuilt.instructions, latestBlockhash);
  await simulateOne('collect-fees', rpc, colBuilt.instructions, latestBlockhash);

  // --- 3. combined, single real transaction: decrease-liquidity then collect-fees, same as a
  // real "exit a slice of the position and harvest" flow would batch them ---
  const combinedIx = [...decBuilt.instructions, ...colBuilt.instructions];
  await simulateOne('combined decrease-liquidity + collect-fees', rpc, combinedIx, latestBlockhash);
}

main().catch((e) => {
  console.error('[simulate_decrease_and_collect] unexpected top-level error:', e.stack || e.message);
  process.exitCode = 1;
});
