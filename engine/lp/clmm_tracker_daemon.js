// engine/lp/clmm_tracker_daemon.js -- CLMM TRACKER DAEMON: standing, continuously-running,
// DRY_RUN-only observational loop over pool_monitor.js/position_ledger.js/rebalance_trigger.js/
// harvest_trigger.js. Extends the Phase 2 pool_monitor.js pattern (which only ever ran as a
// one-off, fixed-cycle manual invocation) into a real long-lived pm2-managed process, the same
// role engine/run.js plays for the copy-trade engine -- see engine/lp/README.md.
//
// ============================================================================================
// ABSOLUTE SAFETY GUARANTEE -- READ BEFORE EDITING THIS FILE
// ============================================================================================
// This process is STRUCTURALLY INCAPABLE of ever touching a real wallet or the real network:
//   - No `Keypair`, `Wallet`, `signer`, or any @solana/web3.js signing primitive is imported,
//     constructed, or referenced anywhere in this file or any module it requires
//     (position_model.js, position_ledger.js, rebalance_trigger.js, harvest_trigger.js,
//     core/rpc_retry.js -- all read-only/pure-decision/HTTP-GET-only modules, verified by
//     inspection before this daemon was wired to them).
//   - No `sendTransaction`, `sendAndConfirmTransaction`, or any broadcast call exists in this
//     file. The only network calls this file makes are unauthenticated public GET requests to
//     each venue's own read-only indexer API (Raydium api-v3, Orca api v2, Meteora
//     dlmm.datapi) -- the exact same calls pool_monitor.js already made as a one-off script.
//   - No environment variable naming a private key, seed phrase, or keypair path is read
//     anywhere in this file (grep this file for "PRIVATE_KEY", "KEYPAIR", "SECRET_KEY" --
//     none exist). The only env vars this file reads are LP_TRACKER_POLL_INTERVAL_MS (a
//     plain integer) and LP_TRACKER_MAX_CYCLES (a plain integer, undefined = run forever).
//   - engine/lp/instructions/*.js (the real Orca/Raydium instruction builders) are never
//     imported by this file. This daemon never builds, signs, or simulates a transaction of
//     any kind -- it only reads prices/TVL/fees and evaluates the same pure decision functions
//     pool_monitor.js already used (evaluateRebalanceTrigger/evaluateHarvestTrigger), which
//     themselves have no side effects and call nothing.
//   - There is no code path in this file, at any point, under any environment variable or
//     config value, that opens a real position, rebalances a real position, harvests a real
//     fee, or closes a real position. "shouldRebalance"/"shouldHarvest" are decision booleans
//     that are only ever logged and printed -- nothing in this file (or anything it calls)
//     branches on them to DO anything. This is enforced by construction (no executor module
//     exists anywhere in engine/lp/ -- see README.md's explicit "TRIGGER ONLY, no executor"
//     framing for rebalance_trigger.js/harvest_trigger.js), not by a runtime flag that could
//     be flipped.
// ============================================================================================

const fs = require('fs');
const path = require('path');
const { fetchWithRetry } = require('../core/rpc_retry.js');
const { Position } = require('./position_model.js');
const { PositionLedger } = require('./position_ledger.js');
const { evaluateRebalanceTrigger } = require('./rebalance_trigger.js');
const { evaluateHarvestTrigger } = require('./harvest_trigger.js');

const LOG_DIR = path.join(__dirname, 'logs');
const LOG_FILE = path.join(LOG_DIR, 'clmm_tracker_log.jsonl');

