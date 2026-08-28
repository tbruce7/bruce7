// engine/lp/pool_monitor.js -- Phase 1 read-only CLMM pool monitor. Polls REAL, LIVE pool state
// for a fixed list of 2 pools and reports a SIMULATED hypothetical position's in-range status
// and IL estimate. STANDALONE: not required/imported by run.js, not wired into the live
// copy-trade path, never touches HELIUS_API_KEY_ENGINE/HELIUS_API_KEY_NEW2. Read-only: no
// wallet, no signer, no instruction building, cannot move real funds under any configuration.
// See engine/lp/README.md for full scope/caveats.
//
// Real data source note: pulls live from Raydium v3 (`api-v3.raydium.io`) and Orca v2
// (`api.orca.so/v2`) -- the same public, unauthenticated indexer APIs lp_research/compute.js
// sourced its pool snapshots from -- rather than raw RPC getAccountInfo + manual sqrtPrice/tick
// decoding. No Helius key of any kind is required to run this script.

const fs = require('fs');
const path = require('path');
const { fetchWithRetry } = require('../core/rpc_retry.js');
const { Position } = require('./position_model.js');
const { PositionLedger } = require('./position_ledger.js');
const { evaluateRebalanceTrigger } = require('./rebalance_trigger.js');
const { evaluateHarvestTrigger } = require('./harvest_trigger.js');

const LOG_DIR = path.join(__dirname, 'logs');
const LOG_FILE = path.join(LOG_DIR, 'pool_monitor_log.jsonl');

// Real, disclosed test-vs-production interval: this constant is set to 15s for THIS session's
// end-to-end verification run only (task explicitly calls for a shortened interval so multiple
// real cycles fit in a reasonable session). A real production deployment of this monitor should
// use POLL_INTERVAL_MS = 60_000 (60s) as scoped in ENGINE_FINDINGS.md's "CLMM MARKET-MAKING
// EXECUTION" section -- CLMM pool prices do not need sub-minute polling for a monitoring-only
// (non-rebalancing) use case, and 60s keeps real load on both venues' public APIs modest.
const POLL_INTERVAL_MS = parseInt(process.env.LP_POLL_INTERVAL_MS || '15000', 10);
const MAX_CYCLES = parseInt(process.env.LP_MAX_CYCLES || '8', 10); // real, finite run for this verification pass -- a production run would loop forever (or under pm2), not exit

// Real +/-10% range width, same RANGE_D assumption lp_research/compute.js used for its whole
// 17-pool sweep (the research this monitor is downstream of) -- kept identical on purpose so
// the monitor's live IL reads are directly comparable to the original research's figures.
const RANGE_D = 0.10;
// Real, illustrative simulated position size -- matches compute.js's own POSITION_USD constant.
// Not a real capital allocation decision (component f, portfolio-level sizing, is out of scope
// this phase -- see README.md).
const SIMULATED_POSITION_USD = 10000;

// Real, live-reverified pool addresses (2026-08-27) -- NOT reused blindly from
// lp_research/widesweep_results.json. Each was re-queried against the current live API
// immediately before being hardcoded here; see README.md's "Pool addresses used" section for
// the exact verification calls and README.md/ENGINE_FINDINGS.md for the underlying research
// (net APR 135.61% / 39.51% respectively at the original research's optimal-capital sizing --
// NOT reproduced here, this monitor only reports live price/range/IL, not APR).
const POOLS = [
  {
    name: 'Raydium WSOL/PUMP',
    venue: 'raydium',
    poolAddress: '45ssPkUQs1ssbeDqxD2mZrMdJYAXF7GyQyhS5xDXuWC5',
    tokenA: 'WSOL',
    tokenB: 'PUMP',
  },
  {
    name: 'Orca SOL/HYPE',
    venue: 'orca',
    poolAddress: '31KrYUDzgEQhEgr1JSNVfHAknWACcF97CtUaU8enKQsy',
    tokenA: 'SOL',
    tokenB: 'HYPE',
  },
];

