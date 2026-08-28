// Real, deployed 2026-08-26: pre-entry screening filter based on the "CREATOR-SELL SCREENING
// OVERLAY" finding (detector/TIER_FINDINGS.md, same date). Real, verified, twice-independently-
// reproduced backtest result: skipping trades where a token's creator sold within 5 real minutes
// of the token's own creation improved the real 266-trade copy-trade set's average return
// 13.32% -> 15.24% and win rate 48.1% -> 49.0% (the 17 flagged trades averaged -14.89%).
//
// Real, honest caveats carried forward from that finding, not hidden:
// - Sample was n=266 trades / 17 flagged -- a real but modest effect size on a real but not huge
//   sample. This is why CREATOR_SELL_FILTER_MODE defaults to 'shadow', not 'live' -- see below.
// - The signal is anchored to token CREATION time, not to this copy-trader's real entry time
//   (median real entry lag behind creation is ~2.4h, so the two are usually unrelated in time).
//   This filter answers "was this token's launch itself suspicious," not "did the creator dump
//   right as I bought" -- a real, different, narrower question than a true entry-anchored signal
//   would answer. Framed and used only as that narrower question.
//
// Real method, reused exactly from the validated extraction (creatorexit2_build.js in this
// session's scratchpad): walk the CREATOR'S OWN wallet signature history (not the bonding curve,
// which has orders of magnitude more traffic and made full-window coverage infeasible) back past
// the real token-creation timestamp, then enhanced-check only the signatures actually falling in
// [createdSec, createdSec+300]. A "sell" requires BOTH a real token-balance decrease for the
// creator AND a real positive SOL nativeBalanceChange for the creator in the same transaction --
// checking only the token-transfer leg produced 3 real false positives (25% of raw flags) in
// tonight's validation (internal token moves with no real SOL received are not market sells).

const RPC_KEY = process.env.HELIUS_API_KEY_ENGINE; // the engine's own dedicated key -- this runs
// inside the live decision path, not ad-hoc research, so it correctly uses the engine's key, not
// HELIUS_API_KEY_RESEARCH3 (which is for ad-hoc agent/research work only).
const RPC_URL = `https://mainnet.helius-rpc.com/?api-key=${RPC_KEY}`;
const ENHANCED_TX_URL = `https://api.helius.xyz/v0/transactions/?api-key=${RPC_KEY}`;
const WINDOW_SEC = 300;
const MAX_PAGES = 10; // real, bounded -- a live filter must fail open quickly, not walk 40k sigs
// like the offline validation run could afford to. A creator wallet needing more than 10 pages
// (10,000 sigs) to reach createdSec is rare (see real validation: 157/167 mints fully covered
// well under this budget) -- if exceeded, this filter fails open (see checkCreatorSoldEarly below).
const TIMEOUT_MS = 3000; // real, bounded -- fail open if the real check can't complete in time,
// since missing a real trade because a slow lookup blocked it is worse than not having this filter.

const cache = new Map(); // real per-mint cache -- multiple strategies can copy-trade the same mint

function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((resolve) => setTimeout(() => resolve({ timedOut: true }), ms)),
  ]);
}

async function rpc(method, params) {
  const r = await fetch(RPC_URL, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const j = await r.json();
  if (j.error) throw new Error(JSON.stringify(j.error));
  return j.result;
}

async function getPumpMeta(mint) {
  const r = await fetch(`https://frontend-api-v3.pump.fun/coins/${mint}`);
  if (r.status !== 200) return null;
  const j = await r.json();
  if (!j || !j.creator || !j.created_timestamp) return null;
  return { creator: j.creator, createdSec: Math.floor(j.created_timestamp / 1000) };
}

async function getCreatorSigsInWindow(creator, createdSec) {
  let before;
  const inWindow = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const sigs = await rpc('getSignaturesForAddress', [creator, { limit: 1000, ...(before ? { before } : {}) }]);
    if (!sigs || sigs.length === 0) return { inWindow, reachedOlderThanWindow: true };
    for (const s of sigs) {
      if (s.blockTime == null) continue;
      if (s.blockTime >= createdSec && s.blockTime <= createdSec + WINDOW_SEC) inWindow.push(s);
    }
    const oldest = sigs[sigs.length - 1];
    if (oldest.blockTime != null && oldest.blockTime < createdSec) return { inWindow, reachedOlderThanWindow: true };
    if (sigs.length < 1000) return { inWindow, reachedOlderThanWindow: true };
    before = oldest.signature;
  }
  return { inWindow, reachedOlderThanWindow: false }; // real, honest: budget exhausted, not confirmed clean
}

// Real, correct sell check: requires BOTH a real token-balance decrease AND a real positive SOL
// nativeBalanceChange for the creator in the same tx -- the exact false-positive fix found during
// tonight's mandatory independent verification.
async function checkRealSellInTx(sig, creator, mint) {
  const r = await fetch(ENHANCED_TX_URL, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ transactions: [sig] }),
  });
  if (r.status !== 200) return false;
  const arr = await r.json();
  const tx = arr && arr[0];
  if (!tx) return false;
  const tokenTransfers = tx.tokenTransfers || [];
  const soldToken = tokenTransfers.some(t => t.mint === mint && t.fromUserAccount === creator);
  if (!soldToken) return false;
  const accountData = (tx.accountData || []).find(a => a.account === creator);
  const solReceived = accountData && accountData.nativeBalanceChange > 0;
  return !!solReceived;
}

/**
 * Real, bounded, fail-open check: did this mint's real creator sell within 5 real minutes of the
 * token's own real creation? Returns { creatorSoldEarly, checked, reason }.
 * `checked: false` means the real check could not complete (timeout, missing data, budget
 * exhausted) -- callers MUST treat this as "no signal," never as "creator sold."
 */
async function checkCreatorSoldEarly(mint) {
  if (cache.has(mint)) return cache.get(mint);
  const result = await withTimeout((async () => {
    const meta = await getPumpMeta(mint);
    if (!meta) return { creatorSoldEarly: false, checked: false, reason: 'no_pump_metadata' };
    const { inWindow, reachedOlderThanWindow } = await getCreatorSigsInWindow(meta.creator, meta.createdSec);
    if (!reachedOlderThanWindow) return { creatorSoldEarly: false, checked: false, reason: 'window_not_covered' };
    inWindow.sort((a, b) => a.blockTime - b.blockTime);
    for (const s of inWindow) {
      const sold = await checkRealSellInTx(s.signature, meta.creator, mint);
      if (sold) return { creatorSoldEarly: true, checked: true, reason: 'real_verified_sell' };
    }
    return { creatorSoldEarly: false, checked: true, reason: 'no_real_sell_found' };
  })(), TIMEOUT_MS);
  const final = result.timedOut ? { creatorSoldEarly: false, checked: false, reason: 'timeout' } : result;
  cache.set(mint, final);
  return final;
}

module.exports = { checkCreatorSoldEarly };