// ------------------------------------------------------------------------------------------
// Real, disclosed polling cadence for this STANDING process (distinct from pool_monitor.js's
// old 15s TEST interval, which existed only to fit several cycles into a short manual
// verification session). This daemon tracks 5 pools across 3 separate public, unauthenticated
// venue APIs (Raydium api-v3, Orca api v2, Meteora dlmm.datapi) every cycle -- i.e. up to 5 GET
// requests per cycle, forever. Chosen default: 10 minutes (600_000ms).
//
// Reasoning:
//   - CLMM pool prices do not need sub-minute polling for a MONITORING-only (non-executing) use
//     case -- pool_monitor.js's own file header already made this point for its 60s "production"
//     suggestion at 2 pools; this daemon is observational only (same as that), never rebalances/
//     harvests anything in real time, so there is no latency-sensitive real action downstream of
//     a poll that would justify tighter polling.
//   - rebalance_trigger.js's own default DEFAULT_OUT_OF_RANGE_MINUTES_THRESHOLD is 10 minutes --
//     i.e. the trigger logic itself treats "out of range for less than ~10 minutes" as
//     indistinguishable from noise. Polling faster than the trigger's own noise floor would only
//     generate more log volume without changing any decision, since consecutiveOutOfRangeMs is
//     wall-clock-accumulated between polls regardless of poll granularity, and edge-breach
//     detection (the immediate-fire path) only needs to catch a decisive move, not an instant one.
//   - This is now a genuinely standing, indefinite process (unlike the old one-off test run) --
//     3 free/unauthenticated public indexer APIs is real, if modest, real load; at 5 pools every
//     10 minutes this is 30 GET requests/hour total across all 3 venues combined (roughly 1 every
//     2 minutes on average), comfortably inside any reasonable public-API fair-use expectation,
//     with a real per-request 3-attempt/backoff retry already in fetchWithRetry from
//     pool_monitor.js's own pattern, reused unchanged here.
// A different real cadence can be set via LP_TRACKER_POLL_INTERVAL_MS without editing this file.
const POLL_INTERVAL_MS = parseInt(process.env.LP_TRACKER_POLL_INTERVAL_MS || '600000', 10); // 10 minutes
// Real, explicit "run forever" default for a standing pm2 process -- MAX_CYCLES only exists so a
// manual verification run (or a future test) can bound it; a production pm2-managed run leaves
// LP_TRACKER_MAX_CYCLES unset and this loops indefinitely, restarted by pm2 only on a real crash.
const MAX_CYCLES = process.env.LP_TRACKER_MAX_CYCLES ? parseInt(process.env.LP_TRACKER_MAX_CYCLES, 10) : Infinity;

// Real +/-10% range width -- same RANGE_D assumption pool_monitor.js/capital_calculator.js/
// lp_research/compute.js all used, kept identical so this daemon's live reads stay directly
// comparable to that prior research rather than introducing a second, incompatible model.
const RANGE_D = 0.10;
// Real, illustrative simulated position size, matching pool_monitor.js/compute.js's own constant.
// Not a real capital allocation decision -- portfolio-level sizing is portfolio_allocator.js's
// job, out of scope for this tracking daemon, which exists to track hypothetical per-pool status.
const SIMULATED_POSITION_USD = 10000;

// Real, live-verified pool addresses -- the full 5-pool set from capital_calculator.js's own
// POOLS list (README.md's "CLMM pools tracked" section), extended here from pool_monitor.js's
// original 2-pool subset to all 5 pools this project has real, disclosed live coverage for.
const POOLS = [
  { name: 'Raydium WSOL/PUMP', venue: 'raydium', poolAddress: '45ssPkUQs1ssbeDqxD2mZrMdJYAXF7GyQyhS5xDXuWC5', tokenA: 'WSOL', tokenB: 'PUMP' },
  { name: 'Orca SOL/HYPE', venue: 'orca', poolAddress: '31KrYUDzgEQhEgr1JSNVfHAknWACcF97CtUaU8enKQsy', tokenA: 'SOL', tokenB: 'HYPE' },
  { name: 'Orca SOL/cbBTC', venue: 'orca', poolAddress: 'CeaZcxBNLpJWtxzt58qQmfMBtJY8pQLvursXTJYGQpbN', tokenA: 'SOL', tokenB: 'cbBTC' },
  { name: 'Orca SOL/whETH', venue: 'orca', poolAddress: 'HktfL7iwGKT5QHjywQkcDnZXScoh811k7akrMZJkCcEF', tokenA: 'SOL', tokenB: 'whETH' },
  { name: 'Meteora SOL/USDC', venue: 'meteora', poolAddress: '5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6', tokenA: 'SOL', tokenB: 'USDC' },
];