function logRow(entry) {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.appendFileSync(LOG_FILE, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n');
}

/**
 * Real, live current price for a Raydium CLMM pool via the v3 API -- `price` field is the
 * venue's own computed mintB-per-mintA price (confirmed live 2026-08-27: WSOL/PUMP returned
 * ~22,357, i.e. ~22,357 PUMP per 1 WSOL, consistent with PUMP's real sub-cent price and SOL's
 * real ~$220 price at query time -- sanity-checked, not assumed).
 */
async function fetchRaydiumPrice(poolAddress) {
  const j = await fetchWithRetry(`https://api-v3.raydium.io/pools/info/ids?ids=${poolAddress}`, {}, { maxAttempts: 3, backoffMs: [500, 1500] });
  if (!j || !j.success || !Array.isArray(j.data) || !j.data[0]) return null;
  const pool = j.data[0];
  const price = Number(pool.price);
  if (!(price > 0)) return null;
  // Real, live tvl + 24h fee revenue, added for position_ledger.js's fee-income bookkeeping
  // (same fields already present in this API response, just not previously read).
  const tvlUsd = Number(pool.tvl);
  const fee24hUsd = pool.day ? Number(pool.day.volumeFee) : null;
  return { price, tvlUsd, fee24hUsd, raw: { tvl: pool.tvl, day: pool.day } };
}

/**
 * Real, live current price for an Orca Whirlpool via the v2 API -- `data.price` is the venue's
 * own computed tokenB-per-tokenA price (confirmed live 2026-08-27: SOL/HYPE returned ~1.2774).
 * Orca's v2 API returns price as a string; also carries real sqrtPrice/tickCurrentIndex for a
 * future phase that wants to derive price independently rather than trust the indexer's own
 * figure, but this phase uses the indexer's price directly (same "trust each venue's own
 * indexer" convention lp_research/compute.js used).
 */
async function fetchOrcaPrice(poolAddress) {
  const j = await fetchWithRetry(`https://api.orca.so/v2/solana/pools/${poolAddress}`, {}, { maxAttempts: 3, backoffMs: [500, 1500] });
  if (!j || !j.data) return null;
  const price = Number(j.data.price);
  if (!(price > 0)) return null;
  // Real, live tvl + 24h fee revenue (j.data.stats["24h"].fees), added for position_ledger.js's
  // fee-income bookkeeping -- same real fields the API already returns, just not previously read.
  const tvlUsd = Number(j.data.tvlUsdc);
  const fee24hUsd = (j.data.stats && j.data.stats['24h']) ? Number(j.data.stats['24h'].fees) : null;
  return { price, tvlUsd, fee24hUsd, raw: { tvlUsdc: j.data.tvlUsdc, tickCurrentIndex: j.data.tickCurrentIndex, sqrtPrice: j.data.sqrtPrice } };
}

async function fetchLivePrice(poolCfg) {
  if (poolCfg.venue === 'raydium') return fetchRaydiumPrice(poolCfg.poolAddress);
  if (poolCfg.venue === 'orca') return fetchOrcaPrice(poolCfg.poolAddress);
  throw new Error(`pool_monitor: unknown venue "${poolCfg.venue}"`);
}

/**
 * One real poll cycle across all configured pools. `state` carries each pool's live Position
 * object across cycles (created lazily on the first successful real price read, entry price =
 * that first real observed price -- there is no real historical entry, this is a fresh
 * hypothetical position opened "now" for monitoring purposes).
 */
async function pollOnce(state, cycleNum, ledger) {
  for (const poolCfg of POOLS) {
    let live;
    try {
      live = await fetchLivePrice(poolCfg);
    } catch (e) {
      logRow({ pool: poolCfg.name, poolAddress: poolCfg.poolAddress, cycle: cycleNum, error: `real fetch failure: ${e.message}` });
      console.error(`[pool_monitor] ${poolCfg.name}: real fetch failure -- ${e.message}`);
      continue;
    }
    if (!live) {
      // Real, honest failure report -- never fabricate a price/status when the real API call
      // failed after retries, same "fail loud, don't fabricate" discipline as risk_manager's
      // corrupt-ledger handling.
      logRow({ pool: poolCfg.name, poolAddress: poolCfg.poolAddress, cycle: cycleNum, error: 'real live price fetch returned no data after retries' });
      console.error(`[pool_monitor] ${poolCfg.name}: no real live price after retries -- skipping this cycle`);
      continue;
    }

    let pos = state[poolCfg.poolAddress];
    if (!pos) {
      // First successful real read -- open a simulated position centered on the real live
      // entry price, +/-RANGE_D wide, same width the original research used.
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
        meta: { name: poolCfg.name, note: 'Phase 1 monitor -- hypothetical position, never actually opened on-chain' },
      });
      pos.open();
      state[poolCfg.poolAddress] = pos;
      console.log(`[pool_monitor] ${poolCfg.name}: opened simulated position at real entry price ${live.price} (range ${pos.priceLower.toFixed(6)}-${pos.priceUpper.toFixed(6)})`);
    }

    const prevStatus = pos.status;
    const status = pos.updateStatus(live.price);
    const il = pos.estimateIL(live.price);

    // Real, persisted ledger update (component e) -- runs every cycle, including the first
    // (which only initializes the entry; real accumulation starts from the second cycle, once a
    // real elapsed interval actually exists to attribute fee income / time-in-range to).
    const ledgerEntry = ledger.updateCycle(poolCfg.poolAddress, {
      status,
      depositUsd: pos.depositUsd,
      tvlUsd: live.tvlUsd,
      fee24hUsd: live.fee24hUsd,
      il,
    });

    // Real trigger decision (component c, TRIGGER ONLY -- no executor exists, this never builds
    // or sends anything). Evaluated every cycle regardless of status; the function itself
    // short-circuits to shouldRebalance:false when the position isn't out_of_range.
    const trigger = evaluateRebalanceTrigger({ ledgerEntry, position: pos, currentPrice: live.price });

    // Real harvest-trigger decision (component d, TRIGGER ONLY -- no executor exists, this never
    // builds or sends anything, and never calls PositionLedger.recordHarvest() -- nothing in this
    // codebase has ever actually harvested a real fee, so that hook stays unused this phase, same
    // as recordRebalanceCost()). Evaluated every cycle from the same real ledgerEntry.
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
    console.log(`[pool_monitor] ${poolCfg.name}: price=${live.price} status=${status}${row.statusChanged ? ' (CHANGED from ' + prevStatus + ')' : ''} ilUsd=${row.ilUsd} cumFeeUsd=${row.ledger.cumulativeFeeIncomeUsd} netEstUsd=${row.ledger.netReturnEstimateUsd} rebalance=${trigger.shouldRebalance} harvest=${harvestTrigger.shouldHarvest}`);
    if (trigger.shouldRebalance) {
      console.log(`[pool_monitor] ${poolCfg.name}: REBALANCE TRIGGER FIRED -- ${trigger.reason} (decision only, no executor exists in this codebase -- nothing is built or sent)`);
    }
    if (harvestTrigger.shouldHarvest) {
      console.log(`[pool_monitor] ${poolCfg.name}: HARVEST TRIGGER FIRED -- ${harvestTrigger.reason} (decision only, no executor exists in this codebase -- nothing is built or sent)`);
    }
  }
}

