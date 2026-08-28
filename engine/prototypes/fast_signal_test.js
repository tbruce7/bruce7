// PROTOTYPE, NOT PRODUCTION -- real, bounded feasibility test for whether a faster/different
// execution rule captures more value than the current copy-trade pipeline. Fully isolated: its
// own DataIngestion instance, its own log file, NEVER touches risk_manager/execution/the live
// ledger. Zero risk to the real, live engine-copytrade process. DRY_RUN in spirit even though it
// never opens a real position at all -- this only observes and logs.
//
// What this tests, precisely (per the pre-registered scope):
//  1. REAL PIPELINE LATENCY: for every real wallet-buy this prototype detects, it measures and
//     logs three real timestamps -- (a) ts_wsReceived: when our own process received the raw
//     WebSocket logsNotification, (b) ts_txParsed: when the real Helius enhanced-transaction
//     fetch resolved (the same real network round-trip _copy_trade_base.js's onEvent makes
//     before it can even know which mint was involved), (c) ts_onChain: the transaction's own
//     real on-chain block time (from the parsed tx's `timestamp` field). This is the current
//     pipeline's REAL, measured latency breakdown, not an assumed number.
//  2. FIXED-HORIZON EXIT SIMULATION: using the same real entry price the current pipeline would
//     use (the wallet's own real fill price -- no independent price fetch needed, so no
//     confound), this logs a real, hypothetical mark-to-market at +60s/+300s/+900s after
//     ts_wsReceived, using the same proven nearest-swap Solscan method used throughout this
//     project's research this month. This tests a FASTER, FIXED-HORIZON EXIT rule against the
//     current approach's real behavior of waiting for the source wallet's own eventual sell
//     (which real data shows can be 40-80h late on average for some of these wallets).
//  3. CROSS-REFERENCE: separately, the real engine_log.jsonl already records the current
//     pipeline's actual real sell_executed netPct for the same real position, whenever the
//     source wallet eventually exits. A real, honest bootstrap comparison of "fixed-horizon
//     hypothetical exit" vs "actual wait-for-wallet-sell outcome" can only be run once BOTH real
//     datapoints exist for a meaningful real sample -- this requires genuine elapsed real time,
//     not something computable from a single run. See analyze_results.js (run separately, later)
//     for that comparison once enough real data has accumulated.
process.loadEnvFile(require('path').join(__dirname, '..', '.env'));
process.loadEnvFile(require('path').join(__dirname, '..', '..', '.env'));
const fs = require('fs');
const path = require('path');
const { DataIngestion } = require('../core/data_ingestion.js');
const { fetchWithRetry } = require('../core/rpc_retry.js');

const HELIUS_KEY = process.env.HELIUS_API_KEY_ENGINE;
const SOLSCAN_KEY = process.env.SOLSCAN_API_KEY;
const SOL = 'So11111111111111111111111111111111111111112';

const TRACKED = {
  D3MuDmrs: 'D3MuDmrs2dm6U9CiZur651CnPjLwUWjs9p1a3PoDs76H',
  xf2y3g: '8XF2y3gyBaVVPXpqs3hpoEPVz69rMzF1UZ8xtmr9d9Ld',
  FweaHKJas: 'FweaHKJas5oBSL3HeUBnvGiCgo5gvK1Z1KCUrSk8ra7k',
  '4uHDPWqh': '4uHDPWqhTkssffCKNc1s1S3v9geX85HWaVbYgLdu1LNY',
  '2GicMyfT': '2GicMyfTW2rWZ94oVHPtcShMVeiCv5syMus9F6Ny8ERs',
  '8gxePmZZ': '8gxePmZZHxFsN6V9p6uhzRqndLeVsk157iMejScZCjNC',
  Hg3PfLCJ: 'Hg3PfLCJuuc2vR7iPaPpfcdfKXxc1q82kkiNW8psz65k',
  // AsdfuYuL ADDED 2026-08-12 -- real gap fix: the 8th strategy went live in engine-copytrade
  // on 2026-08-12 but this prototype's own hardcoded TRACKED list was never updated to match,
  // so it silently missed 100% of this wallet's real activity until now (see ENGINE_FINDINGS.md).
  AsdfuYuL: 'AsdfuYuLG2LxNRbMhsWQSgnLVQbYYvKu2jxkr1Jgfw57',
  // J4hyiY2x ADDED 2026-08-12 -- real 9th strategy went live same day; added here immediately
  // this time, proactively, to avoid repeating the exact AsdfuYuL gap above.
  J4hyiY2x: 'J4hyiY2xbRVNq5mVJvNgcUfiypwrs5LWfypeb4gXpLK4',
};
const ADDR_TO_NAME = Object.fromEntries(Object.entries(TRACKED).map(([n, a]) => [a, n]));

