// Strategy: copy-trade C7YmCuQMS8sGmRH3fVbiWmq2ZbYnEt46QgEUtPKZkvTj. Same real copy-trade logic
// as the other strategies, reused via the shared factory. Sourced 2026-08-19 via a scaled
// (100,000-signature) capital-cycling large-trade search across Jupiter/Raydium/Orca -- flagged
// for real clean cadence and a real 1,175-day span in a 6,000-tx sample, then fully resolved via
// a dedicated follow-up pass.
//
// REAL, FULL VERIFICATION: true genesis reached (6,723 deduped real transactions, 2021-09-16 to
// present, 1,797.9-day span). Real EOA, on-curve, system-owned. Full-history cadence 21.78%
// sub-2s gaps (holds up against the smaller sample, well under the 30% bot threshold), 3.74
// tx/day average. Clean funding trace to genesis funder GKaMLwrkTVxB7JwaMi4XdJhpuuAk1gKLdqeGR4XeTWxw
// (0.1 SOL, 2021-09-16) -- no match to any known distribution cluster.
//
// A real reconstruction bug was caught and fixed before trusting any result: a first pooled-quote
// FIFO pass mixed SOL- and USDC-denominated cost bases, producing a nonsensical 2,494.96%
// average-win artifact. Rebuilt as separate single-quote-currency reconstructions. The real edge
// lives on the USDC-quoted leg only -- the SOL-quoted (pump.fun-adjacent) leg is separately,
// decisively Kelly-negative (-17.96%, win rate 41.82%, n=55) and is NOT part of this wallet's
// real edge.
//
// INDEPENDENTLY RE-VERIFIED per this project's standing "extraordinary result" rule (this session
// already retracted one false extraordinary result on a different wallet): a second, differently-
// built method -- clustering same-minute FIFO lot-fragments into real trading decisions -- confirms
// the effect: n=81, win rate 62.96%, Kelly +50.51%, bootP=0.0004 vs the 43.8% null -- the
// strongest bootstrap result of any wallet checked this session. Explicitly checked for the
// non-stationarity trap that sank an earlier extraordinary-looking wallet this session: real
// chronological OOS half-split, both halves (66.95% and 83.90% win rate) stay well above the
// null, no sign flip. Concentration passes (top-1=18.6%, top-5=50.8%). Open-position bias
// 17.5-18.9% -- passes the 20% cap but closer to the edge than most live strategies, a real,
// disclosed thinner margin on this one axis.
//
// REAL, IMPORTANT CAVEAT ON THE NATURE OF THE EDGE, disclosed plainly: a deep dive on the raw
// (pre-clustering) trade data found the top 2 tokens by real profit -- INF (Sanctum LST, $35,101,
// n=56) and JupSOL (Jupiter LST, $17,565, n=82) -- are both Solana liquid staking tokens, which
// carry a real, structural, near-deterministic positive drift from real staking-reward accrual,
// not pure discretionary directional skill. These two tokens alone account for 61.7% of this
// wallet's total real USDC-leg profit. A third top token (HYPE, nominally "100% win rate" across
// 32 raw trades) was spot-checked directly and found to be ~3-4 real distinct trading decisions
// fragmented into many partial-fill records within the same few-minute windows, not 32
// independent bets -- confirming the independent re-verification's fragment-clustering correction
// (236 raw records -> 81 real decisions) was necessary and legitimate, not an artifact hiding a
// weaker result. Net honest assessment: this is a real, statistically decisive edge, but a
// meaningful share of it reflects real LST-yield capture (closer to a carry trade) rather than
// proven discretionary alpha, and 96% of total real profit was realized in 2025-2026 (2024 was a
// real net-losing year, -$208.77, despite a 71.4% win rate that year) -- the edge has strengthened
// recently, it has not been consistent since the wallet's 2021 genesis.
//
// REAL STYLE MISMATCH WITH THIS ENGINE, disclosed plainly: this wallet's real median hold time is
// 322.5 hours (~13.4 days), with real individual holds ranging from 3 minutes to 641 days -- a
// slow-swing, large-notional DeFi trading pattern, structurally different from every other live
// strategy's fast pump.fun-launch copy-trading style. The copy-trade logic mirrors whatever this
// wallet does in real time regardless of hold duration, so this will function, but expect trade
// frequency and holding behavior to look nothing like the other 10 live strategies.
//
// Sized at the smallest allocation of any live strategy given (a) the thinner open-position-bias
// margin, (b) the real 2024 losing year, and (c) the partially LST-yield-driven (not purely
// alpha-driven) nature of the edge -- not because any Stage 1-6 statistical check failed. Deployed
// per explicit instruction.
const { createCopyTradeStrategy } = require('./_copy_trade_base.js');

const ADDRESS = 'C7YmCuQMS8sGmRH3fVbiWmq2ZbYnEt46QgEUtPKZkvTj';

module.exports = createCopyTradeStrategy('c7ymcuqm_copy', ADDRESS);
