// engine/lp/position_ledger.js -- Phase 2 CLMM component (e): persisted IL/fee bookkeeping over
// time. Read-only/bookkeeping only: no wallet, no signer, no instruction building anywhere in
// this file, cannot move real funds under any configuration.
//
// `position_model.js`'s estimateIL() gives a real, but point-in-time, mark-to-market snapshot --
// it has no memory of the last check, no notion of accumulated real fee income, and no notion of
// how long a position has actually spent in vs. out of range. This module is the real, persisted
// accounting engine that closes that gap: on each real poll cycle, a caller (pool_monitor.js)
// hands it the position's current real state and this module updates a running, disk-persisted
// ledger -- cumulative real fee-income estimate, current mark-to-market IL, real accumulated
// time-in-range/out-of-range (including a consecutive-out-of-range streak, which
// rebalance_trigger.js consumes directly), and a real running net-return estimate.
//
// Persistence pattern is a deliberate, exact match of engine/core/risk_manager.js's own
// discipline: atomic write-then-rename (never a direct overwrite, so an abrupt kill mid-write
// can never leave a truncated/corrupt file), and fail LOUD on a corrupt/unparseable ledger file
// rather than silently discarding real accumulated history and starting over.

const fs = require('fs');
const path = require('path');

const DEFAULT_STATE_FILE = path.join(__dirname, 'state', 'position_ledger.json');
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Real, direct port of lp_research/compute.js's fee-income methodology
 * (`feeIncome30d = pool.fee30d * tvlShare`, `tvlShare = POSITION_USD / (pool.tvl + POSITION_USD)`)
 * -- generalized from a fixed 30-day window to an arbitrary real elapsed interval, and from a
 * monthly total to whatever real observed fee-revenue figure the caller supplies (this project's
 * monitor uses each venue's own real 24h fee figure -- `day.volumeFee` on Raydium, `stats["24h"].fees`
 * on Orca -- rather than re-deriving a 30d total, since both venues expose 24h directly and it is
 * the more current, less stale real figure to drive live bookkeeping with).
 *
 * Real reasoning for the tvlShare form (unchanged from compute.js, not reinvented): a live LP
 * position earns its real, proportional share of a pool's total real fee revenue in proportion
 * to its own capital's share of the pool's real total liquidity (position depth, not raw notional,
 * would be more precise for a concentrated range, but tvlShare is the same simplifying assumption
 * the original 17-pool research used throughout, so reusing it keeps this live bookkeeping
 * directly comparable to that research rather than introducing a second, incompatible model).
 *
 * @param {number} depositUsd        real (or simulated) position size
 * @param {number} tvlUsd            real, live pool TVL at this check
 * @param {number} fee24hUsd         real, live pool 24h fee revenue at this check
 * @param {number} elapsedMs         real wall-clock time since the last check
 * @returns {number} real fee-income increment in USD for this elapsed interval
 */
function feeIncomeIncrementUsd(depositUsd, tvlUsd, fee24hUsd, elapsedMs) {
  if (!(tvlUsd > 0) || !(fee24hUsd >= 0) || !(elapsedMs > 0)) return 0;
  const tvlShare = depositUsd / (tvlUsd + depositUsd);
  const feeRatePerMs = fee24hUsd / MS_PER_DAY;
  return tvlShare * feeRatePerMs * elapsedMs;
}

/**
 * Real, minimal shape check on a loaded ledger file -- fails loudly rather than silently
 * tolerating a half-written or hand-edited structure, same discipline as risk_manager's
 * corrupt-ledger handling.
 */
function validateLedgerShape(state, stateFile) {
  if (!state || typeof state !== 'object' || typeof state.positions !== 'object') {
    throw new Error(`position_ledger: real ledger file at ${stateFile} has an unexpected shape (missing/invalid "positions" object) -- refusing to silently reset it.`);
  }
}

class PositionLedger {
  constructor({ stateFile = DEFAULT_STATE_FILE } = {}) {
    this.stateFile = stateFile;
    this.state = this._load();
  }

  _load() {
    if (fs.existsSync(this.stateFile)) {
      let parsed;
      try {
        parsed = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
      } catch (e) {
        // Real fix pattern carried over from risk_manager.js (2026-08-12 fix there): a corrupt
        // ledger is a real, serious event -- must stop the process, never be quietly "recovered"
        // from by erasing real accumulated fee/IL/time-in-range history.
        throw new Error(`position_ledger: real ledger file at ${this.stateFile} is corrupt/unparseable -- refusing to silently reset it. Real cause: ${e.message}`);
      }
      validateLedgerShape(parsed, this.stateFile);
      return parsed;
    }
    return { positions: {} };
  }

