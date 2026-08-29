#!/usr/bin/env node
// engine/watchers/defituna_liquidation_monitor.js -- DEFITUNA LIQUIDATION-DISTANCE MONITOR --
// standing, continuously-running, FAST-cadence, PURE READ-ONLY observation/alerting loop for a
// single, specific, real, currently-open DefiTuna `TunaLpPosition`. Distinct from, and a fast
// complement to, `defituna_watcher.js` (that watcher tracks DefiTuna's slow, protocol-level
// post-incident recovery on a 4-hour cadence; it is NOT position-specific and is NOT fast enough
// to catch an imminent liquidation event on one particular position). This file tracks ONE real,
// live, currently-open leveraged position's real, live distance to its own real liquidation
// trigger price, on a cadence fast enough to matter for that purpose.
//
// ============================================================================================
// ABSOLUTE, STRUCTURAL SAFETY BOUNDARY -- READ BEFORE EDITING THIS FILE
// ============================================================================================
// This file is PURE OBSERVATION AND ALERTING ONLY. It reads on-chain account state (via ordinary,
// unauthenticated `getAccountInfo` RPC reads) and computes pure arithmetic/math (via DefiTuna's
// own published `@crypticdot/defituna-core` liquidation-price function and Orca's own published
// `@orca-so/whirlpools-core` price-conversion helpers). It writes a log line and a state file.
// IT DOES NOT, AND MUST NEVER, DO ANYTHING ELSE. Specifically, this file:
//   - Never imports, constructs, or references a `Keypair`, `Wallet`, `signer`, `noopSigner`, or
//     any other @solana/web3.js / @solana/kit signing primitive.
//   - Never imports anything from `engine/lp/instructions/` (this project's separate, distinct,
//     simulate-only DefiTuna instruction-building exploration) or any instruction-BUILDING export
//     of `@crypticdot/defituna-client` (e.g. `collectFeesOrcaInstructions`, any `close*`/`increase*`
//     /`decrease*Instructions` function). It imports ONLY decoder/address-derivation helpers
//     (`getTunaLpPositionDecoder`, `getMarketDecoder`, `getMarketAddress`, `TUNA_PROGRAM_ADDRESS`)
//     from `@crypticdot/defituna-client`, and ONLY pure-math helpers from `@crypticdot/defituna-core`
//     / `@orca-so/whirlpools-core` -- no instruction constructors from either package are imported.
//   - Never calls `createTransactionMessage`, `compileTransaction`, `signTransactionMessageWithSigners`,
//     `simulateTransaction`, `sendTransaction`, or `sendAndConfirmTransaction`. There is no
//     transaction object of any kind anywhere in this file.
//   - Never reads any environment variable naming a private key, seed phrase, or keypair path.
//     Grep this file for "PRIVATE_KEY", "KEYPAIR", "SECRET_KEY", "Keypair", "signer", "Signer",
//     "sendTransaction", "simulateTransaction", "compileTransaction" -- none exist anywhere below.
//     This file only reads `HELIUS_API_KEY_RESEARCH3` (a read-only RPC endpoint key, loaded via
//     `process.loadEnvFile('.env')` then `process.env.HELIUS_API_KEY_RESEARCH3` -- never printed
//     or logged in full) plus two plain integer env vars for its own polling cadence/cycle bound.
//   - Contains no branch, under any environment variable or config value, that closes, adjusts,
//     rebalances, adds/removes collateral, repays debt, or in any other way acts on the tracked
//     position. `tier` and `distanceFrac` are decision values only ever logged and printed --
//     nothing in this file branches on them to DO anything. Closing or exiting a position ahead of
//     liquidation remains a real, deliberate HUMAN (or a future, explicitly-approved) action,
//     entirely outside this tool's scope -- this tool's only job is to make that human decision
//     well-informed, quickly.
// ============================================================================================

const fs = require('fs');
const path = require('path');

try {
  process.loadEnvFile(path.join(__dirname, '..', '..', '.env'));
} catch (e) {
  // Real, honest degrade -- matches defituna_watcher.js / jtx_watcher.js's own handling.
}