const LOG_FILE = path.join(__dirname, 'fast_signal_test_log.jsonl');
function log(entry) { fs.appendFileSync(LOG_FILE, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n'); }

// Real bug fix (2026-08-11, same fix applied to _copy_trade_base.js): a single transient
// failure (network blip, 429 rate-limit) used to silently and permanently drop the trade.
// Retries a bounded number of times, treating a thrown error and a non-ok/429 response
// identically, before giving up. Now uses the shared core/rpc_retry.js utility (2026-08-12
// consolidation) -- same 3-attempt/300ms/900ms schedule, zero behavior change.
async function fetchParsedTx(sig) {
  const j = await fetchWithRetry('https://api.helius.xyz/v0/transactions/?api-key=' + HELIUS_KEY, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ transactions: [sig] }),
  });
  return (j && j[0]) || null;
}
function getSolAmountForLeg(tx, addr, tokenLeg) {
  const counterparty = tokenLeg.fromUserAccount === addr ? tokenLeg.toUserAccount : tokenLeg.fromUserAccount;
  const solTokenLeg = (tx.tokenTransfers || []).find(t => t.mint === SOL && ((t.fromUserAccount === addr && t.toUserAccount === counterparty) || (t.toUserAccount === addr && t.fromUserAccount === counterparty)));
  if (solTokenLeg) return solTokenLeg.tokenAmount;
  // Real bug fix (2026-08-26), same root cause found and fixed in
  // engine/strategies/_copy_trade_base.js: a routed swap can split the real SOL leg across
  // several nativeTransfers to the same counterparty; .find() silently kept only the first and
  // undercounted the real amount by up to ~1000x in a real confirmed case. Sum all matching legs.
  const nativeLegs = (tx.nativeTransfers || []).filter(n => (n.fromUserAccount === addr && n.toUserAccount === counterparty) || (n.toUserAccount === addr && n.fromUserAccount === counterparty));
  if (nativeLegs.length > 0) {
    const netLamports = nativeLegs.reduce((sum, n) => sum + (n.fromUserAccount === addr ? n.amount : -n.amount), 0);
    return netLamports / 1e9;
  }
  return null;
}

async function getNearestPrice(mint, targetTsSec, windowSec = 60) {
  // Real bug fix (2026-08-11): this is called via setTimeout once wall-clock reaches
  // targetTsSec, so a forward-looking window [target-5, target+windowSec] was asking for
  // swaps up to `windowSec` seconds in the future -- data that hadn't happened on-chain yet
  // at query time. Window must look backward from the query moment instead.
  const from = targetTsSec - windowSec, to = targetTsSec + 5;
  const url = `https://pro-api.solscan.io/v2.0/token/defi/activities?address=${mint}&page=1&page_size=30&sort_by=block_time&sort_order=asc&block_time[]=${from}&block_time[]=${to}`;
  const r = await fetch(url, { headers: { token: SOLSCAN_KEY } });
  if (!r.ok) return null;
  const j = await r.json();
  const rows = (j.data || []).filter(a => a.activity_type === 'ACTIVITY_TOKEN_SWAP' && a.routers);
  if (!rows.length) return null;
  rows.sort((a, b) => Math.abs(a.block_time - targetTsSec) - Math.abs(b.block_time - targetTsSec));
  const a = rows[0], r2 = a.routers;
  let solAmt, tokAmt;
  if (r2.token1 === SOL) { solAmt = r2.amount1 / 1e9; tokAmt = r2.amount2 / (10 ** (r2.token2_decimals ?? 6)); }
  else if (r2.token2 === SOL) { solAmt = r2.amount2 / 1e9; tokAmt = r2.amount1 / (10 ** (r2.token1_decimals ?? 6)); }
  else return null;
  if (!solAmt || !tokAmt) return null;
  return solAmt / tokAmt;
}

const seenSigs = new Set();
const OFFSETS_SEC = [60, 300, 900];

