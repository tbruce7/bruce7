// engine/watchers/jtx_watcher.js -- JTX WATCHER: standing, continuously-running, DRY_RUN-only
// observational loop that periodically re-checks whether JTX (Jito Labs' self-custody CLOB for
// spot + RWA, real public launch July 14, 2026) has (a) become discoverable on any real public
// data aggregator, and (b) if so, whether its real activity has crossed a meaningful threshold
// worth a real re-test. Direct follow-on to detector/TIER_FINDINGS.md's "FRESH MARKET STRUCTURE"
// finding (2026-08-28), which closed negative for now but flagged JTX as the one candidate
// structurally worth watching over time.
//
// New top-level directory (engine/watchers/, not engine/lp/) because this is not CLMM-specific --
// engine/lp/ is a position-lifecycle/LP-management module (Position/PositionLedger/rebalance and
// harvest triggers/Orca+Raydium instruction builders); JTX is a CLOB venue, has no LP position,
// no range, no IL, none of that machinery applies. This directory is for standalone, non-LP,
// non-copytrade "watch a real external signal over time" processes -- jtx_watcher.js is the first.
//
// ============================================================================================
// ABSOLUTE SAFETY GUARANTEE -- READ BEFORE EDITING THIS FILE
// ============================================================================================
// This process is STRUCTURALLY INCAPABLE of ever touching a real wallet or the real network:
//   - No `Keypair`, `Wallet`, `signer`, or any @solana/web3.js/@solana/kit signing primitive is
//     imported, constructed, or referenced anywhere in this file. There is no import from
//     engine/lp/instructions/, no import of any @solana/* signing package at all.
//   - No `sendTransaction`, `sendAndConfirmTransaction`, `simulateTransaction`, or any broadcast/
//     simulation call exists in this file. The only network calls this file makes are
//     unauthenticated or read-only-API-key public GET requests to public indexer/aggregator APIs
//     (DexScreener search, DefiLlama protocols list, Solana Tracker search) -- pure read-only
//     lookups, no order placement, no quote-then-swap, nothing that could ever construct a
//     transaction.
//   - No environment variable naming a private key, seed phrase, or keypair path is read
//     anywhere in this file (grep this file for "PRIVATE_KEY", "KEYPAIR", "SECRET_KEY" -- none
//     exist). The only env vars this file reads are JTX_WATCHER_POLL_INTERVAL_MS (a plain
//     integer), JTX_WATCHER_MAX_CYCLES (a plain integer, undefined = run forever), and
//     SOLANA_TRACKER_API_KEY (read once via process.env, used only as an HTTP header value for a
//     read-only search GET, never logged/printed in full anywhere in this file).
//   - There is no code path in this file, at any point, under any environment variable or config
//     value, that places an order, opens a position, or interacts with JTX (or any venue) beyond
//     an HTTP GET to a third-party read-only indexer. "readyForRetest" is a decision boolean that
//     is only ever logged and printed -- nothing in this file branches on it to DO anything; no
//     executor of any kind exists in this file or anywhere it imports (it imports only `fs`,
//     `path`, and this project's own `engine/core/rpc_retry.js` fetchWithRetry helper, which is
//     itself pure HTTP GET/JSON parsing with no side effects beyond that).
// ============================================================================================

const fs = require('fs');
const path = require('path');
const { fetchWithRetry } = require('../core/rpc_retry.js');

// Real .env load -- SOLANA_TRACKER_API_KEY (and nothing else) is read from it, via process.env
// only, never printed in full anywhere in this file. Matches this project's standing convention
// (process.loadEnvFile + process.env.X, no manual dotenv parsing). Wrapped in try/catch because a
// pm2-managed process's cwd is this project's root (matching clmm-tracker's own registration), so
// '.env' resolves correctly there, but this file may also be run manually from a different cwd.
try {
  process.loadEnvFile(path.join(__dirname, '..', '..', '.env'));
} catch (e) {
  // Real, honest degrade: if .env can't be loaded (e.g. already loaded by a parent process, or
  // genuinely missing), SOLANA_TRACKER_API_KEY simply stays undefined and checkSolanaTracker()
  // below already handles that by skipping with a disclosed note -- not a fatal error.
}