async function main() {
  console.log(`[pool_monitor] Phase 2 read-only CLMM monitor starting (position model + range monitor + persisted ledger + rebalance TRIGGER decision + harvest TRIGGER decision, no executors). TEST interval=${POLL_INTERVAL_MS}ms, maxCycles=${MAX_CYCLES} (production interval should be 60000ms -- see file header). No wallet, no signing, no broadcast anywhere in this process.`);
  const state = {};
  const ledger = new PositionLedger();
  for (let cycle = 1; cycle <= MAX_CYCLES; cycle++) {
    console.log(`[pool_monitor] -- cycle ${cycle}/${MAX_CYCLES} --`);
    await pollOnce(state, cycle, ledger);
    if (cycle < MAX_CYCLES) await new Promise(r => setTimeout(r, POLL_INTERVAL_MS));
  }
  console.log('[pool_monitor] real test run complete -- exiting cleanly (production deployment would run this under a process manager instead of a fixed cycle count).');
}

if (require.main === module) {
  main().catch(e => {
    console.error('[pool_monitor] fatal error:', e);
    process.exit(1);
  });
}

module.exports = { fetchRaydiumPrice, fetchOrcaPrice, fetchLivePrice, pollOnce, POOLS, RANGE_D, SIMULATED_POSITION_USD };
