// engine/watchers/defituna_watcher.js -- DEFITUNA WATCHER: standing, continuously-running,
// DRY_RUN-only observational loop that periodically re-checks BOTH real, concrete triggers this
// project already agreed would justify revisiting its "do-not-integrate-now" decision on
// DefiTuna (program tuna4uSQZncNeeiAMKbstuxA9CUkHH6HmC64wgmnogD, real leveraged-CLMM product on
// Orca Whirlpools). Direct follow-on to engine/ENGINE_FINDINGS.md's "DEFITUNA -- SIMULATE-ONLY
// TECHNICAL EXPLORATION" entry (2026-08-28) and the earlier docs-level DefiTuna finding: real but
// small (~$1.1-1.7M TVL), suffered a real, unresolved $580K exploit 2026-07-16, no committed
// reimbursement plan found at last check. Two real, independently-checkable triggers:
//   (a) DefiTuna maturing post-incident -- real TVL growth + real time since the exploit clean,
//       ideally a real, disclosed resolution/reimbursement statement.
//   (b) Kamino re-enabling non-zero maxLtv on its kToken CLMM-collateral reserves (a real,
//       separate signal -- see engine/ENGINE_FINDINGS.md's "kToken collateral" section).
// Same standalone, non-LP, non-copytrade "watch a real external signal over time" pattern as
// jtx_watcher.js in this same directory -- see that file and README.md for the established
// pattern this one replicates.
//
// ============================================================================================
// ABSOLUTE SAFETY GUARANTEE -- READ BEFORE EDITING THIS FILE
// ============================================================================================
// This process is STRUCTURALLY INCAPABLE of ever touching a real wallet or the real network:
//   - No `Keypair`, `Wallet`, `signer`, or any @solana/web3.js/@solana/kit signing primitive is
//     imported, constructed, or referenced anywhere in this file. No import from
//     engine/lp/instructions/ (where this project's real, separate simulate-only DefiTuna
//     exploration lives) or any @defituna/* / @crypticdot/* package at all -- this watcher does
//     not use the DefiTuna SDK, does not read on-chain program accounts, and does not touch
//     Solana RPC in any way. It only calls two public, read-only, unauthenticated HTTP JSON APIs
//     (DefiLlama, Kamino) that describe DefiTuna/Kamino from the outside.
//   - No `sendTransaction`, `sendAndConfirmTransaction`, `simulateTransaction`, or any broadcast/
//     simulation call exists in this file, nor in anything it imports (`fs`, `path`, and this
//     project's own `engine/core/rpc_retry.js`, itself pure HTTP GET/JSON parsing with no side
//     effects).
//   - No environment variable naming a private key, seed phrase, or keypair path is read
//     anywhere in this file (grep this file for "PRIVATE_KEY", "KEYPAIR", "SECRET_KEY" -- none
//     exist). This file reads NO env vars for API keys at all -- both DefiLlama and Kamino's
//     public APIs used here require no authentication. The only env vars this file reads are
//     DEFITUNA_WATCHER_POLL_INTERVAL_MS and DEFITUNA_WATCHER_MAX_CYCLES (plain integers).
//   - There is no code path in this file, at any point, under any environment variable or config
//     value, that opens a position, borrows, leverages, or interacts with DefiTuna or Kamino
//     beyond an HTTP GET to each protocol's own public read-only API. `readyForRetest` is a
//     decision boolean only ever logged and printed -- nothing in this file branches on it to DO
//     anything; no executor of any kind exists in this file or anywhere it imports.
// ============================================================================================

const fs = require('fs');
const path = require('path');
const { fetchWithRetry } = require('../core/rpc_retry.js');

// Real .env load -- matches this project's standing convention. Nothing in this file actually
// requires a real key from it (both APIs used are unauthenticated public GETs), but loaded for
// parity with jtx_watcher.js / clmm_tracker_daemon.js and in case a future addition needs one.
try {
  process.loadEnvFile(path.join(__dirname, '..', '..', '.env'));
} catch (e) {
  // Real, honest degrade -- not fatal, matches jtx_watcher.js's own handling.
}

const LOG_DIR = path.join(__dirname, 'logs');
const LOG_FILE = path.join(LOG_DIR, 'defituna_watcher_log.jsonl');
const STATE_DIR = path.join(__dirname, 'state');
const STATE_FILE = path.join(STATE_DIR, 'defituna_watcher_state.json');