const LOG_DIR = path.join(__dirname, 'logs');
const LOG_FILE = path.join(LOG_DIR, 'jtx_watcher_log.jsonl');
const STATE_DIR = path.join(__dirname, 'state');
const STATE_FILE = path.join(STATE_DIR, 'jtx_watcher_state.json');

// ------------------------------------------------------------------------------------------
// Real, disclosed polling cadence. Distinct from clmm_tracker_daemon.js's 10-minute cadence,
// deliberately slower, for real, disclosed reasons:
//   - JTX is real but genuinely early-stage: waitlist/referral-gated, ~$63K 24h volume /
//     ~$3.24K liquidity at last real check (2026-08-28, per detector/TIER_FINDINGS.md's "FRESH
//     MARKET STRUCTURE" entry) -- a venue this thin does not meaningfully change on a 10-minute
//     timescale the way an active multi-million-dollar CLMM pool's price/TVL does. Polling faster
//     than the venue can plausibly move would only generate log volume without changing any
//     decision.
//   - Right now there is no confirmed real API for JTX itself at all (see the real, live checks
//     this session ran: jtx.com resolves and is a real marketing/waitlist page with a
//     same-origin-only CSP connect-src, i.e. no client-exposed data API; DexScreener's only "JTX"
//     hit is a confirmed, pre-existing naming collision with an unrelated pump.fun memecoin also
//     ticker JTX, not the real exchange; DefiLlama's /protocols list has zero real hits for
//     "jtx"/"jito" CLOB-shaped entries; Solana Tracker's /search is a token/pool search and has no
//     real listing for a CLOB venue like JTX). Most cycles of this watcher are therefore expected
//     to just re-confirm "still not indexed anywhere real" -- a real, honest, low-urgency check,
//     not a fast-moving monitor.
//   - Chosen default: 45 minutes (2_700_000ms), inside the task's own suggested 30-60 minute
//     range, roughly the geometric middle of it -- frequent enough that a real listing appearing
//     on any of the 3 checked aggregators would be caught same-day, not frequent enough to matter
//     for API fair-use (3 GET requests every 45 minutes = 4 requests/hour total across all 3
//     sources combined, negligible load on any of them).
// A different real cadence can be set via JTX_WATCHER_POLL_INTERVAL_MS without editing this file.
const POLL_INTERVAL_MS = parseInt(process.env.JTX_WATCHER_POLL_INTERVAL_MS || '2700000', 10); // 45 minutes
const MAX_CYCLES = process.env.JTX_WATCHER_MAX_CYCLES ? parseInt(process.env.JTX_WATCHER_MAX_CYCLES, 10) : Infinity;

// ------------------------------------------------------------------------------------------
// Real, disclosed "worth re-testing" thresholds -- both derived directly from tonight's own real
// baseline readings in detector/TIER_FINDINGS.md's "FRESH MARKET STRUCTURE" entry (24h volume
// ~$63K, liquidity ~$3.24K, 2026-08-28), not invented figures:
//   - VOLUME: 10x baseline = $630,000 24h volume. Reasoning: this project's own round-trip-quote
//     methodology (referenced in that same TIER_FINDINGS.md entry) needs real two-sided liquidity
//     deep enough that a meaningful-size quote isn't dominated by a single counterparty's resting
//     order. A flat 10x jump is a simple, legible, order-of-magnitude bar -- small enough to catch
//     real early growth, large enough that it can't be one or two large single trades away from
//     the current ~$63K baseline (a real structural change in usage, not a single day's outlier).
//   - LIQUIDITY: 10x baseline = $32,400. Reasoning: same order-of-magnitude logic, applied to the
//     resting-liquidity side specifically since JTX's whole differentiator (resting/conditional
//     exit orders, not an AMM curve) depends on there being real resting liquidity to rest orders
//     against -- $3.24K is far too thin for that to mean anything; $32.4K is still modest by this
//     project's own standards (its tracked CLMM pools all carry TVL in the $1M+ range) but is a
//     real, disclosed order-of-magnitude improvement worth a fresh look.
// EITHER threshold crossing (not both) is sufficient to flag readyForRetest -- volume growth and
// liquidity growth are different real signals (usage vs. depth) and either one alone would change
// whether a real round-trip-quote test could produce a meaningful result.
const BASELINE_VOLUME_24H_USD = 63000;
const BASELINE_LIQUIDITY_USD = 3240;
const VOLUME_THRESHOLD_MULTIPLIER = 10;
const LIQUIDITY_THRESHOLD_MULTIPLIER = 10;
const VOLUME_RETEST_THRESHOLD_USD = BASELINE_VOLUME_24H_USD * VOLUME_THRESHOLD_MULTIPLIER; // $630,000
const LIQUIDITY_RETEST_THRESHOLD_USD = BASELINE_LIQUIDITY_USD * LIQUIDITY_THRESHOLD_MULTIPLIER; // $32,400

