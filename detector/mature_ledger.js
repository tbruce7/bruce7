// Forward-accumulating volume/trader ledger for MATURE pump.fun tokens. Dry-run only — no wallet,
// no signing, no execution. Read-only: pump.fun listing scan + Helius incremental swap polling +
// CSV logging.
//
// Purpose (see conversation): test whether a pre-entry volume/trader breakout — relative to a
// token's OWN trailing baseline — predicts outcome on MATURE tokens (days-to-months old), the
// population D3MuDmrs actually traded, as opposed to brand-new launches (already exhaustively
// tested, no usable signal found). Retroactive reconstruction via Helius pagination was tested
// live and found infeasible at scale (reverse-chronological-only, no date-range query — reaching
// 8 days back for one active token needed 200+ paginated calls). This sidesteps that entirely by
// never reconstructing history — only ever polling "what's new since last check," which is cheap
// regardless of a token's age or trade volume.
//
// Watchlist source: pump.fun's /coins listing endpoint, sort=last_trade_timestamp DESC — confirmed
// live to return tokens ranging from brand-new to ~2 years old, filtered here to only those already
// past MATURITY_THRESHOLD_HOURS. This is a "currently active" filter, not a momentum signal — the
// listing itself carries no volume-trend data (confirmed live), so the breakout signal has to be
// built up from this ledger's own accumulated history, not sourced pre-computed from anywhere.

const fs = require('fs');
const path = require('path');
const { ensureCsvSchema } = require('./csv_schema_guard');
const { acquireSlot: acquireHeliusSlot } = require('./helius_rate_limiter');

// .env lives at the repo root (../.env from this file), same file already used by the
// wallet-side scripts elsewhere in this project.
process.loadEnvFile(path.join(__dirname, '..', '.env'));
// Explicitly the PRODUCTION key, not a fallback -- split 2026-08-05 so ad-hoc research scripts
// can never share a bucket with (or get blamed for burning) this continuously-running process's
// credits. See helius_rate_limiter.js for the matching per-key rate-limit split.
const HELIUS_KEY = process.env.HELIUS_API_KEY_PRODUCTION;
if (!HELIUS_KEY) {
  console.error('[ledger] HELIUS_API_KEY_PRODUCTION missing from .env — refusing to start.');
  process.exit(1);
}
const LOG_DIR = path.join(__dirname, 'logs');
if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });
const STATE_FILE = path.join(__dirname, 'mature_ledger_state.json');
const LOG_FILE = () => path.join(LOG_DIR, `mature_ledger_${new Date().toISOString().slice(0,10)}.csv`);

const LEDGER_CSV_COLUMNS = ['mint', 'symbol', 'name', 'period_start_utc', 'period_hours',
  'volume_sol', 'buy_volume_sol', 'sell_volume_sol', 'close_price_sol', 'distinct_traders',
  'swap_count', 'trailing_baseline_hourly_avg_sol', 'breakout_ratio', 'baseline_warmed_up',
  'mcap_usd_at_period_end', 'real_sol_reserves_at_period_end', 'logged_at_utc'];

ensureCsvSchema(LOG_FILE(), LEDGER_CSV_COLUMNS, '[ledger]');

// ---- Tunable constants ----
const MATURITY_THRESHOLD_HOURS = 24;      // only watch tokens already older than this (tunable)
const WATCHLIST_SCAN_INTERVAL_MS = 30 * 60 * 1000;  // how often to scan for new candidate mints
const WATCHLIST_SCAN_LIMIT = 50;           // how many "most recently active" tokens to pull per scan
const MAX_WATCHLIST_SIZE = 100;            // hard cap on concurrently tracked mints (tunable) -- reduced from 150 on 2026-08-05 as a precautionary credit-budget safety margin during a reported ~10x burn-rate spike; direct instrumented measurement at the time did not show mature_ledger's own steady-state cost as elevated (~11,712 calls/day, at/below the established healthy baseline), so this is defense-in-depth, not a confirmed-root-cause fix -- see TIER_FINDINGS.md for the real measured numbers.