function logRow(entry) {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.appendFileSync(LOG_FILE, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n');
}

// Real, live price/tvl/fee fetch -- Raydium v3, same call pool_monitor.js already made.
async function fetchRaydiumPrice(poolAddress) {
  const j = await fetchWithRetry(`https://api-v3.raydium.io/pools/info/ids?ids=${poolAddress}`, {}, { maxAttempts: 3, backoffMs: [500, 1500] });
  if (!j || !j.success || !Array.isArray(j.data) || !j.data[0]) return null;
  const pool = j.data[0];
  const price = Number(pool.price);
  if (!(price > 0)) return null;
  const tvlUsd = Number(pool.tvl);
  const fee24hUsd = pool.day ? Number(pool.day.volumeFee) : null;
  return { price, tvlUsd, fee24hUsd };
}

// Real, live price/tvl/fee fetch -- Orca v2, same call pool_monitor.js already made.
async function fetchOrcaPrice(poolAddress) {
  const j = await fetchWithRetry(`https://api.orca.so/v2/solana/pools/${poolAddress}`, {}, { maxAttempts: 3, backoffMs: [500, 1500] });
  if (!j || !j.data) return null;
  const price = Number(j.data.price);
  if (!(price > 0)) return null;
  const tvlUsd = Number(j.data.tvlUsdc);
  const fee24hUsd = (j.data.stats && j.data.stats['24h']) ? Number(j.data.stats['24h'].fees) : null;
  return { price, tvlUsd, fee24hUsd };
}

// Real, live price/tvl/fee fetch -- Meteora DLMM (dlmm.datapi.meteora.ag), same live endpoint
// capital_calculator.js's fetchMeteoraPool() verified live 2026-08-27 (see that file's header
// comment for the full real disclosure of this venue's API history/data-quality caveats).
// `current_price` is the field this endpoint uses for the venue's own live SOL/USDC price.
async function fetchMeteoraPrice(poolAddress) {
  const j = await fetchWithRetry(`https://dlmm.datapi.meteora.ag/pools/${poolAddress}`, {}, { maxAttempts: 3, backoffMs: [500, 1500] });
  if (!j || !j.address) return null;
  const price = Number(j.current_price);
  if (!(price > 0)) return null;
  const tvlUsd = Number(j.tvl);
  const fee24hUsd = (j.fees && typeof j.fees['24h'] === 'number') ? Number(j.fees['24h']) : null;
  return { price, tvlUsd, fee24hUsd };
}

async function fetchLivePrice(poolCfg) {
  if (poolCfg.venue === 'raydium') return fetchRaydiumPrice(poolCfg.poolAddress);
  if (poolCfg.venue === 'orca') return fetchOrcaPrice(poolCfg.poolAddress);
  if (poolCfg.venue === 'meteora') return fetchMeteoraPrice(poolCfg.poolAddress);
  throw new Error(`clmm_tracker_daemon: unknown venue "${poolCfg.venue}"`);
}

/**
 * One real poll cycle across all 5 configured pools -- direct extension of pool_monitor.js's
 * pollOnce(), unchanged in behavior/logic, just carrying the full 5-pool list and writing to
 * this daemon's own log file. PURELY OBSERVATIONAL: reads live data in, evaluates pure decision
 * functions, writes a log row and the persisted ledger -- never calls anything that opens,
 * rebalances, harvests, or closes a real position, because no such function exists anywhere in
 * this codebase for this daemon to call.
 */
async function pollOnce(state, cycleNum, ledger) {
  for (const poolCfg of POOLS) {
    let live;
    try {
      live = await fetchLivePrice(poolCfg);
    } catch (e) {
      logRow({ pool: poolCfg.name, poolAddress: poolCfg.poolAddress, cycle: cycleNum, error: `real fetch failure: ${e.message}` });
      console.error(`[clmm_tracker] ${poolCfg.name}: real fetch failure -- ${e.message}`);
      continue;
    }
    if (!live) {
      logRow({ pool: poolCfg.name, poolAddress: poolCfg.poolAddress, cycle: cycleNum, error: 'real live price fetch returned no data after retries' });
      console.error(`[clmm_tracker] ${poolCfg.name}: no real live price after retries -- skipping this cycle`);
      continue;
    }

    let pos = state[poolCfg.poolAddress];
    if (!pos) {
      pos = new Position({
        poolAddress: poolCfg.poolAddress,
        venue: poolCfg.venue,
        tokenA: poolCfg.tokenA,
        tokenB: poolCfg.tokenB,
        priceLower: live.price * (1 - RANGE_D),
        priceUpper: live.price * (1 + RANGE_D),
        entryPrice: live.price,
        depositUsd: SIMULATED_POSITION_USD,
        simulated: true,
        meta: { name: poolCfg.name, note: 'CLMM tracker daemon -- hypothetical position, never actually opened on-chain, no wallet exists' },
      });
      pos.open();
      state[poolCfg.poolAddress] = pos;
      console.log(`[clmm_tracker] ${poolCfg.name}: opened simulated position at real entry price ${live.price} (range ${pos.priceLower.toFixed(6)}-${pos.priceUpper.toFixed(6)})`);
    }

    const prevStatus = pos.status;
    const status = pos.updateStatus(live.price);
    const il = pos.estimateIL(live.price);

    const ledgerEntry = ledger.updateCycle(poolCfg.poolAddress, {
      status,
      depositUsd: pos.depositUsd,
      tvlUsd: live.tvlUsd,
      fee24hUsd: live.fee24hUsd,
      il,
    });

    const trigger = evaluateRebalanceTrigger({ ledgerEntry, position: pos, currentPrice: live.price });
    const harvestTrigger = evaluateHarvestTrigger({ ledgerEntry });

    const row = {
      pool: poolCfg.name,
      poolAddress: poolCfg.poolAddress,
      venue: poolCfg.venue,
      cycle: cycleNum,
      currentPrice: live.price,
      entryPrice: pos.entryPrice,
      priceLower: pos.priceLower,
      priceUpper: pos.priceUpper,
      status,
      statusChanged: status !== prevStatus,
      ilFrac: Math.round(il.ilFrac * 1e6) / 1e6,
      ilUsd: Math.round(il.ilUsd * 100) / 100,
      simulatedPositionUsd: SIMULATED_POSITION_USD,
      tvlUsd: live.tvlUsd,
      fee24hUsd: live.fee24hUsd,
      ledger: {
        cumulativeFeeIncomeUsd: Math.round(ledgerEntry.cumulativeFeeIncomeUsd * 1e4) / 1e4,
        cumulativeRebalanceCostUsd: ledgerEntry.cumulativeRebalanceCostUsd,
        netReturnEstimateUsd: Math.round(ledgerEntry.netReturnEstimateUsd * 1e4) / 1e4,
        timeInRangeMs: ledgerEntry.timeInRangeMs,
        timeOutOfRangeMs: ledgerEntry.timeOutOfRangeMs,
        consecutiveOutOfRangeMs: ledgerEntry.consecutiveOutOfRangeMs,
        cycleCount: ledgerEntry.cycleCount,
      },
      rebalanceTrigger: { shouldRebalance: trigger.shouldRebalance, reason: trigger.reason },
      harvestTrigger: { shouldHarvest: harvestTrigger.shouldHarvest, reason: harvestTrigger.reason, details: harvestTrigger.details },
    };
    logRow(row);
    console.log(`[clmm_tracker] ${poolCfg.name}: price=${live.price} status=${status}${row.statusChanged ? ' (CHANGED from ' + prevStatus + ')' : ''} ilUsd=${row.ilUsd} cumFeeUsd=${row.ledger.cumulativeFeeIncomeUsd} netEstUsd=${row.ledger.netReturnEstimateUsd} rebalance=${trigger.shouldRebalance} harvest=${harvestTrigger.shouldHarvest}`);
    if (trigger.shouldRebalance) {
      console.log(`[clmm_tracker] ${poolCfg.name}: REBALANCE TRIGGER FIRED -- ${trigger.reason} (decision only, no executor exists in this codebase -- nothing is built or sent)`);
    }
    if (harvestTrigger.shouldHarvest) {
      console.log(`[clmm_tracker] ${poolCfg.name}: HARVEST TRIGGER FIRED -- ${harvestTrigger.reason} (decision only, no executor exists in this codebase -- nothing is built or sent)`);
    }
  }
}

async function main() {
  console.log(`[clmm_tracker] CLMM TRACKER DAEMON starting -- standing, continuously-running, DRY_RUN-only observational loop over ${POOLS.length} real CLMM pools (Raydium/Orca/Meteora). interval=${POLL_INTERVAL_MS}ms, maxCycles=${MAX_CYCLES === Infinity ? 'unbounded (production)' : MAX_CYCLES}. No wallet, no signer, no signing, no broadcast anywhere in this process or anything it imports -- see file header for the full structural guarantee.`);
  const state = {};
  const ledger = new PositionLedger();
  let cycle = 0;
  // Real, indefinite loop -- this is the actual structural difference from pool_monitor.js's old
  // fixed-MAX_CYCLES test harness: under a standing pm2 process, this simply never returns
  // (barring MAX_CYCLES being explicitly set via env for a bounded verification run), and pm2's
  // own restart policy is the only thing that would ever restart it, on a real crash only.
  while (cycle < MAX_CYCLES) {
    cycle += 1;
    console.log(`[clmm_tracker] -- cycle ${cycle}${MAX_CYCLES === Infinity ? '' : '/' + MAX_CYCLES} --`);
    try {
      await pollOnce(state, cycle, ledger);
    } catch (e) {
      // Real, fail-loud-per-cycle-but-keep-running discipline: a single cycle's unexpected error
      // (e.g. a transient parse failure) is logged and the loop continues to the next cycle
      // rather than crashing the whole standing process over one bad cycle -- pm2's restart
      // policy remains the real backstop for anything that manages to escape this catch.
      console.error('[clmm_tracker] cycle error (continuing to next cycle):', e);
      logRow({ cycle, fatalCycleError: e.message });
    }
    if (cycle < MAX_CYCLES) await new Promise(r => setTimeout(r, POLL_INTERVAL_MS));
  }
  console.log('[clmm_tracker] bounded run complete (LP_TRACKER_MAX_CYCLES was set) -- exiting cleanly. A production pm2 deployment leaves this unset and runs forever.');
}

if (require.main === module) {
  main().catch(e => {
    console.error('[clmm_tracker] fatal error:', e);
    process.exit(1);
  });
}

module.exports = { fetchRaydiumPrice, fetchOrcaPrice, fetchMeteoraPrice, fetchLivePrice, pollOnce, POOLS, RANGE_D, SIMULATED_POSITION_USD, POLL_INTERVAL_MS };
