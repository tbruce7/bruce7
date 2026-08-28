process.loadEnvFile('C:/Users/Hector/solana-arb-bot/.env');
const { getQuote, getSwapInstructions } = require('./dflow_client');
const SPONSOR = process.env.SPONSOR_WALLET_PUBLIC_KEY;
const FEE_WALLET = process.env.DFLOW_FEE_WALLET_PUBLIC_KEY;
const TEST_USER = process.env.TEST_USER_PUBLIC_KEY;
const SOL_MINT = 'So11111111111111111111111111111111111111112';
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const TEST_LAMPORTS = 20000000; // 0.02 SOL

(async () => {
  const quote = await getQuote({ inputMint: SOL_MINT, outputMint: USDC_MINT, amount: TEST_LAMPORTS, platformFeeBps: 50 });
  console.log('=== QUOTE (real, live) ===');
  console.log('in: 0.02 SOL | out (raw):', quote.outAmount, '| out USDC:', (Number(quote.outAmount)/1e6).toFixed(6));
  console.log('priceImpactPct:', quote.priceImpactPct, '| route:', (quote.routePlan||[]).map(r=>r.venue).join('->'));
  const feeRaw = (BigInt(quote.outAmount) * 50n) / 10000n;
  console.log('platform fee (50bps of USDC output):', feeRaw.toString(), 'raw =', (Number(feeRaw)/1e6).toFixed(6), 'USDC');
  console.log();

  const swapIx = await getSwapInstructions({ quoteResponse: quote, userPublicKey: TEST_USER, sponsorPublicKey: SPONSOR, feeAccount: FEE_WALLET });
  console.log('=== SWAP-INSTRUCTIONS (real, live) ===');
  console.log('setupInstructions:', swapIx.setupInstructions?.length || 0);
  console.log('cleanupInstructions:', swapIx.cleanupInstructions?.length || 0);
  console.log('computeUnitLimit:', swapIx.computeUnitLimit);
  console.log('prioritizationFeeLamports:', swapIx.prioritizationFeeLamports);
  console.log('prioritizationType:', JSON.stringify(swapIx.prioritizationType));
  console.log('setup instruction programIds:', (swapIx.setupInstructions || []).map(i => i.programId));
})().catch(e => console.error('ERROR:', e.message));
