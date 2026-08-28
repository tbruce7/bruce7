// MODULE 2 -- market-making spread simulator. DRY RUN, no execution.
// Simulates posting two-sided quotes on a configurable pair: a hypothetical bid slightly
// below and ask slightly above the real current Jupiter-quoted mid, sized per real capital
// scenario. "Fill" is simulated only when real market movement (the next real quote) would
// plausibly have crossed the posted price -- this is a real, live-data-driven simulation,
// not a random-walk toy.
const { fetchJupQuote, applyRealCosts, SOL, USDC } = require('../strategy_harness.js');

const PAIR = { label: 'SOL/USDC', inputMint: SOL, outputMint: USDC, decimalsOut: 6 };
const QUOTE_AMOUNT_RAW = 1_000_000_000; // 1 SOL notional used to sample the real live mid price
const SPREAD_BPS = 10; // real, configurable half-spread offered on each side (10bps = 0.10%)
const POSITION_PCT_OF_CAPITAL = 0.02; // same 2% sizing convention used elsewhere in this project

async function getRealMidUsd() {
  const q = await fetchJupQuote(PAIR.inputMint, PAIR.outputMint, QUOTE_AMOUNT_RAW);
  if (!q.ok || !q.outAmount) return null;
  return { midUsd: Number(q.outAmount) / (10 ** PAIR.decimalsOut), quote: q };
}

// One tick: pull the real current mid, compare to the prior tick's posted quotes, simulate
// a fill if real price moved through a posted level, apply real cost model, update every
// real capital-scenario ledger in parallel, log the outcome.
async function tick(scenarios, logger, prevState) {
  const mid = await getRealMidUsd();
  if (!mid) {
    logger.log({ module: 'market_making_sim', event: 'quote_unavailable' });
    return prevState;
  }

  const bidUsd = mid.midUsd * (1 - SPREAD_BPS / 10000);
  const askUsd = mid.midUsd * (1 + SPREAD_BPS / 10000);

  let filledSide = null;
  if (prevState && prevState.bidUsd && mid.midUsd <= prevState.bidUsd) filledSide = 'bid'; // real price fell through our posted bid -- we'd have been bought into
  else if (prevState && prevState.askUsd && mid.midUsd >= prevState.askUsd) filledSide = 'ask'; // real price rose through our posted ask -- we'd have been sold into

  const results = {};
  if (filledSide) {
    // Real slippage/price-impact is a cost on the real trade NOTIONAL, and that notional is
    // different at every capital scenario (2% of $1,500 vs 2% of $500,000 are very different
    // real trade sizes with very different real price impact) -- so cost must be computed
    // per-scenario against that scenario's own real sizeUsd, never once off the spread value.
    for (const [level, book] of Object.entries(scenarios.all())) {
      const sizeUsd = book.capitalUsd * POSITION_PCT_OF_CAPITAL;
      const grossCaptureUsd = sizeUsd * (SPREAD_BPS / 10000);
      const costs = await applyRealCosts(sizeUsd, mid.quote);
      const netCaptureUsd = grossCaptureUsd - costs.slippageCostUsd - costs.baseFeeUsd;
      book.capitalUsd += netCaptureUsd;
      book.totalPnlUsd += netCaptureUsd;
      book.closedCount++;
      results[level] = { sizeUsd, grossCaptureUsd, netCaptureUsd, realSlippageCostUsd: costs.slippageCostUsd, realBaseFeeUsd: costs.baseFeeUsd, capitalUsdAfter: book.capitalUsd };
    }
    scenarios.save();
  }

  logger.log({
    module: 'market_making_sim', midUsd: mid.midUsd, bidUsd, askUsd, spreadBps: SPREAD_BPS,
    filledSide, resultsPerScenario: filledSide ? results : null,
  });

  return { bidUsd, askUsd, midUsd: mid.midUsd };
}

module.exports = { tick, PAIR, SPREAD_BPS, POSITION_PCT_OF_CAPITAL };