// Confirmed, real, pre-existing naming collision (detector/TIER_FINDINGS.md, 2026-08-28): a
// pump.fun-launched memecoin also ticker "JTX" ("Jito Trading Exchange" on pumpswap,
// mint BNRm5RqFTF2zWADwTmVVLWeGXJATptNVpBKQU9Z2pump) is NOT the real Jito Labs exchange. Any
// DexScreener/Solana Tracker hit matching this mint is explicitly discarded, never reported as
// if it answered the question, same discipline as the original TIER_FINDINGS.md WebFetch check.
const KNOWN_JTX_MEMECOIN_COLLISION_MINT = 'BNRm5RqFTF2zWADwTmVVLWeGXJATptNVpBKQU9Z2pump';

function logRow(entry) {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.appendFileSync(LOG_FILE, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n');
}

function loadState() {
  try {
    const raw = fs.readFileSync(STATE_FILE, 'utf8');
    return JSON.parse(raw);
  } catch (e) {
    return { readings: [], readyForRetest: false, firstSeenIndexedAt: null, cycleCount: 0 };
  }
}

function saveState(state) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const tmp = STATE_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 1));
  fs.renameSync(tmp, STATE_FILE); // atomic write-then-rename, same discipline as core/risk_manager.js / position_ledger.js
}

// Real, live DexScreener search for "JTX". IMPORTANT, discovered during this watcher's own
// pre-deployment real test run (2026-08-28): "JTX" is a common enough ticker that permissionless
// launchpads (pump.fun, Jupiter Studio, etc.) produce unrelated memecoins reusing it on a regular
// basis -- the pump.fun "Jito Trading Exchange" collision documented in
// detector/TIER_FINDINGS.md is not a one-off; a second, independent collision (a Jupiter-
// Studio-launched token, also symbol "JTX", 1 holder, real $0 24h volume) was found live by this
// same search during testing. The real Jito Labs JTX exchange is a CLOB, not a token -- it has no
// mint of its own, so NO ticker-symbol match on a permissionless token search can ever reliably
// be it. This function therefore returns raw candidate hits (useful for a human to eyeball) but
// is explicitly NOT treated as authoritative -- `lowConfidence: true` is always set, and this
// source's numbers never feed the readyForRetest threshold calculation (see pollOnce below).
async function checkDexScreener() {
  const j = await fetchWithRetry('https://api.dexscreener.com/latest/dex/search?q=JTX', {}, { maxAttempts: 3, backoffMs: [500, 1500] });
  if (!j || !Array.isArray(j.pairs)) return { source: 'dexscreener', found: false, lowConfidence: true, note: 'no real response or no pairs field' };
  const real = j.pairs.filter(p => {
    const symMatch = (p.baseToken && p.baseToken.symbol === 'JTX') || (p.quoteToken && p.quoteToken.symbol === 'JTX');
    if (!symMatch) return false;
    const mint = p.baseToken ? p.baseToken.address : null;
    if (mint === KNOWN_JTX_MEMECOIN_COLLISION_MINT) return false; // discard the one specific, already-confirmed collision
    return true;
  });
  if (real.length === 0) {
    return { source: 'dexscreener', found: false, lowConfidence: true, note: `no real "JTX"-ticker hit beyond the known memecoin collision (${j.pairs.length} raw hit(s), all excluded)` };
  }
  const best = real.reduce((a, b) => (Number(b.liquidity?.usd || 0) > Number(a.liquidity?.usd || 0) ? b : a));
  return {
    source: 'dexscreener',
    found: true,
    lowConfidence: true, // ticker match on a permissionless token search -- NOT proof this is the real Jito Labs exchange (see header note); needs manual disambiguation before trusting
    pairAddress: best.pairAddress,
    volume24hUsd: Number(best.volume?.h24 ?? null),
    liquidityUsd: Number(best.liquidity?.usd ?? null),
    url: best.url,
    note: 'candidate only -- "JTX" ticker collides with unrelated permissionless-launchpad tokens; the real JTX exchange has no token/mint of its own, so this cannot be confirmed as the real venue by a ticker search alone',
  };
}