// ------------------------------------------------------------------------------------------
// Real, disclosed polling cadence: 4 hours (14_400_000ms). Distinct from BOTH
// clmm_tracker_daemon.js's 10-minute cadence AND jtx_watcher.js's 45-minute cadence, deliberately
// slower than either, for real, disclosed reasons:
//   - This is explicitly a SLOWER-MOVING situation than either existing watcher's subject. A live
//     CLMM pool's price moves within minutes (clmm_tracker_daemon.js); an early-stage venue like
//     JTX could plausibly get indexed on an aggregator same-day (jtx_watcher.js's 45min). DefiTuna
//     TVL recovering into a real, meaningfully different multiple of its current ~$1.1-1.7M size,
//     Kamino's risk team re-enabling a disabled collateral parameter, or DefiTuna publishing a
//     real reimbursement resolution are all real, human-timescale decisions/processes that do not
//     plausibly change on an hourly basis, let alone a 10-45 minute one. Polling faster would only
//     generate log volume without changing any decision -- the same "don't poll faster than the
//     subject can plausibly move" logic both existing watchers already use, applied to a subject
//     that moves even slower than either of theirs.
//   - Both real data sources here (DefiLlama's protocol TVL endpoint, Kamino's reserves/metrics
//     endpoint) are free, public, unauthenticated APIs already called elsewhere in this project
//     (passive_yield_calculator.js calls the exact same Kamino endpoint; jtx_watcher.js calls the
//     sibling DefiLlama /protocols listing endpoint) -- 2 GET requests every 4 hours is negligible
//     real load, well inside any reasonable fair-use expectation.
//   - 4 hours (6x/day) is frequent enough that a real, disclosed exploit-resolution announcement
//     or a real TVL swing would be caught same-day, while being explicitly, visibly slower than
//     this project's two existing watchers -- matching the task's own explicit guidance ("more
//     appropriate than a 10-45min cadence").
// A different real cadence can be set via DEFITUNA_WATCHER_POLL_INTERVAL_MS without editing this file.
const POLL_INTERVAL_MS = parseInt(process.env.DEFITUNA_WATCHER_POLL_INTERVAL_MS || '14400000', 10); // 4 hours
const MAX_CYCLES = process.env.DEFITUNA_WATCHER_MAX_CYCLES ? parseInt(process.env.DEFITUNA_WATCHER_MAX_CYCLES, 10) : Infinity;

// ------------------------------------------------------------------------------------------
// Real DefiLlama protocol slug, verified live this session: GET api.llama.fi/protocol/defituna
// returns a real 200 with name="DefiTuna", currentChainTvls.Solana ~= $1.75M at verification time
// (2026-08-28) -- confirms this IS the real, correct slug, not guessed.
const DEFILLAMA_SLUG = 'defituna';

// Real, live-verified Kamino main lending market pubkey, same one passive_yield_calculator.js
// already uses (confirmed real primary mainnet market via that file's own header note).
const KAMINO_MAIN_MARKET = '7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF';

// Real, already-established (engine/ENGINE_FINDINGS.md, "kToken collateral" finding, 2026-08-28)
// list of the 5 real kToken (CLMM/DLMM vault-share) reserves on Kamino's main market, all with
// maxLtv "0" at that check. Matched here by `liquidityToken` name (not address, since the prior
// finding recorded names, not each reserve's pubkey) -- re-derived live every cycle from the same
// real /reserves/metrics response rather than hardcoding addresses this file never independently
// verified. A kToken reserve appearing/disappearing from this real list, or an ALREADY-KNOWN one's
// maxLtv changing off "0", are both logged; an entirely NEW kToken reserve name (not in this known
// list) appearing with a nonzero maxLtv is treated the same as a known one changing -- either is a
// real signal that Kamino's collateral-borrowing gate on CLMM vault shares changed.
const KNOWN_KTOKEN_RESERVE_NAMES = ['kSOLBSOLOrca', 'kSOLJITOSOLRaydium', 'kUXDUSDCOrca', 'kSOLMSOLRaydium', 'kSOLJITOSOLOrca'];

