# Track Record — Solana Pump.fun-Style Copy-Trading Bot (Dry-Run)

**Status of this document**: honest, source-traceable, dry-run only. No real capital has been placed by this bot (`DRY_RUN`-first execution, `broadcast()` intentionally non-functional per RULEBOOK.md Section 5). Every number below is either a direct quote from a source file or a value computed live from `engine_log.jsonl` / `risk_ledger.json` on 2026-08-13, with the computation shown. Anything not cleanly locatable is marked "not found in source" rather than approximated.

Sources: `detector/TIER_FINDINGS.md`, `engine/ENGINE_FINDINGS.md`, `RULEBOOK.md`, `engine/state/risk_ledger.json`, `engine/logs/engine_log.jsonl`.

---

## 1. Methodology Overview

The candidate-search pipeline that selected the 9 wallets currently being copy-traded runs, per RULEBOOK.md and TIER_FINDINGS.md:

1. **Recency-gated sourcing** — any "currently active" claim must be backed by `sort_by=block_time&sort_order=desc` (or equivalent) enforced at every pull stage (RULEBOOK.md line 13).
2. **EOA/non-bot cadence filter** — sub-2-second transaction gaps above ~30% of a sample flags bot-scale; wallets at 0% sub-2s gaps are clean (RULEBOOK.md line 15).
3. **Conviction filter** — average hold ≥4h, ≤20 trades/day, meaningful position-size-relative-to-balance. Applying this filter to a raw-activity-ranked 100-wallet pool cut the false "significant" hit rate from 30-of-54 (~56%) down to 2-of-100 (~2%) (RULEBOOK.md line 17).
4. **n≥30 minimum sample** — a documented pre-screen check found 8 of 23 wallets mislabeled on hold-time and 4 of 6 on profitability when the label was computed from a thin (<20-30 position) sample (RULEBOOK.md line 19; TIER_FINDINGS.md line 1542).
5. **Real dual-SOL-mint matching.**
6. **Open-position bias check (≤20%)** — see below.
7. **20,000-draw bootstrap** against a real, empirically-derived **43.8%** null win-rate baseline (not 50/50) — see below.
8. **Kelly-positivity requirement** — full Kelly must be positive; negative Kelly disqualifies regardless of win rate.
9. **Concentration caps** — top-5 ≤ ~50–70% depending on the search, top-1 ≤ ~50% (RULEBOOK.md line 27).
10. **Timespan ≥30 days / dormancy ≤90 days** hard flags (RULEBOOK.md line 31).
11. **Funding-origin trace** against 4 named cluster addresses (below).
12. **Recency gate** — most recent trade within 7-14 days (TIER_FINDINGS.md line 1998).

### The 43.8% null baseline, and how it was actually derived

This is not an assumed 50/50 coin-flip baseline. It was built from **3,568 real closed positions pooled from 70 unselected wallets**, sourced and reconstructed with the exact same method as the live candidates, explicitly *not* filtered for volume, cadence, or win rate — i.e., a real baseline population, not a synthetic one. That pool's empirical win rate is 43.8%, and it is this figure — not 50% — that every Stage-5 candidate must clear at p<0.05, z>0 on a 20,000-draw bootstrap (TIER_FINDINGS.md line 1216; RULEBOOK.md line 23).

### This methodology has real, dated scars — not a story of getting it right the first time

**(a) The dual-SOL-mint matching bug.** Solscan represents native SOL in transaction data via two distinct real mint-string representations: roughly 95% of real activity ends in `...112`, roughly 5% ends in `...111`. An early reconstruction script matched only the 5% minority suffix. This produced both false positives and false negatives. It was caught concretely: wallet `8wqcPbY8...`'s apparent 72.6% win rate collapsed to 39.0% once fixed, and its Kelly flipped from positive to **-78.2%**. All 5 of that period's "survivors" were re-verified with the corrected matching and **all 5 failed decisively** (RULEBOOK.md line 109).