const POLL_INTERVAL_MS = 20 * 60 * 1000;   // how often to poll each watched mint for new swaps (tunable)
const BUCKET_HOURS = 1;                     // aggregation period for volume/trader buckets (tunable)
const BASELINE_WARMUP_HOURS = 48;           // minimum accumulated history before trusting a baseline (tunable)
const BASELINE_WINDOW_HOURS = 7 * 24;       // trailing window used for the baseline average (tunable)

const PUMPFUN_LISTING_API = 'https://frontend-api-v3.pump.fun/coins';
const PUMPFUN_COIN_API = 'https://frontend-api-v3.pump.fun/coins/';
const HELIUS_TX_API = 'https://api.helius.xyz/v0/addresses/';
const REST_TIMEOUT_MS = 10000;
const MAX_POLL_PAGES = 3; // reduced from 5 to 3 on 2026-08-05 as an additional precautionary safety margin during a reported ~10x credit-burn spike (see MAX_WATCHLIST_SIZE comment above for context); originally reduced from 10 to 5 on 2026-08-02 for the same class of reason (severely-backlogged mints chasing ancient history at high per-mint cost regardless of rate-limit tier)
const CIRCUIT_BREAKER_500_THRESHOLD = 3; // consecutive real HTTP 500s on a mint before skipping it for a cooldown, added 2026-08-05
const CIRCUIT_BREAKER_COOLDOWN_CYCLES = 6; // ~2h at a 20-min poll interval

// mint -> { symbol, name, firstSeenAt, lastSeenSignature, breakoutFirstAt, buckets: [{periodStartMs, volumeSol, traders:Set as array, swapCount}] }
// breakoutFirstAt: ms timestamp of the first period this mint crossed breakout_ratio>2.0, or null if it
// never has. Drives eviction (see pollMint) so the watchlist can't stay permanently full of resolved mints.
let watchlist = new Map();

// One-time migration (2026-08-04): existing watchlist entries predate breakoutFirstAt and would
// otherwise only start tracking it from whatever ratio they show AFTER this deploy, delaying eviction
// by up to another 48h for mints that already qualified long ago. Reads the real CSV history (which
// covers the full ~13-day collection window, unlike in-memory buckets which are trimmed to 7 days) to
// find each mint's actual first breakout_ratio>2.0 timestamp, so eviction reflects real history on the
// very first pass rather than waiting to re-observe something that already happened.
function backfillBreakoutFirstAt() {
  const files = fs.readdirSync(LOG_DIR).filter(f => /^mature_ledger_\d{4}-\d{2}-\d{2}\.csv$/.test(f)).sort();
  const firstBreakout = new Map(); // mint -> ms
  for (const f of files) {
    const lines = fs.readFileSync(path.join(LOG_DIR, f), 'utf8').trim().split('\n');
    if (lines.length < 2) continue;
    const hdr = lines[0].split(',').map(h => h.replace(/^"|"$/g, ''));
    const mintIdx = hdr.indexOf('mint'), periodIdx = hdr.indexOf('period_start_utc'), ratioIdx = hdr.indexOf('breakout_ratio');
    for (let i = 1; i < lines.length; i++) {
      const cols = lines[i].split(',').map(s => s.replace(/^"|"$/g, ''));
      const ratio = parseFloat(cols[ratioIdx]);
      if (isNaN(ratio) || ratio <= 2.0) continue;
      const mint = cols[mintIdx];
      const ms = new Date(cols[periodIdx]).getTime();
      if (!firstBreakout.has(mint) || ms < firstBreakout.get(mint)) firstBreakout.set(mint, ms);
    }
  }
  let backfilled = 0;
  for (const [mint, w] of watchlist) {
    if (w.breakoutFirstAt === undefined || w.breakoutFirstAt === null) {
      const ms = firstBreakout.get(mint);
      w.breakoutFirstAt = ms !== undefined ? ms : null;
      if (ms !== undefined) backfilled++;
    }
  }
  return backfilled;
}

