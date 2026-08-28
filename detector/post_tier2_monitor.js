// Post-Tier-2 health monitor. Dry-run only — no wallet, no signing, no execution.
// Separate process from detector.js on purpose (see conversation): keeps detector.js's
// memory-bounding design intact, and survives a crash in either process independently.
// Discovers newly-completed Tier-2 tokens by reading detector.js's own CSV logs — does not
// share detector.js's in-memory state, so it isn't lost if detector.js restarts or dies.
//
// Tier-2 promotion is used as a stand-in "entry point" here (no real entry filter exists yet —
// see conversation). This validates exit/health logic independent of entry quality.

const fs = require('fs');
const path = require('path');
const { ensureCsvSchema } = require('./csv_schema_guard');

const DETECTOR_LOG_DIR = path.join(__dirname, 'logs');
const MONITOR_LOG_DIR = path.join(__dirname, 'logs');
const STATE_FILE = path.join(__dirname, 'post_tier2_state.json');
const MONITOR_LOG_FILE = () => path.join(MONITOR_LOG_DIR, `post_tier2_${new Date().toISOString().slice(0,10)}.csv`);

// Single source of truth for the CSV schema — appendMonitorRow builds each line from this array.
const MONITOR_CSV_COLUMNS = ['mint', 'symbol', 'name', 'creator', 'monitor_status', 'mcap_usd',
  'real_sol_reserves', 'is_mayhem_variant', 'liquidity_floor_met', 'bonding_curve_complete',
  'mcap_at_promotion_usd', 'mcap_change_pct_since_promotion', 'peak_mcap_usd', 'peak_at_utc',
  'peak_is_approximated', 'pct_captured_relative_to_peak', 'decline_streak', 'hours_since_promotion',
  'trigger_reason', 'logged_at_utc'];

// Catches the same header/row mismatch already hit twice on this file and detector.js's —
// normalizes today's file automatically at startup if it exists with an older/different header.
ensureCsvSchema(MONITOR_LOG_FILE(), MONITOR_CSV_COLUMNS, '[monitor]');

// ---- Tunable constants ----
const HANDOFF_TIER2_DURATION_MS = 5 * 60 * 60 * 1000; // must match detector.js TIER2_DURATION_MS
const HANDOFF_SAFETY_MARGIN_MS = 10 * 60 * 1000;      // treat as complete once within one Tier2 interval of full duration
const SCAN_INTERVAL_MS = 15 * 60 * 1000;               // how often to rescan detector CSVs for newly-completed tokens

const CHECK_INTERVAL_MS = 60 * 60 * 1000;              // hourly health checks (tunable)
const REDUCED_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;  // post-trigger slow-poll rate, not fully abandoned (tunable)

const COLLAPSE_FLOOR_USD = 2000;                        // hard collapse floor (tunable)
const DECLINE_STREAK_REQUIRED = 3;                       // consecutive declining checks required to trigger (tunable)
const STAGNATION_TIMEOUT_MS = 9 * 60 * 60 * 1000;        // 9h, middle of the 6-12h spec range (tunable)
const STAGNATION_MEANINGFUL_CHANGE_PCT = 10;             // below this = "no meaningful growth", for stagnation purposes (tunable)

// Liquidity floor (tunable): below this, a mcap reading is real bonding-curve math but not a
// realizable exit value — confirmed systemic via the ALIENBRAIN case (see conversation): 89% of
// stale-bucket exit triggers had real_sol_reserves under this floor, vs 0% of collapsed triggers
// showing the same divergence (collapsed tokens' reserves and mcap crash together consistently,
// so no correction needed there). 0.5-1 SOL was the suggested starting range; 0.5 cleanly
// separates a small "real liquidity" tail from the near-zero mass in the measured distribution.
const LIQUIDITY_FLOOR_SOL = 0.5;