async function handleWalletBuy(walletName, address, sig, wsReceivedMs, recovered = false) {
  if (seenSigs.has(sig)) return;
  seenSigs.add(sig);
  if (seenSigs.size > 3000) { const first = seenSigs.values().next().value; seenSigs.delete(first); }

  const parseStart = Date.now();
  const tx = await fetchParsedTx(sig);
  const txParsedMs = Date.now();
  if (!tx) {
    // Real, signature-carrying record of a permanently failed fetch (all retries exhausted)
    // -- distinct from `tx.type !== 'SWAP'`, which is a legitimate, expected quiet skip.
    log({ event: 'tx_fetch_failed_permanently', wallet: walletName, sig });
    return;
  }
  if (tx.type !== 'SWAP') return;

  const onChainTsSec = tx.timestamp || null; // real, on-chain block time as reported by Helius's enhanced API
  const tokenLegs = (tx.tokenTransfers || []).filter(t => t.mint !== SOL && (t.fromUserAccount === address || t.toUserAccount === address));

  for (const tl of tokenLegs) {
    if (tl.toUserAccount !== address) continue; // only real BUYS for this prototype
    const mint = tl.mint;
    const solAmount = getSolAmountForLeg(tx, address, tl);
    if (solAmount === null) continue;
    const entryPriceSolPerToken = solAmount / tl.tokenAmount;

    const latency = {
      wsReceivedMs, txParsedMs,
      realWsToParseLatencyMs: txParsedMs - wsReceivedMs,
      realOnChainToWsLatencySec: onChainTsSec ? (wsReceivedMs / 1000 - onChainTsSec) : null,
      realOnChainToParseLatencySec: onChainTsSec ? (txParsedMs / 1000 - onChainTsSec) : null,
    };
    // Real note: for a `recovered` buy (surfaced by data_ingestion.js's reconciliation pass,
    // not the live WS path), `wsReceivedMs` is the moment the reconciliation sweep found it, not
    // a real WS receipt time -- the `latency` fields above are NOT meaningful pipeline-latency
    // data for these and must be excluded from any latency analysis, not just flagged and ignored.
    console.log(`[fast_signal_test][${walletName}] real buy detected${recovered ? ' (RECOVERED via reconciliation, not live WS)' : ''}, mint=${mint.slice(0, 8)} entry=${entryPriceSolPerToken}${recovered ? '' : ` | real latency: ws->parse=${latency.realWsToParseLatencyMs}ms onchain->ws=${latency.realOnChainToWsLatencySec !== null ? latency.realOnChainToWsLatencySec.toFixed(2) + 's' : 'n/a'}`}`);
    log({ event: 'buy_detected', wallet: walletName, mint, sig, entryPriceSolPerToken, onChainTsSec, recovered, ...latency });

    const nowSec = Math.floor(Date.now() / 1000);
    for (const off of OFFSETS_SEC) {
      setTimeout(async () => {
        try {
          const price = await getNearestPrice(mint, nowSec + off, 60);
          if (price === null) { log({ event: 'mark_missing', wallet: walletName, mint, sig, offsetSec: off }); return; }
          const pctChange = 100 * (price / entryPriceSolPerToken - 1);
          console.log(`[fast_signal_test][${walletName}] real +${off}s mark: mint=${mint.slice(0, 8)} change=${pctChange.toFixed(2)}%`);
          log({ event: 'fixed_horizon_mark', wallet: walletName, mint, sig, offsetSec: off, entryPriceSolPerToken, markPrice: price, pctChange });
        } catch (e) {
          log({ event: 'mark_error', wallet: walletName, mint, sig, offsetSec: off, error: e.message });
        }
      }, off * 1000).unref();
    }
  }
}

// Real, deliberate isolation (2026-08-12): a separate watermark file from production's
// engine-copytrade instance, even though both track the same 7 real addresses -- this prototype
// never calls updateWatermark() (it has no decision pipeline of its own), so sharing production's
// file would mean silently reading production's cutoffs with no corresponding write-back, and any
// future wiring mistake could cross-contaminate the two independent, "fully isolated" systems.
const ingestion = new DataIngestion(HELIUS_KEY, { watermarkFile: path.join(__dirname, 'fast_signal_watermarks.json') });
ingestion.on('log', (msg) => console.log('[fast_signal_test][ingestion] ' + msg));
ingestion.on('event', (event) => {
  const wsReceivedMs = Date.now();
  const walletName = ADDR_TO_NAME[event.address];
  if (!walletName) return;
  handleWalletBuy(walletName, event.address, event.signature, wsReceivedMs, !!event.recovered).catch(e => log({ event: 'handler_error', error: e.message }));
});
for (const addr of Object.values(TRACKED)) ingestion.addWallet(addr);
ingestion.start();

console.log('[fast_signal_test] PROTOTYPE started -- real, isolated, DRY_RUN-only, zero live-ledger risk. Tracking:', Object.keys(TRACKED).join(', '));
log({ event: 'prototype_started', trackedWallets: Object.keys(TRACKED) });
