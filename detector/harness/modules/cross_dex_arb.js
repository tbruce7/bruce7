// MODULE 1 -- cross-DEX arb watcher. DRY RUN, no execution.
// For a configurable set of pairs, pulls real quotes restricted to specific real venues
// (via Jupiter's `dexes` param, which forces routing through exactly one real DEX program)
// and compares them for the same real input amount. This is a real cross-venue price
// comparison, not a synthetic one -- each quote reflects that venue's real live pool state.
const { fetchJupQuote, realBaseFeeUsd, JsonlLogger, SOL, USDC } = require('../strategy_harness.js');

// Real, validated venue labels (confirmed working against Jupiter's `dexes` filter at build time,
// 2026-08-07). If a venue's quote comes back empty/errored, it is skipped for that tick and logged,
// never silently treated as "no arb" -- a missing quote is not the same as an unprofitable one.
const VENUES = ['Raydium', 'Meteora', 'Whirlpool'];

// Real, representative pairs -- SOL/USDC (deepest real liquidity on Solana) and one
// pump.fun-graduated token pair could be added later; starting with the pair every
// cross-DEX-arb category test this month has used as the baseline comparison.
const PAIRS = [
  { label: 'SOL/USDC', inputMint: SOL, outputMint: USDC, amountRaw: 1_000_000_000, decimalsOut: 6 }, // 1 SOL
];

async function checkPair(pair, logger) {
  const quotes = {};
  for (const venue of VENUES) {
    const q = await fetchJupQuote(pair.inputMint, pair.outputMint, pair.amountRaw, { dexes: venue });
    if (!q.ok || !q.routePlan || q.routePlan.length === 0 || !q.outAmount) {
      quotes[venue] = { ok: false };
      continue;
    }
    quotes[venue] = { ok: true, outAmount: Number(q.outAmount), priceImpactPct: q.priceImpactPct, raw: q };
  }

  const okVenues = Object.entries(quotes).filter(([, v]) => v.ok);
  if (okVenues.length < 2) {
    logger.log({ module: 'cross_dex_arb', pair: pair.label, event: 'insufficient_venues', okVenues: okVenues.map(([v]) => v) });
    return null;
  }

  // Real best-buy (venue giving fewest input tokens needed -- here we only have ExactIn quotes,
  // so "best" = highest real outAmount for the same real input) vs real worst -- the real,
  // observable spread between two live venues right now.
  okVenues.sort((a, b) => b[1].outAmount - a[1].outAmount);
  const [bestVenue, best] = okVenues[0];
  const [worstVenue, worst] = okVenues[okVenues.length - 1];
  const grossSpreadRaw = best.outAmount - worst.outAmount;
  const grossSpreadUsd = grossSpreadRaw / (10 ** pair.decimalsOut);
  const grossUsdValue = best.outAmount / (10 ** pair.decimalsOut);

  // FIX (2026-08-07): capturing this spread requires a REAL two-leg round trip -- buy SOL on the
  // worst-priced venue, sell it on the best-priced venue -- and BOTH legs incur real price impact,
  // not just one. The original version subtracted price impact from only the best venue's quote,
  // silently treating the second leg as free -- which understated the real cost of ever actually
  // capturing this spread. We don't have a real reverse-direction (USDC->SOL) quote for the worst
  // venue, so its own SOL->USDC priceImpactPct is used as a disclosed, order-of-magnitude-correct
  // approximation for its reverse-leg impact, not an exact figure -- real price impact is roughly
  // symmetric for a small trade against the same pool, so this is a defensible stand-in, not a guess
  // pulled from nowhere, but it should not be read as precise to the last cent.
  const bestImpactPct = best.priceImpactPct ? Number(best.priceImpactPct) : 0;
  const worstImpactPct = worst.priceImpactPct ? Number(worst.priceImpactPct) : 0;
  const bestLegCostUsd = grossUsdValue * (bestImpactPct / 100);
  const worstLegCostUsd = grossUsdValue * (worstImpactPct / 100);
  const baseFeeUsd = (await realBaseFeeUsd()) || 0;
  const netSpreadUsd = grossSpreadUsd - bestLegCostUsd - worstLegCostUsd - baseFeeUsd;
  const netProfitable = netSpreadUsd > 0;

  const entry = {
    module: 'cross_dex_arb', pair: pair.label,
    bestVenue, bestOutAmount: best.outAmount, worstVenue, worstOutAmount: worst.outAmount,
    grossSpreadUsd, bestLegCostUsd, worstLegCostUsd, realBaseFeeUsd: baseFeeUsd, netSpreadUsd, netProfitable,
    venuesChecked: okVenues.map(([v]) => v),
  };
  logger.log(entry);
  return entry;
}

module.exports = { checkPair, PAIRS, VENUES };
