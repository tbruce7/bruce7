// Dry-run pump.fun new-token detector + tiered health-check + hypothetical sizing logger.
// NO wallet, NO signing, NO trade execution. Read-only: websocket listen + REST re-checks + CSV logging.
//
// Sizing rule source: D3MuDmrs cluster analysis, n=50 matched positions.
//   suggested_size_usd = current_mcap_usd * SIZE_RATIO_MEDIAN
//   (bounds logged too: SIZE_RATIO_P25 / SIZE_RATIO_P75, measured not guessed)
//
// Tiered re-check plan (see conversation for volume math):
//   Tier 1 ("triage"): every TIER1_INTERVAL_MS, TIER1_CHECKS times, starting right after detection.
//     If mcap hasn't moved by TIER1_SURVIVAL_PCT by the end of Tier 1 -> status=dead_early, stop.
//   Tier 2 ("tracking"): promoted tokens get checked every TIER2_INTERVAL_MS for TIER2_DURATION_MS.

const fs = require('fs');
const path = require('path');
const { ensureCsvSchema } = require('./csv_schema_guard');

const LOG_DIR = path.join(__dirname, 'logs');
if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });
const LOG_FILE = path.join(LOG_DIR, `detector_${new Date().toISOString().slice(0,10)}.csv`);

// Single source of truth for the CSV schema — appendCsvRow builds each line from this array,
// so a column can't drift between "what the header says" and "what actually gets written."
const CSV_COLUMNS = ['mint', 'symbol', 'name', 'creator', 'status', 'check_type', 'check_num',
  'seconds_since_creation', 'mcap_usd', 'mcap_change_pct_since_first', 'suggested_size_usd_median',
  'suggested_size_usd_p25', 'suggested_size_usd_p75', 'real_sol_reserves', 'creator_launch_count',
  'logged_at_utc'];

// Catches the header/row mismatch that's happened twice before (manually fixed both times) —
// if today's file already exists with an older/different header, normalize it now, automatically.
ensureCsvSchema(LOG_FILE, CSV_COLUMNS, '[detector]');

if (!fs.existsSync(LOG_FILE)) fs.writeFileSync(LOG_FILE, CSV_COLUMNS.join(',') + '\n');

// ---- Tunable constants (measured where noted, guessed where flagged) ----
const SIZE_RATIO_MEDIAN = 0.00976; // measured: median position_size / entry_mcap from D3MuDmrs, n=50
const SIZE_RATIO_P25 = 0.0051;     // measured: 25th percentile
const SIZE_RATIO_P75 = 0.0131;     // measured: 75th percentile

const TIER1_INTERVAL_MS = 3 * 60 * 1000;   // every 3 min
const TIER1_CHECKS = 5;                     // 5 checks = 15 min triage window
const TIER1_SURVIVAL_PCT = 10;              // GUESSED, not measured — needs tuning after real data. Mcap must move >10% from first reading to survive triage.

const TIER2_INTERVAL_MS = 10 * 60 * 1000;  // every 10 min
const TIER2_DURATION_MS = 5 * 60 * 60 * 1000; // for 5 hours

const PUMPFUN_API = 'https://frontend-api-v3.pump.fun/coins/';
const REST_TIMEOUT_MS = 10000;
const FIRST_CHECK_DELAY_MS = 8000;        // measured: t=0 queries fail ~90% of the time (indexing lag)

// Ported from mature_ledger.js (see conversation) — confirmed live that detector.js was taking the
// hardest hit from pump.fun rate-limiting tonight (85%+ REST failure rate) because it only ever
// retried once, while mature_ledger.js's 4-attempt backoff held up under the same load. Same
// constants, same shape: retry on 429 specifically, exponential backoff, log loudly on exhaustion
// rather than silently treating a rate-limit as "fetch failed, move on."
const MAX_OTHER_RETRIES = 4;
const OTHER_RETRY_BASE_DELAY_MS = 4000;

