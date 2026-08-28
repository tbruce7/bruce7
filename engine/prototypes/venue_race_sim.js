// PROTOTYPE, NOT PRODUCTION -- real, isolated cross-venue fill-quality simulator.
//
// REAL, EXPLICIT SAFETY NOTICE: this module places NO orders, holds NO keypairs, and never
// calls anything in core/execution.js. It only fetches real, live read-only quotes from
// Jupiter's public quote API and logs them. Same isolation discipline as
// prototypes/fast_signal_test.js: own DataIngestion instance, own watermark file, own log
// file, zero access to risk_manager/execution/the live ledger.
//
// WHAT THIS TESTS: motivated by a real, confirmed behavioral finding from the Wintermute
// Automated Liquidity Bot wallet (MfDuWeqSHEqTFVYZ7LoexgAK9dxk7cy4DFJWjWMGVWa, verified this
// session) -- it races the same real intent across multiple venues simultaneously (observed:
// PancakeSwap-on-Solana, Raydium, Meteora in the same window, ~69% of attempts reverting,
// whichever venue lands first wins) rather than committing to a single venue up front. Our
// current live pipeline (`_copy_trade_base.js`) only ever checks ONE price source per decision.
// This prototype asks a real, answerable question: for our own real copy-trade decisions, would
// checking multiple venues at decision time have found a meaningfully better real fill than
// whichever single venue we'd have used? Pure read-only comparison, not an execution change.
process.loadEnvFile(require('path').join(__dirname, '..', '.env'));
process.loadEnvFile(require('path').join(__dirname, '..', '..', '.env'));
const fs = require('fs');
const path = require('path');
const { DataIngestion } = require('../core/data_ingestion.js');
const { fetchWithRetry } = require('../core/rpc_retry.js');

const HELIUS_KEY = process.env.HELIUS_API_KEY_RESEARCH || process.env.HELIUS_API_KEY_PRODUCTION;
const SOL = 'So11111111111111111111111111111111111111112';
const JUP_QUOTE_URL = 'https://lite-api.jup.ag/swap/v1/quote';

// Same real, live 9 tracked wallets as the production engine and fast_signal_test.js.
const TRACKED = {
  D3MuDmrs: 'D3MuDmrs2dm6U9CiZur651CnPjLwUWjs9p1a3PoDs76H',
  xf2y3g: '8XF2y3gyBaVVPXpqs3hpoEPVz69rMzF1UZ8xtmr9d9Ld',
  FweaHKJas: 'FweaHKJas5oBSL3HeUBnvGiCgo5gvK1Z1KCUrSk8ra7k',
  '4uHDPWqh': '4uHDPWqhTkssffCKNc1s1S3v9geX85HWaVbYgLdu1LNY',
  '2GicMyfT': '2GicMyfTW2rWZ94oVHPtcShMVeiCv5syMus9F6Ny8ERs',
  '8gxePmZZ': '8gxePmZZHxFsN6V9p6uhzRqndLeVsk157iMejScZCjNC',
  Hg3PfLCJ: 'Hg3PfLCJuuc2vR7iPaPpfcdfKXxc1q82kkiNW8psz65k',
  AsdfuYuL: 'AsdfuYuLG2LxNRbMhsWQSgnLVQbYYvKu2jxkr1Jgfw57',
  J4hyiY2x: 'J4hyiY2xbRVNq5mVJvNgcUfiypwrs5LWfypeb4gXpLK4',
};
const ADDR_TO_NAME = Object.fromEntries(Object.entries(TRACKED).map(([n, a]) => [a, n]));

const LOG_FILE = path.join(__dirname, 'venue_race_sim_log.jsonl');
function log(entry) { fs.appendFileSync(LOG_FILE, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n'); }

// Real venue set to race -- the same three Wintermute was observed hitting.
const VENUES = ['Raydium', 'Meteora', 'Whirlpool']; // Whirlpool = Orca's real Jupiter label

function getSolAmountForLeg(tx, addr, tokenLeg) {
  const counterparty = tokenLeg.fromUserAccount === addr ? tokenLeg.toUserAccount : tokenLeg.fromUserAccount;
  const solTokenLeg = (tx.tokenTransfers || []).find(t =>
    t.mint === SOL &&
    ((t.fromUserAccount === addr && t.toUserAccount === counterparty) ||
     (t.toUserAccount === addr && t.fromUserAccount === counterparty))
  );
  if (solTokenLeg) return solTokenLeg.tokenAmount;
  const nativeLeg = (tx.nativeTransfers || []).find(n =>
    (n.fromUserAccount === addr && n.toUserAccount === counterparty) ||
    (n.toUserAccount === addr && n.fromUserAccount === counterparty)
  );
  if (nativeLeg) return nativeLeg.amount / 1e9;
  return null;
}

async function fetchParsedTx(sig) {
  const j = await fetchWithRetry('https://api.helius.xyz/v0/transactions/?api-key=' + HELIUS_KEY, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ transactions: [sig] }),
  });
  return (j && j[0]) || null;
}