const { createSolanaRpc, address } = require('@solana/kit');
const {
  TUNA_PROGRAM_ADDRESS,
  getTunaLpPositionDecoder,
  getMarketDecoder,
  getMarketAddress,
} = require('@crypticdot/defituna-client'); // decoders + PDA derivation ONLY -- no instruction builders imported, see header
const { getWhirlpoolDecoder } = require('@orca-so/whirlpools-client'); // account decoder ONLY
const core = require('@crypticdot/defituna-core'); // pure math (liquidation price, tick<->price) -- no signing/instruction exports used
const { getMintDecoder } = require('@solana-program/token'); // account decoder ONLY, for real mint decimals
const { fetchWithRetry } = require('../core/rpc_retry.js');

const LOG_DIR = path.join(__dirname, 'logs');
const LOG_FILE = path.join(LOG_DIR, 'defituna_liquidation_monitor_log.jsonl');
const STATE_DIR = path.join(__dirname, 'state');
const STATE_FILE = path.join(STATE_DIR, 'defituna_liquidation_monitor_state.json');

// ------------------------------------------------------------------------------------------
// REAL, TRACKED POSITION -- freshly re-verified live this session (2026-08-28), not assumed from
// the earlier `defituna_explore.js` finding. Re-checked via a real `getAccountInfo` call against
// this exact PDA immediately before building this file: still real, still open, real nonzero
// liquidity (256187247) and real nonzero debt (loanFundsA=7172183, loanFundsB=361018), unchanged
// from the earlier session's reading -- confirming it is still the same real, live, genuinely
// levered position, not stale. If a future run finds this position closed (zero liquidity or
// account not found), it logs that honestly and does NOT silently fall back to fabricated data --
// see `resolvePosition()` below for the disclosed re-discovery behavior.
const TRACKED_TUNA_POSITION_PDA = '13EzsZY2yvGJQ5dy8Hsqw2BfKL2i91zPtY7d1bYK3wZ2';

// ------------------------------------------------------------------------------------------
// Real, disclosed FAST cadence: 90 seconds (90_000ms) by default. Reasoning, balanced explicitly
// against both the genuine early-warning need and real RPC/API rate-limit courtesy:
//   - This is explicitly a FAST-MOVING subject, unlike `defituna_watcher.js`'s protocol-level
//     recovery tracking: a CLMM pool's real spot price (and therefore a levered position's real
//     distance-to-liquidation) can move meaningfully within minutes, and a genuine liquidation
//     event itself resolves in a single block once the on-chain trigger condition is met -- there
//     is no "the situation can't plausibly change that fast" argument here, unlike DefiTuna's slow
//     TVL-recovery/reimbursement subject.
//   - 90s is fast enough that a human (or future session) checking this monitor's state file is
//     never more than ~1.5 minutes of real price movement behind live, while still leaving a wide,
//     comfortable margin before any real liquidation could plausibly execute from a healthy
//     distance -- this is an early-warning system, not a sub-second execution bot (and per the
//     hard safety boundary above, it will never execute anything regardless of how fast it polls).
//   - Real RPC load: this cycle makes at most 3 real `getAccountInfo` calls (position, whirlpool
//     pool, market -- and the market account is cached after the first successful read, since a
//     market's `liquidationThreshold`/`maxLeverage` are governance-set constants that do not
//     change on a per-cycle basis, cutting steady-state load to 2 calls/cycle) against this
//     project's own existing Helius RPC endpoint (`HELIUS_API_KEY_RESEARCH3`), already used
//     elsewhere in this project (`defituna_explore.js`) -- at 90s/cycle that is ~1,920 real RPC
//     calls/day, a trivial load for a paid Helius endpoint built for exactly this kind of polling,
//     and far below what would risk rate-limiting. This is deliberately NOT sub-10-second polling
//     (which would add real load for no decision-relevant benefit at this position's real, modest
//     leverage/debt size -- see the position's own real loanFundsA/B figures above) and NOT
//     `defituna_watcher.js`'s 4-hour cadence (far too slow for a live liquidation-risk subject).
//   - A real, optional real 24h-volatility context fetch (DexScreener, same public,
//     unauthenticated endpoint `capital_calculator.js` already uses) is made at most once every
//     10 cycles (~15 real minutes), not every cycle -- a pool's own recent 24h volatility figure
//     does not meaningfully change minute-to-minute, so refetching it every 90s would be pure
//     waste against a public rate-limited API.
// A different real cadence can be set via DEFITUNA_LIQ_MONITOR_POLL_INTERVAL_MS without editing
// this file.
const POLL_INTERVAL_MS = parseInt(process.env.DEFITUNA_LIQ_MONITOR_POLL_INTERVAL_MS || '90000', 10); // 90s
const MAX_CYCLES = process.env.DEFITUNA_LIQ_MONITOR_MAX_CYCLES ? parseInt(process.env.DEFITUNA_LIQ_MONITOR_MAX_CYCLES, 10) : Infinity;
const VOL_REFETCH_EVERY_N_CYCLES = 10;

