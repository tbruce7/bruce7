// Strategy: copy-trade FweaHKJas. Same real copy-trade logic as d3m_copy.js/xf2y3g_copy.js/
// au6x6n5s_copy.js, reused via the shared factory in _copy_trade_base.js. Confirmed real,
// fully-verified third candidate (see detector/TIER_FINDINGS.md, "BOOP.FUN VENUE SWEEP",
// 2026-08-08): full history n=80 (growing to n=191 in later re-checks), real continuous
// 191.59-day trading span, 0.00-day dormancy gap (trading began within minutes of account
// creation -- no thin-burst pattern), win rate 62.5%, Kelly +49.3%, clean concentration,
// clean funding trace, passes the mandatory Stage 6 recency gate.
const { createCopyTradeStrategy } = require('./_copy_trade_base.js');

const FWEAHKJAS_ADDRESS = 'FweaHKJas5oBSL3HeUBnvGiCgo5gvK1Z1KCUrSk8ra7k';

module.exports = createCopyTradeStrategy('fweahkjas_copy', FWEAHKJAS_ADDRESS);
