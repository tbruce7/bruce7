// Strategy: copy-trade 47iTHkTzur3Q5TZhoARjjzqQoBSXXPprikTMBdnEszsd. Same real copy-trade logic
// as the other strategies, reused via the shared factory. Sourced 2026-08-20 via the same
// targeted "rapid multi-leg-exit style" follow-up search as aao8fvc7_copy -- see that file's
// header for the full real background on the underlying behavioral hypothesis and its
// methodology-safe validation (multi-leg-exit positions win 54.8% vs. 32.3% for single-leg
// exits across the real 13-wallet source pool, a reproducible pattern distinct from the
// GXmVaGW4 measurement bug that originally surfaced the question).
//
// REAL, FULL STATISTICAL RESULT ON THIS WALLET'S MULTI-LEG-EXIT SUBSET (post-clustering,
// correct methodology): n=444, win rate 68.5%, bootstrap p=0.0000 vs the 43.8% null -- clean
// concentration, clean OOS chronological half-split. Every gate in the standard Mechanism 1
// battery passes -- the strongest raw win rate of the two candidates from this search.
//
// REAL, MATERIAL, DISQUALIFYING-BY-THE-BOOK CAVEAT, DISCLOSED PLAINLY: real trading span is
// only 5.9 days -- even shorter than aao8fvc7_copy's 10.2 days, and well under this project's
// standing >=30-day minimum. NOT promoted on the merits; deployed per explicit instruction to
// observe real live behavior and let real span accumulate, since span (not any statistical
// check) is the only blocker. Treat this as the more speculative of the two new candidates
// given the shorter real track record.
//
// Sized at a small allocation reflecting explicitly time-gated, not yet fully qualified status.
const { createCopyTradeStrategy } = require('./_copy_trade_base.js');

const ADDRESS = '47iTHkTzur3Q5TZhoARjjzqQoBSXXPprikTMBdnEszsd';

module.exports = createCopyTradeStrategy('47ithktz_copy', ADDRESS);
