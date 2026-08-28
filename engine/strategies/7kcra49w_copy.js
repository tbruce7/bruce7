// Strategy: copy-trade 7KcrA49WeiXgoGmUbr1eHgSmKf8RUdz7qFXvG2VyqC26. Same real copy-trade logic
// as the other strategies, reused via the shared factory. Sourced 2026-08-21 via the
// "deep-pull sample-starved" follow-up -- one of 195 real wallets whose ORIGINAL scale-up
// pipeline run silently failed (all Helius keys exhausted, zero real transactions ever pulled,
// misreported as "insufficient sample" rather than "data pull failed"). Re-pulled via a real
// Solscan fallback once the bug was found; recovered a real, full, testable trade history.
//
// REAL, FULL STATISTICAL RESULT: n=1,819 real closed positions, win rate 51.7%, bootstrap
// p=0.0000 (z=6.82) vs the 43.8% null, Kelly +33.6%, clean concentration (top1=1.9%/top5=8.9%
// of gross profit), clean open-position bias (0.5%), real 379.9-day span, real chronological
// OOS half-split BOTH halves independently significant (first half bootP=0.00035, second half
// bootP=0.0000). Real behavioral fingerprints match this project's already-validated signals:
// multi-leg-exit rate 34.5%, H_ADD (pyramid-into-strength) rate 31.7% -- consistent with, not a
// new mechanism beyond, the multi-leg-exit/H_ADD edge already confirmed this month.
//
// INDEPENDENTLY RE-VERIFIED via a second, differently-built pipeline (fresh independent Solscan
// pull, per-mint aggregate positions, no fragmentation clustering -- deliberately different
// methodology from the primary reconstruction): confirmed directionally, real bootP=0, z=5.8.
//
// REAL, DISCLOSED CAVEAT: real funding trace found funder `7DXr7uFCgdsnuTtyTruswVQ5azjgwwh8T7qLkPh7M25g`,
// not a known disqualifying cluster, but this wallet's own trading pattern and timing sits
// close to two other real survivors from the same discovery pass (`CosutyCy...`, `HtHkKxYN...`
// -- the latter two are directly, confirmed funder-linked to each other) -- possible common
// operator across multiple wallets, not fully ruled out for this one specifically. Deployed with
// this caveat disclosed, not silently treated as fully independent.
const { createCopyTradeStrategy } = require('./_copy_trade_base.js');

const ADDRESS = '7KcrA49WeiXgoGmUbr1eHgSmKf8RUdz7qFXvG2VyqC26';

module.exports = createCopyTradeStrategy('7kcra49w_copy', ADDRESS);
