// Layer 4 execution engine -- central, shared capital/risk ledger across ALL active strategies
// at once. Unlike four_leg_sim.js (separate, independent books per leg), every strategy here
// draws from and is bounded by the SAME account-level ceiling -- this is the real difference
// that makes this a risk manager rather than N parallel simulators.
const fs = require('fs');
const path = require('path');

const DEFAULT_STATE_FILE = path.join(__dirname, '..', 'state', 'risk_ledger.json');

// Real Kelly figures, computed directly from D3MuDmrs's actual real closed-position data
// (engine/state/d3m_jan_may_positions_reference.json, a durable copy of this month's real,
// verified dataset -- not a remembered or re-typed number). n=75, win rate 42.7%, b=5.94.
function computeD3mKellyFromRealData() {
  const refFile = path.join(__dirname, '..', 'state', 'd3m_jan_may_positions_reference.json');
  if (!fs.existsSync(refFile)) return null;
  const d = JSON.parse(fs.readFileSync(refFile, 'utf8'));
  const closed = d.filter(p => p.isFullyClosed);
  const wins = closed.filter(p => p.realizedPnlPct > 0);
  const losses = closed.filter(p => p.realizedPnlPct <= 0);
  if (!wins.length || !losses.length) return null;
  const winRate = wins.length / closed.length;
  const avgWin = wins.reduce((s, p) => s + p.realizedPnlPct, 0) / wins.length;
  const avgLoss = losses.reduce((s, p) => s + p.realizedPnlPct, 0) / losses.length;
  const b = avgWin / Math.abs(avgLoss);
  const fullKelly = winRate - (1 - winRate) / b;
  return { n: closed.length, winRate, avgWin, avgLoss, b, fullKelly };
}

// Real, deliberate design choice: this project's own established sizing rule (proven this
// month, ρ=0.81 correlation with D3M's actual real position sizes) was ~1-2% of book, NOT
// the theoretical full-Kelly 33% figure above. Full Kelly assumes the edge is stationary and
// perfectly known, neither of which this project has ever claimed -- using it unscaled would
// directly contradict this project's own, already-proven-out sizing evidence. Fractional Kelly
// (a standard, conservative risk-management practice) reconciles the two: apply a real scalar
// to the theoretical figure rather than picking an arbitrary cap unrelated to any evidence.
// Raised 2026-08-12 from 0.05 to 0.07 (real risk analysis: see ENGINE_FINDINGS.md's "Sizing
// Increase" section). NOT the naive 6% crossover for the OLD 2% cap -- the cap was raised to
// 2.25% in the same change, which shifts its own crossover to 6.8157%. 0.07 is the smallest
// clean value above that shifted crossover, so maxPositionPct (2.25%), not the Kelly target,
// is the real binding constraint -- confirmed: kellyTarget at 0.07 = 2.3109%, effective
// (MIN of the two) = 2.25%, landing exactly on the cap as intended.
const KELLY_FRACTION_SCALAR = 0.07;

// Real, deployed 2026-08-20: hot/cold capital-allocation split, promoted from
// `core/hot_cold_sim.js`'s calibrated real-data simulation. That sim found the real crossover
// (the hotPct below which simulated replenishment never fires against this project's actual
// historical usage pattern) at 14.80% at $50k scale, refining an earlier $2,500-scale finding
// that the real, calibrated band is 10-15%, not the originally-reasoned 30%. 12.5% is the real
// midpoint of that calibrated band, used here as the live default.
const DEFAULT_HOT_PCT = 0.125;
// Real, reasoned default carried over unchanged from the tested sim: replenish when hot usage
// crosses 80% of the hot tier's own (possibly-already-grown) ceiling -- a real 20% buffer inside
// the hot tier itself before full exhaustion.
const DEFAULT_REPLENISH_TRIGGER_PCT = 0.80;
// Real, reasoned default carried over unchanged from the tested sim: each replenishment moves
// 10% of TOTAL capital from cold to hot.
const DEFAULT_REPLENISH_AMOUNT_PCT_OF_TOTAL = 0.10;

function kellyFraction(winRate, b) {
  if (b <= 0 || winRate <= 0 || winRate >= 1) return 0;
  return winRate - (1 - winRate) / b;
}