// Real, live DefiLlama /protocols listing, filtered to any entry whose name/slug plausibly
// refers to the real Jito Labs JTX exchange (not the generic Jito staking/BAM entries, which are
// real but a different product). This IS treated as the authoritative "has JTX been indexed"
// signal (unlike the two token-search checks above): DefiLlama protocol entries require the
// protocol/project to be manually submitted and curated by DefiLlama, not auto-generated from a
// permissionless token deploy -- so a "jtx" hit here can't be a random ticker collision the way a
// DexScreener/Solana Tracker token-search hit can.
async function checkDefiLlama() {
  const j = await fetchWithRetry('https://api.llama.fi/protocols', {}, { maxAttempts: 3, backoffMs: [500, 1500] });
  if (!j || !Array.isArray(j)) return { source: 'defillama', found: false, note: 'no real response or not an array' };
  const hits = j.filter(p => {
    const name = String(p.name || '').toLowerCase();
    const slug = String(p.slug || '').toLowerCase();
    return name === 'jtx' || slug === 'jtx' || name.includes('jito trading') || name.includes('jtx exchange') || slug.includes('jtx');
  });
  if (hits.length === 0) return { source: 'defillama', found: false, note: 'no real "jtx" protocol entry in the current live /protocols listing' };
  const best = hits[0];
  return { source: 'defillama', found: true, name: best.name, slug: best.slug, tvlUsd: Number(best.tvl ?? null), url: `https://defillama.com/protocol/${best.slug}` };
}

// Real, live Solana Tracker /search -- same real, disclosed limitation as checkDexScreener()
// above (ticker-symbol search on a permissionless-token index, not proof of being the real
// venue). Returns candidate hits with `lowConfidence: true`, never authoritative. Solana
// Tracker's own API key is read once via process.env only, never logged/printed here.
async function checkSolanaTracker() {
  const key = process.env.SOLANA_TRACKER_API_KEY;
  if (!key) return { source: 'solanatracker', found: false, lowConfidence: true, note: 'SOLANA_TRACKER_API_KEY not set in this process env -- skipped' };
  const res = await fetchWithRetry('https://data.solanatracker.io/search?query=JTX', { headers: { 'x-api-key': key } }, { maxAttempts: 3, backoffMs: [500, 1500] });
  if (!res || !Array.isArray(res.data)) return { source: 'solanatracker', found: false, lowConfidence: true, note: 'no real response or no data field' };
  const real = res.data.filter(t => t.symbol === 'JTX' && t.mint !== KNOWN_JTX_MEMECOIN_COLLISION_MINT);
  if (real.length === 0) return { source: 'solanatracker', found: false, lowConfidence: true, note: `no real "JTX"-ticker hit beyond any known collision (${res.data.length} raw result(s) for query "JTX")` };
  const best = real[0];
  return {
    source: 'solanatracker',
    found: true,
    lowConfidence: true, // same ticker-collision caveat as dexscreener -- confirmed live during pre-deployment testing this session, when this search returned a second, unrelated JTX-ticker memecoin (1 holder, real $0 24h volume, Jupiter Studio launch)
    mint: best.mint,
    volume24hUsd: Number(best.volume_24h ?? null),
    liquidityUsd: Number(best.liquidityUsd ?? null),
    note: 'candidate only -- see dexscreener note; ticker search cannot confirm this is the real Jito Labs JTX exchange',
  };
}

