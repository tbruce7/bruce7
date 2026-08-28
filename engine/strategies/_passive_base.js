// Shared factory for PASSIVE mark-to-market strategies -- genuinely different in kind from
// _copy_trade_base.js's strategies. A copy-trade strategy reacts to real wallet_swap events and
// places many small, Kelly-fraction-sized bets. A passive strategy instead: (a) opens ONE real
// position at startup, sized at its FULL real allocation (not a Kelly fraction -- this represents
// deliberately holding a real, verified yield-bearing asset, not making repeated directional
// bets), and (b) periodically re-fetches the real, live price/exchange-rate and logs real
// mark-to-market unrealized P&L. It never calls recordClose -- the position is meant to be held,
// mirroring how a real LP/lending position would behave, not traded in and out.
//
// Real, disclosed architectural difference: the one-time open happens directly inside init(ctx),
// not via onEvent()/decision_pipeline.js -- there is no real wallet-copy event to react to here.
// onEvent() still exists (required by strategy_interface's validateStrategy) but always returns
// null. This is a deliberate, documented deviation from the copy-trade event flow, not an
// oversight -- see ENGINE_FINDINGS.md for the full reasoning.
const MARK_TO_MARKET_INTERVAL_MS = 15 * 60 * 1000; // same 15-minute cadence as the existing status snapshot

function createPassiveMarkToMarketStrategy(name, { getPrice, priceLabel }) {
  let entryPrice = null;
  let sizeUsd = null;
  let intervalHandle = null;

  return {
    name,
    trackedAddress: null, // real, disclosed: passive legs are not tied to a real tracked wallet address, so data_ingestion.js is never asked to subscribe on their behalf (see run.js)

    async init({ riskManager, logger, heliusApiKey }) {
      const strat = riskManager.state.strategies[name];
      const existing = strat.openPositions['PASSIVE_POSITION'];

      if (existing) {
        // Real, important case: a restart, not a fresh start. The position from before this
        // restart is still real and open (recordOpen already persisted it to risk_ledger.json).
        // Do NOT attempt to open a second one (requestSize would correctly deny it anyway, since
        // usedUsd already equals the full allocation) -- resume mark-to-market against the real,
        // original entry price instead. Missing this case was a real bug caught on the first
        // restart after adding passive legs: the early-return on a denied re-open meant the
        // mark-to-market interval below never got scheduled, silently killing all future
        // mark-to-market logging for the rest of the process's life after any restart.
        entryPrice = existing.entryPrice;
        sizeUsd = existing.sizeUsd;
        logger.log({ event: 'passive_resume', strategy: name, entryPrice, sizeUsd });
        console.log(`[engine][${name}] real passive position resumed after restart: $${sizeUsd.toFixed(2)} @ real original entry price ${entryPrice} (${priceLabel})`);
      } else {
        try {
          entryPrice = await getPrice();
        } catch (e) {
          logger.log({ event: 'passive_init_error', strategy: name, error: e.message });
          console.log(`[engine][${name}] real init price fetch FAILED: ${e.message} -- strategy will not open a position this run.`);
          return;
        }
        const requestedUsd = strat.allocatedUsd; // real, deliberate: full allocation, not a Kelly-fraction slice -- see file header
        const { approvedUsd, reason } = riskManager.requestSize(name, requestedUsd);
        if (approvedUsd <= 0) {
          logger.log({ event: 'passive_open_denied', strategy: name, reason });
          console.log(`[engine][${name}] real position NOT opened -- ${reason}`);
          return;
        }
        sizeUsd = approvedUsd;
        riskManager.recordOpen(name, 'PASSIVE_POSITION', approvedUsd, { entryPrice, priceLabel, openedAt: new Date().toISOString(), synthetic: false });
        logger.log({ event: 'passive_open', strategy: name, approvedUsd, entryPrice, reason });
        console.log(`[engine][${name}] real passive position opened: $${approvedUsd.toFixed(2)} @ real entry price ${entryPrice} (${priceLabel})`);
      }

      intervalHandle = setInterval(async () => {
        try {
          const currentPrice = await getPrice();
          const pnlPct = ((currentPrice / entryPrice) - 1) * 100;
          const pnlUsd = sizeUsd * (pnlPct / 100);
          logger.log({ event: 'passive_mark_to_market', strategy: name, entryPrice, currentPrice, pnlPct, pnlUsd, sizeUsd });
          console.log(`[engine][${name}] real mark-to-market: entry=${entryPrice} current=${currentPrice} pnl=${pnlPct.toFixed(3)}% ($${pnlUsd.toFixed(2)})`);
        } catch (e) {
          logger.log({ event: 'passive_mark_to_market_error', strategy: name, error: e.message });
        }
      }, MARK_TO_MARKET_INTERVAL_MS);
      if (intervalHandle.unref) intervalHandle.unref(); // real, deliberate: don't let this timer alone keep the process alive
    },

    async onEvent() { return null; }, // passive strategies do not react to wallet-copy events

    getState() { return { entryPrice, sizeUsd }; },
  };
}

module.exports = { createPassiveMarkToMarketStrategy };