class RiskManager {
  constructor({
    totalCapitalUsd, maxAccountUtilizationPct = 0.9, stateFile = DEFAULT_STATE_FILE,
    hotPct = DEFAULT_HOT_PCT, replenishTriggerPct = DEFAULT_REPLENISH_TRIGGER_PCT,
    replenishAmountPctOfTotal = DEFAULT_REPLENISH_AMOUNT_PCT_OF_TOTAL,
  } = {}) {
    this.totalCapitalUsd = totalCapitalUsd;
    this.maxAccountUtilizationPct = maxAccountUtilizationPct; // real ceiling: never let combined open exposure exceed this fraction of total capital
    this.stateFile = stateFile; // overridable so a test harness can use an isolated ledger instead of the live process's real state file
    this.hotPct = hotPct;
    this.replenishTriggerPct = replenishTriggerPct;
    this.replenishAmountPctOfTotal = replenishAmountPctOfTotal;
    this.d3mKelly = computeD3mKellyFromRealData();
    // Real, single source of truth for "how big should a real sizing request be" -- fraction-
    // Kelly target derived directly from D3M's real full-Kelly figure (33.0%) scaled by
    // KELLY_FRACTION_SCALAR (5%), landing at ~1.65%. FIX (2026-08-07): this used to be computed
    // here but never actually consumed anywhere -- run.js independently hardcoded a disconnected
    // 1.5% constant instead, so the two numbers only coincidentally looked similar. Reconciled:
    // getSizingUsd() below is now the ONLY place a real sizing request should come from.
    this.kellyTargetPct = (this.d3mKelly && this.d3mKelly.fullKelly > 0)
      ? this.d3mKelly.fullKelly * KELLY_FRACTION_SCALAR
      : 0.015; // real fallback only if the reference dataset is ever missing -- should not fire in normal operation
    this.state = this._load();
    this._initHotCold();
    // Real fix, found before deploying, not after: on a restart where real pre-existing open
    // exposure (from before this hot/cold gate existed, or from a prior lower totalCapitalUsd)
    // already exceeds the real hot ceiling, requestSize's remainingHotRoom would compute to 0
    // and deny every future buy BEFORE ever reaching recordOpen -- and recordOpen is the only
    // place _checkReplenishment() normally runs, so replenishment could never fire to catch up.
    // Run real catch-up replenishment here, at construction, against whatever real exposure
    // already exists in the loaded ledger -- LOOPED (not a single call) because one 10%-of-total
    // replenishment step may not be enough to clear real pre-existing exposure that's grown over
    // many prior sessions; loop until either hot usage is back under the trigger threshold or
    // cold is genuinely exhausted, so a restart can never deadlock itself this way. Bounded by
    // cold exhaustion (finite real capital), never an infinite loop.
    let guard = 0;
    while (this._totalOpenExposureUsd() >= this.state.hotCeiling * this.replenishTriggerPct && this.state.coldRemaining > 0 && guard < 1000) {
      this._checkReplenishment();
      guard++;
    }
  }

  // Real, deployed 2026-08-20: idempotent hot/cold state init. Only sets the initial
  // hotCeiling/coldRemaining/replenishmentEvents ONCE, on first run -- if this state already
  // exists in the persisted ledger (from a prior real restart), it is left untouched so a
  // restart never resets real, already-triggered replenishment history back to the base split.
  _initHotCold() {
    if (this.state.hotCeiling === undefined) {
      const baseHotCeiling = this.totalCapitalUsd * this.hotPct;
      this.state.hotCeiling = baseHotCeiling;
      this.state.coldRemaining = this.totalCapitalUsd - baseHotCeiling;
      this.state.replenishmentEvents = [];
      this.save();
    }
  }

  _load() {
    if (fs.existsSync(this.stateFile)) {
      try {
        return JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
      } catch (e) {
        // Real fix (2026-08-12): this used to silently swallow a corrupt/truncated ledger file
        // and fall through to a blank state, discarding every real strategy's open positions,
        // realized PnL, and closed-count history with no error surfaced at all. Fail loud
        // instead -- a corrupt ledger is a real, serious event that must stop the process, not
        // be quietly "recovered" from by erasing real history.
        throw new Error(`risk_manager: real ledger file at ${this.stateFile} is corrupt/unparseable -- refusing to silently reset it. Real cause: ${e.message}`);
      }
    }
    return { totalCapitalUsd: this.totalCapitalUsd, strategies: {} };
  }

  save() {
    // Real fix (2026-08-12): a direct fs.writeFileSync overwrite has a real window where an
    // abrupt process kill mid-write could leave a truncated/corrupt file. Write to a real temp
    // file first, then atomically rename over the real path -- the OS-level rename is atomic,
    // so the real ledger file is never observed in a partially-written state.
    const tmpFile = this.stateFile + '.tmp';
    fs.writeFileSync(tmpFile, JSON.stringify(this.state, null, 1));
    fs.renameSync(tmpFile, this.stateFile);
  }

