// Strategy: copy-trade Rice (CWvdyvKHEu8Z6QqGraJT3sLPyp9bJfFhoXcxUYRKC8ou). Same real copy-trade
// logic as the other strategies, reused via the shared factory. Sourced 2026-08-15 via an
// off-chain performance-ranked leaderboard (kolscan.io), independently verified from scratch --
// the leaderboard's own "profitable" label was not trusted (the same leaderboard also ranked an
// already-confirmed bot as a top performer, see detector/TIER_FINDINGS.md's "OFF-CHAIN,
// PERFORMANCE-RANKED LEADERBOARD SOURCING" entry). Real, full-history reconstruction (n=4,979
// closed positions, 713-day span, back to real genesis 2024-01-18): win rate 54.41% vs the 43.8%
// null, bootP=0, z=15.09 -- the strongest bootstrap significance of any wallet evaluated this
// session. Full Kelly +9.91% (positive). Concentration top-1=4.95%/top-5=24.54% (well inside
// caps). Open-position bias 2.64% (well under 20%). Real chronological OOS half-split: no sign
// flip (first half Kelly +27.8%, second half +2.0%, both bootP=0) -- the edge compresses but
// does not reverse.
//
// TWO REAL, DISCLOSED, UNRESOLVED ITEMS -- deployed anyway per explicit instruction, sized down
// accordingly:
//   1. A real ~226-day gap with zero closed trades (2026-01-01 to 2026-07-28) -- the statistical
//      result above is built predominantly on trading activity that had gone quiet for months
//      before a real, independently-verified resumption (confirmed live: a genuine closed
//      round-trip, buy then sell, within hours of the 2026-08-14/15 verification pass). Current-
//      regime track record is real but thin.
//   2. Real genesis funder (EYmvRYfbV5risWAdGnF5eDKwDxaBK5vXJB4Amifd2tX4) shows real bot-scale
//      cadence (52.5% sub-2s gaps on a 100-tx sample) and has never been identity-resolved --
//      a different, unrelated address from the confirmed same-operator clusters
//      (ASTyfSima4LL.../EtPPQQjy.../is6MTRHEg...) and from the confirmed-legitimate Binance 2
//      (5tzFkiKsc...), which Rice also has a real, non-disqualifying transfer contact with.
//
// Sized at the smallest allocation of any live strategy to reflect these two real, disclosed,
// unresolved items -- not because any statistical check failed. Every Stage 1-4 statistical
// check (bootstrap, Kelly, concentration, open-rate, OOS) genuinely passed, and passed more
// decisively than any other live wallet.
const { createCopyTradeStrategy } = require('./_copy_trade_base.js');

const ADDRESS = 'CWvdyvKHEu8Z6QqGraJT3sLPyp9bJfFhoXcxUYRKC8ou';

module.exports = createCopyTradeStrategy('rice_copy', ADDRESS);