// Take-profit trailing stop (tunable): starting point is -35%, the middle of the -30% to -40%
// range the retrospective sweep supported (see conversation) — not a resolved optimum, the sweep
// explicitly couldn't distinguish -30% from -50% with n=87, this is a starting point to forward-
// test, not a final answer. Tracks each token's running peak mcap since promotion; fires when
// current mcap has fallen this far off that peak. Independent of collapse/stale — a real winner
// well above its promotion baseline can still hit this.
const TRAILING_STOP_PCT = 35;

const PUMPFUN_API = 'https://frontend-api-v3.pump.fun/coins/';
const REST_TIMEOUT_MS = 10000; // matches detector.js
const RETRY_DELAY_MS = 7000;   // matches detector.js's FIRST_CHECK_RETRY_DELAY_MS

// mint -> { symbol, name, creator, mcapAtPromotion, promotedAt, status, declineStreak,
//           lastMeaningfulChangeAt, lastMcap, checkIntervalMs, peakMcap, peakAt }
let monitoring = new Map();
let lastScanTimes = {}; // filename -> mtimeMs already scanned up through

function loadState() {
  if (!fs.existsSync(STATE_FILE)) return;
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    monitoring = new Map(raw.monitoring || []);
    lastScanTimes = raw.lastScanTimes || {};
    console.log('[monitor] resumed state:', monitoring.size, 'tokens under monitoring');

    // Migration: tokens persisted before the take-profit feature existed have no peakMcap/peakAt.
    // Best available fallback (real historical peak isn't in state, only in the CSV) is the higher
    // of their known mcapAtPromotion/lastMcap — logged explicitly since it's an approximation, not
    // a hard fact, and could understate a real peak that happened between checks in the old data.
    let migrated = 0;
    for (const [, m] of monitoring) {
      if (m.peakMcap === undefined) {
        m.peakMcap = Math.max(m.mcapAtPromotion || 0, m.lastMcap || 0);
        m.peakAt = Date.now();
        m.peakIsApproximated = true; // stays true until a live check observes a real mcap exceeding this guess
        migrated++;
      }
    }
    // Second pass: tokens migrated in an EARLIER restart already have peakMcap set (so the check
    // above skips them), but predate the peak_is_approximated field itself — without this they'd
    // silently end up with peakIsApproximated=undefined instead of the true=approximated they
    // actually are. Any token with an unset flag is, by construction, one we can't prove was
    // purely observed, so it's tagged approximated rather than left ambiguous.
    let flagBackfilled = 0;
    for (const [, m] of monitoring) {
      if (m.peakIsApproximated === undefined) {
        m.peakIsApproximated = true;
        flagBackfilled++;
      }
    }
    if (migrated > 0) {
      console.log(`[monitor] migrated ${migrated} tokens from before the take-profit feature — peakMcap approximated from mcapAtPromotion/lastMcap, not their true historical peak`);
    }
    if (flagBackfilled > 0) {
      console.log(`[monitor] backfilled peak_is_approximated=true on ${flagBackfilled} tokens from an earlier migration that predates this field`);
    }
    if (migrated > 0 || flagBackfilled > 0) saveState();
  } catch (e) {
    console.error('[monitor] failed to load state, starting fresh:', e.message);
  }
}

function saveState() {
  const raw = { monitoring: Array.from(monitoring.entries()), lastScanTimes };
  fs.writeFileSync(STATE_FILE, JSON.stringify(raw));
}

function appendMonitorRow(row) {
  const esc = v => `"${String(v ?? '').replace(/"/g,'""')}"`;
  const file = MONITOR_LOG_FILE();
  if (!fs.existsSync(file)) fs.writeFileSync(file, MONITOR_CSV_COLUMNS.join(',') + '\n');
  const line = MONITOR_CSV_COLUMNS.map(col => esc(row[col])).join(',') + '\n';
  fs.appendFileSync(file, line);
}

function parseCSV(text) {
  const rows = []; let row = [], field = '', inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') { if (text[i+1] === '"') { field += '"'; i++; } else inQuotes = false; }
      else field += c;
    } else {
      if (c === '"') inQuotes = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n') { row.push(field); field = ''; rows.push(row); row = []; }
      else if (c === '\r') {}
      else field += c;
    }
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows;
}