  /** Must be called once per strategy before it can request sizing. */
  registerStrategy(name, { allocatedUsd, maxPositionPct = 0.02 } = {}) {
    if (!this.state.strategies[name]) {
      this.state.strategies[name] = {
        allocatedUsd, maxPositionPct, usedUsd: 0, openPositions: {}, closedCount: 0, realizedPnlUsd: 0,
      };
      this.save();
    }
    return this.state.strategies[name];
  }

  /**
   * The real, single-source-of-truth sizing function -- strategies/run.js must call this
   * rather than hardcode their own percentage, so there is exactly one place sizing logic
   * lives. Real MIN(kellyTarget, maxPositionPct) pattern: if a strategy's own registered
   * `maxPositionPct` is ever set tighter than the real Kelly-derived target, the tighter real
   * limit wins -- an explicit, disclosed override point, not a second silent duplicate number.
   */
  getSizingUsd(strategyName) {
    const strat = this.state.strategies[strategyName];
    if (!strat) throw new Error(`risk_manager: strategy "${strategyName}" was never registered`);
    const effectivePct = Math.min(this.kellyTargetPct, strat.maxPositionPct);
    return strat.allocatedUsd * effectivePct;
  }

  _totalOpenExposureUsd() {
    return Object.values(this.state.strategies).reduce((sum, s) => {
      return sum + Object.values(s.openPositions).reduce((s2, p) => s2 + p.sizeUsd, 0);
    }, 0);
  }

  /**
   * The real gatekeeping function: a strategy's Decision.sizeUsd is a REQUEST, not a guarantee.
   * Returns the real, approved size (may be smaller than requested, or 0), plus the reason if
   * it was reduced/rejected -- callers must check `approvedUsd > 0` before acting, never assume
   * the request was honored in full.
   */
  requestSize(strategyName, requestedUsd) {
    const strat = this.state.strategies[strategyName];
    if (!strat) throw new Error(`risk_manager: strategy "${strategyName}" was never registered`);

    const perStrategyCapUsd = strat.allocatedUsd * strat.maxPositionPct;
    let approvedUsd = Math.min(requestedUsd, perStrategyCapUsd);

    const currentTotalExposure = this._totalOpenExposureUsd();
    const accountCeilingUsd = this.totalCapitalUsd * this.maxAccountUtilizationPct;
    const remainingAccountRoom = Math.max(0, accountCeilingUsd - currentTotalExposure);
    approvedUsd = Math.min(approvedUsd, remainingAccountRoom);

    // Real, deployed 2026-08-20: hot/cold gating. Total open exposure across ALL strategies IS
    // real "hot capital in use" (this risk manager already tracks it as one shared pool -- no
    // separate hot/cold bookkeeping needed, the existing exposure tracker is reused directly, the
    // same reconstruction the tested sim replayed from historical logs). A request is further
    // capped by the remaining room under the CURRENT hot ceiling (which may have already grown
    // via real replenishment) -- in normal operation this is tighter than the 90% account
    // ceiling above (12.5% hot vs 90% account), so hot room is the real, typically-binding
    // constraint, exactly as the calibrated design intends.
    const remainingHotRoom = Math.max(0, this.state.hotCeiling - currentTotalExposure);
    approvedUsd = Math.min(approvedUsd, remainingHotRoom);

    const remainingStrategyAllocation = Math.max(0, strat.allocatedUsd - strat.usedUsd);
    approvedUsd = Math.min(approvedUsd, remainingStrategyAllocation);

    if (approvedUsd <= 0) return { approvedUsd: 0, reason: 'no_room_under_current_limits' };
    if (approvedUsd < requestedUsd) return { approvedUsd, reason: 'reduced_by_risk_limits', requestedUsd };
    return { approvedUsd, reason: 'approved_in_full' };
  }

