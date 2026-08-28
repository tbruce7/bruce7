// Strategy: copy-trade 2GicMyfTW2rWZ94oVHPtcShMVeiCv5syMus9F6Ny8ERs. Same real copy-trade logic
// as the other strategies, reused via the shared factory. Confirmed real, fully-verified candidate
// (see detector/TIER_FINDINGS.md, "PERIODIC WALLET SEARCH -- TWO NEW REAL, FULLY-VERIFIED
// CANDIDATES", 2026-08-09) -- sourced via fresh venue-based sourcing (pump.fun/Heaven/Believe/
// Boop.fun, recency-gated). Full history n=1,963 (naturally exhausted, 108 real pages) -- the
// DEEPEST and one of the strongest samples confirmed this month. Real continuous 387.61-day
// trading span, 0.00-day dormancy gap (clean), win rate 81.9%, Kelly +62.2% (the highest Kelly
// figure of any confirmed candidate to date), exceptionally clean concentration (top-1 2.2%,
// top-5 8.1% -- a real, diversified edge across nearly 2,000 closed positions, not carried by a
// handful of lucky trades), bootP=0.0000 at full 20,000-draw rigor, clean funding trace (real
// human-paced EOA funder), passes the mandatory Stage 6 recency gate. Despite the strongest real
// statistical case on file, sized conservatively in run.js's ALLOCATION_USD as newest-to-LIVE-
// deployment (Tier 0, no live track record yet) -- same "strong stats, new to live" discipline
// previously applied to fweahkjas_copy, not equal-weighted against the two most battle-tested
// strategies (d3m_copy, xf2y3g_copy).
const { createCopyTradeStrategy } = require('./_copy_trade_base.js');

const ADDRESS = '2GicMyfTW2rWZ94oVHPtcShMVeiCv5syMus9F6Ny8ERs';

module.exports = createCopyTradeStrategy('2gicmyft_copy', ADDRESS);