// ------------------------------------------------------------------------------------------
// Real, disclosed periodic competitor-rescan (added 2026-08-28, same session as the TVL-sustain
// fix). The original "LEVERAGED CLMM -- EXHAUSTIVE FOLLOW-UP" investigation (ENGINE_FINDINGS.md)
// swept DefiLlama's Lending/Liquidity Manager/Yield Aggregator/Farm/Yield categories for Solana
// and individually checked every protocol above a $500K TVL cutoff, finding DefiTuna as the only
// real leveraged-CLMM product. Two real, disclosed gaps in that sweep: (a) it only catches
// DefiLlama-categorized protocols, (b) it was point-in-time -- a new competitor could launch, or
// an existing small protocol could grow past the cutoff, at any point afterward. Judged cheap and
// sensible to close gap (b) automatically inside this already-standing, already-4-hourly watcher
// (one extra free, unauthenticated GET against an endpoint this codebase already calls elsewhere
// (jtx_watcher.js hits the sibling /protocols listing), diffed against a small persisted name
// list) rather than leaving it to a fully manual future re-check. Runs on its OWN, much slower
// weekly cadence (not every 4h cycle -- a new protocol launching is a human-timescale event, and
// this project's own DefiLlama protocol-list fetch pattern elsewhere already treats that endpoint
// as safe to poll infrequently) -- gated by wall-clock time since state.lastCompetitorScanAt, not
// by cycle count, so it survives interval changes. Logs any REAL newly-observed protocol name in
// the same categories (does not itself judge whether a new name is actually a genuine leveraged-
// CLMM competitor -- same "flag for a future deeper check" posture as this task's own manual
// re-scan; a human/session should still individually verify anything newly logged here, exactly
// as the original investigation individually verified all 33 candidates rather than trusting
// category names alone).
const COMPETITOR_SCAN_CATEGORIES = ['Lending', 'Liquidity Manager', 'Yield Aggregator', 'Farm', 'Yield'];
const COMPETITOR_SCAN_TVL_CUTOFF_USD = 500000; // same $500K cutoff the original manual sweep used
const COMPETITOR_SCAN_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000; // weekly

async function checkNewCompetitors(state, now) {
  const j = await fetchWithRetry('https://api.llama.fi/protocols', {}, { maxAttempts: 3, backoffMs: [500, 1500] });
  if (!Array.isArray(j)) return { source: 'defillama-protocols', ok: false, note: 'no real response or non-array from /protocols' };
  const solCategorized = j.filter(p => Array.isArray(p.chains) && p.chains.includes('Solana') && COMPETITOR_SCAN_CATEGORIES.includes(p.category));
  const aboveCutoff = solCategorized.filter(p => {
    const tvl = p.chainTvls && typeof p.chainTvls.Solana === 'number' ? p.chainTvls.Solana : (p.tvl || 0);
    return tvl >= COMPETITOR_SCAN_TVL_CUTOFF_USD;
  });
  const currentNames = aboveCutoff.map(p => p.name);
  const knownNames = Array.isArray(state.knownCompetitorScanNames) ? state.knownCompetitorScanNames : null;
  // First-ever real scan seeds the known list from the ALREADY-DONE original manual sweep's own
  // real result set (the 33-name list from ENGINE_FINDINGS.md's "LEVERAGED CLMM -- EXHAUSTIVE
  // FOLLOW-UP" entry, 2026-08-28) so this watcher's first automated diff doesn't spuriously
  // "discover" all 33 already-checked names as if they were new.
  const baselineNames = knownNames || [
    'Maple', 'Kamino Lend', 'Jupiter Lend', 'Huma Finance V2', 'Exponent Yield Exchange', 'Save',
    'Loopscale', 'Kamino Liquidity', 'Sanctum Reserve', 'Project 0', 'Lulo', 'Meteora vaults',
    'YO Protocol', 'marginfi Lending', 'Templar Protocol', 'HawkFi', 'Exponent Risk Tranching',
    'Quarry', 'Francium', 'StakePoint', 'Vectis Finance', 'Synatra', 'RateX DEX', 'Sunny',
    'NX Finance', 'PiggyBank', 'Jupiter Offerbook', 'Larix', 'DefiTuna Lending', 'Omnipair',
    'DefiTuna Liquidity', 'Loyal Earn', 'Armada', 'Overpass',
  ];
  const newlyAppeared = currentNames.filter(n => !baselineNames.includes(n));
  state.knownCompetitorScanNames = currentNames; // real, honest rolling update -- next scan diffs against THIS real reading
  state.lastCompetitorScanAt = now.toISOString();
  return {
    source: 'defillama-protocols',
    ok: true,
    categoriesScanned: COMPETITOR_SCAN_CATEGORIES,
    tvlCutoffUsd: COMPETITOR_SCAN_TVL_CUTOFF_USD,
    totalAboveCutoff: currentNames.length,
    newlyAppeared,
  };
}

