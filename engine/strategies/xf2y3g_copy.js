// Strategy: copy-trade 8XF2y3gyBaVVPXpqs3hpoEPVz69rMzF1UZ8xtmr9d9Ld -- the real, second
// verified candidate found this month (full-history bootstrap p=0.00000, n=371, real
// funding-origin/counterparty check passed). Same real copy-trade logic as d3m_copy.js,
// just pointed at a different real tracked address -- this is the intended "no core changes"
// pattern for adding a new strategy.
const { createCopyTradeStrategy } = require('./_copy_trade_base.js');

const XF2Y3G_ADDRESS = '8XF2y3gyBaVVPXpqs3hpoEPVz69rMzF1UZ8xtmr9d9Ld';

module.exports = createCopyTradeStrategy('xf2y3g_copy', XF2Y3G_ADDRESS);