// 429s from this endpoint can escalate from a soft/probabilistic rate-limit into a hard
// Cloudflare block (confirmed live: HTTP 429, Cloudflare error 1015, with a `retry-after` header
// specifying an actual cooldown — observed at 183s) that the old short backoff (max ~16s across
// 4 attempts) could never outlast; every retry within that window was a guaranteed second failure.
// Rate-limited failures now respect the server's actual `retry-after` value and are capped at a
// separate, much smaller retry budget (2 attempts) — a 183s wait retried 4 times would be 12+
// minutes on one mint, which isn't worth it; if still blocked after 2 respectful waits, give up
// and move on, same as before. Non-429 failures (timeouts, network errors) keep the original
// short-backoff behavior since those aren't a timed lockout.
const MAX_RATE_LIMIT_RETRIES = 2;
const DEFAULT_RATE_LIMIT_BACKOFF_MS = 60000;
const MAX_RATE_LIMIT_BACKOFF_MS = 300000;

// in-memory registry: mint -> { symbol, name, creator, createdAt, firstMcap, checks: [] }
const watching = new Map();
let detectedCount = 0, tier1SurvivedCount = 0, tier1DeadCount = 0, restCallCount = 0, restErrorCount = 0, duplicateSkippedCount = 0;

// Duplicate/copycat filtering: skip re-tracking (and the REST calls that go with it) when the
// same creator relaunches the same name. Investigated first (see conversation) — name alone
// isn't a safe key, ~32% of same-name repeats come from genuinely different creators. Key is
// name+creator together, checked BEFORE the first Tier-1 REST call so the point (saving API
// calls) is actually achieved, not just labeled after the fact.
const seenNameCreator = new Set();
// Tracked regardless of the filter above, so the "one wallet, many rotating names" spam pattern
// (found in the investigation: e.g. one creator launching 180 distinct names) stays visible even
// though it isn't caught by the name+creator dedupe key.
const creatorLaunchCounts = new Map();

function appendCsvRow(row) {
  const esc = v => `"${String(v ?? '').replace(/"/g,'""')}"`;
  const line = CSV_COLUMNS.map(col => esc(row[col])).join(',') + '\n';
  fs.appendFileSync(LOG_FILE, line);
}

// Captures real_sol_reserves alongside mcap — the pump.fun API response already includes it
// (confirmed via a live fetch, see conversation), it just wasn't being read before. Logged
// starting at the earliest possible check (detection/first Tier-1 reading) so early-liquidity
// can eventually be tested as its own hypothesis, separate from the post-Tier-2 liquidity finding
// already tested (liquidity present only at the ~5h checkpoint was a real but backwards-looking
// signal — this is about liquidity BEFORE Tier-2 promotion is even decided).
async function fetchCoinDataOnce(mint) {
  restCallCount++;
  try {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), REST_TIMEOUT_MS);
    const res = await fetch(PUMPFUN_API + mint, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: controller.signal });
    clearTimeout(t);
    if (!res.ok) {
      restErrorCount++;
      let retryAfterMs = null;
      const retryAfterHeader = res.headers.get('retry-after');
      if (retryAfterHeader) {
        const parsedSeconds = Number(retryAfterHeader);
        if (Number.isFinite(parsedSeconds) && parsedSeconds > 0) {
          retryAfterMs = Math.min(parsedSeconds * 1000, MAX_RATE_LIMIT_BACKOFF_MS);
        }
      }
      return { failed: true, status: res.status, retryAfterMs };
    }
    const d = await res.json();
    return {
      failed: false,
      mcapUsd: typeof d.usd_market_cap === 'number' ? d.usd_market_cap : null,
      realSolReserves: typeof d.real_sol_reserves === 'number' ? d.real_sol_reserves / 1e9 : null
    };
  } catch (e) {
    restErrorCount++;
    return { failed: true, status: null, retryAfterMs: null };
  }
}

// Two independent retry budgets — see constants above for why 429s are handled separately from
// everything else.
async function fetchCoinData(mint) {
  let rateLimitAttempts = 0;
  let otherAttempts = 0;
  while (true) {
    const result = await fetchCoinDataOnce(mint);
    if (!result.failed) return { mcapUsd: result.mcapUsd, realSolReserves: result.realSolReserves };

    if (result.status === 429) {
      rateLimitAttempts++;
      if (rateLimitAttempts >= MAX_RATE_LIMIT_RETRIES) {
        console.error(`[detector] gave up on ${mint.slice(0,8)}... after ${rateLimitAttempts} rate-limit retries (status: 429, respected retry-after)`);
        return null;
      }
      const waitMs = result.retryAfterMs ?? DEFAULT_RATE_LIMIT_BACKOFF_MS;
      console.error(`[detector] rate-limited on ${mint.slice(0,8)}... waiting ${Math.round(waitMs / 1000)}s before retry ${rateLimitAttempts}/${MAX_RATE_LIMIT_RETRIES}`);
      await new Promise(r => setTimeout(r, waitMs));
    } else {
      otherAttempts++;
      if (otherAttempts >= MAX_OTHER_RETRIES) {
        console.error(`[detector] gave up on ${mint.slice(0,8)}... after ${otherAttempts} attempts (status: ${result.status ?? 'no response'})`);
        return null;
      }
      await new Promise(r => setTimeout(r, OTHER_RETRY_BASE_DELAY_MS * otherAttempts));
    }
  }
}