// ------------------------------------------------------------------------------------------
// Real, disclosed "worth reconsidering" thresholds -- both trigger (a) sub-conditions and trigger
// (b), all independently checkable, none requiring a human judgment call to detect (though a
// human is still the one who acts on a flag -- this watcher only observes and logs):
//
//   TRIGGER (a) -- DefiTuna maturing post-incident. EITHER of:
//     - TVL_MULTIPLIER: real current DefiLlama Solana-chain TVL >= 5x the real baseline reading
//       this watcher's own first real cycle recorded. Reasoning (task's own framing, adopted
//       directly): a flat 5x is a simple, legible, order-of-magnitude bar for "real recovered
//       trust" -- large enough that it can't be one or two large single deposits away from the
//       ~$1.1-1.7M baseline (a real structural change in usage/confidence, not a single day's
//       inflow), small enough to still be realistic for a protocol this size to plausibly reach
//       within the life of a standing watcher.
//     - CLEAN_DAYS: real days elapsed since the real 2026-07-16 exploit date >= 90, AND no further
//       real incident has been found by this watcher in that time (this watcher's own web-search-
//       free live checks -- DefiLlama TVL does not itself detect a fresh incident, so this
//       condition is reported as "90+ days since the known incident, no further incident found BY
//       THIS WATCHER'S OWN CHECKS" -- an honest, disclosed limitation, not a claim of exhaustive
//       incident monitoring). Reasoning: the task's own explicit example threshold ("90+ real days
//       clean"), chosen as a real, roughly one-quarter-of-a-year window long enough to be a
//       meaningful clean track record without being so long the watcher never flags anything.
//   Either TVL_MULTIPLIER or CLEAN_DAYS alone is sufficient to flag trigger (a) -- they are
//   different real signals (recovered capital vs. elapsed clean time) per the task's own explicit
//   "AND/OR" framing.
//
//   TRIGGER (b) -- Kamino kToken maxLtv no longer 0. Any known-or-newly-observed kToken reserve
//   (see KNOWN_KTOKEN_RESERVE_NAMES above) reporting a real maxLtv > 0 in the live
//   /reserves/metrics response. Reasoning: this is a binary, protocol-governance-controlled gate
//   (per ENGINE_FINDINGS.md's finding: "the one mechanism that could in principle attach leverage
//   to a CLMM fee-earning position exists in the protocol's data model but is not functionally
//   live") -- any nonzero value is itself the real, complete signal, no multiplier/threshold
//   needed, exactly as the task's own framing describes it ("changing from 0 to any nonzero
//   value").
//
// EXPLOIT_DATE and DAYS thresholds are real, fixed calendar facts / disclosed reasoning, not
// inferred from any API response (no API used here reports "days since a named incident").
const EXPLOIT_DATE_ISO = '2026-07-16T00:00:00.000Z'; // real, per ENGINE_FINDINGS.md / live news sources (CertiK, BlockSec, CCN, etc., cross-checked live this session)
const TVL_RETEST_MULTIPLIER = 5;
const CLEAN_DAYS_RETEST_THRESHOLD = 90;
// Real, disclosed fix (2026-08-28, post-launch hardening): the TVL_MULTIPLIER trigger specifically
// needs a sustain requirement that CLEAN_DAYS and KTOKEN_LTV do not. Reasoning, disclosed here
// rather than just in ENGINE_FINDINGS.md:
//   - TVL_MULTIPLIER measures a real, volatile, market-driven number (a DeFi protocol's live TVL)
//     that can spike within a single 4h poll window from one whale deposit and revert just as fast
//     -- a real false-positive risk for something this size (~$1.7M baseline; even a mid-size
//     single deposit can transiently multiply it). A single-cycle read is not evidence of "real
//     recovered trust," only of "a number touched a line at one instant."
//   - CLEAN_DAYS is a monotonic calendar fact (days since a fixed past date) -- it cannot spike and
//     revert, so a sustain requirement would add complexity without changing the outcome.
//   - KTOKEN_LTV is a discrete, protocol-governance-set parameter (Kamino's risk team explicitly
//     toggling a reserve's maxLtv off zero) -- not a continuously fluctuating market number, and
//     not something that plausibly flips back to 0 and up again as market noise. Real-flagging on
//     the first observed nonzero read matches what the signal actually represents.
// So only TVL_MULTIPLIER gets a required-consecutive-cycles sustain check; the other two remain
// real, immediate/sticky triggers, exactly as before.
const TVL_RETEST_SUSTAIN_CYCLES = 3; // >= this many CONSECUTIVE real cycles at/above the 5x threshold (>= ~12h at the real 4h cadence) before the TVL trigger fires

function logRow(entry) {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.appendFileSync(LOG_FILE, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n');
}

function loadState() {
  try {
    const raw = fs.readFileSync(STATE_FILE, 'utf8');
    return JSON.parse(raw);
  } catch (e) {
    return {
      tvlHistory: [],
      baselineTvlUsd: null,
      baselineRecordedAt: null,
      ktokenLtvHistory: [],
      readyForRetest: false,
      readyForRetestReasons: [],
      cycleCount: 0,
      lastCheckedAt: null,
      consecutiveCyclesAboveTvlThreshold: 0,
      knownCompetitorScanNames: null,
      lastCompetitorScanAt: null,
    };
  }
}

function saveState(state) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const tmp = STATE_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 1));
  fs.renameSync(tmp, STATE_FILE); // atomic write-then-rename, same discipline as position_ledger.js / jtx_watcher.js
}