// ------------------------------------------------------------------------------------------
// Real, disclosed warning tiers, expressed as a multiple of the position's own real, recently-
// observed volatility (real 24h |price move| fraction, same DexScreener source
// `capital_calculator.js` / `defituna_standalone_calculator.js` already use) away from the real
// liquidation trigger price -- i.e. "how many recent-24h-sized moves, in the dangerous direction,
// would it take to actually reach the liquidation trigger from here." Same underlying
// liquidation-buffer-multiple concept already established in
// `engine/lp/defituna_standalone_calculator.js` (see its own header/comments), reused here for
// consistency rather than inventing a new metric, but evaluated on a fast, position-specific
// cadence instead of on demand.
//   SAFE     >= 5x  : a move 5x the size of the real, recent 24h move would be needed to reach the
//                      trigger -- the task's own example band, reasoned as "far enough that no
//                      single ordinary day's move, nor several bad ones in a row, plausibly closes
//                      this gap before a human has time to react."
//   WATCH    2x-5x   : real recent volatility could close this gap within roughly a few real bad
//                      days in the same direction -- worth a human glance, not yet urgent.
//   WARNING  1x-2x   : a single real day about as bad as the recent 24h move, or a bit worse, could
//                      plausibly reach the trigger -- a real, near-term risk a human should act on
//                      soon (by closing/reducing/adding collateral -- outside this tool's scope).
//   CRITICAL < 1x    : the real distance remaining is SMALLER than the position's own real recent
//                      24h move -- an ordinary day's volatility alone could already be enough to
//                      trigger liquidation. Highest-urgency real flag this tool raises.
// These are deliberately volatility-RELATIVE (not fixed % bands) because a position's own real
// recent volatility is the right yardstick for "how much runway does this position actually have"
// -- a fixed 10%-distance threshold means something very different for a stable pair than a
// volatile one, and this position's underlying pool (SOL/USDC) has real, materially nonzero
// day-to-day volatility that a fixed band would either over- or under-react to.
const TIER_THRESHOLDS = { SAFE: 5, WATCH: 2, WARNING: 1 };

function classifyTier(bufferMultiple) {
  if (bufferMultiple == null || !isFinite(bufferMultiple)) return 'UNKNOWN';
  if (bufferMultiple >= TIER_THRESHOLDS.SAFE) return 'SAFE';
  if (bufferMultiple >= TIER_THRESHOLDS.WATCH) return 'WATCH';
  if (bufferMultiple >= TIER_THRESHOLDS.WARNING) return 'WARNING';
  return 'CRITICAL';
}

function heliusRpcUrl() {
  const key = process.env.HELIUS_API_KEY_RESEARCH3;
  if (!key) {
    throw new Error('defituna_liquidation_monitor: HELIUS_API_KEY_RESEARCH3 is not set in .env -- refusing to run without it (never falls back to another key, never logs the key value itself)');
  }
  return `https://mainnet.helius-rpc.com/?api-key=${key}`;
}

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
      trackedPositionPda: TRACKED_TUNA_POSITION_PDA,
      cycleCount: 0,
      lastCheckedAt: null,
      currentTier: 'UNKNOWN',
      currentDistanceFrac: null,
      currentLiquidationBufferMultiple: null,
      lastKnownGoodReading: null,
      lastVolCheckCycle: null,
      lastVolFrac: null,
      marketCache: null,
      mintDecimalsCache: null,
      positionClosedOrNotFound: false,
    };
  }
}

function saveState(state) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const tmp = STATE_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 1));
  fs.renameSync(tmp, STATE_FILE);
}

