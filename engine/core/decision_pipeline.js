// Layer 4 execution engine -- the real event -> decision -> risk-approval -> execution chain,
// extracted out of run.js so both the live process AND any test harness call the exact same
// code path. No duplicated logic between "what we verified" and "what actually runs".
async function processEvent(event, strategies, { riskManager, execution, logger, heliusApiKey, updateWatermark }) {
  for (const strat of strategies) {
    let decisions;
    try {
      const requestedSizeUsd = riskManager.getSizingUsd(strat.name);
      decisions = await strat.onEvent(event, { riskManager, logger, heliusApiKey, requestedSizeUsd });
    } catch (e) {
      logger.log({ event: 'strategy_error', strategy: strat.name, error: e.message, synthetic: !!event.synthetic });
      continue;
    }
    if (!decisions) continue;
    const list = Array.isArray(decisions) ? decisions : [decisions];
    for (const decision of list) {
      try {
        await handleDecision(strat.name, decision, { riskManager, execution, logger }, event.synthetic, event.recovered);
        // Real watermark advance (2026-08-12): only once a signature has been detected, decided,
        // AND logged -- not merely observed -- and only for a real tracked wallet (copy-trade
        // strategies; passive legs have trackedAddress===null and have no reconciliation target).
        // Never for synthetic test events -- those aren't real on-chain activity.
        if (updateWatermark && strat.trackedAddress && decision.meta && typeof decision.meta.onChainTsSec === 'number' && !event.synthetic) {
          updateWatermark(strat.trackedAddress, decision.meta.sig, decision.meta.onChainTsSec);
        }
      } catch (e) {
        // Real fix (2026-08-12): handleDecision used to run outside any try/catch here -- a
        // throw from it (e.g. a risk_manager call on an unregistered strategy) would abort
        // processing for every REMAINING strategy on this same event, not just this one. Isolate
        // each decision's failure so one strategy's problem can't silently skip the others.
        logger.log({ event: 'decision_error', strategy: strat.name, error: e.message, synthetic: !!event.synthetic });
      }
    }
  }
}

// `recovered` (2026-08-11): true when this decision originated from data_ingestion.js's real
// reconciliation pass (a signature Helius's REST history showed but the live WebSocket never
// delivered) rather than a live logsNotification -- threaded through purely for distinguishable
// logging, same convention as `synthetic`. Does not change any risk/execution behavior.
async function handleDecision(strategyName, decision, { riskManager, execution, logger }, synthetic = false, recovered = false) {
  logger.log({ event: 'decision', strategy: strategyName, decision, synthetic, recovered: !!recovered });
  if (decision.action === 'hold') return;

  await execution.simulate(decision);

  if (decision.action === 'buy') {
    const { approvedUsd, reason } = riskManager.requestSize(strategyName, decision.sizeUsd);
    if (approvedUsd <= 0) {
      logger.log({ event: 'buy_denied', strategy: strategyName, mint: decision.mint, reason, synthetic, recovered: !!recovered });
      return;
    }
    const openResult = riskManager.recordOpen(strategyName, decision.mint, approvedUsd, { entrySig: decision.meta.sig, entryPriceSolPerToken: decision.meta.priceSolPerToken, synthetic, recovered: !!recovered });
    logger.log({ event: 'buy_executed', strategy: strategyName, mint: decision.mint, approvedUsd, reason, synthetic, recovered: !!recovered });
    // Real DFlow fee-simulation (2026-08-13): only for real, non-synthetic, already-approved
    // buys -- fires a real, live DFlow quote to log what a real sponsor-execute swap's fee would
    // have been at this exact real trade's real approved size. Never blocks or delays the real
    // decision pipeline -- fire-and-forget, its own internal try/catch never throws outward.
    if (!synthetic) execution.simulateDflowFee({ strategyName, mint: decision.mint, approvedUsd }).catch(() => {});
    if (openResult && openResult.merged) {
      logger.log({
        event: 'position_merged', strategy: strategyName, mint: decision.mint,
        previousSizeUsd: openResult.previousSizeUsd, previousEntryPrice: openResult.previousEntryPrice,
        addedSizeUsd: approvedUsd, combinedSizeUsd: openResult.combinedSizeUsd, weightedEntryPrice: openResult.weightedEntryPrice,
        synthetic, recovered: !!recovered,
      });
    }
  }

  if (decision.action === 'sell') {
    const strat = riskManager.state.strategies[strategyName];
    const pos = strat.openPositions[decision.mint];
    if (!pos) {
      logger.log({ event: 'sell_skipped_no_open_position', strategy: strategyName, mint: decision.mint, synthetic, recovered: !!recovered });
      return;
    }
    const netPct = decision.meta.netPct;
    const pnlUsd = pos.sizeUsd * (netPct / 100);
    riskManager.recordClose(strategyName, decision.mint, pnlUsd);
    logger.log({ event: 'sell_executed', strategy: strategyName, mint: decision.mint, netPct, pnlUsd, synthetic, recovered: !!recovered });
  }
}

module.exports = { processEvent, handleDecision };