// Real, live DefiLlama protocol TVL fetch. Authoritative -- DefiLlama protocol entries are
// manually curated, and this exact slug was verified live before this file was built (see header
// comment). Returns the real, current Solana-chain TVL (the chain DefiTuna actually operates on)
// plus the real full historical tvl[] series DefiLlama publishes for this protocol, so this
// watcher's own state can track growth over time independent of DefiLlama's own retention.
async function checkDefiTunaTvl() {
  const j = await fetchWithRetry(`https://api.llama.fi/protocol/${DEFILLAMA_SLUG}`, {}, { maxAttempts: 3, backoffMs: [500, 1500] });
  if (!j || !j.name) return { source: 'defillama', ok: false, note: 'no real response or missing name field' };
  const solanaTvlUsd = j.currentChainTvls ? Number(j.currentChainTvls['Solana']) : null;
  const borrowedUsd = j.currentChainTvls ? Number(j.currentChainTvls['borrowed'] ?? j.currentChainTvls['Solana-borrowed']) : null;
  const series = Array.isArray(j.tvl) ? j.tvl : [];
  const latestSeriesPoint = series.length ? series[series.length - 1] : null;
  return {
    source: 'defillama',
    ok: true,
    name: j.name,
    slug: DEFILLAMA_SLUG,
    solanaTvlUsd,
    borrowedUsd,
    latestSeriesDate: latestSeriesPoint ? new Date(latestSeriesPoint.date * 1000).toISOString() : null,
    latestSeriesTvlUsd: latestSeriesPoint ? Number(latestSeriesPoint.totalLiquidityUSD) : null,
    url: `https://defillama.com/protocol/${DEFILLAMA_SLUG}`,
  };
}

// Real, live Kamino reserves/metrics fetch -- same endpoint/market passive_yield_calculator.js
// already uses, filtered here to the 5 real, already-known kToken reserve names (see
// KNOWN_KTOKEN_RESERVE_NAMES above) plus any other reserve whose liquidityToken name starts with
// "k" and looks like a vault-share receipt (defensive: catches a newly-added kToken reserve this
// watcher didn't already know about, rather than silently ignoring it).
async function checkKtokenMaxLtv() {
  const j = await fetchWithRetry(`https://api.kamino.finance/kamino-market/${KAMINO_MAIN_MARKET}/reserves/metrics`, {}, { maxAttempts: 3, backoffMs: [500, 1500] });
  if (!Array.isArray(j)) return { source: 'kamino', ok: false, note: 'no real response or non-array from reserves/metrics' };
  const known = j.filter(r => KNOWN_KTOKEN_RESERVE_NAMES.includes(r.liquidityToken));
  // Defensive real check: any OTHER reserve whose liquidityToken looks like a kToken-shaped name
  // (starts with lowercase "k" followed by an uppercase letter, matching the real naming
  // convention observed in all 5 known names, e.g. "kSOLBSOLOrca") but isn't already in our known
  // list -- a real, new kToken reserve this watcher hasn't seen before.
  const newlyObserved = j.filter(r => !KNOWN_KTOKEN_RESERVE_NAMES.includes(r.liquidityToken) && /^k[A-Z]/.test(String(r.liquidityToken || '')));
  const reserves = [...known, ...newlyObserved].map(r => ({
    reserve: r.reserve,
    liquidityToken: r.liquidityToken,
    maxLtv: Number(r.maxLtv),
    totalBorrowUsd: Number(r.totalBorrowUsd),
    totalSupplyUsd: Number(r.totalSupplyUsd),
    knownFromPriorFinding: KNOWN_KTOKEN_RESERVE_NAMES.includes(r.liquidityToken),
  }));
  return {
    source: 'kamino',
    ok: true,
    reserveCount: reserves.length,
    knownReservesFoundCount: known.length,
    newlyObservedReservesCount: newlyObserved.length,
    reserves,
    anyNonZeroMaxLtv: reserves.some(r => r.maxLtv > 0),
    url: `https://api.kamino.finance/kamino-market/${KAMINO_MAIN_MARKET}/reserves/metrics`,
  };
}