// Scan detector.js's CSV logs for tokens whose Tier-2 window has run to completion, and pick up
// any we're not already monitoring. Handoff is time-based (see conversation: Tier-2's loop exits
// on a while(Date.now()<endAt) condition, not a fixed check count, so check_num alone isn't a
// reliable completion signal).
function scanForHandoffs() {
  if (!fs.existsSync(DETECTOR_LOG_DIR)) return;
  const files = fs.readdirSync(DETECTOR_LOG_DIR).filter(f => /^detector_\d{4}-\d{2}-\d{2}\.csv$/.test(f));
  let newlyPicked = 0;

  for (const file of files) {
    const full = path.join(DETECTOR_LOG_DIR, file);
    const stat = fs.statSync(full);
    if (lastScanTimes[file] && stat.mtimeMs <= lastScanTimes[file]) continue; // unchanged since last scan

    let text;
    try { text = fs.readFileSync(full, 'utf8'); } catch (e) { continue; }
    const all = parseCSV(text);
    if (all.length < 2) { lastScanTimes[file] = stat.mtimeMs; continue; }
    const header = all[0];
    const idx = {};
    header.forEach((h, i) => idx[h] = i);
    // Only files with the fixed 15-col schema carry creator_launch_count / are post-fix; older
    // 14-col rows are skipped here rather than silently misread (see earlier schema mismatch).
    if (idx.mcap_usd === undefined || idx.check_type === undefined) { lastScanTimes[file] = stat.mtimeMs; continue; }

    const byMint = {};
    for (let i = 1; i < all.length; i++) {
      const r = all[i];
      if (r.length !== header.length) continue;
      const mint = r[idx.mint];
      if (!byMint[mint]) byMint[mint] = [];
      byMint[mint].push(r);
    }

    for (const mint of Object.keys(byMint)) {
      if (monitoring.has(mint)) continue;
      const rows = byMint[mint];
      const tier2Rows = rows.filter(r => r[idx.check_type] === 'tier2');
      if (!tier2Rows.length) continue;
      const lastT2 = tier2Rows.reduce((a, b) =>
        parseInt(a[idx.check_num]) > parseInt(b[idx.check_num]) ? a : b);
      const secondsSinceCreation = parseInt(lastT2[idx.seconds_since_creation]);
      if (isNaN(secondsSinceCreation)) continue;
      const elapsedSinceFirstT2Ms = secondsSinceCreation * 1000;
      if (elapsedSinceFirstT2Ms < HANDOFF_TIER2_DURATION_MS - HANDOFF_SAFETY_MARGIN_MS) continue; // Tier2 window not done yet

      // Promotion mcap = the first Tier-1 check's mcap (detector.js's firstMcap baseline),
      // i.e. the earliest row for this mint with a valid mcap_usd, used as the hypothetical entry price.
      const withMcap = rows.filter(r => r[idx.mcap_usd] && r[idx.mcap_usd] !== 'FETCH_FAILED');
      if (!withMcap.length) continue;
      const firstValid = withMcap.reduce((a, b) =>
        parseInt(a[idx.seconds_since_creation]) < parseInt(b[idx.seconds_since_creation]) ? a : b);
      const mcapAtPromotion = parseFloat(firstValid[idx.mcap_usd]);
      if (isNaN(mcapAtPromotion) || mcapAtPromotion <= 0) continue;

      monitoring.set(mint, {
        symbol: lastT2[idx.symbol], name: lastT2[idx.name], creator: lastT2[idx.creator],
        mcapAtPromotion, promotedAt: Date.now(), status: 'healthy',
        declineStreak: 0, lastMeaningfulChangeAt: Date.now(), lastMcap: mcapAtPromotion,
        peakMcap: mcapAtPromotion, peakAt: Date.now(), peakIsApproximated: false, // mcapAtPromotion is itself a real observed reading, not a guess
        checkIntervalMs: CHECK_INTERVAL_MS, nextCheckAt: Date.now() // check immediately on handoff
      });
      newlyPicked++;
    }
    lastScanTimes[file] = stat.mtimeMs;
  }

  if (newlyPicked > 0) {
    console.log(`[monitor] picked up ${newlyPicked} newly-completed Tier-2 tokens (now monitoring ${monitoring.size})`);
    saveState();
  }
}

