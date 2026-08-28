// Strategy: copy-trade Hg3PfLCJuuc2vR7iPaPpfcdfKXxc1q82kkiNW8psz65k. Same real copy-trade logic
// as the other strategies, reused via the shared factory. Confirmed real, fully-verified candidate
// (see detector/TIER_FINDINGS.md, "SEARCH A -- FRESH FULL SWEEP", 2026-08-09) -- sourced via
// fresh venue-based sourcing (pump.fun/Heaven/Believe/Boop.fun, recency-gated). Full history n=320
// (naturally exhausted, 20 pages), real continuous 770.16-day trading span, 0.94-day dormancy gap
// (clean), win rate 53.4%, Kelly +32.1%, excellent concentration (top-1 4.0%, top-5 17.8%),
// bootP=0.0361 at full 20,000-draw rigor. Deep, well-evidenced track record comparable to
// xf2y3g_copy's depth. ONE HONEST, DISCLOSED CAVEAT: the real funder's transaction cadence
// (28% sub-2s gaps in a real 40-tx sample) sits close to -- but under -- the 30% bot-cadence
// threshold, the most borderline funding trace of any confirmed candidate to date. Not
// disqualifying, but real enough residual uncertainty to size this more conservatively than the
// trading stats alone would suggest -- see run.js's ALLOCATION_USD for the real reasoning.
const { createCopyTradeStrategy } = require('./_copy_trade_base.js');

const ADDRESS = 'Hg3PfLCJuuc2vR7iPaPpfcdfKXxc1q82kkiNW8psz65k';

module.exports = createCopyTradeStrategy('hg3pflcj_copy', ADDRESS);
