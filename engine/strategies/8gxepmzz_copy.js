// Strategy: copy-trade 8gxePmZZHxFsN6V9p6uhzRqndLeVsk157iMejScZCjNC. Same real copy-trade logic
// as the other strategies, reused via the shared factory. Confirmed real, fully-verified candidate
// (see detector/TIER_FINDINGS.md, "PERIODIC WALLET SEARCH -- TWO NEW REAL, FULLY-VERIFIED
// CANDIDATES", 2026-08-09) -- sourced via fresh venue-based sourcing (pump.fun/Heaven/Believe/
// Boop.fun, recency-gated). Full history n=68 (naturally exhausted, 8 pages), real continuous
// 484.35-day trading span, 0.00-day dormancy gap (clean), win rate 77.6%, Kelly +36.7%, clean
// concentration (top-1 11.8%, top-5 36.7%), bootP=0.0000 at full 20,000-draw rigor, clean funding
// trace (real human-paced EOA funder), passes the mandatory Stage 6 recency gate. Thinner sample
// (n=68) than the deeper-track-record strategies -- sized accordingly in run.js's ALLOCATION_USD,
// not equal-weighted, same conservative-sizing logic previously applied to au6x6n5s_copy/4uhdpwqh_copy.
const { createCopyTradeStrategy } = require('./_copy_trade_base.js');

const ADDRESS = '8gxePmZZHxFsN6V9p6uhzRqndLeVsk157iMejScZCjNC';

module.exports = createCopyTradeStrategy('8gxepmzz_copy', ADDRESS);