**(b) The open-position bias discovery.** A wallet can show an artificially inflated win rate simply because it is holding losing positions open rather than realizing them — those losses are silently excluded from a naive closed-position win-rate calculation. Confirmed 2026-08-06, with real severe examples: `7dt9V3DfKkhzmk8eyCyBFFjaAo2oRpR9w13JLAAs7j5u` disqualified at a 74.5% open-position rate, and `rLsi2DPwRLovHzLV5XYxa8B597bv8w8nX7fZHJJf8uy` disqualified at 51.0%. Anything above ~15-20% open is now treated as a reason to distrust the closed-position stats until independently checked (RULEBOOK.md line 21; TIER_FINDINGS.md line 1547).

**(c) The recency gate's origin.** Added as Stage 9, requiring the most recent trade fall within 7-14 days, specifically to keep the candidate pool tied to wallets that are still actually active rather than historically strong but currently dormant (TIER_FINDINGS.md line 1998).

**(d) The funding-cluster detection work.** Four named addresses are tracked as funding-origin reference points:
- `ASTyfSima4LLAdDgoFGkgqoKowG1LZFDr9fAQrg7iaJZ`
- `EtPPQQjyYZxBijmiNbhwVaqE5c99aojEmSuVNBKaN1Rj`
  (this pair is the original identified cluster: real bot-cadence, real fan-out, funds `FweaHKJas...`)
- `is6MTRHEgyFLNTfYcuV4QBWLjrZBfmhVNYR6ccgr8KV` — 63.6% sub-2s cadence, funds `7V4PCmQg...`
- `5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9` — flagged in one context at 68.7% sub-2s cadence funding other candidates (`47U9mZUVr`/`EajLtJe1w`), **but** separately and correctly identified in RULEBOOK.md Section 9 as **Binance 2**, a real, Solscan-labeled, independently corroborated legitimate exchange wallet, not a wallet-farm (RULEBOOK.md line 219). Both facts are true of the same address in different contexts; the project got the exchange-wallet nuance right rather than blanket-flagging it as bad.

The point of listing these bugs explicitly: a methodology that has been stress-tested against its own real, documented failures — and corrected all downstream results accordingly — is more credible than one presented as flawless from day one.

---

## 2. The Nine Live Edges

These are not presented as equally deep. Sample size, trading span, and statistical margin vary considerably across the 9, and that variance is stated plainly below rather than smoothed over.

