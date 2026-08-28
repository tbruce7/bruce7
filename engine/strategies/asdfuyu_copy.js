// Strategy: copy-trade AsdfuYuLG2LxNRbMhsWQSgnLVQbYYvKu2jxkr1Jgfw57. Same real copy-trade logic
// as the other strategies, reused via the shared factory. Confirmed real, fully-verified candidate
// (see detector/TIER_FINDINGS.md, "LAUNCHLAB-SEEDED PERIODIC WALLET SEARCH", 2026-08-12) --
// sourced directly from real LaunchLab program traffic, a fourth distinct sourcing method. Full
// history n=239 (naturally exhausted at 689 activities), real continuous 499.12-day trading span,
// ~0-day dormancy gap (genesis funding tx and first closed position land the same real day), win
// rate 62.8%, Kelly +20.6%, clean concentration (top-1 5.0%, top-5 22.8%), bootP=0.0000 at full
// 20,000-draw rigor, open-position rate 2.5%. Funding-origin trace real and clean: funder
// GTE1q6Wp8zTvLvfmLyvx8G59xEupPSkCEcdLFZNMBWF1 shows human-paced cadence (5.1% sub-2s gaps, well
// under the 30% bot threshold) and no fan-out seeding pattern (2 small, differently-sized,
// differently-timed outgoing transfers in its recent history, not a wallet-farm burst).
// ONE HONEST, DISCLOSED NOTE: this is the lowest Kelly figure (+20.6%) of any confirmed live
// candidate, and the funding-origin trace required a third independent data provider (public
// Solana RPC) after both Helius and Solscan's account-wide signature-list endpoints failed
// specifically for this address (their per-mint activity endpoints worked fine -- the sourcing/
// reconstruction that found this candidate was never in doubt, only the account-wide funding
// lookup was affected) -- sized more conservatively than the trading stats alone would suggest,
// same conservative-new-to-live discipline applied to every strategy's first live allocation.
const { createCopyTradeStrategy } = require('./_copy_trade_base.js');

const ADDRESS = 'AsdfuYuLG2LxNRbMhsWQSgnLVQbYYvKu2jxkr1Jgfw57';

module.exports = createCopyTradeStrategy('asdfuyu_copy', ADDRESS);