function logCheck(mint, checkType, checkNum, mcapUsd, realSolReserves) {
  const w = watching.get(mint);
  if (!w) return;
  const now = Date.now();
  const secondsSinceCreation = Math.round((now - w.createdAt) / 1000);
  // Baseline is the first Tier-1 check (~3min post-creation), not the detection-time (t+8s) read —
  // the t+8s pump.fun reading was found to be noisy/transient (bonding-curve-init artifact),
  // which was inflating the apparent survival rate against a bogus baseline.
  if (w.firstMcap === null && checkType === 'tier1' && mcapUsd !== null) w.firstMcap = mcapUsd;
  const changePct = (w.firstMcap && mcapUsd !== null) ? ((mcapUsd - w.firstMcap) / w.firstMcap * 100) : null;

  const row = {
    mint, symbol: w.symbol, name: w.name, creator: w.creator, status: w.status,
    check_type: checkType, check_num: checkNum,
    seconds_since_creation: secondsSinceCreation,
    mcap_usd: mcapUsd !== null ? mcapUsd.toFixed(2) : 'FETCH_FAILED',
    mcap_change_pct_since_first: changePct !== null ? changePct.toFixed(1) : '',
    suggested_size_usd_median: mcapUsd !== null ? (mcapUsd * SIZE_RATIO_MEDIAN).toFixed(2) : '',
    suggested_size_usd_p25: mcapUsd !== null ? (mcapUsd * SIZE_RATIO_P25).toFixed(2) : '',
    suggested_size_usd_p75: mcapUsd !== null ? (mcapUsd * SIZE_RATIO_P75).toFixed(2) : '',
    real_sol_reserves: realSolReserves !== null && realSolReserves !== undefined ? realSolReserves.toFixed(4) : '',
    creator_launch_count: creatorLaunchCounts.get(w.creator) || 1,
    logged_at_utc: new Date(now).toISOString()
  };
  appendCsvRow(row);
  w.checks.push({ mcapUsd, checkType, at: now });
  return { mcapUsd, changePct };
}

async function runTier1(mint) {
  const w = watching.get(mint);
  if (!w) return;
  for (let i = 1; i <= TIER1_CHECKS; i++) {
    await new Promise(r => setTimeout(r, TIER1_INTERVAL_MS));
    if (!watching.has(mint)) return; // could've been dropped
    const data = await fetchCoinData(mint);
    const mcapUsd = data ? data.mcapUsd : null;
    const realSolReserves = data ? data.realSolReserves : null;

    if (i === TIER1_CHECKS) {
      // Decide status BEFORE logging the final row, so the CSV actually records the
      // terminal decision instead of the stale pre-decision status.
      const secondsSinceCreation = Math.round((Date.now() - w.createdAt) / 1000);
      const changePct = (w.firstMcap && mcapUsd !== null) ? ((mcapUsd - w.firstMcap) / w.firstMcap * 100) : null;
      const survived = changePct !== null && Math.abs(changePct) >= TIER1_SURVIVAL_PCT;
      w.status = survived ? 'tier2_tracking' : 'dead_early';
      logCheck(mint, 'tier1', i, mcapUsd, realSolReserves);
      if (survived) { tier1SurvivedCount++; runTier2(mint); }
      else { tier1DeadCount++; watching.delete(mint); } // stop tracking, free memory
    } else {
      logCheck(mint, 'tier1', i, mcapUsd, realSolReserves);
    }
  }
}

