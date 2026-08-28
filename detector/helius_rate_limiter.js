// Cross-process shared rate limiter for Helius keys. mature_ledger.js and d3m-papertrade.js are
// separate pm2 processes that can share a key -- independent per-process delays can't guarantee
// they never collide in aggregate (confirmed 2026-08-02: two individually-throttled loops still
// produced sustained 429s). This enforces one real, combined ceiling per key, via a shared state
// file + a simple exclusive-file-create lock (no new dependencies, works across separate OS
// processes on Windows).
//
// Split 2026-08-05: state/lock/call-count files are now keyed by keyId ('production' | 'research')
// so a burst of ad-hoc research calls can never throttle the production pipeline, and vice versa --
// each key gets its own independent bucket. Callers must pass keyId explicitly; there is
// deliberately no silent default, so a call site can't accidentally end up sharing the wrong
// bucket. This also gives any future credit-source audit a clean, per-key call count to check
// directly instead of one combined number.
const fs = require('fs');
const path = require('path');

const VALID_KEY_IDS = ['production', 'research'];

function filesFor(keyId) {
  if (!VALID_KEY_IDS.includes(keyId)) {
    throw new Error(`acquireSlot: keyId must be one of ${VALID_KEY_IDS.join('/')}, got "${keyId}"`);
  }
  return {
    STATE_FILE: path.join(__dirname, `helius_rate_limiter_state_${keyId}.json`),
    LOCK_FILE: path.join(__dirname, `helius_rate_limiter_${keyId}.lock`),
    CALL_COUNT_FILE: path.join(__dirname, `helius_call_count_${keyId}.json`),
  };
}

// Real, documented ceiling (not a guess): confirmed via Helius's rate-limits docs
// (helius.dev/docs/billing/rate-limits) that the Enhanced Transactions endpoint falls under
// "DAS & Enhanced APIs", not general RPC. Both keys are on Developer tier, whose documented DAS &
// Enhanced APIs limit is 10 req/s per key (re-verified fresh against the docs, not assumed).
const MAX_TOKENS = 9;
const REFILL_PER_SEC = 9; // slightly under the documented 10 req/s Developer-tier Enhanced API ceiling, per key

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function acquireLock(lockFile, maxWaitMs = 5000) {
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    try {
      fs.writeFileSync(lockFile, String(process.pid), { flag: 'wx' }); // atomic exclusive create
      return true;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      // stale lock guard: if the lock is older than 2s, whoever holds it likely crashed -- clear it
      try {
        const stat = fs.statSync(lockFile);
        if (Date.now() - stat.mtimeMs > 2000) { fs.unlinkSync(lockFile); continue; }
      } catch (_) { /* lock disappeared between check and stat -- fine, loop will retry acquire */ }
      await sleep(15 + Math.random() * 20);
    }
  }
  return false;
}

function releaseLock(lockFile) {
  try { fs.unlinkSync(lockFile); } catch (_) { /* already gone -- fine */ }
}

function readState(stateFile) {
  try {
    return JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  } catch (_) {
    return { tokens: MAX_TOKENS, lastRefill: Date.now() };
  }
}

function writeState(stateFile, state) {
  fs.writeFileSync(stateFile, JSON.stringify(state));
}

// Blocks until a request slot is available under keyId's own combined-process ceiling, then
// consumes one token. Call this immediately before every real Helius call, passing the same
// keyId string ('production' or 'research') that the caller is actually using for the request.
async function acquireSlot(keyId) {
  const { STATE_FILE, LOCK_FILE, CALL_COUNT_FILE } = filesFor(keyId);
  for (;;) {
    const gotLock = await acquireLock(LOCK_FILE);
    if (!gotLock) { await sleep(50); continue; } // lock contention -- just retry, don't fail the caller

    let waitMs = 0;
    try {
      const now = Date.now();
      const state = readState(STATE_FILE);
      const elapsedSec = (now - state.lastRefill) / 1000;
      const refilled = Math.min(MAX_TOKENS, state.tokens + elapsedSec * REFILL_PER_SEC);

      if (refilled >= 1) {
        writeState(STATE_FILE, { tokens: refilled - 1, lastRefill: now });
        // real call counter -- incremented only when a slot is actually granted, i.e. once per
        // real Helius call, shared correctly across all processes using this same keyId.
        let counts;
        try { counts = JSON.parse(fs.readFileSync(CALL_COUNT_FILE, 'utf8')); }
        catch (_) { counts = { total: 0, since: now, keyId }; }
        counts.total++;
        fs.writeFileSync(CALL_COUNT_FILE, JSON.stringify(counts));
      } else {
        writeState(STATE_FILE, { tokens: refilled, lastRefill: now });
        waitMs = Math.ceil((1 - refilled) / REFILL_PER_SEC * 1000) + 5;
      }
    } finally {
      releaseLock(LOCK_FILE);
    }

    if (waitMs === 0) return;
    await sleep(waitMs);
  }
}

module.exports = { acquireSlot };
