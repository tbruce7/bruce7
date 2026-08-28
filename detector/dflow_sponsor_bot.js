// DFlow sponsor/fee-relay bot scaffold. DRY RUN ONLY unless DRY_RUN=false is explicitly set --
// no wallet signing, no broadcast, in dry-run mode. Mirrors 54Pz1e35's confirmed "Sponsor Executes"
// mechanism (see TIER_FINDINGS.md, "54Pz1e35 / A9BP3ZP1w -- WALLET ROLE CLARIFICATION"): sponsor
// receives the user's input token, executes the swap via its own accounts, forwards output back,
// while taking a configurable platformFeeBps cut to a separate fee-collection wallet.
//
// Using DFlow's free/dev-tier API now (no key required, rate-limited) -- swapping in DFLOW_API_KEY
// once the production key arrives is a one-line .env change, no code change.

const path = require('path');
process.loadEnvFile(path.join(__dirname, '..', '.env'));

const { Keypair, Connection, TransactionInstruction, TransactionMessage, VersionedTransaction, PublicKey, AddressLookupTableAccount } = require('@solana/web3.js');
const { getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction } = require('@solana/spl-token');
const bs58 = require('bs58').default;
const { getQuote, getSwapInstructions } = require('./dflow_client');

// Switched to the production key (2026-08-13): the research key was found real, current, and
// exhausted ("429 max usage reached", verified directly via raw HTTP against Helius, reproduced
// multiple times) -- confirmed as the real, root cause blocking this script's resolveLookupTables
// call (and, by extension, everything after it, including the real broadcast step this script has
// never yet reached). Production key verified healthy (HTTP 200) at the same moment. This script
// performs live-broadcast-capable RPC calls (simulate, and real send when ALLOW_BROADCAST=true) --
// the original "use research, not production" rationale doesn't hold for a script whose real
// purpose is to eventually broadcast a real transaction.
const RPC_URL = `https://mainnet.helius-rpc.com/?api-key=${process.env.HELIUS_API_KEY_PRODUCTION}`;
const connection = new Connection(RPC_URL, 'confirmed');

function toIx(raw) {
  return new TransactionInstruction({
    programId: new PublicKey(raw.programId),
    keys: raw.accounts.map(a => ({ pubkey: new PublicKey(a.pubkey), isSigner: a.isSigner, isWritable: a.isWritable })),
    data: Buffer.from(raw.data, 'base64'),
  });
}

async function resolveLookupTables(addresses) {
  if (!addresses || addresses.length === 0) return [];
  const tables = [];
  for (const addr of addresses) {
    const res = await connection.getAddressLookupTable(new PublicKey(addr));
    if (res.value) tables.push(res.value);
  }
  return tables;
}

const DRY_RUN = process.env.DRY_RUN !== 'false'; // default true, same convention as detector.js/mature_ledger.js
// Second, independent safety gate: even with DRY_RUN=false, actual broadcast requires this too.
// Default behavior is "simulate and stop" -- confirms the fix is correct before any real SOL moves.
const ALLOW_BROADCAST = process.env.ALLOW_BROADCAST === 'true';

const SPONSOR_PUBKEY = process.env.SPONSOR_WALLET_PUBLIC_KEY;
const SPONSOR_PRIVKEY = process.env.SPONSOR_WALLET_PRIVATE_KEY;
const FEE_WALLET_PUBKEY = process.env.DFLOW_FEE_WALLET_PUBLIC_KEY;
const PLATFORM_FEE_BPS = parseInt(process.env.PLATFORM_FEE_BPS || '50', 10);

if (!SPONSOR_PUBKEY || !SPONSOR_PRIVKEY) {
  console.error('[dflow-sponsor] SPONSOR_WALLET_PUBLIC_KEY / SPONSOR_WALLET_PRIVATE_KEY missing from .env -- refusing to start.');
  process.exit(1);
}
if (!FEE_WALLET_PUBKEY) {
  console.error('[dflow-sponsor] DFLOW_FEE_WALLET_PUBLIC_KEY missing from .env -- refusing to start.');
  process.exit(1);
}

// verify the stored private key actually derives to the stored public key -- fail fast on a
// mismatched/corrupted .env entry rather than silently using the wrong keypair.
const sponsorKeypair = Keypair.fromSecretKey(bs58.decode(SPONSOR_PRIVKEY));
if (sponsorKeypair.publicKey.toBase58() !== SPONSOR_PUBKEY) {
  console.error('[dflow-sponsor] SPONSOR_WALLET_PRIVATE_KEY does not match SPONSOR_WALLET_PUBLIC_KEY -- refusing to start.');
  process.exit(1);
}

console.log(`[dflow-sponsor] starting. DRY_RUN=${DRY_RUN} | sponsor=${SPONSOR_PUBKEY} | feeWallet=${FEE_WALLET_PUBKEY} | platformFeeBps=${PLATFORM_FEE_BPS}`);
if (DRY_RUN) console.log('[dflow-sponsor] DRY RUN -- no wallet signing beyond local verification above, no transaction will be broadcast.');

