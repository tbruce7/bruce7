// Shared, real, proven retry-with-backoff utility -- consolidates two patterns that were
// independently built and battle-tested this month against real infrastructure:
//
// 1. fetchWithRetry: fixed-schedule retry (3 attempts, 300ms/900ms backoff), originally built
//    inline in strategies/_copy_trade_base.js and prototypes/fast_signal_test.js's
//    fetchParsedTx -- fixes a real bug where a single transient failure (network blip, 429)
//    used to silently and permanently drop a trade signal. Treats a thrown error and a
//    non-ok HTTP response identically.
//
// 2. rpcCallWithRetry: exponential-backoff JSON-RPC retry (up to 8 attempts, 1s base delay,
//    1.6x multiplier, capped at 15s) -- the pattern that survived real, sustained 429
//    rate-limiting against a ~26,000-tx/day address during the 150-page/150,000-signature
//    5tzFkiKsc deep pagination trace. Retries on a JSON-RPC error field, not just HTTP status.

const FETCH_TX_MAX_ATTEMPTS = 3;
const FETCH_TX_BACKOFF_MS = [300, 900]; // delay before attempt 2 and attempt 3 -- matches the real, proven _copy_trade_base.js/fast_signal_test.js schedule exactly

/**
 * Real, fixed-schedule fetch retry. Matches the exact behavior already proven in
 * strategies/_copy_trade_base.js and prototypes/fast_signal_test.js: 3 attempts, treats a
 * thrown error and a non-ok response identically, returns null (never throws) on final failure.
 * `fetchOptions` is passed straight through to fetch(); `parseJson` (default true) parses and
 * returns the JSON body on success, or returns the raw Response if false.
 */
async function fetchWithRetry(url, fetchOptions = {}, { maxAttempts = FETCH_TX_MAX_ATTEMPTS, backoffMs = FETCH_TX_BACKOFF_MS, parseJson = true } = {}) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(url, fetchOptions);
      if (!res.ok) throw new Error(`fetchWithRetry: HTTP ${res.status}`);
      return parseJson ? await res.json() : res;
    } catch (e) {
      if (attempt === maxAttempts) return null;
      await new Promise(r => setTimeout(r, backoffMs[attempt - 1] ?? backoffMs[backoffMs.length - 1]));
    }
  }
  return null;
}

/**
 * Real, exponential-backoff JSON-RPC retry. Same shape as the real rpcCall() used across the
 * deep-trace scratch scripts this month -- retries when the response body carries a JSON-RPC
 * `error` field (not just on HTTP failure, since RPC nodes often return 200 with an error body
 * under rate-limiting), with delay = min(maxDelayMs, baseDelayMs * backoffMultiplier^attempt).
 * Returns the parsed JSON-RPC response (which may still carry `.error` if every attempt failed).
 */
async function rpcCallWithRetry(rpcUrl, method, params, { maxAttempts = 8, baseDelayMs = 1000, backoffMultiplier = 1.6, maxDelayMs = 15000 } = {}) {
  let last;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let j;
    try {
      const res = await fetch(rpcUrl, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      j = await res.json();
    } catch (e) {
      j = { error: { message: 'rpcCallWithRetry: real fetch/parse failure -- ' + e.message } };
    }
    last = j;
    if (j && j.error && attempt < maxAttempts) {
      const delay = Math.min(maxDelayMs, baseDelayMs * Math.pow(backoffMultiplier, attempt));
      await new Promise(r => setTimeout(r, delay));
      continue;
    }
    return j;
  }
  return last;
}

module.exports = { fetchWithRetry, rpcCallWithRetry };