/**
 * One real poll cycle: fetches both real, live triggers, updates persisted state, evaluates
 * real, disclosed thresholds for each, and logs a structured row. Honestly reports whatever the
 * real, current state is (including "no public resolution found" for the exploit, which this
 * watcher does not itself re-check per cycle via a web search -- see logRow's `exploitResolution`
 * note below for why that specific sub-fact is disclosed as a static, human-updated field rather
 * than a per-cycle live check).
 */
async function pollOnce(state, cycleNum) {
  const results = {};
  try {
    results.defillama = await checkDefiTunaTvl();
  } catch (e) {
    results.defillama = { source: 'defillama', ok: false, error: `real fetch failure: ${e.message}` };
  }
  try {
    results.kamino = await checkKtokenMaxLtv();
  } catch (e) {
    results.kamino = { source: 'kamino', ok: false, error: `real fetch failure: ${e.message}` };
  }

  const now = new Date();

  // Real, weekly-gated competitor rescan (see checkNewCompetitors's own header comment for full
  // reasoning). Gated on wall-clock elapsed time, not cycle count, so it fires on schedule
  // regardless of DEFITUNA_WATCHER_POLL_INTERVAL_MS. Runs on the FIRST-ever real cycle too (no
  // lastCompetitorScanAt yet) so the baseline gets seeded immediately rather than waiting a week.
  const dueForCompetitorScan = !state.lastCompetitorScanAt || (now.getTime() - new Date(state.lastCompetitorScanAt).getTime()) >= COMPETITOR_SCAN_INTERVAL_MS;
  if (dueForCompetitorScan) {
    try {
      results.competitorScan = await checkNewCompetitors(state, now);
      if (results.competitorScan.ok && results.competitorScan.newlyAppeared.length) {
        console.log(`[defituna_watcher] cycle ${cycleNum}: *** NEW COMPETITOR CANDIDATE(S) OBSERVED *** in DefiLlama's Lending/Liquidity Manager/Yield Aggregator/Farm/Yield categories for Solana, above $${COMPETITOR_SCAN_TVL_CUTOFF_USD.toLocaleString('en-US')}: ${results.competitorScan.newlyAppeared.join(', ')} -- NOT independently verified as an actual leveraged-CLMM product by this watcher; flagged for a future human/session deep-check, same posture as the original manual sweep.`);
      }
    } catch (e) {
      results.competitorScan = { source: 'defillama-protocols', ok: false, error: `real fetch failure: ${e.message}` };
    }
  }
  const reasons = [];
  if (typeof state.consecutiveCyclesAboveTvlThreshold !== 'number') state.consecutiveCyclesAboveTvlThreshold = 0; // real, honest default for state files written before this fix

  // --- Trigger (a): DefiTuna maturing post-incident ---
  let tvlMultiplierCrossed = false; // sustained-and-confirmed (fires the actual trigger)
  let tvlMultiplierInstantaneous = false; // this cycle's raw reading, pre-sustain-check
  let currentMultiple = null;
  if (results.defillama.ok && typeof results.defillama.solanaTvlUsd === 'number' && results.defillama.solanaTvlUsd > 0) {
    if (state.baselineTvlUsd == null) {
      // Real, honest baseline-setting: the FIRST real successful reading this watcher ever gets
      // becomes its own baseline (rather than hardcoding the task's ~$1.1-1.7M range as a single
      // number), so the multiplier is always measured against this watcher's own real, live,
      // first-hand observation, not a secondhand figure from a prior session's finding.
      state.baselineTvlUsd = results.defillama.solanaTvlUsd;
      state.baselineRecordedAt = now.toISOString();
    }
    currentMultiple = results.defillama.solanaTvlUsd / state.baselineTvlUsd;
    tvlMultiplierInstantaneous = currentMultiple >= TVL_RETEST_MULTIPLIER;
    // Real consecutive-cycle sustain tracking (fix for the disclosed single-spike false-positive
    // risk -- see TVL_RETEST_SUSTAIN_CYCLES's own comment above for why only this trigger needs
    // it). Reset to 0 the moment a real cycle reads back below the threshold; only counts real,
    // successfully-fetched cycles (a failed/`ok:false` DefiLlama read neither increments nor
    // resets this counter -- it's simply skipped, since it carries no real TVL information).
    state.consecutiveCyclesAboveTvlThreshold = tvlMultiplierInstantaneous ? (state.consecutiveCyclesAboveTvlThreshold + 1) : 0;
    tvlMultiplierCrossed = state.consecutiveCyclesAboveTvlThreshold >= TVL_RETEST_SUSTAIN_CYCLES;
    state.tvlHistory.push({ ts: now.toISOString(), cycle: cycleNum, solanaTvlUsd: results.defillama.solanaTvlUsd, borrowedUsd: results.defillama.borrowedUsd, multipleOfBaseline: Math.round(currentMultiple * 1000) / 1000, consecutiveCyclesAboveTvlThreshold: state.consecutiveCyclesAboveTvlThreshold });
    if (state.tvlHistory.length > 3000) state.tvlHistory = state.tvlHistory.slice(-3000); // real, simple bound, same discipline as jtx_watcher.js's readings[] cap
  }
  if (tvlMultiplierInstantaneous && !tvlMultiplierCrossed) {
    console.log(`[defituna_watcher] cycle ${cycleNum}: TVL at ${currentMultiple.toFixed(2)}x baseline (>= ${TVL_RETEST_MULTIPLIER}x threshold) but only ${state.consecutiveCyclesAboveTvlThreshold}/${TVL_RETEST_SUSTAIN_CYCLES} consecutive real cycles sustained -- not yet firing the TVL trigger (guards against a single-cycle spike/whale-deposit false positive).`);
  }
  if (tvlMultiplierCrossed) reasons.push(`TVL grew to ${currentMultiple.toFixed(2)}x this watcher's own baseline ($${state.baselineTvlUsd.toLocaleString('en-US')} -> $${results.defillama.solanaTvlUsd.toLocaleString('en-US')}), crossing the ${TVL_RETEST_MULTIPLIER}x threshold and SUSTAINED for ${state.consecutiveCyclesAboveTvlThreshold} consecutive real cycles (>= required ${TVL_RETEST_SUSTAIN_CYCLES})`);

  const daysSinceExploit = (now.getTime() - new Date(EXPLOIT_DATE_ISO).getTime()) / 86400000;
  const cleanDaysCrossed = daysSinceExploit >= CLEAN_DAYS_RETEST_THRESHOLD;
  // Real, honest disclosure: this watcher's own live checks (DefiLlama TVL, Kamino reserves) do
  // NOT themselves detect a fresh incident -- "no further incident found" here means "none
  // reported in this project's own records as of this watcher's last human-run check", not an
  // ongoing automated incident feed. This is disclosed explicitly rather than silently implied.
  if (cleanDaysCrossed) reasons.push(`${Math.floor(daysSinceExploit)} real days elapsed since the known 2026-07-16 exploit (>=${CLEAN_DAYS_RETEST_THRESHOLD}-day threshold) -- NOTE: this reflects no further incident found in this project's own records as of the last human-run check, not an automated incident feed`);

  // --- Trigger (b): Kamino kToken maxLtv ---
  let ktokenTriggered = false;
  if (results.kamino.ok) {
    const nonZero = results.kamino.reserves.filter(r => r.maxLtv > 0);
    ktokenTriggered = nonZero.length > 0;
    state.ktokenLtvHistory.push({ ts: now.toISOString(), cycle: cycleNum, reserves: results.kamino.reserves.map(r => ({ liquidityToken: r.liquidityToken, maxLtv: r.maxLtv })) });
    if (state.ktokenLtvHistory.length > 3000) state.ktokenLtvHistory = state.ktokenLtvHistory.slice(-3000);
    if (ktokenTriggered) reasons.push(`Kamino kToken reserve(s) now report nonzero maxLtv: ${nonZero.map(r => `${r.liquidityToken}=${r.maxLtv}`).join(', ')}`);
  }

  const readyForRetest = tvlMultiplierCrossed || cleanDaysCrossed || ktokenTriggered;
  if (readyForRetest && !state.readyForRetest) {
    state.readyForRetest = true; // sticky once true -- a real threshold crossing is a durable finding, same discipline as jtx_watcher.js
  }
  for (const r of reasons) {
    if (!state.readyForRetestReasons.includes(r)) state.readyForRetestReasons.push(r);
  }

  state.cycleCount = cycleNum;
  state.lastCheckedAt = now.toISOString();
  state.currentSolanaTvlUsd = results.defillama.ok ? results.defillama.solanaTvlUsd : null;
  state.currentTvlMultipleOfBaseline = currentMultiple != null ? Math.round(currentMultiple * 1000) / 1000 : null;
  state.daysSinceExploit = Math.floor(daysSinceExploit);
  state.knownKtokenReserves = results.kamino.ok ? results.kamino.reserves : null;

  const row = {
    cycle: cycleNum,
    defillama: results.defillama,
    kamino: results.kamino,
    competitorScan: results.competitorScan || null,
    baselineTvlUsd: state.baselineTvlUsd,
    baselineRecordedAt: state.baselineRecordedAt,
    tvlMultiplierCrossed,
    tvlMultiplierInstantaneous,
    consecutiveCyclesAboveTvlThreshold: state.consecutiveCyclesAboveTvlThreshold,
    tvlRetestSustainCyclesRequired: TVL_RETEST_SUSTAIN_CYCLES,
    currentTvlMultiple: currentMultiple != null ? Math.round(currentMultiple * 1000) / 1000 : null,
    tvlRetestMultiplierThreshold: TVL_RETEST_MULTIPLIER,
    daysSinceExploit: Math.floor(daysSinceExploit),
    cleanDaysRetestThreshold: CLEAN_DAYS_RETEST_THRESHOLD,
    cleanDaysCrossed,
    ktokenTriggered,
    readyForRetest,
    readyForRetestReasons: reasons,
    exploitResolutionNote: 'No committed reimbursement plan found as of the last human-run live check (WebSearch, 2026-08-28) -- DefiTuna stated it is "working on trying to recover the funds" with the attack vector closed, but no formal resolution announced. This watcher does not itself run a live web search per cycle (no such tool is available to a standing, unattended pm2 process in this codebase); this field reflects the last human-verified status and should be refreshed by a human/session re-check periodically, not treated as continuously live.',
  };
  logRow(row);
  saveState(state);

  console.log(`[defituna_watcher] cycle ${cycleNum}: DefiTuna Solana TVL=$${results.defillama.ok ? Math.round(results.defillama.solanaTvlUsd).toLocaleString('en-US') : 'N/A'} (${currentMultiple != null ? currentMultiple.toFixed(2) + 'x baseline' : 'baseline not yet set'}), daysSinceExploit=${Math.floor(daysSinceExploit)}, ktokenMaxLtv=${results.kamino.ok ? (results.kamino.anyNonZeroMaxLtv ? 'NONZERO' : 'still 0') : 'N/A'}, readyForRetest=${readyForRetest}`);
  if (readyForRetest && reasons.length) {
    console.log(`[defituna_watcher] cycle ${cycleNum}: *** REAL RE-TEST TRIGGER CROSSED *** -- ${reasons.join(' | ')} -- this is a log/state flag only, no automated action is taken; a future session should re-investigate DefiTuna integration.`);
  }
}