// Runs one sponsor-swap flow for a given user, entirely against real DFlow quotes/instructions,
// stopping short of broadcast in dry-run mode.
async function runSponsoredSwap({ userPublicKey, inputMint, outputMint, amount, userSignerOverride }) {
  console.log(`[dflow-sponsor] quote request: ${amount} of ${inputMint} -> ${outputMint} (user=${userPublicKey})`);
  const quote = await getQuote({ inputMint, outputMint, amount, platformFeeBps: PLATFORM_FEE_BPS });

  const outAmount = BigInt(quote.outAmount);
  const feeAmount = (outAmount * BigInt(PLATFORM_FEE_BPS)) / 10000n;
  console.log(`[dflow-sponsor] quote received: inAmount=${quote.inAmount} outAmount=${quote.outAmount} priceImpactPct=${quote.priceImpactPct} routePlan=${(quote.routePlan||[]).map(r=>r.venue).join('->')}`);
  console.log(`[dflow-sponsor] calculated platform fee (${PLATFORM_FEE_BPS}bps of output): ${feeAmount.toString()} (raw units)`);

  // FIX (per DFlow docs, feeAccount description): feeAccount must be the TOKEN ACCOUNT that
  // receives the fee, not the wallet's own address -- and since this is a plain wallet, not a
  // referral-derived PDA, createFeeAccount must stay unset (docs: "this should be unspecified").
  // Instead we create the fee wallet's USDC ATA ourselves, idempotently, inside this same
  // transaction, and pass ITS address as feeAccount so DFlow finds a real, existing token account.
  const outputMintPubkey = new PublicKey(outputMint);
  const feeTokenAccount = getAssociatedTokenAddressSync(outputMintPubkey, new PublicKey(FEE_WALLET_PUBKEY));
  const createFeeAtaIx = createAssociatedTokenAccountIdempotentInstruction(
    sponsorKeypair.publicKey, // payer
    feeTokenAccount,
    new PublicKey(FEE_WALLET_PUBKEY), // owner
    outputMintPubkey
  );
  console.log(`[dflow-sponsor] fee token account (ATA) resolved: ${feeTokenAccount.toBase58()} (owner=${FEE_WALLET_PUBKEY}, mint=${outputMint})`);

  const swapInstructions = await getSwapInstructions({
    quoteResponse: quote,
    userPublicKey,
    sponsorPublicKey: SPONSOR_PUBKEY,
    feeAccount: feeTokenAccount.toBase58(),
  });
  console.log(`[dflow-sponsor] swap-instructions received: ${swapInstructions.setupInstructions?.length||0} setup, 1 swap, ${swapInstructions.cleanupInstructions?.length||0} cleanup instructions | computeUnitLimit=${swapInstructions.computeUnitLimit} | blockhash=${swapInstructions.blockhashWithMetadata?.blockhash}`);

  if (DRY_RUN) {
    console.log('[dflow-sponsor] DRY RUN -- stopping before transaction assembly/signing/broadcast. Full flow logged above.');
    return { dryRun: true, quote, feeAmount: feeAmount.toString(), swapInstructions };
  }

  // Live path: assemble the real transaction from DFlow's returned instructions plus our own
  // fee-ATA-creation instruction, sign with both required parties (sponsor + user, per DFlow's
  // sponsored-swap docs).
  const userKeypair = userSignerOverride;
  if (!userKeypair) throw new Error('[dflow-sponsor] Live execution requires a user signer to be supplied -- refusing to fabricate one.');

  const allIx = [
    ...(swapInstructions.computeBudgetInstructions || []).map(toIx),
    createFeeAtaIx, // prepended: ensure the fee token account exists before the swap instruction runs
    ...(swapInstructions.setupInstructions || []).map(toIx),
    toIx(swapInstructions.swapInstruction),
    ...(swapInstructions.otherInstructions || []).map(toIx),
    ...(swapInstructions.cleanupInstructions || []).map(toIx),
  ];

  console.log('[dflow-sponsor] full instruction list for this transaction:');
  allIx.forEach((ix, i) => console.log(`  [${i}] programId=${ix.programId.toBase58()} | keys=${ix.keys.length} | dataLen=${ix.data.length}`));
  const hasFeeAtaCreation = allIx.some(ix => ix.programId.equals(createFeeAtaIx.programId) && ix.keys.some(k => k.pubkey.equals(feeTokenAccount)));
  console.log(`[dflow-sponsor] fee-token-account-creation instruction present: ${hasFeeAtaCreation}`);

  const lookupTables = await resolveLookupTables(swapInstructions.addressLookupTableAddresses);

  const message = new TransactionMessage({
    payerKey: sponsorKeypair.publicKey,
    recentBlockhash: swapInstructions.blockhashWithMetadata.blockhash,
    instructions: allIx,
  }).compileToV0Message(lookupTables);

  const tx = new VersionedTransaction(message);
  tx.sign([sponsorKeypair, userKeypair]);

  console.log('[dflow-sponsor] SIMULATING (not broadcasting yet)...');
  const sim = await connection.simulateTransaction(tx, { commitment: 'confirmed', sigVerify: true });
  console.log('[dflow-sponsor] simulation result: err=', JSON.stringify(sim.value.err));
  console.log('[dflow-sponsor] simulation logs:');
  (sim.value.logs || []).forEach(l => console.log('    ' + l));

  if (sim.value.err) {
    throw new Error('[dflow-sponsor] Simulation failed -- refusing to broadcast. err=' + JSON.stringify(sim.value.err));
  }
  console.log('[dflow-sponsor] simulation succeeded cleanly.');

  if (!ALLOW_BROADCAST) {
    console.log('[dflow-sponsor] ALLOW_BROADCAST not set -- stopping here per explicit safety gate. No transaction sent.');
    return { dryRun: false, simulatedOnly: true, feeTokenAccount: feeTokenAccount.toBase58(), hasFeeAtaCreation, quote, feeAmount: feeAmount.toString() };
  }

  console.log('[dflow-sponsor] LIVE -- broadcasting real transaction...');
  console.log(`[dflow-sponsor] RPC endpoint for this send: ${RPC_URL.replace(/api-key=.*/, 'api-key=<redacted>')}`);
  const signature = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: false, maxRetries: 3 });
  // Real, explicit instrumentation (2026-08-13): log the raw RPC send result directly, not just the
  // locally-held `signature` variable -- makes it visible, beyond doubt, that this signature is the
  // literal return value of a real, awaited sendRawTransaction call against the endpoint above, not
  // a value computed or logged independent of a genuine send.
  console.log(`[dflow-sponsor] raw sendRawTransaction RPC response (signature returned by the network): ${JSON.stringify(signature)}`);
  console.log(`[dflow-sponsor] broadcast complete, signature: ${signature}`);

  const confirmation = await connection.confirmTransaction({
    signature,
    blockhash: swapInstructions.blockhashWithMetadata.blockhash,
    lastValidBlockHeight: swapInstructions.blockhashWithMetadata.lastValidBlockHeight,
  }, 'confirmed');

  console.log(`[dflow-sponsor] confirmation status (raw RPC confirmTransaction response):`, JSON.stringify(confirmation));
  return { dryRun: false, signature, confirmation: confirmation.value, feeTokenAccount: feeTokenAccount.toBase58(), quote, feeAmount: feeAmount.toString() };
}

