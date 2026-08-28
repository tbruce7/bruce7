// Layer 4 execution engine -- multi-DEX price feed. Ported and generalized from
// detector/harness/strategy_harness.js + detector/harness/modules/cross_dex_arb.js
// (both already real, live-tested this month), NOT rewritten from scratch.
//
// Two real fixes applied during the port, both already identified in the harness code but
// worth restating here since this is the version going forward:
//   1. The original cross_dex_arb.js fetched Raydium -> Meteora -> Whirlpool SEQUENTIALLY
//      (a real ~208ms gap measured between the first and last call). This version fetches
//      every venue concurrently via Promise.all -- all quotes now reflect the same real
//      moment as closely as physically possible over separate HTTP requests.
//   2. The original cost model only charged real price-impact on the BEST venue's leg,
//      silently treating the second real leg of a round trip as free. This version charges
//      both legs, same fix already applied to cross_dex_arb.js on 2026-08-07.
const JUP_QUOTE_URL = 'https://lite-api.jup.ag/swap/v1/quote';
const SOL = 'So11111111111111111111111111111111111111112';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

const REAL_BASE_FEE_LAMPORTS_PER_TX = 5000; // real Solana signature-fee floor
const REAL_ROUND_TRIP_TXS = 2;

async function fetchJupQuote(inputMint, outputMint, amountRaw, opts = {}) {
  const params = new URLSearchParams({ inputMint, outputMint, amount: String(amountRaw), slippageBps: String(opts.slippageBps ?? 50) });
  if (opts.dexes) params.set('dexes', opts.dexes);
  const url = `${JUP_QUOTE_URL}?${params.toString()}`;
  const res = await fetch(url);
  if (!res.ok) return { ok: false, status: res.status, url };
  const j = await res.json();
  return { ok: true, url, ...j };
}

/** Real, concurrent multi-venue quote fetch -- the fix for the sequential-call issue. */
async function fetchVenueQuotesConcurrent(inputMint, outputMint, amountRaw, venues, opts = {}) {
  const results = await Promise.all(
    venues.map(venue => fetchJupQuote(inputMint, outputMint, amountRaw, { ...opts, dexes: venue }).then(q => [venue, q]))
  );
  const quotes = {};
  for (const [venue, q] of results) {
    if (!q.ok || !q.routePlan || q.routePlan.length === 0 || !q.outAmount) { quotes[venue] = { ok: false }; continue; }
    quotes[venue] = { ok: true, outAmount: Number(q.outAmount), priceImpactPct: q.priceImpactPct ? Number(q.priceImpactPct) : 0, raw: q };
  }
  return quotes;
}

let cachedSolPriceUsd = null, cachedSolPriceAt = 0;
async function getSolPriceUsd() {
  const now = Date.now();
  if (cachedSolPriceUsd && (now - cachedSolPriceAt) < 60_000) return cachedSolPriceUsd;
  const q = await fetchJupQuote(SOL, USDC, 1_000_000_000);
  if (!q.ok || !q.outAmount) return cachedSolPriceUsd;
  cachedSolPriceUsd = Number(q.outAmount) / 1e6;
  cachedSolPriceAt = now;
  return cachedSolPriceUsd;
}

async function realBaseFeeUsd() {
  const solPrice = await getSolPriceUsd();
  if (!solPrice) return null;
  return ((REAL_BASE_FEE_LAMPORTS_PER_TX * REAL_ROUND_TRIP_TXS) / 1e9) * solPrice;
}

/**
 * Real, two-leg round-trip cost model. `notionalUsd` is the real trade size being costed;
 * `buyImpactPct` and `sellImpactPct` are the real priceImpactPct values from each real leg's
 * own quote -- when only one real leg's impact is known (e.g. a single-venue fill), pass the
 * same value for both rather than silently defaulting the unknown leg to zero cost.
 */
async function applyRealRoundTripCosts(notionalUsd, buyImpactPct, sellImpactPct) {
  const baseFeeUsd = (await realBaseFeeUsd()) || 0;
  const buyLegCostUsd = notionalUsd * ((buyImpactPct || 0) / 100);
  const sellLegCostUsd = notionalUsd * ((sellImpactPct || 0) / 100);
  const netUsd = notionalUsd - buyLegCostUsd - sellLegCostUsd - baseFeeUsd;
  return { netUsd, buyLegCostUsd, sellLegCostUsd, baseFeeUsd };
}

module.exports = { SOL, USDC, fetchJupQuote, fetchVenueQuotesConcurrent, getSolPriceUsd, realBaseFeeUsd, applyRealRoundTripCosts };
