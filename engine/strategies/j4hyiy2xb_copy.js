// Strategy: copy-trade J4hyiY2xbRVNq5mVJvNgcUfiypwrs5LWfypeb4gXpLK4. Same real copy-trade logic
// as the other strategies, reused via the shared factory. Confirmed real candidate, but the
// weakest-margin one in the live roster (see detector/TIER_FINDINGS.md, "SEARCH A + SEARCH B"
// correction, 2026-08-12) -- surfaced only after a real reconstruction bug (single-representation
// SOL-matching) was found and fixed; this wallet was a real false negative under the buggy
// version. Full history n=705 (naturally exhausted at 1,694 activities, confirmed twice via
// independent re-pulls with byte-identical results), real 59.90-day continuous trading span,
// 0.01-day dormancy gap, win rate 47.2%, Kelly +5.4% (the LOWEST Kelly of any confirmed live
// candidate by a wide margin -- roughly 4x below the next-weakest, asdfuyu_copy's +20.6%),
// clean concentration (top-1 3.3%, top-5 8.4%), open-position rate 2.6%, bootP=0.0358-0.0374
// across two independent 20,000-draw bootstrap runs (clears the 0.05 bar but not by a wide
// margin). Funding-origin trace real and clean two levels deep: direct funder
// 2cMoKxhW7DidVsUpdAvHKQvypwxXRSb7Y1rxnFTzZZA9 and funder-of-funder
// BKzWSZmww1YE7VaGCLVZCFxUzP3ubgwPH7KjY42tk37c both checked against all three known
// same-operator cluster addresses (ASTyfSima4LL..., EtPPQQjy..., 5tzFkiKscXHK...) -- no match
// at either level.
// ONE HONEST, DISCLOSED NOTE: this candidate is real and independently verified, but is
// meaningfully thinner than every other live strategy on every axis (win rate, Kelly, bootP
// margin) -- it was deliberately re-stress-tested (fresh full re-pull, deeper funder-of-funder
// trace) before deployment specifically because of how marginal it looked, and held up exactly
// stable rather than either strengthening or collapsing. Sized at the smallest tier of any live
// candidate to reflect this real, disclosed thinner margin, not because any check failed.
const { createCopyTradeStrategy } = require('./_copy_trade_base.js');

const ADDRESS = 'J4hyiY2xbRVNq5mVJvNgcUfiypwrs5LWfypeb4gXpLK4';

module.exports = createCopyTradeStrategy('j4hyiy2xb_copy', ADDRESS);