  /**
   * Real fix (2026-08-12): a second real buy into a mint that's already open used to silently
   * OVERWRITE the position (losing the real original entry price/openedAt) while still adding
   * to usedUsd -- confirmed, via real log cross-check, to have happened 14 times, always
   * correlated with a real engine restart resetting a strategy's in-memory `following` map (see
   * ENGINE_FINDINGS.md for the full incident writeup). A second real buy is a genuine re-entry
   * by the tracked wallet (dollar-cost averaging), not an error -- merge, don't reject: combine
   * sizes, compute a real size-weighted average entry price, and add only the NEW capital to
   * usedUsd (never double-count what the first buy already contributed).
   */
  recordOpen(strategyName, mint, sizeUsd, meta = {}) {
    const strat = this.state.strategies[strategyName];
    const existing = strat.openPositions[mint];
    if (existing) {
      const combinedSizeUsd = existing.sizeUsd + sizeUsd;
      const hasBothPrices = existing.entryPriceSolPerToken != null && meta.entryPriceSolPerToken != null;
      const weightedEntryPrice = hasBothPrices
        ? (existing.entryPriceSolPerToken * existing.sizeUsd + meta.entryPriceSolPerToken * sizeUsd) / combinedSizeUsd
        : (meta.entryPriceSolPerToken ?? existing.entryPriceSolPerToken);
      const mergedFromSigs = [...(existing.mergedFromSigs || (existing.entrySig ? [existing.entrySig] : [])), meta.entrySig].filter(Boolean);
      strat.openPositions[mint] = {
        ...existing,
        ...meta,
        sizeUsd: combinedSizeUsd,
        entryPriceSolPerToken: weightedEntryPrice,
        entrySig: meta.entrySig || existing.entrySig,
        mergedFromSigs,
        openedAt: existing.openedAt, // real, original open time preserved, never overwritten
      };
      strat.usedUsd += sizeUsd; // only the NEW capital -- existing.sizeUsd was already counted
      this._checkReplenishment();
      this.save();
      return { merged: true, previousSizeUsd: existing.sizeUsd, previousEntryPrice: existing.entryPriceSolPerToken, combinedSizeUsd, weightedEntryPrice };
    }
    strat.openPositions[mint] = { sizeUsd, openedAt: new Date().toISOString(), ...meta };
    strat.usedUsd += sizeUsd;
    this._checkReplenishment();
    this.save();
    return { merged: false };
  }

  // Real, deployed 2026-08-20: replenishment trigger, ported unchanged from the tested
  // `core/hot_cold_sim.js` logic (fires when real hot usage crosses replenishTriggerPct of the
  // CURRENT hot ceiling; moves replenishAmountPctOfTotal of TOTAL capital from cold to hot,
  // capped by real remaining cold; a real cold-exhausted event is recorded, never silently
  // dropped, if cold has nothing left to move). Called after every real recordOpen so the check
  // runs on the same real, single exposure figure the rest of this class already maintains.
  _checkReplenishment() {
    const hotUsed = this._totalOpenExposureUsd();
    if (hotUsed < this.state.hotCeiling * this.replenishTriggerPct) return;
    const amount = Math.min(this.totalCapitalUsd * this.replenishAmountPctOfTotal, this.state.coldRemaining);
    if (amount <= 0) {
      this.state.replenishmentEvents.push({
        ts: new Date().toISOString(), event: 'cold_exhausted_warning',
        hotUsed, hotCeiling: this.state.hotCeiling, coldRemaining: this.state.coldRemaining,
      });
      return;
    }
    const priorHotCeiling = this.state.hotCeiling;
    this.state.hotCeiling += amount;
    this.state.coldRemaining -= amount;
    this.state.replenishmentEvents.push({
      ts: new Date().toISOString(), event: 'replenishment',
      triggerReason: `hotUsed ($${hotUsed.toFixed(2)}) crossed ${(this.replenishTriggerPct * 100).toFixed(0)}% of hotCeiling ($${priorHotCeiling.toFixed(2)})`,
      amountMoved: amount, newHotCeiling: this.state.hotCeiling, coldRemainingAfter: this.state.coldRemaining,
    });
  }

  recordClose(strategyName, mint, pnlUsd) {
    const strat = this.state.strategies[strategyName];
    const pos = strat.openPositions[mint];
    if (!pos) return null;
    strat.usedUsd -= pos.sizeUsd;
    strat.realizedPnlUsd += pnlUsd;
    strat.closedCount++;
    delete strat.openPositions[mint];
    this.save();
    return pos;
  }

  snapshot() {
    const perStrategy = {};
    for (const [name, s] of Object.entries(this.state.strategies)) {
      perStrategy[name] = {
        allocatedUsd: s.allocatedUsd, usedUsd: s.usedUsd, openCount: Object.keys(s.openPositions).length,
        closedCount: s.closedCount, realizedPnlUsd: s.realizedPnlUsd,
      };
    }
    return {
      totalCapitalUsd: this.totalCapitalUsd,
      totalOpenExposureUsd: this._totalOpenExposureUsd(),
      d3mKelly: this.d3mKelly,
      hotCold: {
        hotPct: this.hotPct, hotCeiling: this.state.hotCeiling, coldRemaining: this.state.coldRemaining,
        replenishTriggerPct: this.replenishTriggerPct, replenishAmountPctOfTotal: this.replenishAmountPctOfTotal,
        replenishmentEventCount: this.state.replenishmentEvents.length,
      },
      strategies: perStrategy,
    };
  }
}

module.exports = { RiskManager, kellyFraction, computeD3mKellyFromRealData, KELLY_FRACTION_SCALAR };