async function fetchCoinDataOnce(mint) {
  try {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), REST_TIMEOUT_MS);
    const res = await fetch(PUMPFUN_API + mint, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: controller.signal });
    clearTimeout(t);
    if (!res.ok) return null;
    const d = await res.json();
    return {
      mcapUsd: typeof d.usd_market_cap === 'number' ? d.usd_market_cap : null,
      realSolReserves: typeof d.real_sol_reserves === 'number' ? d.real_sol_reserves / 1e9 : null,
      complete: !!d.complete,
      // Confirmed live (see conversation): Mayhem-variant tokens' real_sol_reserves has no
      // consistent relationship to standard bonding-curve tokens' — offsets ranged 0.02 to 45.52
      // SOL across a sample with no fixed multiplier, and the raw value is frequently a placeholder
      // (literally 1 lamport) regardless of the token's actual state. Not a scale difference to
      // correct numerically — a different product mechanic (auto-completes on a timer) where this
      // field isn't a liquidity signal at all. Detected here, not rescaled.
      isMayhemVariant: !!(d.mayhem_state !== undefined || (d.mayhem && d.mayhem.state !== undefined))
    };
  } catch (e) {
    return null;
  }
}

// Same one-retry-after-delay shape detector.js uses at detection time (detector.js:202-207) —
// ported here because the monitor's checks were failing ~32% of the time, unlike detector.js's
// own Tier-1/Tier-2 checks which have no retry at all and don't need one (indexing lag is a
// new-token problem; these are hours-old tokens, so a generic retry is the right shape here).
async function fetchCoinData(mint) {
  let data = await fetchCoinDataOnce(mint);
  if (data === null || data.mcapUsd === null) {
    await new Promise(r => setTimeout(r, RETRY_DELAY_MS));
    data = await fetchCoinDataOnce(mint);
  }
  return data;
}