function loadState() {
  if (!fs.existsSync(STATE_FILE)) return;
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    watchlist = new Map(raw.watchlist || []);
    // JSON has no Set type — traders was saved as an array (see saveState) and must be rebuilt
    // into a real Set here. A state file saved before this fix existed would have serialized a
    // Set as '{}' (no enumerable own props), which is why this repairs anything malformed too,
    // rather than assuming every bucket already has a proper array.
    let repaired = 0, fieldsAdded = 0;
    for (const [, w] of watchlist) {
      for (const bucket of w.buckets || []) {
        if (!(bucket.traders instanceof Set)) {
          bucket.traders = new Set(Array.isArray(bucket.traders) ? bucket.traders : []);
          repaired++;
        }
        // Buckets saved before the buy/sell/close-price fix (see conversation) won't have these
        // keys at all — without backfilling, `undefined + number` on the next poll produces NaN.
        // Defaulted to zero/null, not backfilled with real numbers — this only affects buckets
        // accumulated before the fix, which is a separately-flagged, known limitation, not silently
        // treated as if it were always correct.
        if (typeof bucket.buyVolumeSol !== 'number') { bucket.buyVolumeSol = 0; fieldsAdded++; }
        if (typeof bucket.sellVolumeSol !== 'number') bucket.sellVolumeSol = 0;
        if (bucket.closePriceSol === undefined) bucket.closePriceSol = null;
        if (bucket.closePriceTs === undefined) bucket.closePriceTs = 0;
      }
    }
    const breakoutBackfilled = backfillBreakoutFirstAt();
    console.log('[ledger] resumed state:', watchlist.size, 'mints being tracked' + (repaired ? ` (repaired ${repaired} buckets with non-Set traders field)` : '') + (fieldsAdded ? ` (backfilled buy/sell/price fields on ${fieldsAdded} pre-fix buckets, defaulted not recomputed)` : '') + ` (backfilled breakoutFirstAt from CSV history on ${breakoutBackfilled} mints)`);
  } catch (e) {
    console.error('[ledger] failed to load state, starting fresh:', e.message);
  }
}

function saveState() {
  const serializable = Array.from(watchlist.entries()).map(([mint, w]) => [
    mint,
    { ...w, buckets: w.buckets.map(b => ({ ...b, traders: Array.from(b.traders) })) }
  ]);
  fs.writeFileSync(STATE_FILE, JSON.stringify({ watchlist: serializable }));
}

function appendLedgerRow(row) {
  const esc = v => `"${String(v ?? '').replace(/"/g,'""')}"`;
  const file = LOG_FILE();
  if (!fs.existsSync(file)) fs.writeFileSync(file, LEDGER_CSV_COLUMNS.join(',') + '\n');
  const line = LEDGER_CSV_COLUMNS.map(col => esc(row[col])).join(',') + '\n';
  fs.appendFileSync(file, line);
}

async function fetchWithTimeout(url, opts = {}) {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), REST_TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...opts, signal: controller.signal });
    return res;
  } finally {
    clearTimeout(t);
  }
}

// Confirmed live tonight (see conversation) that pump.fun's API 429-rate-limits under this
// session's cumulative call volume, and that a naive single retry isn't always enough to clear it.
// Without this, fetchNewSwaps's `if (!res.ok) break` would silently treat a 429 as "no new swaps,"
// undercounting volume with no error signal anywhere. Exponential backoff, and any exhaustion is
// logged loudly rather than swallowed, so a real gap is visible instead of silent.
const MAX_FETCH_RETRIES = 4;
const RETRY_BASE_DELAY_MS = 4000;
async function fetchWithRetry(url, opts = {}, context = '', isHelius = false) {
  for (let attempt = 0; attempt < MAX_FETCH_RETRIES; attempt++) {
    if (isHelius) await acquireHeliusSlot('production'); // gates every real attempt, including retries -- not just the first; explicit keyId, no silent default
    let res;
    try {
      res = await fetchWithTimeout(url, opts);
    } catch (e) {
      if (attempt === MAX_FETCH_RETRIES - 1) {
        console.error(`[ledger] fetch failed after ${MAX_FETCH_RETRIES} attempts (${context}):`, e.message);
        return null;
      }
      await new Promise(r => setTimeout(r, RETRY_BASE_DELAY_MS * (attempt + 1)));
      continue;
    }
    if (res.status === 429) {
      if (attempt === MAX_FETCH_RETRIES - 1) {
        console.error(`[ledger] still rate-limited after ${MAX_FETCH_RETRIES} attempts, giving up (${context})`);
        return res; // return the 429 itself rather than null, so callers can distinguish "rate-limited" from "network error"
      }
      await new Promise(r => setTimeout(r, RETRY_BASE_DELAY_MS * (attempt + 1)));
      continue;
    }
    return res;
  }
}

