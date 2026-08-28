// Strategy: copy-trade 4uHDPWqhTkssffCKNc1s1S3v9geX85HWaVbYgLdu1LNY. Same real copy-trade logic
// as the other strategies, reused via the shared factory. Confirmed real, fully-verified fourth
// candidate (see detector/TIER_FINDINGS.md, "COUNTERPARTY-GRAPH EXPANSION", 2026-08-08) --
// sourced via a genuinely new method (counterparty-graph expansion seeded from FweaHKJas, not
// venue-based sourcing). Full history n=56 (naturally exhausted, not capped), real continuous
// 186.25-day trading span, 0.10-day dormancy gap (clean -- does NOT show the 7rMxDfrv thin-burst
// pattern), win rate 58.5%, Kelly +52.1%, clean concentration, bootP=0.02420 at full 20,000-draw
// rigor, clean funding trace, passes the mandatory Stage 6 recency gate. Thinner sample (n=56)
// and newest, least-battle-tested sourcing method than the other three -- sized accordingly in
// run.js's ALLOCATION_USD, not equal-weighted.
const { createCopyTradeStrategy } = require('./_copy_trade_base.js');

const ADDRESS = '4uHDPWqhTkssffCKNc1s1S3v9geX85HWaVbYgLdu1LNY';

module.exports = createCopyTradeStrategy('4uhdpwqh_copy', ADDRESS);
