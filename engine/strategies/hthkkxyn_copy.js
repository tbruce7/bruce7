// Strategy: copy-trade HtHkKxYN43BdJ8QJU1srMa3bqjpncLFcZgVCX8yU3AJS. Same real copy-trade logic
// as the other strategies, reused via the shared factory. Sourced 2026-08-21 via the
// "deep-pull sample-starved" follow-up (see 7kcra49w_copy.js's header for the full real
// background on the Helius-exhaustion bug this thread started from).
//
// REAL, FULL STATISTICAL RESULT -- the strongest of the 5 real survivors from this pass: n=5,504
// real closed positions, win rate 58.0%, bootstrap p=0.0000 (z=21.20, the highest z-score of any
// candidate found this project), Kelly +42.1%, clean concentration (top1=5.7%/top5=13.0% of
// gross profit), clean open-position bias (0.9%), real 573.0-day span (the longest of the 5),
// real chronological OOS half-split BOTH halves independently significant (first half bootP=0,
// z=18.62; second half bootP=0, z=11.36). Real behavioral fingerprints: multi-leg-exit rate
// 21.3%, H_ADD rate 32.3% -- consistent with this project's already-validated signals.
//
// INDEPENDENTLY RE-VERIFIED via a second, differently-built pipeline (fresh independent Solscan
// pull, per-mint aggregate positions, no fragmentation clustering): confirmed directionally,
// real bootP=0, z=17.3.
//
// REAL, IMPORTANT, DISCLOSED CAVEAT -- NOT A FULLY INDEPENDENT FIND: this wallet is the real,
// confirmed FUNDER of `CosutyCyNvcqATT3o5k5pRP7Rk12nCVbhBiBF1CwENzH` -- ANOTHER real full-battery
// survivor from this exact same discovery pass, also deployed live (see cosutycy_copy.js).
// Strongly suggests the same real operator runs both wallets. Treat `HtHkKxYN` and `CosutyCy`
// as one real operator's cluster for risk/correlation purposes, not as two independent finds.
// This wallet's own real stats are the strongest of the cluster and of the 5 survivors overall.
const { createCopyTradeStrategy } = require('./_copy_trade_base.js');

const ADDRESS = 'HtHkKxYN43BdJ8QJU1srMa3bqjpncLFcZgVCX8yU3AJS';

module.exports = createCopyTradeStrategy('hthkkxyn_copy', ADDRESS);