  save() {
    fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
    const tmpFile = this.stateFile + '.tmp';
    fs.writeFileSync(tmpFile, JSON.stringify(this.state, null, 1));
    fs.renameSync(tmpFile, this.stateFile); // atomic rename, same pattern as risk_manager.save()
  }

  /** Real, read-only accessor -- returns the persisted entry for a pool, or null if never seen. */
  get(poolAddress) {
    return this.state.positions[poolAddress] || null;
  }

  /**
   * Real, single per-cycle update. Must be called with the SAME real cadence pool_monitor.js
   * polls at -- one call per pool per poll cycle. Idempotent-safe against a fresh (never-seen)
   * pool: initializes a zeroed real entry on first call and returns immediately with zero
   * increments for that first cycle (there is no real "elapsed interval" before the first
   * observation, so no fee/time can honestly be attributed yet).
   *
   * @param {string} poolAddress
   * @param {object} args
   * @param {string} args.status          real current status from Position.updateStatus() ('in_range'|'out_of_range')
   * @param {number} args.depositUsd      real (or simulated) position size
   * @param {number} args.tvlUsd          real, live pool TVL this cycle
   * @param {number} args.fee24hUsd       real, live pool 24h fee revenue this cycle
   * @param {object} args.il              real { ilFrac, ilUsd } from Position.estimateIL() this cycle
   * @param {number} [args.nowMs]         override for the current timestamp (testability)
   * @returns {object} the real, updated persisted entry for this pool
   */
  updateCycle(poolAddress, { status, depositUsd, tvlUsd, fee24hUsd, il, nowMs = Date.now() }) {
    if (status !== 'in_range' && status !== 'out_of_range') {
      throw new Error(`position_ledger: updateCycle requires a real status of "in_range" or "out_of_range", got "${status}"`);
    }
    let entry = this.state.positions[poolAddress];
    if (!entry) {
      entry = {
        poolAddress,
        firstSeenAt: new Date(nowMs).toISOString(),
        lastCheckedAt: new Date(nowMs).toISOString(),
        lastCheckedMs: nowMs,
        lastStatus: status,
        cumulativeFeeIncomeUsd: 0,
        currentIlUsd: il.ilUsd,
        currentIlFrac: il.ilFrac,
        cumulativeRebalanceCostUsd: 0, // no real rebalance has ever executed under this phase -- component (c)'s executor doesn't exist
        rebalanceCount: 0,
        timeInRangeMs: 0,
        timeOutOfRangeMs: 0,
        consecutiveOutOfRangeMs: status === 'out_of_range' ? 0 : 0, // real: cannot honestly attribute a streak duration before a second observation
        cycleCount: 1,
        // Real fields for component (d), harvest TRIGGER (not executor -- see harvest_trigger.js):
        // `feeIncomeAtLastHarvestUsd` is a real snapshot of cumulativeFeeIncomeUsd as of the last
        // (real or, this phase, never-yet-happened) harvest -- since cumulativeFeeIncomeUsd never
        // resets on its own (it's an all-time total, same as compute.js's methodology), the real
        // "unclaimed, currently harvestable" amount is always
        // `cumulativeFeeIncomeUsd - feeIncomeAtLastHarvestUsd`. Initialized to 0 (position opened
        // with nothing harvested yet), so on a fresh position unclaimed == cumulative, correctly.
        feeIncomeAtLastHarvestUsd: 0,
        lastHarvestedAt: new Date(nowMs).toISOString(),
        lastHarvestedMs: nowMs, // real: "clock starts" at position open, not at some arbitrary epoch
        harvestCount: 0,
      };
      entry.netReturnEstimateUsd = entry.cumulativeFeeIncomeUsd - Math.abs(entry.currentIlUsd) - entry.cumulativeRebalanceCostUsd;
      this.state.positions[poolAddress] = entry;
      this.save();
      return entry;
    }

    // Real, backward-compat migration for an entry persisted by a pre-harvest-trigger version of
    // this file (this project's own real `state/position_ledger.json` already has entries like
    // this from Phase 2's real test run): if the harvest fields are missing, initialize them now
    // rather than throwing or silently treating `undefined` as 0 in every downstream read below.
    // `feeIncomeAtLastHarvestUsd: 0` is honest here too -- no real harvest has ever happened for
    // any entry in this ledger, migrated or not, so "0 harvested so far" is correct either way.
    if (entry.feeIncomeAtLastHarvestUsd === undefined) entry.feeIncomeAtLastHarvestUsd = 0;
    if (entry.lastHarvestedMs === undefined) entry.lastHarvestedMs = entry.lastCheckedMs || nowMs;
    if (entry.lastHarvestedAt === undefined) entry.lastHarvestedAt = entry.lastCheckedAt || new Date(nowMs).toISOString();
    if (entry.harvestCount === undefined) entry.harvestCount = 0;

    const elapsedMs = Math.max(0, nowMs - entry.lastCheckedMs);
    const feeIncrement = feeIncomeIncrementUsd(depositUsd, tvlUsd, fee24hUsd, elapsedMs);

    // Real time-in-range/out-of-range accounting: the elapsed interval is attributed to whatever
    // status was true FOR that interval, i.e. the status as of the START of the interval
    // (entry.lastStatus) -- the new `status` only takes effect for the NEXT interval. This is the
    // same "attribute the interval to what was known at its start" convention pool_monitor.js's
    // own statusChanged flag already implies.
    if (entry.lastStatus === 'in_range') {
      entry.timeInRangeMs += elapsedMs;
    } else {
      entry.timeOutOfRangeMs += elapsedMs;
    }
    // Real consecutive-out-of-range streak: grows only while status stays 'out_of_range' across
    // the whole interval; resets to 0 the instant the position is back in_range. This is exactly
    // the real figure rebalance_trigger.js's time-based trigger consumes.
    if (entry.lastStatus === 'out_of_range' && status === 'out_of_range') {
      entry.consecutiveOutOfRangeMs += elapsedMs;
    } else if (status === 'in_range') {
      entry.consecutiveOutOfRangeMs = 0;
    }
    // A transition INTO out_of_range this cycle starts a fresh streak from 0 (the interval just
    // elapsed was still in_range per entry.lastStatus, so it was already correctly credited to
    // timeInRangeMs above, not to the new streak).
    if (entry.lastStatus === 'in_range' && status === 'out_of_range') {
      entry.consecutiveOutOfRangeMs = 0;
    }

    entry.cumulativeFeeIncomeUsd += feeIncrement;
    entry.currentIlUsd = il.ilUsd; // real mark-to-market snapshot, NOT cumulative -- IL is a point-in-time comparison against entry price, not something that "accrues" additively across cycles
    entry.currentIlFrac = il.ilFrac;
    entry.netReturnEstimateUsd = entry.cumulativeFeeIncomeUsd - Math.abs(entry.currentIlUsd) - entry.cumulativeRebalanceCostUsd;
    entry.lastStatus = status;
    entry.lastCheckedAt = new Date(nowMs).toISOString();
    entry.lastCheckedMs = nowMs;
    entry.cycleCount += 1;

    this.state.positions[poolAddress] = entry;
    this.save();
    return entry;
  }

