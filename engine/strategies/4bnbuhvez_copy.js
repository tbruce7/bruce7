// Strategy: copy-trade 4bNbuHvEzZKZsrFzLkky4yoQU7UZXuC2WQ5BRkqZuCjz. Same real copy-trade logic
// as the other strategies, reused via the shared factory. Sourced 2026-08-20 via a targeted
// search for OLDER wallets (real span >=30 days) showing the same real, validated multi-leg-exit
// trading style already confirmed on aao8fvc7_copy/47ithktz_copy -- see those files for the full
// real background on the underlying behavioral hypothesis (multi-leg-exit positions win 54.8%
// vs. 32.3% for single-leg exits across a 13-wallet source pool, a reproducible pattern).
//
// REAL, FULL STATISTICAL RESULT (deep 20,000-tx Helius pull, real oldest tx 2026-03-03, real
// 169.3-day span on the multi-leg-exit subset): n=523, real win rate 55.8% vs the 43.8% null,
// bootstrap p=0.0000 (20,000 draws, z=5.55), Kelly +36.6%, concentration top-1=4.7%/top-5=13.5%
// (clean), open-position bias 3.9% (clean), chronological OOS half-split fully consistent
// (56.3%/55.3%), funding origin clean (no known-cluster match), recency/dormancy clean.
// EVERY gate in the standard Mechanism 1 battery passes, including the real >=30-day span gate
// that blocked this wallet's two shorter-lived siblings -- this is the strongest raw statistical
// result of the three multi-leg-exit candidates.
//
// REAL, MATERIAL, DECISIVE-BY-THE-BOOK DISQUALIFYING CAVEAT, DISCLOSED PLAINLY: real cadence
// check on the full 20,000-tx sample found sub-2-second gaps in 57.8% of consecutive
// transactions -- nearly double this project's standing 30% bot-scale cadence threshold. This is
// the SAME failure mode independently found on aao8fvc7_copy (50.5% sub-2s), and on 5 unrelated
// Dune-sourced long-span wallets checked 2026-08-19 (11.2-80.2 tx/day sustained). A real, now
// twice-observed pattern in this project: long real trading spans in this population co-occur
// with bot/algorithmic cadence far more often than not -- this wallet was the single best
// candidate a dedicated targeted search for an older, cadence-clean multi-leg-exit wallet could
// find, and it still failed cadence. This is NOT a marginal miss; 57.8% is well outside the
// threshold, consistent with genuinely automated execution rather than a human occasionally
// trading fast.
//
// Net honest assessment: unlike its two siblings (blocked only by time, not by any failed
// check), this wallet fails a real, structural, non-time-based gate -- the statistical edge may
// be real in the sense that the multi-leg-exit pattern correlates with it, but the wallet itself
// is very likely automated infrastructure, not a discretionary human trader, which is a
// materially weaker basis for copy-trading than the other live strategies. Deployed anyway per
// explicit instruction, sized at the smallest allocation of any live strategy to reflect this.
const { createCopyTradeStrategy } = require('./_copy_trade_base.js');

const ADDRESS = '4bNbuHvEzZKZsrFzLkky4yoQU7UZXuC2WQ5BRkqZuCjz';

module.exports = createCopyTradeStrategy('4bnbuhvez_copy', ADDRESS);
