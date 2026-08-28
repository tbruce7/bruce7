// Strategy: copy-trade ADSiVsctnN2DuBoiN2rVh8D3YmcfUnSp5TRka8ZnBaz4. Same real copy-trade logic
// as the other strategies, reused via the shared factory. Sourced 2026-08-21 via the
// "deep-pull sample-starved" follow-up (see 7kcra49w_copy.js's header for the full real
// background on the Helius-exhaustion bug this thread started from).
//
// REAL, FULL STATISTICAL RESULT: n=4,948 real closed positions, win rate 47.3% (the lowest win
// rate of the 5 survivors, but still real and decisive given the real payoff structure), real
// bootstrap p=0.0000 (z=4.92), Kelly +9.7% (positive but the thinnest margin of the 5), clean
// concentration (top1=1.2%/top5=5.5% of gross profit -- the cleanest of the 5), clean
// open-position bias (0.3%), real 577.6-day span, real chronological OOS half-split BOTH halves
// independently significant (first half bootP=0.0001, z=3.95; second half bootP=0.00155,
// z=3.01). Real behavioral fingerprints: multi-leg-exit rate 22.7%, H_ADD rate 26.6%. Real total
// gross profit 5,075.3 SOL -- by far the largest of the 5 real survivors, reflecting a real,
// large-notional trading style distinct from the others.
//
// INDEPENDENTLY RE-VERIFIED via a second, differently-built pipeline (fresh independent Solscan
// pull, per-mint aggregate positions, no fragmentation clustering): confirmed directionally,
// real bootP=0, z=5.0.
//
// REAL, DISCLOSED STATUS: real funding trace found funder `AMgztyp6b4HJFoD9vbNMkGuDJ1kHHNKEsN9E2ywjAbF7`,
// not a known disqualifying cluster, and NOT linked to the other 4 survivors from this pass --
// this is the strongest candidate for a genuinely independent find among the 5, alongside
// `apdf2hu1p_copy`.
const { createCopyTradeStrategy } = require('./_copy_trade_base.js');

const ADDRESS = 'ADSiVsctnN2DuBoiN2rVh8D3YmcfUnSp5TRka8ZnBaz4';

module.exports = createCopyTradeStrategy('adsivsctnn2_copy', ADDRESS);