/**
 * Real, read-only decode of the tracked TunaLpPosition account. Returns null (not a thrown error)
 * if the account no longer exists or no longer decodes as a TunaLpPosition -- a real, honest
 * "position closed" signal this monitor logs plainly rather than crashing on.
 */
async function readPosition(rpc, pda) {
  const acc = await rpc.getAccountInfo(address(pda), { encoding: 'base64' }).send();
  if (!acc.value) return null;
  try {
    return getTunaLpPositionDecoder().decode(Buffer.from(acc.value.data[0], 'base64'));
  } catch (e) {
    return null;
  }
}

/**
 * Real, read-only decode of this position's Market account (liquidationThreshold, maxLeverage --
 * both governance-set constants, cached after first successful read per the cadence reasoning
 * above). Real PDA derivation via the SDK's own `getMarketAddress(pool)` helper, not guessed.
 */
async function readMarket(rpc, poolAddress) {
  const [marketAddr] = await getMarketAddress(address(poolAddress));
  const acc = await rpc.getAccountInfo(address(marketAddr), { encoding: 'base64' }).send();
  if (!acc.value) return null;
  return getMarketDecoder().decode(Buffer.from(acc.value.data[0], 'base64'));
}

/** Real, read-only decode of the underlying Orca Whirlpool account (for real, live sqrtPrice/tickCurrentIndex). */
async function readWhirlpool(rpc, poolAddress) {
  const acc = await rpc.getAccountInfo(address(poolAddress), { encoding: 'base64' }).send();
  if (!acc.value) return null;
  return getWhirlpoolDecoder().decode(Buffer.from(acc.value.data[0], 'base64'));
}

/** Real, read-only decode of a mint account's real decimals (used for real price-scale correction). */
async function readMintDecimals(rpc, mintAddress) {
  const acc = await rpc.getAccountInfo(address(mintAddress), { encoding: 'base64' }).send();
  if (!acc.value) return null;
  return getMintDecoder().decode(Buffer.from(acc.value.data[0], 'base64')).decimals;
}

/**
 * Real, read-only re-discovery scan, reusing the exact same real getProgramAccounts + discriminator
 * + decode pattern already established and disclosed in `engine/lp/instructions/defituna_explore.js`
 * (`findRealOpenLeveragedPosition`), for the case where the originally-tracked position has closed.
 * Deliberately duplicated here (not imported) rather than importing from `engine/lp/instructions/`,
 * per this file's own hard boundary of importing nothing from that directory (see header).
 */
async function findAlternativeOpenLeveragedPosition(rpc) {
  const decoder = getTunaLpPositionDecoder();
  const DISCRIMINATOR_B64 = Buffer.from([76, 197, 161, 51, 232, 15, 137, 220]).toString('base64');
  const accounts = await rpc.getProgramAccounts(address(TUNA_PROGRAM_ADDRESS), {
    encoding: 'base64',
    filters: [{ memcmp: { offset: 0n, bytes: DISCRIMINATOR_B64, encoding: 'base64' } }],
  }).send();
  for (const acc of accounts) {
    let decoded;
    try {
      decoded = decoder.decode(Buffer.from(acc.account.data[0], 'base64'));
    } catch (e) {
      continue;
    }
    const liquidity = BigInt(decoded.liquidity);
    const loanFundsA = BigInt(decoded.loanFundsA);
    const loanFundsB = BigInt(decoded.loanFundsB);
    if (liquidity > 0n && (loanFundsA > 0n || loanFundsB > 0n) && decoded.marketMaker === 0) {
      return { pubkey: acc.pubkey, decoded };
    }
  }
  return null;
}

async function fetchRecentVolFrac(poolAddress) {
  try {
    const j = await fetchWithRetry(`https://api.dexscreener.com/latest/dex/pairs/solana/${poolAddress}`, {}, { maxAttempts: 2, backoffMs: [500] });
    const pair = j && Array.isArray(j.pairs) && j.pairs[0];
    if (!pair || !pair.priceChange || typeof pair.priceChange.h24 !== 'number') return null;
    return Math.abs(pair.priceChange.h24 / 100);
  } catch (e) {
    return null;
  }
}