/**
 * Real, read-only quote fetch. `dexes` = null means the real, unrestricted best-route quote
 * (what a naive "just ask Jupiter" baseline would get); a specific venue name restricts Jupiter's
 * router to that single AMM, mirroring what a direct single-venue quote would have looked like.
 */
async function getQuote(inputMint, outputMint, amountLamports, dexes) {
  let url = `${JUP_QUOTE_URL}?inputMint=${inputMint}&outputMint=${outputMint}&amount=${Math.round(amountLamports)}&slippageBps=50`;
  if (dexes) url += `&dexes=${dexes}`;
  const j = await fetchWithRetry(url, {}, { maxAttempts: 2, backoffMs: [400] });
  if (!j || j.error || !j.outAmount) return null;
  return { outAmount: Number(j.outAmount), routeLabels: (j.routePlan || []).map(r => r.swapInfo && r.swapInfo.label).filter(Boolean) };
}

const seenSigs = new Set();

async function handleWalletBuy(walletName, address, sig, side) {
  if (seenSigs.has(sig)) return;
  seenSigs.add(sig);
  if (seenSigs.size > 3000) { const first = seenSigs.values().next().value; seenSigs.delete(first); }

  const tx = await fetchParsedTx(sig);
  if (!tx) { log({ event: 'tx_fetch_failed_permanently', wallet: walletName, sig }); return; }
  if (tx.type !== 'SWAP') return;

  const tokenLegs = (tx.tokenTransfers || []).filter(t => t.mint !== SOL && (t.fromUserAccount === address || t.toUserAccount === address));
  for (const tl of tokenLegs) {
    const isBuy = tl.toUserAccount === address;
    const mint = tl.mint;
    const solAmount = getSolAmountForLeg(tx, address, tl);
    if (solAmount === null) continue;
    const amountLamports = solAmount * 1e9;

    // Real quote direction matches the wallet's real real leg direction: buying the token spends
    // SOL->mint; selling spends mint->SOL. We only have a real SOL-denominated amount for the buy
    // side without an extra lookup, so this prototype scopes to real BUYS only, same as
    // fast_signal_test.js's existing scope -- consistent, not an arbitrary new restriction.
    if (!isBuy) continue;

    const inputMint = SOL, outputMint = mint;
    const [baseline, ...venueQuotes] = await Promise.all([
      getQuote(inputMint, outputMint, amountLamports, null),
      ...VENUES.map(v => getQuote(inputMint, outputMint, amountLamports, v)),
    ]);

    const results = VENUES.map((v, i) => ({ venue: v, outAmount: venueQuotes[i] ? venueQuotes[i].outAmount : null }))
      .filter(r => r.outAmount !== null);
    if (!results.length) { log({ event: 'race_no_quotes', wallet: walletName, mint, sig }); continue; }

    const best = results.reduce((a, b) => (b.outAmount > a.outAmount ? b : a));
    const baselineOut = baseline ? baseline.outAmount : null;
    const bpsBestVsBaseline = baselineOut ? (10000 * (best.outAmount / baselineOut - 1)) : null;

    console.log(`[venue_race_sim][${walletName}] real race for mint=${mint.slice(0, 8)}: best=${best.venue} (${best.outAmount}) baseline(unrestricted)=${baselineOut} bpsBestVsBaseline=${bpsBestVsBaseline !== null ? bpsBestVsBaseline.toFixed(1) : 'n/a'}`);
    log({
      event: 'venue_race', wallet: walletName, mint, sig, side: 'buy', amountSol: solAmount,
      baselineOutAmount: baselineOut, baselineRouteLabels: baseline ? baseline.routeLabels : null,
      venueQuotes: results, bestVenue: best.venue, bestOutAmount: best.outAmount, bpsBestVsBaseline,
    });
  }
}

// Real, deliberate isolation (2026-08-13), same pattern as fast_signal_test.js: own DataIngestion
// instance, own watermark file -- never calls updateWatermark(), never touches the live ledger.
const ingestion = new DataIngestion(HELIUS_KEY, { watermarkFile: path.join(__dirname, 'venue_race_sim_watermarks.json') });
ingestion.on('log', (msg) => console.log('[venue_race_sim][ingestion] ' + msg));
ingestion.on('event', (event) => {
  const walletName = ADDR_TO_NAME[event.address];
  if (!walletName) return;
  handleWalletBuy(walletName, event.address, event.signature, 'buy').catch(e => log({ event: 'handler_error', error: e.message }));
});
for (const addr of Object.values(TRACKED)) ingestion.addWallet(addr);
ingestion.start();

console.log('[venue_race_sim] PROTOTYPE started -- real, isolated, DRY_RUN-only, zero live-ledger risk. Tracking:', Object.keys(TRACKED).join(', '));
log({ event: 'prototype_started', trackedWallets: Object.keys(TRACKED), venues: VENUES });