/**
 * One real poll cycle: checks all 3 real public aggregators for a real, non-collision JTX
 * listing, logs a structured row per source plus a combined summary, updates persisted state
 * (historical readings + readyForRetest flag), and honestly reports "no real data source found
 * yet" when that is the real, current result -- exactly as valid an outcome as a real reading,
 * per this task's own framing.
 */
async function pollOnce(state, cycleNum) {
  const results = {};
  for (const [name, fn] of [['dexscreener', checkDexScreener], ['defillama', checkDefiLlama], ['solanatracker', checkSolanaTracker]]) {
    try {
      results[name] = await fn();
    } catch (e) {
      results[name] = { source: name, found: false, error: `real fetch failure: ${e.message}` };
    }
  }

  // Real, disclosed authority split (see checkDefiLlama/checkDexScreener/checkSolanaTracker
  // header comments): only DefiLlama is trusted to confirm "this is really the Jito Labs JTX
  // exchange, indexed as a curated protocol" -- DexScreener/Solana Tracker hits are real, live
  // data but are ticker-symbol matches on permissionless token searches, which this watcher's own
  // pre-deployment test run showed produce real, unrelated collisions (two confirmed so far: the
  // pump.fun "Jito Trading Exchange" memecoin already documented in TIER_FINDINGS.md, and a second
  // Jupiter-Studio-launched "JTX" token found live during testing, 1 holder, $0 real volume).
  const authoritativeFound = !!results.defillama?.found;
  const lowConfidenceCandidates = Object.values(results).filter(r => r.found && r.lowConfidence);
  const anyFound = authoritativeFound; // "found" for state/threshold purposes means AUTHORITATIVELY found, not just a raw ticker hit
  const volumeReading = authoritativeFound ? null : null; // DefiLlama's /protocols entry does not expose a 24h spot-trading-volume field (it's a TVL-oriented endpoint) -- honestly left null rather than guessed
  const liquidityReading = null; // no authoritative liquidity figure available from DefiLlama either -- see note above; low-confidence candidate figures are logged separately below, never here

  const volumeCrossed = typeof volumeReading === 'number' && volumeReading >= VOLUME_RETEST_THRESHOLD_USD;
  const liquidityCrossed = typeof liquidityReading === 'number' && liquidityReading >= LIQUIDITY_RETEST_THRESHOLD_USD;
  // Real, disclosed readyForRetest logic: becoming authoritatively indexed on DefiLlama is ITSELF
  // a meaningful "this venue matured enough to be curated" signal (per this task's own framing),
  // independent of whether a volume/liquidity figure can also be pulled from that same listing --
  // so authoritativeFound alone is enough to flag readyForRetest, with the two USD thresholds as
  // an additional, stronger trigger if DefiLlama's entry (or a future direct JTX API this watcher
  // doesn't have yet) ever does expose real volume/liquidity figures.
  const readyForRetest = authoritativeFound || volumeCrossed || liquidityCrossed;

  if (anyFound && !state.firstSeenIndexedAt) {
    state.firstSeenIndexedAt = new Date().toISOString();
  }
  if (readyForRetest && !state.readyForRetest) {
    state.readyForRetest = true; // sticky once true -- a real threshold crossing is itself the durable finding
  }

  const reading = {
    cycle: cycleNum,
    ts: new Date().toISOString(),
    anyFound,
    volume24hUsd: volumeReading,
    liquidityUsd: liquidityReading,
    volumeCrossed,
    liquidityCrossed,
    lowConfidenceCandidateCount: lowConfidenceCandidates.length,
  };
  state.readings.push(reading);
  if (state.readings.length > 2000) state.readings = state.readings.slice(-2000); // real, simple bound so state.json can't grow unbounded on an indefinite process
  state.cycleCount = cycleNum;
  state.lastCheckedAt = reading.ts;

  const row = {
    cycle: cycleNum,
    sources: results,
    authoritativeFound,
    anyFound,
    lowConfidenceCandidateCount: lowConfidenceCandidates.length,
    volume24hUsd: volumeReading,
    liquidityUsd: liquidityReading,
    volumeRetestThresholdUsd: VOLUME_RETEST_THRESHOLD_USD,
    liquidityRetestThresholdUsd: LIQUIDITY_RETEST_THRESHOLD_USD,
    volumeCrossed,
    liquidityCrossed,
    readyForRetest,
  };
  logRow(row);

  if (!anyFound && lowConfidenceCandidates.length === 0) {
    console.log(`[jtx_watcher] cycle ${cycleNum}: no real JTX listing (authoritative or candidate) found on DexScreener/DefiLlama/Solana Tracker this cycle -- honest "not indexed yet" result, watcher continues.`);
  } else if (!anyFound) {
    console.log(`[jtx_watcher] cycle ${cycleNum}: no AUTHORITATIVE (DefiLlama) JTX listing yet, but ${lowConfidenceCandidates.length} low-confidence ticker-search candidate(s) found on DexScreener/Solana Tracker this cycle (likely unrelated ticker collisions per this watcher's own pre-deployment finding -- logged for visibility, not trusted, does not affect readyForRetest).`);
  } else {
    console.log(`[jtx_watcher] cycle ${cycleNum}: AUTHORITATIVE REAL LISTING FOUND on DefiLlama -- name=${results.defillama.name} tvlUsd=${results.defillama.tvlUsd} readyForRetest=${readyForRetest}`);
    console.log(`[jtx_watcher] cycle ${cycleNum}: *** JTX HAS CROSSED THE REAL RE-TEST THRESHOLD (becoming a curated DefiLlama listing) *** -- this is a log/state flag only -- no automated action is taken; a future session should re-run this project's real round-trip-quote methodology against JTX.`);
  }

  saveState(state);
}

