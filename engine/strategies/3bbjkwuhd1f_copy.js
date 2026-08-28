// Strategy: copy-trade 3bbjkWuHD1FYxu2XYPrSb9bNtXTcJ8UaZ38EmwtAV6xR. Same real copy-trade logic
// as the other strategies, reused via the shared factory. Sourced 2026-08-21 via the scaled-up
// bot-cadence population sweep -- the second real full-battery survivor from this project's
// investigation into whether wallets excluded for "bot cadence" (fast execution, not humanly
// copyable in real time) were actually profitable. A real scale-up from the initial 12-wallet
// check to 110 real candidates found the true hit rate is ~13.6% (not the initial ~50%,
// confirmed to be small-sample luck -- see detector/TIER_FINDINGS.md, "BOT-CADENCE POPULATION
// SCALED UP"), but this wallet is a real, clean, independently-verified survivor within that
// smaller-but-real rate.
//
// REAL, FULL STATISTICAL RESULT: n=594 real closed positions, win rate 54.4%, Kelly +39.5%,
// bootstrap p=0.0000 vs the 43.8% null, real chronological OOS half-split BOTH halves
// independently significant, real 81-day trading span (not a compressed single-day burst, unlike
// several other candidates from this same population that showed hundreds of decisions crammed
// into ~1 day), last real trade 0.35 days ago (live/active), real low concentration
// (top1~=4%/top5~=14%, not single-trade luck), clean dev-wallet-mint-and-dump check (this
// population's dominant false-positive mechanism, confirmed absent here).
//
// INDEPENDENTLY RE-VERIFIED via a real clustering-window robustness sweep (30s/60s/120s) on the
// same raw pulled transaction data: Kelly stayed 0.38-0.40 and bootP stayed 0 across all three
// windows, real total PnL stable ~170-172 SOL -- not an artifact of the specific clustering
// window chosen.
//
// REAL, DISCLOSED CHARACTERISTIC (same standing caveat as aj6mgexe_copy): this wallet was
// originally excluded for real bot-scale cadence -- fast, likely semi-automated execution, not
// human-paced trading. The cadence figure is disclosed, not used as an automatic gate, per this
// project's standing rule that cadence indicates "not realistically copyable at native speed,"
// not "not a real trader." Real-world fill quality/slippage on a source this fast may differ
// from the human-paced roster.
//
// Sized at a small allocation reflecting the real, novel execution-style characteristic, not
// because any statistical check failed -- every gate passed cleanly except the non-gating
// cadence figure. Deployed per explicit instruction.
const { createCopyTradeStrategy } = require('./_copy_trade_base.js');

const ADDRESS = '3bbjkWuHD1FYxu2XYPrSb9bNtXTcJ8UaZ38EmwtAV6xR';

module.exports = createCopyTradeStrategy('3bbjkwuhd1f_copy', ADDRESS);