async function checkToken(mint) {
  const m = monitoring.get(mint);
  if (!m) return;

  const data = await fetchCoinData(mint);
  const now = Date.now();
  const hoursSincePromotion = (now - m.promotedAt) / 3600000;

  if (!data || data.mcapUsd === null) {
    // Fetch failure: log it plainly, don't let a transient API miss masquerade as a real decline.
    appendMonitorRow({
      mint, symbol: m.symbol, name: m.name, creator: m.creator, monitor_status: m.status,
      mcap_usd: 'FETCH_FAILED', real_sol_reserves: '', is_mayhem_variant: '', liquidity_floor_met: '',
      bonding_curve_complete: '',
      mcap_at_promotion_usd: m.mcapAtPromotion.toFixed(2), mcap_change_pct_since_promotion: '',
      peak_mcap_usd: m.peakMcap.toFixed(2), peak_at_utc: new Date(m.peakAt).toISOString(),
      peak_is_approximated: m.peakIsApproximated, pct_captured_relative_to_peak: '',
      decline_streak: m.declineStreak, hours_since_promotion: hoursSincePromotion.toFixed(2),
      trigger_reason: '', logged_at_utc: new Date(now).toISOString()
    });
    return;
  }

  // Confirmed via the ALIENBRAIN case (see conversation): a mcap reading can be real bonding-
  // curve math with virtually no tradeable liquidity behind it (real_sol_reserves near zero) —
  // 89% of stale-bucket exit triggers showed this, vs collapsed triggers which don't (mcap and
  // reserves crash together there, no divergence). Flagged on every row, not just at trigger, so
  // it's usable for retrospective filtering the same way it was just used manually.
  //
  // Mayhem-variant tokens are excluded from this numeric comparison entirely (see conversation) —
  // real_sol_reserves has no consistent scale relationship to standard tokens for this variant
  // (checked live: offsets ranged 0.02-45.52 SOL, no fixed multiplier; the raw value is frequently
  // a placeholder regardless of real state). Treated as unverifiable, same conservative default as
  // an unknown/null reading (liquidityFloorMet=false), not numerically rescaled — the data didn't
  // support building a Mayhem-specific threshold or ratio.
  const liquidityFloorMet = !data.isMayhemVariant &&
    data.realSolReserves !== null && data.realSolReserves >= LIQUIDITY_FLOOR_SOL;

  const changePctSincePromotion = ((data.mcapUsd - m.mcapAtPromotion) / m.mcapAtPromotion) * 100;
  const isDeclining = data.mcapUsd < m.lastMcap;
  m.declineStreak = isDeclining ? m.declineStreak + 1 : 0;

  const changeSinceLastCheckPct = m.lastMcap > 0 ? Math.abs((data.mcapUsd - m.lastMcap) / m.lastMcap * 100) : 0;
  if (changeSinceLastCheckPct >= STAGNATION_MEANINGFUL_CHANGE_PCT) m.lastMeaningfulChangeAt = now;

  // Peak tracking only advances on liquidity-floor-met readings — same reasoning as the stale/
  // collapsed guard (see conversation): a phantom near-zero-liquidity spike shouldn't become the
  // "peak" a trailing stop measures drawdown against.
  if (liquidityFloorMet && data.mcapUsd > m.peakMcap) {
    m.peakMcap = data.mcapUsd;
    m.peakAt = now;
    m.peakIsApproximated = false; // a real observation now exceeds any migration guess — no longer approximated
  }
  const pctCapturedRelativeToPeak = m.peakMcap > 0 ? (data.mcapUsd / m.peakMcap * 100) : null;

  let triggerReason = '';
  let newStatus = m.status;
  const TERMINAL_STATUSES = ['collapsed', 'stale', 'take_profit_triggered'];

  // Only re-evaluate triggers for tokens not already terminal-flagged, to avoid re-triggering
  // noise once a token has already hit collapse/stale/take-profit. Take-profit is checked first —
  // it's independent of collapse/stale (a real winner can still be well above baseline when it
  // fires) and whichever condition is true first wins; once take-profit fires there's no need to
  // keep evaluating collapse/stale for this token.
  if (!TERMINAL_STATUSES.includes(m.status)) {
    const drawdownFromPeakPct = m.peakMcap > 0 ? ((m.peakMcap - data.mcapUsd) / m.peakMcap * 100) : 0;
    const takeProfitHit = liquidityFloorMet && drawdownFromPeakPct >= TRAILING_STOP_PCT;

    const hardFloorHit = data.mcapUsd < COLLAPSE_FLOOR_USD;
    const sustainedDecline = m.declineStreak >= DECLINE_STREAK_REQUIRED;

    if (takeProfitHit) {
      newStatus = 'take_profit_triggered';
      triggerReason = `trailing stop: mcap $${data.mcapUsd.toFixed(2)} is ${drawdownFromPeakPct.toFixed(1)}% off peak $${m.peakMcap.toFixed(2)} (peak at ${new Date(m.peakAt).toISOString()}), captured ${pctCapturedRelativeToPeak.toFixed(1)}% of peak, ${changePctSincePromotion >= 0 ? '+' : ''}${changePctSincePromotion.toFixed(1)}% vs promotion baseline`;
    } else if (hardFloorHit && sustainedDecline) {
      newStatus = 'collapsed';
      triggerReason = `mcap $${data.mcapUsd.toFixed(2)} < floor $${COLLAPSE_FLOOR_USD} after ${m.declineStreak} consecutive declining checks`;
    } else if ((now - m.lastMeaningfulChangeAt) >= STAGNATION_TIMEOUT_MS) {
      newStatus = 'stale';
      triggerReason = `no move >= ${STAGNATION_MEANINGFUL_CHANGE_PCT}% for ${(STAGNATION_TIMEOUT_MS/3600000).toFixed(1)}h`;
      if (data.isMayhemVariant) {
        triggerReason += ` | MAYHEM VARIANT: real_sol_reserves not comparable to standard tokens, liquidity unverifiable (not scored as low-liquidity)`;
      } else if (!liquidityFloorMet) {
        triggerReason += ` | LOW LIQUIDITY (real_sol_reserves=${data.realSolReserves !== null ? data.realSolReserves.toFixed(4) : 'null'} < ${LIQUIDITY_FLOOR_SOL} SOL floor): mcap reading is real curve math but not a realistically tradeable exit value`;
      }
    } else if (isDeclining) {
      newStatus = 'declining';
    } else {
      newStatus = 'healthy';
    }
  }

  const justTriggered = TERMINAL_STATUSES.includes(newStatus) && m.status !== newStatus;
  m.status = newStatus;
  m.lastMcap = data.mcapUsd;

  appendMonitorRow({
    mint, symbol: m.symbol, name: m.name, creator: m.creator, monitor_status: m.status,
    mcap_usd: data.mcapUsd.toFixed(2),
    real_sol_reserves: data.realSolReserves !== null ? data.realSolReserves.toFixed(4) : '',
    is_mayhem_variant: data.isMayhemVariant,
    liquidity_floor_met: liquidityFloorMet,
    bonding_curve_complete: data.complete,
    mcap_at_promotion_usd: m.mcapAtPromotion.toFixed(2),
    mcap_change_pct_since_promotion: changePctSincePromotion.toFixed(1),
    peak_mcap_usd: m.peakMcap.toFixed(2),
    peak_at_utc: new Date(m.peakAt).toISOString(),
    peak_is_approximated: m.peakIsApproximated,
    pct_captured_relative_to_peak: pctCapturedRelativeToPeak !== null ? pctCapturedRelativeToPeak.toFixed(1) : '',
    decline_streak: m.declineStreak,
    hours_since_promotion: hoursSincePromotion.toFixed(2),
    trigger_reason: justTriggered ? triggerReason : '',
    logged_at_utc: new Date(now).toISOString()
  });

  // Post-trigger: drop to a slow re-check rate rather than stopping entirely — whether stale/
  // collapsed/take-profit-triggered tokens keep moving is itself useful data (see conversation).
  m.checkIntervalMs = TERMINAL_STATUSES.includes(m.status) ? REDUCED_CHECK_INTERVAL_MS : CHECK_INTERVAL_MS;
  m.nextCheckAt = now + m.checkIntervalMs;
}