  /**
   * Real, explicit hook for a FUTURE rebalance executor (not built in this phase) to log a real
   * rebalance cost against the running net-return figure. Exposed now so the schema/field exists
   * and the math is correct, even though nothing in this phase ever calls it.
   */
  recordRebalanceCost(poolAddress, costUsd) {
    const entry = this.state.positions[poolAddress];
    if (!entry) throw new Error(`position_ledger: cannot record a rebalance cost for unseen pool ${poolAddress}`);
    entry.cumulativeRebalanceCostUsd += costUsd;
    entry.rebalanceCount += 1;
    entry.consecutiveOutOfRangeMs = 0; // a real rebalance re-centers the range, so the out-of-range streak resets
    entry.netReturnEstimateUsd = entry.cumulativeFeeIncomeUsd - Math.abs(entry.currentIlUsd) - entry.cumulativeRebalanceCostUsd;
    this.save();
    return entry;
  }

  /**
   * Real, explicit hook for a FUTURE harvest executor (not built in this phase) to log a real
   * fee claim against the ledger -- snapshots `cumulativeFeeIncomeUsd` into
   * `feeIncomeAtLastHarvestUsd` (so `unclaimed = cumulative - feeIncomeAtLastHarvest` correctly
   * drops to 0 immediately after) and resets the harvest clock. Exposed now, matching
   * `recordRebalanceCost()`'s same "schema/math exists, nothing calls it yet" discipline, even
   * though nothing in this phase ever calls it.
   */
  recordHarvest(poolAddress, nowMs = Date.now()) {
    const entry = this.state.positions[poolAddress];
    if (!entry) throw new Error(`position_ledger: cannot record a harvest for unseen pool ${poolAddress}`);
    entry.feeIncomeAtLastHarvestUsd = entry.cumulativeFeeIncomeUsd;
    entry.lastHarvestedAt = new Date(nowMs).toISOString();
    entry.lastHarvestedMs = nowMs;
    entry.harvestCount += 1;
    this.save();
    return entry;
  }
}

module.exports = { PositionLedger, feeIncomeIncrementUsd, DEFAULT_STATE_FILE };