async function runTier2(mint) {
  const w = watching.get(mint);
  if (!w) return;
  const endAt = Date.now() + TIER2_DURATION_MS;
  let checkNum = 0;
  while (Date.now() < endAt && watching.has(mint)) {
    await new Promise(r => setTimeout(r, TIER2_INTERVAL_MS));
    if (!watching.has(mint)) return;
    checkNum++;
    const data = await fetchCoinData(mint);
    logCheck(mint, 'tier2', checkNum, data ? data.mcapUsd : null, data ? data.realSolReserves : null);
  }
  const w2 = watching.get(mint);
  if (w2) { w2.status = 'tier2_complete'; watching.delete(mint); } // done tracking, free memory
}

function connect() {
  const ws = new WebSocket('wss://pumpportal.fun/api/data');

  ws.onopen = () => {
    console.log('[detector] connected, subscribing to new-token events...');
    ws.send(JSON.stringify({ method: 'subscribeNewToken' }));
  };

  ws.onmessage = async (event) => {
    let data;
    try { data = JSON.parse(event.data); } catch { return; }
    if (data.message) { console.log('[detector]', data.message); return; } // subscription ack
    if (data.txType !== 'create') return;

    const mint = data.mint;
    if (watching.has(mint)) return; // dedupe
    // Sanity filter: real pump.fun launches have vanity mint addresses ending in "pump".
    // Caught in smoke test: a "create" event came through for USDC's real mint address
    // (EPjFWdd5...), which is not a pump.fun token at all and produced a nonsensical
    // $69B "market cap" when queried. This filter would have skipped it.
    if (!mint.endsWith('pump')) {
      console.log('[detector] skipping non-pump.fun-shaped mint:', mint);
      return;
    }
    detectedCount++;

    const name = data.name, creator = data.traderPublicKey;
    creatorLaunchCounts.set(creator, (creatorLaunchCounts.get(creator) || 0) + 1);

    // Duplicate check runs here, before any REST call — that's the entire point (save the
    // API call), not just labeling it after fetching.
    const dedupeKey = name + '|' + creator;
    if (seenNameCreator.has(dedupeKey)) {
      duplicateSkippedCount++;
      appendCsvRow({
        mint, symbol: data.symbol, name, creator, status: 'duplicate_skipped',
        check_type: 'detection', check_num: 0, seconds_since_creation: 0,
        mcap_usd: '', mcap_change_pct_since_first: '',
        suggested_size_usd_median: '', suggested_size_usd_p25: '', suggested_size_usd_p75: '',
        real_sol_reserves: '', creator_launch_count: creatorLaunchCounts.get(creator),
        logged_at_utc: new Date().toISOString()
      });
      return; // no Tier-1/Tier-2 tracking, no REST call
    }
    seenNameCreator.add(dedupeKey);

    watching.set(mint, {
      symbol: data.symbol, name, creator,
      createdAt: Date.now(), firstMcap: null, status: 'watching', checks: []
    });

    // First check: pump.fun's REST API lags the websocket event by a few seconds
    // (confirmed in smoke test: querying at t=0 failed ~90% of the time). Wait before
    // the first lookup instead of querying immediately. The old manual one-retry-on-null here
    // is now redundant — fetchCoinData retries internally (4 attempts, backoff) for every call
    // site, not just this one.
    await new Promise(r => setTimeout(r, FIRST_CHECK_DELAY_MS));
    const coinData = await fetchCoinData(mint);
    logCheck(mint, 'detection', 0, coinData ? coinData.mcapUsd : null, coinData ? coinData.realSolReserves : null);

    runTier1(mint);
  };

  ws.onerror = (err) => console.error('[detector] WS error:', err.message || err);
  ws.onclose = (e) => {
    console.log('[detector] WS closed, code:', e.code, '- reconnecting in 5s...');
    setTimeout(connect, 5000);
  };
}

// status line every 5 min so this is observable without tailing the CSV
setInterval(() => {
  console.log(`[detector] status: detected=${detectedCount} duplicate_skipped=${duplicateSkippedCount} tier1_survived=${tier1SurvivedCount} dead_early=${tier1DeadCount} currently_watching=${watching.size} rest_calls=${restCallCount} rest_errors=${restErrorCount}`);
}, 5 * 60 * 1000);

console.log('[detector] DRY RUN — no wallet, no signing, no execution. Logging to:', LOG_FILE);
console.log('[detector] Tier1:', TIER1_CHECKS, 'checks every', TIER1_INTERVAL_MS/60000, 'min | Tier2:', TIER2_DURATION_MS/3600000, 'hrs every', TIER2_INTERVAL_MS/60000, 'min');
connect();