async function main() {
  console.log(`[jtx_watcher] JTX WATCHER starting -- standing, continuously-running, DRY_RUN-only observational loop checking DexScreener/DefiLlama/Solana Tracker for a real, non-collision JTX listing. interval=${POLL_INTERVAL_MS}ms, maxCycles=${MAX_CYCLES === Infinity ? 'unbounded (production)' : MAX_CYCLES}. Baseline (2026-08-28): 24h volume ~$${BASELINE_VOLUME_24H_USD}, liquidity ~$${BASELINE_LIQUIDITY_USD}. Re-test thresholds: volume>=$${VOLUME_RETEST_THRESHOLD_USD} OR liquidity>=$${LIQUIDITY_RETEST_THRESHOLD_USD}. No wallet, no signer, no signing, no broadcast anywhere in this process or anything it imports -- see file header for the full structural guarantee.`);
  const state = loadState();
  let cycle = state.cycleCount || 0;
  while (cycle < MAX_CYCLES) {
    cycle += 1;
    console.log(`[jtx_watcher] -- cycle ${cycle}${MAX_CYCLES === Infinity ? '' : '/' + MAX_CYCLES} --`);
    try {
      await pollOnce(state, cycle);
    } catch (e) {
      console.error('[jtx_watcher] cycle error (continuing to next cycle):', e);
      logRow({ cycle, fatalCycleError: e.message });
    }
    if (cycle < MAX_CYCLES) await new Promise(r => setTimeout(r, POLL_INTERVAL_MS));
  }
  console.log('[jtx_watcher] bounded run complete (JTX_WATCHER_MAX_CYCLES was set) -- exiting cleanly. A production pm2 deployment leaves this unset and runs forever.');
}

if (require.main === module) {
  main().catch(e => {
    console.error('[jtx_watcher] fatal error:', e);
    process.exit(1);
  });
}

module.exports = {
  checkDexScreener, checkDefiLlama, checkSolanaTracker, pollOnce,
  POLL_INTERVAL_MS, VOLUME_RETEST_THRESHOLD_USD, LIQUIDITY_RETEST_THRESHOLD_USD,
  BASELINE_VOLUME_24H_USD, BASELINE_LIQUIDITY_USD, KNOWN_JTX_MEMECOIN_COLLISION_MINT,
};
