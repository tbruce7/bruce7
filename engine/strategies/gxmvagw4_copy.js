// Strategy: copy-trade GXmVaGW4QugXm4j2pKrfztfwW3LCPJZz3snkYAeVN8T. Same real copy-trade logic
// as the other strategies, reused via the shared factory. Sourced 2026-08-19/20 via a new
// close-rate-first sourcing method (screen for low real open-position bias FIRST, balance/
// statistics second -- inverted from every other method used this project). This method
// genuinely solved the failure mode it targeted: all 9 full-pipeline candidates it produced
// were clean on open-position bias (0-4.4%), a materially better distribution than the same
// night's balance-ranked search (40-94% open bias). This wallet was the one candidate out of
// those 9 that appeared to clear every other gate too.
//
// REAL, MATERIAL CAVEAT, DISCLOSED PLAINLY -- THIS WALLET DOES NOT ACTUALLY CLEAR THIS
// PROJECT'S STANDING BAR. Two independent reconstructions (Helius-based, Solscan-based)
// disagreed by 11 percentage points on win rate (77.1% vs 66.4%). A dedicated resolution pass
// found the real cause: (1) a literal WSOL-mint typo in the Helius script (41 chars instead of
// the real 43-char mint, silently disabling its exclusion filter), and (2) the dominant cause,
// present in BOTH original methods -- this wallet routinely exits one real economic position
// via multiple rapid sequential sell legs (same buy timestamp, sells seconds-to-minutes apart),
// and neither original method clustered these before computing win rate, so one profitable
// position could get counted as several independent "wins." The real, corrected reconstruction
// (fragment-clustered, WSOL bug fixed): n=263, win rate 51.0% -- essentially a coin flip.
// Significance is fragile and clustering-window-dependent (bootP ranges 0.0007 to 0.062 across
// 30s-600s clustering windows that shouldn't matter for a real edge). The real chronological
// OOS half-split FAILS outright: first half bootP=0.183 (not significant). The cleanest,
// least-ambiguous subsample -- single-leg trades that closed in exactly one sell, no clustering
// judgment call involved at all -- sits at 42.5% win rate, BELOW the 43.8% null on its own.
//
// Net honest assessment: unlike Rice and C7YmCuQM (both deployed on the strength of a real,
// statistically decisive edge with disclosed non-statistical caveats), this wallet's edge
// dissolved under corrected reconstruction rather than merely carrying baggage alongside a real
// edge. This is deployed anyway per explicit instruction, to observe real live behavior and
// continue investigating whether wallets with this rapid-multi-leg-exit trading pattern carry
// a real edge under some other lens -- not because this specific wallet's numbers support it.
// Sized at the smallest allocation of any live strategy given the corrected reconstruction shows
// no real statistical edge, not merely a disclosed-but-real one.
const { createCopyTradeStrategy } = require('./_copy_trade_base.js');

const ADDRESS = 'GXmVaGW4QugXm4j2pKrfztfwW3LCPJZz3snkYAeVN8T';

module.exports = createCopyTradeStrategy('gxmvagw4_copy', ADDRESS);
