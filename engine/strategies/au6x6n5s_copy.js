// Strategy: copy-trade Au6X6n5s. Same real copy-trade logic as d3m_copy.js/xf2y3g_copy.js,
// reused via the shared factory in _copy_trade_base.js -- no new logic needed, only the
// tracked address changes. Confirmed real, provisional third edge (see detector/TIER_FINDINGS.md,
// "NON-PUMP.FUN VENUE SWEEP" entry, 2026-08-08): full-history n=360, win rate 55.3%, Kelly +9.8%
// (thin but genuine, held positive across the full weakening-but-not-collapsing pattern),
// clean concentration (top-5 17.0%, improving with scale), clean funding trace.
const { createCopyTradeStrategy } = require('./_copy_trade_base.js');

const AU6X6N5S_ADDRESS = 'Au6X6n5sPfyfyZktTUjqBnY3yCCTYSoMoXT48g8tNZGm';

module.exports = createCopyTradeStrategy('au6x6n5s_copy', AU6X6N5S_ADDRESS);