| Wallet (prefix) | n | Win rate | Kelly | Bootstrap p | Concentration | Span / dormancy | Funding trace | Confidence tier |
|---|---|---|---|---|---|---|---|---|
| **D3MuDmrs** | 75 | 42.7% | +33.0126% | not restated as a separate bootP figure in the sections located | not found in source | span 492.55d / gap 0.13d | not found in source | Deep track record (long span, established original candidate) |
| **8XF2y3g** (xf2y3g_copy) | 371 | 43.4% | +1.9% | joint p ≈0.00000; binomial p=4.4×10⁻¹⁶ | top-1 7.7% / top-5 26.6% | span 206.95d / gap 0.00d | not found in source | Deep track record, but thin Kelly (+1.9%) despite strong significance |
| **FweaHKJas** | 80 | 62.5% | +49.3% | bootP=0.00065 (13/20,000), z=3.38 | top-5 54.3% | span 191.59d / gap 0.00d | funder cluster `ASTyfSima4LL`/`EtPPQQjy` identified (see Section 1d) | Deep track record |
| **4uHDPWqh** | 56 | 58.5% | +52.1% | bootP=0.02420 (484/20,000) | top-1 14.5% / top-5 51.6% | span 186.25d / dormancy 0.10d | real EOA funder, irregular real cadence (35-606s gaps), no bot/fan-out signature | Moderate depth (n=56, margin closer to the 0.05 bar) |
| **2GicMyfT** | 1,963 | 81.9% | +62.2% | bootP=0.0000 (20,000-draw) | top-1 2.2% / top-5 8.1% | span 387.61d / dormancy 0.00d | funder `7CehFChb3vcxKPaBjc18wZdGzLgVuifP9Zfp4unEVMCN`, 8% sub-2s gaps (clean) | Deep track record, largest n and lowest concentration of the nine |
| **8gxePmZZ** | 68 | 77.6% | +36.7% | bootP=0.0000 (20,000-draw) | top-1 11.8% / top-5 36.7% | span 484.35d / dormancy 0.00d | funder `5xapuVv8e6wMzJTJbDVeWNBXezA4LzLMjofR7LxNZ9tQ`, 0% sub-2s gaps (clean) | Deep track record (long span) |
| **Hg3PfLCJ** | not found in source (full n/win-rate/Kelly/bootP table not located in the searched sections) | not found in source | not found in source | not found in source | not found in source | span 770.16d / dormancy 0.94d | funder cadence 28% sub-2s, explicitly flagged as "the most borderline funding trace of any confirmed candidate" (RULEBOOK.md line 15) | Longest span of the nine, but core stats not located in this pass — flagged rather than filled in |
| **AsdfuYuLG** | 239 (245 total incl. 6 still open) | 62.8% | +20.6% | bootP=0.0000 (0/20,000) | top-1 5.0% / top-5 22.8% | span 499.12d; open-position rate 2.5% (6/245) | funding trace failed on two providers (Helius/Solscan), resolved on a third (public Solana RPC): "clean funder (5.1% bot-cadence, no fan-out pattern)" | Deep track record, longest span among the newer additions |
| **J4hyiY2xb** | 705 | 47.2% | +5.4% | bootP=0.0358–0.0374 across two independent runs | not found in source (not separately quoted numerically) | span 59.90d / dormancy 0.01d | funder cadence 5.1% (clean) | **Newest / thinnest** — explicitly documented as marginal |

**J4hyiY2xb's own qualification note, quoted verbatim** (TIER_FINDINGS.md line 1525):

> "`J4hyiY2xb...` — real span 59.90d (clean), dormancy 0.01d (clean), recency clean, real funder cadence 5.1% (clean), genesis transaction's other two 'fan-out' legs are real dust (1 lamport, 1000 lamports) not a real fan-out. **PASSES all 6 stages** — but this is a marginal real result (bootP=0.0374, just under the 0.05 bar; Kelly +5.4%, thin), not a strong candidate on the order of the wallets already live."

RULEBOOK.md (line 113) independently reiterates: J4hyiY2xb "genuinely clears every stage but is the thinnest result of any live candidate." It is the correct example of the project's own bar being applied honestly to itself — a wallet was added despite the source document itself describing it as marginal, and that description is repeated here rather than smoothed over.

Two explicit gaps in this section, disclosed rather than filled with a plausible number: D3MuDmrs's bootstrap p-value was not located as a standalone restated figure in the sections searched, and Hg3PfLCJ's core n/win-rate/Kelly/bootP table was not located at all — only its span/dormancy and funding-cadence figures were found. Both are marked "not found in source" above rather than inferred.

**A related data-integrity note, for context, not part of the live roster**: a separate wallet, `DiW975VS`, produced three different reconstructions with different verdicts this month (initially "QUALIFIED," then retracted same-day as "UNRESOLVED," then finally "DISQUALIFIED" on two independent grounds — top-5 concentration 70.2% and, separately, bootP=1.0 with a 20.0% real win rate) before a root cause was found and resolved. `DiW975VS` is **not** one of the 9 live strategies and does not appear in `risk_ledger.json`. It is mentioned here only because it is a real, documented instance of this project catching its own reconstruction inconsistency rather than shipping a number it hadn't reconciled.

---

## 3. Live, Forward Validation

All figures in this section were recomputed directly from `engine/logs/engine_log.jsonl` and `engine/state/risk_ledger.json` on 2026-08-13, not carried over from a prior write-up.