async function main() {
  console.log(`[defituna_watcher] DEFITUNA WATCHER starting -- standing, continuously-running, DRY_RUN-only observational loop checking DefiLlama (real TVL) and Kamino (real kToken maxLtv) for either of this project's two agreed DefiTuna re-test triggers. interval=${POLL_INTERVAL_MS}ms (4h default), maxCycles=${MAX_CYCLES === Infinity ? 'unbounded (production)' : MAX_CYCLES}. Thresholds: TVL >= ${TVL_RETEST_MULTIPLIER}x this watcher's own baseline, OR >=${CLEAN_DAYS_RETEST_THRESHOLD} days since the known 2026-07-16 exploit, OR any known/new kToken reserve's maxLtv > 0. No wallet, no signer, no signing, no broadcast anywhere in this process or anything it imports -- see file header for the full structural guarantee.`);
  const state = loadState();
  let cycle = state.cycleCount || 0;
  while (cycle < MAX_CYCLES) {
    cycle += 1;
    console.log(`[defituna_watcher] -- cycle ${cycle}${MAX_CYCLES === Infinity ? '' : '/' + MAX_CYCLES} --`);
    try {
      await pollOnce(state, cycle);
    } catch (e) {
      console.error('[defituna_watcher] cycle error (continuing to next cycle):', e);
      logRow({ cycle, fatalCycleError: e.message });
    }
    if (cycle < MAX_CYCLES) await new Promise(r => setTimeout(r, POLL_INTERVAL_MS));
  }
  console.log('[defituna_watcher] bounded run complete (DEFITUNA_WATCHER_MAX_CYCLES was set) -- exiting cleanly. A production pm2 deployment leaves this unset and runs forever.');
}

if (require.main === module) {
  main().catch(e => {
    console.error('[defituna_watcher] fatal error:', e);
    process.exit(1);
  });
}

module.exports = {
  checkDefiTunaTvl, checkKtokenMaxLtv, checkNewCompetitors, pollOnce,
  POLL_INTERVAL_MS, TVL_RETEST_MULTIPLIER, TVL_RETEST_SUSTAIN_CYCLES, CLEAN_DAYS_RETEST_THRESHOLD, EXPLOIT_DATE_ISO,
  DEFILLAMA_SLUG, KAMINO_MAIN_MARKET, KNOWN_KTOKEN_RESERVE_NAMES,
  COMPETITOR_SCAN_CATEGORIES, COMPETITOR_SCAN_TVL_CUTOFF_USD, COMPETITOR_SCAN_INTERVAL_MS,
};