// Scan pump.fun's listing for currently-active mature tokens and add unwatched ones to the watchlist.
async function scanWatchlist() {
  if (watchlist.size >= MAX_WATCHLIST_SIZE) return;
  try {
    const url = `${PUMPFUN_LISTING_API}?offset=0&limit=${WATCHLIST_SCAN_LIMIT}&sort=last_trade_timestamp&order=DESC&includeNsfw=false`;
    const res = await fetchWithRetry(url, { headers: { 'User-Agent': 'Mozilla/5.0' } }, 'watchlist scan');
    if (!res || !res.ok) { console.error('[ledger] watchlist scan failed after retries:', res ? res.status : 'no response'); return; }
    const coins = await res.json();
    const now = Date.now();
    let added = 0;
    for (const c of coins) {
      if (watchlist.size >= MAX_WATCHLIST_SIZE) break;
      if (watchlist.has(c.mint)) continue;
      const ageHours = (now - c.created_timestamp) / 3600000;
      if (ageHours < MATURITY_THRESHOLD_HOURS) continue; // not mature yet — detector.js's territory, not this ledger's
      watchlist.set(c.mint, {
        symbol: c.symbol, name: c.name, firstSeenAt: now,
        lastSeenSignature: null, breakoutFirstAt: null, buckets: []
      });
      added++;
    }
    if (added > 0) {
      console.log(`[ledger] watchlist scan: added ${added} mature active mints (now tracking ${watchlist.size})`);
      saveState();
    }
  } catch (e) {
    console.error('[ledger] watchlist scan error:', e.message);
  }
}

// Fetch only swaps newer than lastSeenSignature — incremental, not a full reconstruction.
// Returns { swaps, incomplete } — incomplete=true means a page failed even after retries, so the
// caller knows this poll may be missing data rather than genuinely having "caught up."
async function fetchNewSwaps(mint, lastSeenSignature) {
  let before = null, allNew = [], pages = 0, incomplete = false, lastStatus = null;
  while (pages < MAX_POLL_PAGES) {
    const url = `${HELIUS_TX_API}${mint}/transactions?api-key=${HELIUS_KEY}&limit=100` + (before ? '&before=' + before : '');
    const res = await fetchWithRetry(url, {}, `poll ${mint.slice(0,8)}`, true);
    if (!res || !res.ok) {
      incomplete = true;
      lastStatus = res ? res.status : null;
      console.error(`[ledger] poll gave up on ${mint.slice(0,8)}... after retries (status: ${res ? res.status : 'no response'}) — this poll cycle is incomplete, not caught up`);
      break;
    }
    const data = await res.json();
    if (!data.length) break;
    let hitKnown = false;
    for (const tx of data) {
      if (tx.signature === lastSeenSignature) { hitKnown = true; break; }
      allNew.push(tx);
    }
    if (hitKnown || lastSeenSignature === null && pages === 0 && allNew.length < 100) {
      // first-ever poll for this mint: just take this one page as the starting baseline point,
      // don't walk further back — this ledger is forward-accumulating, not a backfill tool.
      break;
    }
    before = data[data.length - 1].signature;
    pages++;
    if (hitKnown) break;
    // pacing is now handled by acquireHeliusSlot() inside fetchWithRetry above -- no separate delay needed here
  }
  return { swaps: allNew.filter(tx => tx.type === 'SWAP'), incomplete, lastStatus };
}

function bucketStart(timestampMs) {
  const ms = BUCKET_HOURS * 3600000;
  return Math.floor(timestampMs / ms) * ms;
}

const WSOL_MINT = 'So11111111111111111111111111111111111111112';

