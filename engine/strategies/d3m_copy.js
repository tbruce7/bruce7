// Strategy: copy-trade D3MuDmrs. Migrated from detector/d3m_papertrade.js's real, proven
// WebSocket + trade-matching + token-to-token-skip logic, now wired through strategy_interface.js
// instead of running its own standalone WebSocket/state/log stack.
const { createCopyTradeStrategy } = require('./_copy_trade_base.js');

const D3M_ADDRESS = 'D3MuDmrs2dm6U9CiZur651CnPjLwUWjs9p1a3PoDs76H';

module.exports = createCopyTradeStrategy('d3m_copy', D3M_ADDRESS);
