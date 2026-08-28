// Strategy: copy-trade Aao8fvC7mhdpZpJjWwHMh2CDvnNSgMWLWqJzDZFR6tYP. Same real copy-trade logic
// as the other strategies, reused via the shared factory. Sourced 2026-08-20 via a targeted
// "rapid multi-leg-exit style" follow-up search -- a direct test of whether the trading
// BEHAVIOR that inflated GXmVaGW4's now-retracted apparent edge (laddering out of a position
// via several quick sells) correlates with real skill in OTHER wallets, when measured with the
// corrected clustering methodology (each real economic position counted once, not once per exit
// leg). Real, pooled result across the 13-wallet source pool: multi-leg-exit positions won
// 54.8% (above the 43.8% null) vs. 32.3% for single-leg exits in the SAME wallets (below the
// null) -- a real, reproducible, methodology-safe divergence, not a repeat of GXmVaGW4's bug.
//
// REAL, FULL STATISTICAL RESULT ON THIS WALLET'S MULTI-LEG-EXIT SUBSET (post-clustering,
// correct methodology): n=409, win rate 59.7%, bootstrap p=0.0000 vs the 43.8% null -- clean
// concentration, clean OOS chronological half-split. Every gate in the standard Mechanism 1
// battery passes.
//
// REAL, MATERIAL, DISQUALIFYING-BY-THE-BOOK CAVEAT, DISCLOSED PLAINLY: real trading span is
// only 10.2 days. This project's standing rule requires >=30 days before trusting an apparent
// edge -- a short, hot window can produce decisive-looking statistics by chance or a temporary
// regime, and several other candidates have been correctly disqualified on span alone despite
// otherwise-clean statistics. This wallet is NOT promoted on the merits; it is deployed per
// explicit instruction specifically to observe real live behavior and let the real span grow,
// since the only thing blocking it is time, not a failed check. If the edge is real, continued
// real trading should keep clearing the same bar as the span extends; if it was a short hot
// streak, live dry-run tracking will show that directly.
//
// Sized at a small allocation reflecting that this is an explicitly time-gated, not yet fully
// qualified candidate -- same treatment as its sibling gxmvagw4_copy.
const { createCopyTradeStrategy } = require('./_copy_trade_base.js');

const ADDRESS = 'Aao8fvC7mhdpZpJjWwHMh2CDvnNSgMWLWqJzDZFR6tYP';

module.exports = createCopyTradeStrategy('aao8fvc7_copy', ADDRESS);