// Confirmed live tonight (see conversation): PUMP_AMM (post-graduation/PumpSwap) and PUMP_FUN
// (pre-graduation bonding-curve) trades settle SOL completely differently. PUMP_AMM wraps SOL and
// moves it via tokenTransfers (mint=WSOL) — that's what the original DeFlock proof-of-concept
// verified. PUMP_FUN moves raw lamports, and critically the PRIMARY settlement leg often isn't in
// nativeTransfers at all (verified live: a real bonding-curve sell showed both listed
// nativeTransfers going OUT of the trader, not the actual ~0.86 SOL proceeds) — it only shows up as
// the trader's own account's nativeBalanceChange in accountData. The old code only checked
// tokenTransfers for WSOL, so every PUMP_FUN trade silently recorded zero volume. This also fixes
// the multi-leg issue found in the platform-fee investigation: PUMP_AMM swaps include several small
// fee-recipient tokenTransfers alongside the trader's own leg, and .find() could grab any of them
// depending on array order — this now explicitly matches the leg where the trader is a party.
function extractSwapDetails(tx, targetMint) {
  const trader = tx.feePayer;

  // Target-mint transfer determines trade direction and token amount, same for either trade type.
  const targetTransfer = (tx.tokenTransfers || []).find(t => t.mint === targetMint &&
    (t.fromUserAccount === trader || t.toUserAccount === trader));
  if (!targetTransfer) return null;
  const isSell = targetTransfer.fromUserAccount === trader; // trader gave the token away = sell
  const tokenAmount = targetTransfer.tokenAmount;
  if (!tokenAmount || tokenAmount <= 0) return null;

  // SOL side: try the PUMP_AMM shape first (WSOL tokenTransfer directly involving the trader),
  // fall back to the PUMP_FUN shape (trader's own raw balance change from accountData).
  let solAmount = null;
  const wsolTransfer = (tx.tokenTransfers || []).find(t => t.mint === WSOL_MINT &&
    (t.fromUserAccount === trader || t.toUserAccount === trader));
  if (wsolTransfer) {
    solAmount = wsolTransfer.tokenAmount;
  } else {
    const traderAccount = (tx.accountData || []).find(a => a.account === trader);
    if (traderAccount && typeof traderAccount.nativeBalanceChange === 'number') {
      solAmount = Math.abs(traderAccount.nativeBalanceChange) / 1e9;
    }
  }
  if (solAmount === null || solAmount <= 0) return null;

  return { isSell, tokenAmount, solAmount, pricePerToken: solAmount / tokenAmount };
}