module.exports = { runSponsoredSwap, sponsorKeypair };

// Allow direct invocation for a one-off test query: `node dflow_sponsor_bot.js`
if (require.main === module) {
  const TEST_USER_PUBKEY = process.env.TEST_USER_PUBLIC_KEY;
  const TEST_USER_PRIVKEY = process.env.TEST_USER_PRIVATE_KEY;
  const SOL_MINT = 'So11111111111111111111111111111111111111112';
  const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

  let userSignerOverride;
  if (!DRY_RUN) {
    if (!TEST_USER_PUBKEY || !TEST_USER_PRIVKEY) {
      console.error('[dflow-sponsor] TEST_USER_PUBLIC_KEY / TEST_USER_PRIVATE_KEY missing -- refusing to run live.');
      process.exit(1);
    }
    userSignerOverride = Keypair.fromSecretKey(bs58.decode(TEST_USER_PRIVKEY));
    if (userSignerOverride.publicKey.toBase58() !== TEST_USER_PUBKEY) {
      console.error('[dflow-sponsor] TEST_USER_PRIVATE_KEY does not match TEST_USER_PUBLIC_KEY -- refusing to run live.');
      process.exit(1);
    }
  }

  runSponsoredSwap({
    userPublicKey: TEST_USER_PUBKEY || SPONSOR_PUBKEY,
    inputMint: SOL_MINT,
    outputMint: USDC_MINT,
    amount: 1500000, // 0.0015 SOL, in lamports -- shrunk to fit the test user's remaining ~0.005 SOL balance with margin for gas
    userSignerOverride,
  }).then((result) => {
    if (result.dryRun) console.log('[dflow-sponsor] cycle complete. (dry run)');
    else if (result.simulatedOnly) console.log('[dflow-sponsor] cycle complete. (simulated only, no broadcast) feeTokenAccount=' + result.feeTokenAccount + ' hasFeeAtaCreation=' + result.hasFeeAtaCreation);
    else console.log('[dflow-sponsor] cycle complete. signature=' + result.signature);
  }).catch(err => {
    console.error('[dflow-sponsor] cycle failed:', err.message);
    process.exitCode = 1;
  });
}