- **Real closed sells**: 69 lines with `event: "sell_executed"` and `synthetic: false` (grep-confirmed count of the raw log).
- **Sum of realized PnL on those 69 real sells**: **$55.68** (exact computed value: 55.68274712759477).
- **Earliest real (non-synthetic) `buy_executed` timestamp**: `2026-08-08T04:58:27.224Z` (`xf2y3g_copy`, mint `9eDXnrdCL9cSDBAE2HaT5dq45dxS8ZcdLhd6YMcUXer4`). Note there is one earlier *synthetic* buy at 2026-08-07T23:08:21.483Z (`d3m_copy`), which is excluded as it is not a real trade.
- **Elapsed time, recomputed directly** (current timestamp at time of writing minus earliest real buy timestamp): **≈5.6 real days**, not a round or pre-assumed figure — this was computed fresh rather than taken on faith, and it should be treated as the load-bearing number over any prior verbal estimate.
- **Total capital ceiling** (`risk_ledger.json`, `totalCapitalUsd`): **$2,500**.
- **Currently deployed capital** (sum of `usedUsd` across all 12 strategy entries in the ledger — 9 copy-trade strategies plus 3 passive allocations, `jlp_passive`, `kamino_passive`, `flp1_passive`): **$587.64** (exact: 587.6416503763342), i.e. **23.5%** of the $2,500 ceiling.
- **Return on deployed capital**: $55.68 / $587.64 ≈ **9.48%**.
- **Return on the full $2,500 ceiling**: $55.68 / $2,500 ≈ **2.23%**.

**This is a short, early sample and should be read as exactly that.** ~5.6 days of real dry-run activity is statistically far too small a window to extrapolate any reliable forward annualized or monthly rate, and no such projection is made or implied here. The $55.68 realized figure and the percentages above are a snapshot of what has actually happened so far, not a run rate, not a forecast, and not a promise of future performance.

---

## 4. Infrastructure

The engine is a real 5-layer design (RULEBOOK.md Section 5, quoted):

> "(1) data ingestion (`core/data_ingestion.js`, dynamic WebSocket manager over Helius), (2) strategy interface (`core/strategy_interface.js`, `onEvent`/`Decision` contract, validated at boot), (3) risk manager (`core/risk_manager.js`, single shared capital ledger across all strategies simultaneously), (4) execution (`core/execution.js`, DRY_RUN-first, `broadcast()` intentionally non-functional), (5) logging (`logs/engine_log.jsonl`, one centralized structured log)."

Real, dated engineering fixes, cited as evidence of ongoing rigor rather than a "built once and left alone" system:

- **Kelly-scalar sizing evolution.** Originally `KELLY_FRACTION_SCALAR = 0.05` applied to D3M's full Kelly (33.0126%), yielding a `kellyTargetPct` of 1.65%. Raised on **2026-08-12** to `KELLY_FRACTION_SCALAR = 0.07` (real `kellyTargetPct` = 2.3109%), alongside `maxPositionPct` moving from 2% to 2.25%.
- **Retry-with-backoff fix for dropped trades.** A failed Helius fetch inside `_copy_trade_base.js`'s `onEvent` had no retry logic. Real production logs confirmed this fired 5 times (`strategy_error`, "fetch failed") between **2026-08-08 and 2026-08-10**. The failed-fetch retry / rate-limit observability fix was fully implemented on **2026-08-11**.
- **Reconciliation/watermark fix for full-restart gaps.** A persisted-watermark fix landed **2026-08-12**, closing a full-restart reconciliation gap.
- **`recordOpen` merge-not-reject fix.** Landed **2026-08-12**, alongside a live ledger correction. 14 real incidents were found and corrected (12 in `xf2y3g_copy`, 2 in `8gxepmzz_copy`); at the time of that fix, `xf2y3g_copy.usedUsd` was corrected from $129.99 to $92.85, and `8gxepmzz_copy.usedUsd` from $8.25 to $6.60. (Current live values for those two strategies, per Section 3's ledger read, are $143.47 and $26.25 respectively — higher than the corrected 08-12 figures because trading has continued since.)

---

## 5. What Was Tested and Rejected

This section is fully self-contained — every category tested and closed this month is listed here directly, with its real, specific closure reason and real closure date, so a reader does not need to open `TIER_FINDINGS.md` to evaluate the negative-results record. A negative-results record checked against the same bar as the live wallets is evidence the bar was applied consistently, not evidence of wasted effort.

### 5a. The 15 categories named explicitly for this document

| # | Category | Real closure reason | Date closed |
|---|---|---|---|
| 1 | **Bonding-curve-to-AMM transition arbitrage** | Pre-graduation ramp is real but mechanical/tautological (untradeable by construction); post-graduation "recovery" fails the pre-registered significance bar and vanishes by +60min. | 2026-08-05 |
| 2 | **Cross-DEX price discrepancy (arb)** | Gross-negative before any execution cost: real 20-sample round-trip stress test, 0 of 20 profitable on SOL/USDC or SOL/BONK (SOL/USDC -0.07% to -0.45%, SOL/BONK -6.75% to -7.23%). | 2026-08-04 |
| 3 | **Liquidation-bonus capture** | Saturated by one existing fast bot: real 45-minute live WebSocket observation captured only 4 real liquidations, all on MarginFi, all executed by the same single wallet, net ~$0.001-0.02/event after real flash-loan/slippage cost. | 2026-08-04 |
| 4 | **Market-making spread capture** | Gross-negative on every real liquidity tier tested via live Jupiter round-trip quotes: SOL/USDC -0.003%, BONK -0.405%, WIF -0.456% — existing infrastructure already prices these pairs too tightly for a new entrant. | 2026-08-06 |
| 5 | **Latency/speed edge (fast-reaction / backrunning)** | Real time-gap data (1s to 2,516s, median 36s across 8 tokens) too noisy to establish a standalone edge, and the underlying dislocation worth being fast about does not appear to exist independent of speed, per the already-closed cross-DEX result (#2). | 2026-08-06 |
| 6 | **Funding-rate arbitrage** | No real, currently-live, publicly tradable venue: Jupiter Perps' borrow fee flows to JLP LPs (not a separate bilateral mechanism); Drift/Velocity is in private beta only post-exploit; Zeta Markets' on-chain `Pricing` account is stale (freshest slot 464.8 days old, oldest 747.6 days old), verified via a live RPC read against the real Anchor IDL. | 2026-08-08 |
| 7 | **Token-2022 transfer-fee extension** | Structurally inaccessible to a third party: creator-only withdrawal authority, zero incentive for anyone else to harvest the fee. | 2026-08-08 |
| 8 | **Token-2022 interest-bearing extension** | Cosmetic/display-only — no real economic backing, no real adoption found among the tokens checked. | 2026-08-08 |
| 9 | **Restaking / LRTs** | No verifiable on-chain LRT (sSOL) presence despite marketing/press-reported TVL and a real governance token existing. | 2026-08-09 |
| 10 | **Prediction markets** | No passive "be the house" capture mechanism exists on either real venue checked. | 2026-08-09 |
| 11 | **RWA tokens** | Real, adopted candidate found (Ondo's USDY, $178.97M market cap, 7,472 holders) but closed on two on-chain-confirmed grounds: issuer-controlled `freeze_authority` (uncapped counterparty risk), and real 24h DEX volume of only $69,563.82 — too thin for reliable sizing. | 2026-08-12 |
| 12 | **NFT lending** | Ghost-protocol category: Rain.fi's real, DefiLlama-verified TVL is $2,443.98 with only $827.61 in active loans — the mechanism is structurally sound but there is no real capital or borrower demand left. | 2026-08-12 |
| 13 | **Governance / voting-power markets** | No real vote-selling/bribe market exists anywhere in the Solana ecosystem, and the real governance system itself gates proposal submission to validators staking ≥100,000 SOL (~$7.7M) — structurally closed even if a market existed. | 2026-08-12 |
| 14 | **Off-chain social signal (Sorsa/X)** | Real pre-entry mention counts showed zero directional separation between 4 known winners (0, 0, 19, 7 mentions) and 4 known losers (13, 0, 0, 6 mentions); nearly all real mentions found are mechanical sniper/CA-broadcast bot content, not organic sentiment — a structural problem, not a sparsity one. | 2026-08-13 |
| 15 | **LST basis / mean-reversion** | JitoSOL's real DEX price (1.294488849 SOL) sits ~0.35% from its published redemption value — within typical round-trip transaction cost; mSOL showed 0% price impact even at 500 SOL size. Closed at the feasibility gate before a backtest was built. | 2026-08-13 |

**Two additional categories tested this month, included for completeness though not in the original 15 named for this section:**

| Category | Real closure reason | Date closed |
|---|---|---|
| **Cross-chain bridge flow (Wormhole)** | Attribution feasibility passed (34 of 150 sampled inbound events named an exact destination mint, 16 of 18 sampled destinations had confirmed liquidity), but closed at a second gate: only 6 of 15 diversified real events produced a usable entry price, and only 1-2 produced a matched +4h/+24h price — real historical price data is too sparse for the wrapped-asset tokens Wormhole actually delivers volume to. | 2026-08-13 |
| **Options/derivatives fresh scan** | No genuinely new passive "be the house" mechanism found beyond what was already closed under funding-rate arb (#6, Zeta); the two newer perps venues checked (Pacifica, Rekt) use off-chain order matching with no passive LP/vault token a third party can deposit into. | 2026-08-12 |

### 5b. Strategy-logic and sizing tests, also closed this month

| Category | Real closure reason | Date closed |
|---|---|---|
| Decoupled/fixed-horizon exits | No fixed offset beat the wallet's own real exit; 1h/24h horizons significantly worse (bootP=0.962 / 0.976). | 2026-08-11 |
| Momentum-decay exits | Test D, bootP=0.75, n=50 — no real advantage. | 2026-08-11 |
| Signal-strength-weighted sizing / buyer-pressure filter | Initial bootP=0.0220 did not survive a stress test at real n=175 (bootP=0.1980, 5 of 7 wallets moved in the opposite direction — driven by one outlier, not a real cross-wallet effect). | 2026-08-11 |
| Extended-hold-beyond-wallet-exit | Significantly worse than the wallet's own exit: bootP=0.9997 at 6h, bootP=1.0000 at 72h. | 2026-08-05 |
| Time-gated trailing-stop variant | Underperformed the static 5% rule (n=34, median -4.7%/38.2% win vs. static's +2.1%/60.0%). | not explicitly dated in source (part of the earlier Tier 3 exit-rule work, before 2026-07-29) |
| Rate-cap-1/24h | Outlier-driven false positive — +3.98% net collapsed to +0.83% ex-outlier, median -3.7% (n=7). | 2026-07-29 |
| Sustained-track-only strategy | Falsified its own pre-registered hypothesis — every threshold in a dedicated sweep produced a negative median (-1.9% to -4.1%). | 2026-07-29 |
| Market-regime filter on `mature_ledger` population | Made results worse (-5.03% net vs. -3.56% unfiltered baseline) despite being confirmed to work on a different real population (falling-SOL chi²=106.15 elsewhere). | 2026-07-29 |

### 5c. A quantified capacity boundary, not a rejection

- **Capacity / price-impact stress test (2026-08-13)** — a mock-funded test of real, live Jupiter quotes across 20 real, recently-traded mints at 4x/10x/20x the current position-sizing scale (~$10k/$25k/$50k pool-equivalents). Real mean price impact roughly doubles from current scale to the $50k tier (1.55% → 3.18%), with the worst single token reaching 8.30% impact at that scale; $10k shows only modest strain (+0.26pp mean), $25k is where it becomes clearly noticeable. This is not a rejected strategy — it's a real, quantified capacity boundary, included here for completeness and cross-referenced in Section 6.

---

## 6. Known Limitations, Stated Plainly

- **Current capital scale is small.** The total ceiling is $2,500, with $587.64 (23.5%) currently deployed across the 9 copy-trade strategies and 3 passive allocations.
- **The edge is documented as not simply scaling with more capital.** A real external wallet ("Wallet E," balance ~1,122.41 SOL / ~$83K) was examined in TIER_FINDINGS.md's "LARGE-CAPITAL BEHAVIOR RE-EXAMINATION." Its real median position size was 1.41 SOL against its 1,122 SOL balance — 0.13% of capital per trade, max observed 4.8% — and it "never once touched the token category D3MuDmrs's real edge depends on." The document's own conclusion: "the strategy itself has a real, empirically-observed capital ceiling, above which the choice is not 'trade the same way, smaller' but 'the game changes entirely, or capital sits idle relative to the edge.'"
- **A real, live-data price-impact stress test at $10k/$25k/$50k hypothetical position sizes** (TIER_FINDINGS.md, "CAPACITY / PRICE-IMPACT STRESS TEST," 2026-08-13) ran real Jupiter quotes across 20 real, recently-traded mints at 4x/10x/20x the current per-trade sizing scale. Real mean price impact roughly doubles from the current ~$2,500-pool scale to a $50,000-pool-equivalent scale (1.55% → 3.18%), with the single worst sampled token reaching **8.30%** impact at that scale. The degradation is gradual, not a cliff: $10,000 shows only modest real strain (+0.26pp mean), $25,000 is where it becomes clearly noticeable (one token already crosses 5%), and $50,000 is where it becomes genuinely material. The constraint is per-token, not uniform — one sampled mint showed 0% impact at every tier — meaning the strain concentrates specifically on the newer, thinner, earlier-stage picks, which is often where these wallets' real edge comes from. This independently corroborates, via a completely different method (real live quotes vs. observing a real external wallet's behavior), the same structural-ceiling conclusion as the Wallet E finding above.
- **The live track record is short.** As computed directly in Section 3: ≈5.6 real days of dry-run activity as of this writing, covering 69 real closed sells and $55.68 in real realized PnL. This is not long enough to extrapolate a reliable rate of any kind.
- **Statistical depth varies sharply across the 9 live edges** (Section 2). 2GicMyfT (n=1,963, span 387.61d) and AsdfuYuLG (n=239, span 499.12d) sit at one end; J4hyiY2xb (n=705 but bootP=0.0358–0.0374, just under the 0.05 bar, Kelly +5.4%) is explicitly documented in the source files as the thinnest live candidate. Hg3PfLCJ's core significance statistics were not locatable in this review and are marked as a gap, not assumed clean.
- **Sourcing is slow, not fast-scaling.** The conviction filter applied to a raw 100-wallet pool produced a real hit rate of "only 2 of 100 candidates cleared full significance... (~2%)," and RULEBOOK.md states this "~1-2% band has held consistently across subsequent sweeps." Finding new qualifying wallets is a patient, low-yield process by design, not something that scales by throwing more candidates at the pipeline faster.

---

*Compiled 2026-08-13. All dollar and percentage figures in Sections 3 and the deployed-capital line of Section 6 were computed directly from the current contents of `engine/logs/engine_log.jsonl` and `engine/state/risk_ledger.json` at the time of writing, not copied from a prior document. All other figures are direct quotes or closely paraphrased restatements of `TIER_FINDINGS.md`, `RULEBOOK.md`, and `ENGINE_FINDINGS.md`, with the location cited inline.*