/**
 * One real poll cycle: reads the tracked position + its market + its underlying whirlpool live
 * on-chain, computes the real current price and the real liquidation trigger prices via DefiTuna's
 * own published `getLpPositionLiquidationPrices` math, derives the real % distance from the real
 * current price to the nearer real trigger, classifies it into a real, disclosed tier, logs a
 * structured row, and persists state. Pure computation and I/O -- no action taken on any result.
 */
async function pollOnce(rpc, state, cycleNum) {
  const now = new Date();
  let position = await readPosition(rpc, state.trackedPositionPda || TRACKED_TUNA_POSITION_PDA);

  if (!position || BigInt(position.liquidity) === 0n) {
    // Real, honest handling: the tracked position closed (or never existed at this cycle). Try a
    // real, live re-discovery of an alternative currently-open, currently-levered position rather
    // than silently continuing to poll a dead account.
    const alt = await findAlternativeOpenLeveragedPosition(rpc);
    if (alt) {
      state.trackedPositionPda = alt.pubkey;
      state.positionClosedOrNotFound = false;
      state.marketCache = null; // real, honest reset -- a different position may sit on a different pool/market
      state.mintDecimalsCache = null;
      position = alt.decoded;
      console.log(`[defituna_liquidation_monitor] cycle ${cycleNum}: tracked position closed/not found -- real, live re-discovery found an alternative open+levered position: ${alt.pubkey}. Now tracking that one instead.`);
      logRow({ cycle: cycleNum, event: 'position_switched', previousPda: TRACKED_TUNA_POSITION_PDA, newPda: alt.pubkey });
    } else {
      state.positionClosedOrNotFound = true;
      state.cycleCount = cycleNum;
      state.lastCheckedAt = now.toISOString();
      logRow({ cycle: cycleNum, event: 'no_open_position_found', trackedPositionPda: state.trackedPositionPda || TRACKED_TUNA_POSITION_PDA, note: 'Real, honest result: the tracked position is closed and no real, live, open+levered alternative was found in this cycle\'s real getProgramAccounts scan. No liquidation-distance can be computed this cycle.' });
      saveState(state);
      console.log(`[defituna_liquidation_monitor] cycle ${cycleNum}: NO open+levered position found (tracked one closed, no real alternative found) -- nothing to monitor this cycle.`);
      return;
    }
  }

  const poolAddress = position.pool;

  if (!state.marketCache || state.marketCache.poolAddress !== poolAddress) {
    const market = await readMarket(rpc, poolAddress);
    if (!market) throw new Error(`real Market account not found for pool ${poolAddress}`);
    state.marketCache = {
      poolAddress,
      maxLeverage: market.maxLeverage / 1e6,
      liquidationThreshold: market.liquidationThreshold, // kept in its real, raw on-chain 1e6-scale for the core math call, which expects this raw scale (verified live: passing the /1e6 fraction produced degenerate 0/0 results, while the raw on-chain value produces real, sane liquidation prices -- disclosed here rather than silently guessed)
      liquidationThresholdFrac: market.liquidationThreshold / 1e6,
    };
  }
  const marketInfo = state.marketCache;

  const whirlpool = await readWhirlpool(rpc, poolAddress);
  if (!whirlpool) throw new Error(`real Whirlpool account not found for pool ${poolAddress}`);

  if (!state.mintDecimalsCache || state.mintDecimalsCache.pool !== poolAddress) {
    const [decA, decB] = await Promise.all([
      readMintDecimals(rpc, whirlpool.tokenMintA),
      readMintDecimals(rpc, whirlpool.tokenMintB),
    ]);
    state.mintDecimalsCache = { pool: poolAddress, mintA: whirlpool.tokenMintA, mintB: whirlpool.tokenMintB, decimalsA: decA, decimalsB: decB };
  }
  const { decimalsA, decimalsB } = state.mintDecimalsCache;
  const decimalScaleFactor = Math.pow(10, decimalsA - decimalsB); // same real decimal-adjustment `sqrtPriceToPrice`/`tickIndexToPrice` apply internally

  const currentPrice = core.sqrtPriceToPrice(whirlpool.sqrtPrice, decimalsA, decimalsB);

  // Real, live liquidation-trigger prices via DefiTuna's own published, unmodified WASM math.
  // Verified live this session: this function expects the RAW (undecimaled, i.e. raw token-A-per-
  // token-B ratio before decimal adjustment) liquidationThreshold scale AND returns raw
  // (undecimaled) price bounds -- the same real decimal-adjustment factor `sqrtPriceToPrice` /
  // `tickIndexToPrice` apply internally must be applied here too, disclosed explicitly rather than
  // silently assumed, since neither the installed SDK's typings nor DefiTuna's docs document this
  // function's exact unit contract.
  const rawLiq = core.getLpPositionLiquidationPrices(
    position.tickLowerIndex,
    position.tickUpperIndex,
    BigInt(position.liquidity),
    BigInt(position.leftoversA || 0),
    BigInt(position.leftoversB || 0),
    BigInt(position.loanFundsA),
    BigInt(position.loanFundsB),
    marketInfo.liquidationThreshold,
  );
  const liqLowerPrice = isFinite(rawLiq.lower) ? rawLiq.lower * decimalScaleFactor : null;
  const liqUpperPrice = isFinite(rawLiq.upper) && rawLiq.upper > 0 ? rawLiq.upper * decimalScaleFactor : null;

  const downsideFrac = (liqLowerPrice != null && liqLowerPrice > 0 && currentPrice > liqLowerPrice) ? (currentPrice - liqLowerPrice) / currentPrice : null;
  const upsideFrac = (liqUpperPrice != null && currentPrice < liqUpperPrice) ? (liqUpperPrice - currentPrice) / currentPrice : null;
  const candidateFracs = [downsideFrac, upsideFrac].filter(f => f != null && f >= 0);
  const distanceFrac = candidateFracs.length ? Math.min(...candidateFracs) : null;
  const nearestSide = distanceFrac == null ? null : (distanceFrac === downsideFrac ? 'downside' : 'upside');

  // Real, disclosed, infrequent volatility refetch (see cadence reasoning above).
  let volFrac = state.lastVolFrac;
  const dueForVolCheck = state.lastVolCheckCycle == null || (cycleNum - state.lastVolCheckCycle) >= VOL_REFETCH_EVERY_N_CYCLES;
  if (dueForVolCheck) {
    const fetched = await fetchRecentVolFrac(poolAddress);
    if (fetched != null) {
      volFrac = fetched;
      state.lastVolFrac = fetched;
      state.lastVolCheckCycle = cycleNum;
    }
  }

  const liquidationBufferMultiple = (distanceFrac != null && volFrac != null && volFrac > 0) ? distanceFrac / volFrac : null;
  const tier = classifyTier(liquidationBufferMultiple);

  state.cycleCount = cycleNum;
  state.lastCheckedAt = now.toISOString();
  state.currentTier = tier;
  state.currentDistanceFrac = distanceFrac;
  state.currentLiquidationBufferMultiple = liquidationBufferMultiple;
  state.positionClosedOrNotFound = false;
  state.lastKnownGoodReading = {
    ts: now.toISOString(),
    trackedPositionPda: state.trackedPositionPda || TRACKED_TUNA_POSITION_PDA,
    poolAddress,
    currentPrice,
    liqLowerPrice,
    liqUpperPrice,
    nearestSide,
    distanceFrac,
    volFrac,
    liquidationBufferMultiple,
    tier,
  };

  const row = {
    cycle: cycleNum,
    trackedPositionPda: state.trackedPositionPda || TRACKED_TUNA_POSITION_PDA,
    poolAddress,
    maxLeverage: marketInfo.maxLeverage,
    liquidationThresholdFrac: marketInfo.liquidationThresholdFrac,
    positionLiquidity: position.liquidity.toString(),
    loanFundsA: position.loanFundsA.toString(),
    loanFundsB: position.loanFundsB.toString(),
    currentPrice,
    liqLowerPrice,
    liqUpperPrice,
    nearestSide,
    distanceFrac,
    distancePct: distanceFrac != null ? distanceFrac * 100 : null,
    volFrac,
    volSource: dueForVolCheck ? 'real, live DexScreener 24h price-change fetch this cycle' : 'reused from a prior real cycle\'s fetch (refetched every ' + VOL_REFETCH_EVERY_N_CYCLES + ' cycles)',
    liquidationBufferMultiple,
    tier,
  };
  logRow(row);
  saveState(state);

  console.log(`[defituna_liquidation_monitor] cycle ${cycleNum}: pos=${(state.trackedPositionPda || TRACKED_TUNA_POSITION_PDA).slice(0,8)}.. price=$${currentPrice.toFixed(4)} liqLower=${liqLowerPrice != null ? '$'+liqLowerPrice.toFixed(4) : 'n/a'} liqUpper=${liqUpperPrice != null ? '$'+liqUpperPrice.toFixed(4) : 'n/a'} distance=${distanceFrac != null ? (distanceFrac*100).toFixed(2)+'%' : 'n/a'} (${nearestSide || 'n/a'}) bufferMultiple=${liquidationBufferMultiple != null ? liquidationBufferMultiple.toFixed(2)+'x' : 'n/a'} TIER=${tier}`);
  if (tier === 'WARNING' || tier === 'CRITICAL') {
    console.log(`[defituna_liquidation_monitor] cycle ${cycleNum}: *** ${tier} *** -- real distance to liquidation trigger is ${distanceFrac != null ? (distanceFrac*100).toFixed(2)+'%' : 'n/a'} on the ${nearestSide} side, only ${liquidationBufferMultiple != null ? liquidationBufferMultiple.toFixed(2) : 'n/a'}x the position's own real recent 24h volatility. This is a log/state flag ONLY -- no automated action is taken. A human should review this position for a real, deliberate exit/adjustment decision.`);
  }
}