async function pollMint(mint) {
  const w = watchlist.get(mint);
  if (!w) return;
  // Circuit breaker, added 2026-08-05: a mint that keeps returning real HTTP 500s wastes a call
  // every single cycle for no data -- skip it for a cooldown instead of retrying it forever.
  if (w.circuitCooldownUntilCycle && cycleCount < w.circuitCooldownUntilCycle) {
    return;
  }
  const { swaps: newSwaps, incomplete, lastStatus } = await fetchNewSwaps(mint, w.lastSeenSignature);
  if (incomplete) {
    if (lastStatus === 500) {
      w.consecutive500s = (w.consecutive500s || 0) + 1;
      if (w.consecutive500s >= CIRCUIT_BREAKER_500_THRESHOLD) {
        w.circuitCooldownUntilCycle = cycleCount + CIRCUIT_BREAKER_COOLDOWN_CYCLES;
        console.error(`[ledger] circuit breaker: ${mint.slice(0,8)}... hit ${w.consecutive500s} consecutive real 500s, skipping for ${CIRCUIT_BREAKER_COOLDOWN_CYCLES} cycles`);
      }
    }
    // Don't aggregate a partial fetch and don't advance lastSeenSignature — that would either
    // double-count on the next successful poll (if we aggregate now) or silently skip the gap
    // (if we advance the pointer). Skip this cycle entirely; next poll retries from the same point.
    console.error(`[ledger] skipping this poll cycle for ${mint.slice(0,8)}... (incomplete fetch) — will retry from the same point next cycle`);
    return;
  }
  w.consecutive500s = 0; // real success resets the breaker
  if (newSwaps.length) {
    w.lastSeenSignature = newSwaps[0].signature; // newest first from the API
  }

  // aggregate new swaps into hourly buckets
  const bucketMap = {};
  for (const bucket of w.buckets) bucketMap[bucket.periodStartMs] = bucket;
  for (const tx of newSwaps) {
    const ts = tx.timestamp * 1000;
    const start = bucketStart(ts);
    if (!bucketMap[start]) {
      bucketMap[start] = {
        periodStartMs: start, volumeSol: 0, buyVolumeSol: 0, sellVolumeSol: 0,
        closePriceSol: null, closePriceTs: 0, traders: new Set(), swapCount: 0
      };
      w.buckets.push(bucketMap[start]);
    }
    const details = extractSwapDetails(tx, mint);
    if (details) {
      bucketMap[start].volumeSol += details.solAmount;
      if (details.isSell) bucketMap[start].sellVolumeSol += details.solAmount;
      else bucketMap[start].buyVolumeSol += details.solAmount;
      // Track price from the chronologically-latest swap in this bucket — newSwaps arrives
      // newest-first from pagination, so compare timestamps rather than trusting array order.
      if (ts >= bucketMap[start].closePriceTs) {
        bucketMap[start].closePriceSol = details.pricePerToken;
        bucketMap[start].closePriceTs = ts;
      }
    }
    bucketMap[start].traders.add(tx.feePayer);
    bucketMap[start].swapCount++;
  }
  w.buckets.sort((a, b) => a.periodStartMs - b.periodStartMs);

  // trim buckets older than the baseline window to bound memory growth
  const cutoff = Date.now() - BASELINE_WINDOW_HOURS * 3600000;
  w.buckets = w.buckets.filter(b => b.periodStartMs >= cutoff);

  if (!w.buckets.length) { saveState(); return; }

  const latest = w.buckets[w.buckets.length - 1];
  const priorBuckets = w.buckets.slice(0, -1);
  const coveredHours = priorBuckets.length * BUCKET_HOURS;
  const baselineWarmedUp = coveredHours >= BASELINE_WARMUP_HOURS;
  const baselineAvg = priorBuckets.length
    ? priorBuckets.reduce((a, b) => a + b.volumeSol, 0) / priorBuckets.length
    : null;
  const breakoutRatio = (baselineAvg && baselineAvg > 0) ? (latest.volumeSol / baselineAvg) : null;

  // Track the first period this mint ever crosses the 2x entry-gate threshold, so eviction (below) has
  // a fixed reference point matching the same 48h outcome-resolution horizon every backtest in this
  // project uses. Only ever set once — later dips back under 2.0 don't reset it.
  if (breakoutRatio !== null && breakoutRatio > 2.0 && w.breakoutFirstAt === null) {
    w.breakoutFirstAt = latest.periodStartMs;
  }

  let mcapUsd = null;
  let realSolReserves = null;
  try {
    const res = await fetchWithRetry(PUMPFUN_COIN_API + mint, { headers: { 'User-Agent': 'Mozilla/5.0' } }, `mcap ${mint.slice(0,8)}`);
    if (res && res.ok) {
      const d = await res.json();
      mcapUsd = typeof d.usd_market_cap === 'number' ? d.usd_market_cap : null;
      // real_sol_reserves is bonding-curve-only: pump.fun stops reporting it once a token graduates to
      // PumpSwap/Raydium. Confirmed 2026-08-04: null rate is 87.6% at a token's first breakout moment vs
      // 41.6% at other periods -- breakouts frequently coincide with graduation, so sparse data here around
      // entry is expected, not a fetch bug. Don't treat this field as a general liquidity-depth proxy for
      // mature/graduated positions; it's only reliably meaningful pre-graduation.
      realSolReserves = typeof d.real_sol_reserves === 'number' ? d.real_sol_reserves / 1e9 : null;
    }
  } catch (e) {}

  appendLedgerRow({
    mint, symbol: w.symbol, name: w.name,
    period_start_utc: new Date(latest.periodStartMs).toISOString(),
    period_hours: BUCKET_HOURS,
    volume_sol: latest.volumeSol.toFixed(4),
    buy_volume_sol: latest.buyVolumeSol.toFixed(4),
    sell_volume_sol: latest.sellVolumeSol.toFixed(4),
    close_price_sol: latest.closePriceSol !== null ? latest.closePriceSol.toFixed(12) : '',
    distinct_traders: latest.traders.size,
    swap_count: latest.swapCount,
    trailing_baseline_hourly_avg_sol: baselineAvg !== null ? baselineAvg.toFixed(4) : '',
    breakout_ratio: breakoutRatio !== null ? breakoutRatio.toFixed(2) : '',
    baseline_warmed_up: baselineWarmedUp,
    mcap_usd_at_period_end: mcapUsd !== null ? mcapUsd.toFixed(2) : '',
    real_sol_reserves_at_period_end: realSolReserves !== null ? realSolReserves.toFixed(6) : '',
    logged_at_utc: new Date().toISOString()
  });

  // Eviction: once a mint has been past its own 48h+ outcome-resolution window (measured from its
  // first breakout, the same horizon used throughout every backtest in this project) since qualifying,
  // free its watchlist slot so scanWatchlist() can bring in a fresh candidate. Confirmed root cause
  // 2026-08-04: with no eviction, the watchlist filled to its 150-mint cap early and stayed frozen there
  // for the entire ~13-day collection window, capping every model's real sample size regardless of how
  // much time passed. Non-qualifying mints (never crossed 2x) are left alone -- this only evicts mints
  // that already got their outcome recorded.
  if (w.breakoutFirstAt !== null && (Date.now() - w.breakoutFirstAt) >= 48 * 3600000) {
    watchlist.delete(mint);
    console.log(`[ledger] evicted ${mint.slice(0,8)} (${w.symbol}) -- past 48h resolution window, freeing watchlist slot`);
  }

  saveState();
}