const INTER_CHECK_DELAY_MS = 180; // spacing between individual token checks -- same fix as mature_ledger.js's INTER_POLL_DELAY_MS, same root cause (see conversation, 2026-08-01)
async function runCheckCycle() {
  const now = Date.now();
  const due = Array.from(monitoring.entries()).filter(([mint, m]) => m.nextCheckAt <= now);
  for (const [mint] of due) {
    await checkToken(mint);
    await new Promise(r => setTimeout(r, INTER_CHECK_DELAY_MS));
  }
  if (due.length) saveState();
}

loadState();
scanForHandoffs();
setInterval(scanForHandoffs, SCAN_INTERVAL_MS);
setInterval(runCheckCycle, 60 * 1000); // tick every minute, checks its own per-token nextCheckAt
runCheckCycle();

setInterval(() => {
  const statuses = {};
  for (const [, m] of monitoring) statuses[m.status] = (statuses[m.status] || 0) + 1;
  console.log('[monitor] status:', JSON.stringify(statuses), '| total monitored:', monitoring.size);
}, 15 * 60 * 1000);

console.log('[monitor] DRY RUN — no wallet, no signing, no execution.');
console.log('[monitor] hourly checks (', CHECK_INTERVAL_MS/60000, 'min ) | reduced rate after trigger:', REDUCED_CHECK_INTERVAL_MS/3600000, 'h');
console.log('[monitor] collapse floor: $' + COLLAPSE_FLOOR_USD, '| decline streak required:', DECLINE_STREAK_REQUIRED, '| stagnation timeout:', STAGNATION_TIMEOUT_MS/3600000, 'h');
console.log('[monitor] take-profit trailing stop:', TRAILING_STOP_PCT + '% off peak (starting point, not final — see conversation)');