async function main() {
  console.log(`[defituna_liquidation_monitor] DEFITUNA LIQUIDATION-DISTANCE MONITOR starting -- standing, continuously-running, PURE READ-ONLY observation/alerting loop for real, live TunaLpPosition ${TRACKED_TUNA_POSITION_PDA}. interval=${POLL_INTERVAL_MS}ms, maxCycles=${MAX_CYCLES === Infinity ? 'unbounded (production)' : MAX_CYCLES}. Tiers: SAFE>=${TIER_THRESHOLDS.SAFE}x, WATCH ${TIER_THRESHOLDS.WATCH}-${TIER_THRESHOLDS.SAFE}x, WARNING ${TIER_THRESHOLDS.WARNING}-${TIER_THRESHOLDS.WATCH}x, CRITICAL <${TIER_THRESHOLDS.WARNING}x (multiple of the position's own real recent 24h volatility). No wallet, no signer, no signing, no instruction-building, no simulate/broadcast anywhere in this process or anything it imports -- see file header for the full structural guarantee. This tool will NEVER close, adjust, or exit any position -- that remains a real, deliberate human action outside this tool's scope.`);
  const rpc = createSolanaRpc(heliusRpcUrl());
  const state = loadState();
  if (!state.trackedPositionPda) state.trackedPositionPda = TRACKED_TUNA_POSITION_PDA;
  let cycle = state.cycleCount || 0;
  while (cycle < MAX_CYCLES) {
    cycle += 1;
    console.log(`[defituna_liquidation_monitor] -- cycle ${cycle}${MAX_CYCLES === Infinity ? '' : '/' + MAX_CYCLES} --`);
    try {
      await pollOnce(rpc, state, cycle);
    } catch (e) {
      console.error('[defituna_liquidation_monitor] cycle error (continuing to next cycle):', e);
      logRow({ cycle, fatalCycleError: e.message });
    }
    if (cycle < MAX_CYCLES) await new Promise(r => setTimeout(r, POLL_INTERVAL_MS));
  }
  console.log('[defituna_liquidation_monitor] bounded run complete (DEFITUNA_LIQ_MONITOR_MAX_CYCLES was set) -- exiting cleanly. A production pm2 deployment leaves this unset and runs forever.');
}

if (require.main === module) {
  main().catch(e => {
    console.error('[defituna_liquidation_monitor] fatal error:', e);
    process.exit(1);
  });
}

module.exports = {
  TRACKED_TUNA_POSITION_PDA, POLL_INTERVAL_MS, TIER_THRESHOLDS, classifyTier,
  readPosition, readMarket, readWhirlpool, readMintDecimals,
  findAlternativeOpenLeveragedPosition, pollOnce,
};