// Reentrancy guard: setInterval fires regardless of whether the previous pollAllDue call has
// finished. At the shared rate limiter's pace, a full 150-mint cycle (esp. with backlog pagination)
// can plausibly take longer than POLL_INTERVAL_MS -- without this guard, overlapping calls would
// both restart from the beginning of the mint list, compete for the same rate-limited budget, and
// mints later in the list would never be reached by any invocation (root-caused 2026-08-02: this
// exactly matched the observed pattern of only the first 1-2 mints in the list ever succeeding).
let pollInProgress = false;
let cycleCount = 0; // used by the circuit breaker's cooldown window, added 2026-08-05
async function pollAllDue() {
  if (pollInProgress) {
    console.log('[ledger] previous poll cycle still in progress -- skipping this interval tick, not starting a new overlapping pass');
    return;
  }
  pollInProgress = true;
  cycleCount++;
  try {
    const mints = Array.from(watchlist.keys());
    const cycleStart = Date.now();
    for (const mint of mints) {
      await pollMint(mint); // pacing handled by the shared acquireHeliusSlot() limiter, not a fixed delay here
    }
    console.log(`[ledger] poll cycle complete: ${mints.length} mints processed in ${((Date.now()-cycleStart)/1000).toFixed(1)}s`);
  } finally {
    pollInProgress = false;
  }
}

loadState();
scanWatchlist();
setInterval(scanWatchlist, WATCHLIST_SCAN_INTERVAL_MS);
setInterval(pollAllDue, POLL_INTERVAL_MS);

setInterval(() => {
  const warmed = Array.from(watchlist.values()).filter(w => {
    const coveredHours = Math.max(0, w.buckets.length - 1) * BUCKET_HOURS;
    return coveredHours >= BASELINE_WARMUP_HOURS;
  }).length;
  console.log(`[ledger] status: watching=${watchlist.size} baseline_warmed_up=${warmed}`);
}, 15 * 60 * 1000);

console.log('[ledger] DRY RUN — no wallet, no signing, no execution.');
console.log('[ledger] maturity threshold:', MATURITY_THRESHOLD_HOURS, 'h | watchlist cap:', MAX_WATCHLIST_SIZE);
console.log('[ledger] poll interval:', POLL_INTERVAL_MS/60000, 'min | bucket:', BUCKET_HOURS, 'h | baseline warmup:', BASELINE_WARMUP_HOURS, 'h over', BASELINE_WINDOW_HOURS/24, 'day window');
