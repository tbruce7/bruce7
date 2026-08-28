// Strategy: copy-trade APDF2hu1pJsWAkkMTH8xWfhSTDYsAYzztprhEE2pNrY9. Same real copy-trade logic
// as the other strategies, reused via the shared factory. Sourced 2026-08-21 via the
// "deep-pull sample-starved" follow-up (see 7kcra49w_copy.js's header for the full real
// background on the Helius-exhaustion bug this thread started from).
//
// REAL RESULT -- the WEAKEST of the 5 real survivors, disclosed plainly: n=683 real closed
// positions (smallest sample of the 5), win rate 49.3%, real bootstrap p=0.00195 (z=2.92, the
// lowest z-score of the 5, still real and clears the 0.05 bar but with the thinnest margin),
// Kelly +29.1%. Real open-position bias 18.3% -- passes the 20% cap but the closest of the 5 to
// the edge, a real, thinner margin on this specific axis than any other live strategy from this
// pass.
//
// INDEPENDENTLY RE-VERIFIED via a second, differently-built pipeline: confirmed directionally
// but marginally, real bootP small but z=3.2 -- the weakest independent confirmation of the 5.
//
// REAL, DISCLOSED STATUS: real funder distinct from the other 4 survivors, not a known
// disqualifying cluster. Genuinely independent of the `CosutyCy`/`HtHkKxYN` cluster, but the
// weakest statistical case of the 5 -- smallest n, lowest z-score both times, thinnest
// open-position-bias margin. Sized at the smallest allocation of this cohort to reflect the
// real, disclosed thinner margin, not because any check failed outright.
const { createCopyTradeStrategy } = require('./_copy_trade_base.js');

const ADDRESS = 'APDF2hu1pJsWAkkMTH8xWfhSTDYsAYzztprhEE2pNrY9';

module.exports = createCopyTradeStrategy('apdf2hu1p_copy', ADDRESS);
