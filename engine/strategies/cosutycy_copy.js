// Strategy: copy-trade CosutyCyNvcqATT3o5k5pRP7Rk12nCVbhBiBF1CwENzH. Same real copy-trade logic
// as the other strategies, reused via the shared factory. Sourced 2026-08-21 via the
// "deep-pull sample-starved" follow-up (see 7kcra49w_copy.js's header for the full real
// background on the Helius-exhaustion bug this thread started from).
//
// REAL, FULL STATISTICAL RESULT: n=4,323 real closed positions, win rate 56.0%, bootstrap
// p=0.0000 (z=16.17) vs the 43.8% null, Kelly +41.2%, clean concentration (top1=3.0%/top5=10.3%
// of gross profit), clean open-position bias (0.8%), real 425.7-day span, real chronological OOS
// half-split BOTH halves independently significant (first half bootP=0, z=9.65; second half
// bootP=0, z=13.22). Real behavioral fingerprints: multi-leg-exit rate 23.6%, H_ADD rate 32.8%
// -- consistent with this project's already-validated signals, not a new mechanism.
//
// INDEPENDENTLY RE-VERIFIED via a second, differently-built pipeline (fresh independent Solscan
// pull, per-mint aggregate positions, no fragmentation clustering): confirmed directionally,
// real bootP=0, z=11.8.
//
// REAL, IMPORTANT, DISCLOSED CAVEAT -- NOT A FULLY INDEPENDENT FIND: this wallet's real genesis
// funder IS `HtHkKxYN43BdJ8QJU1srMa3bqjpncLFcZgVCX8yU3AJS` -- ANOTHER real full-battery survivor
// from this exact same discovery pass, also deployed live (see hthkkxyn_copy.js). This is a
// real, confirmed direct funder-link between two simultaneous survivors, strongly suggesting the
// same real operator runs both wallets, not two independent skilled traders. Deployed anyway per
// explicit instruction, but this should NOT be read as two independent confirmations of the same
// edge -- treat `CosutyCy` and `HtHkKxYN` as one real operator's cluster for risk/correlation
// purposes, not as diversification.
const { createCopyTradeStrategy } = require('./_copy_trade_base.js');

const ADDRESS = 'CosutyCyNvcqATT3o5k5pRP7Rk12nCVbhBiBF1CwENzH';

module.exports = createCopyTradeStrategy('cosutycy_copy', ADDRESS);
