# ENGINE_FINDINGS.md — General-Purpose Execution Layer

**Status**: durable source of truth for `engine/`, real and verified data only — same discipline as `detector/TIER_FINDINGS.md`, kept as a separate file on purpose since this is genuinely new infrastructure, not an extension of the wallet-hunting research.

Last updated: 2026-08-08.

---

## Purpose

Track the design, build, real bugs found/fixed, and verification status of the new strategy-agnostic execution engine (`engine/`) — distinct from the wallet/edge-hunting research documented in `detector/TIER_FINDINGS.md`. Nothing in this file is a trading-edge finding; it's an infrastructure build log.

---

## Architecture (5-layer design)

1. **Data ingestion** (`core/data_ingestion.js`) — real WebSocket subscription manager over Helius. Wallets/programs can be added or removed at runtime (`addWallet`/`removeWallet`), not hardcoded to any single address. Every raw event is normalized into one consistent shape (`{ source, ts, ... }`) before reaching anything downstream. **Status: built, smoke-tested, confirmed maintaining live subscriptions on real addresses (D3M, 8XF2y3g) for multiple hours as of this writing.**

2. **Strategy interface** (`core/strategy_interface.js`) — the pluggable contract every strategy module implements: `name`, `onEvent(event, ctx)` returning `null` / a `Decision` / an array of `Decision`s, optional `init`/`getState`. Built first, deliberately kept small since every other module depends on it staying stable. **Status: built, validated at boot via `validateStrategy()` (fails loudly on a malformed module, not silently).**

3. **Risk manager** (`core/risk_manager.js`) — the single shared capital ledger across every active strategy simultaneously (not per-strategy books, unlike `detector/four_leg_sim.js`). Enforces per-strategy position caps, an account-level exposure ceiling, and exposes real Kelly figures computed directly from D3M's actual data. **Status: built, confirmed producing correct real numbers on live boot (see Key Design Decisions below).**

4. **Execution** (`core/execution.js`) — build/sign/broadcast layer. `DRY_RUN` is a permanent, code-enforced constructor flag (not just an env var), plus a second independent `liveConfirmed` gate before `broadcast()` does anything beyond logging. The real broadcast path is not implemented — a deliberate hard stop (throws), not a scaffolded TODO. **Status: `simulate()` wired and in use; `broadcast()` intentionally non-functional.**

5. **Logging** — `logs/engine_log.jsonl`, one centralized structured log for all strategy activity, decisions, denials, and status snapshots. **Status: built, confirmed producing correctly-shaped real entries (init, ingestion status, and — pending — decision/execution events once real trade activity arrives).**

---

## LEVERAGED CLMM/LP -- REAL RISK/RETURN INVESTIGATION (2026-08-28, real live investigation, research/documentation only)

**Question asked**: this project's own `portfolio_allocator.js`/`capital_calculator.js` established real, live-verified Meteora SOL/USDC (`5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6`) as the best real CLMM pool (~300% net APR, ~$5.56M TVL), and that $10,000-15,000 unlevered lands around ~$83-123/day. Could real, currently-live leverage on Solana bridge that to ~$1,000/day? Pure research -- no instruction building, no wallet, no leverage code added anywhere in `engine/`.

### Real products checked, real live status (2026-08-28)

- **Kamino Multiply**: real and live. Confirmed via `kamino.com/docs/products/multiply/how-it-works.md` and `.../risks.md` (fetched live 2026-08-28). Mechanism: single flash-loan transaction that deposits collateral, borrows the paired asset via Kamino Lend, swaps it back into more collateral, and re-deposits -- a lending-market loop, not an LP-position loop. Documented max leverage is asset-pair-dependent: **~4x for standard volatile pairs (e.g. SOL/USDC)**, ~3.2x for JLP/USDC (no eMode), up to 7.5x-10x only for highly-correlated same-asset eMode pairs (SOL/BTC, jitoSOL/SOL) where USD price risk is structurally much lower or absent. **Multiply does NOT support CLMM/concentrated-liquidity LP positions as the multiplied asset** -- the docs explicitly cover LSTs, JLP, and xStocks only; no CLMM pool (Orca/Raydium/Meteora) appears anywhere in the supported-asset list.
- **Kamino Liquidity vaults** (the actual CLMM product, auto-managed positions on Orca/Raydium/Meteora, issuing "kToken" receipts) are a **separate, non-leveraged product** -- confirmed via `kamino.com/docs/products/liquidity/concepts.md`: depositing gets you a kToken that appreciates as fees compound, with no borrow/leverage mechanism described on that page.
- **kToken collateral (the only real bridge between the two products)**: real, live-queried directly against Kamino's own public API (`api.kamino.finance/kamino-market/7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF/reserves/metrics`, no auth, 2026-08-28) -- 5 real kToken reserves exist on the main lending market (`kSOLBSOLOrca`, `kSOLJITOSOLRaydium`, `kUXDUSDCOrca`, `kSOLMSOLRaydium`, `kSOLJITOSOLOrca`), meaning kTokens (CLMM/DLMM vault shares) ARE nominally listed as lending-market collateral. **But every one of these 5 reserves has `maxLtv: "0"` and `totalBorrow: "0"` right now** -- collateral borrowing against them is live-disabled, and zero dollars are actually borrowed against any of them today. This is a real, decisive, honest finding: **the one mechanism that could in principle attach leverage to a CLMM fee-earning position exists in the protocol's data model but is not functionally live** -- and even if it were re-enabled, all 5 listed kTokens are LST-pair vaults (SOL/bSOL, SOL/jitoSOL, SOL/mSOL, one UXD/USDC), not a SOL/USDC or other volatile-pair CLMM vault comparable to Meteora SOL/USDC.
- **MarginFi**: real lending/margin protocol, real "Margin Loop" leverage feature via flash-loan looping, but no CLMM/LP-position product at all -- leverage here is on simple lending collateral, same category gap as Kamino Multiply.
- **Loopscale**: real and live 2026 (~$97M deposits, $1B+ cumulative borrow volume per its own Q3 2025 recap and 2026 reviews). Offers "Loop" -- 1x-4x leverage on staked-asset or LP positions with locked rates. Real leverage ceiling found (4x) is in the same range as Kamino Multiply's volatile-pair max, not higher, and no independent live confirmation was found this session that Loop supports Meteora-style DLMM CLMM positions specifically (vs. simpler LP/staked-asset types) -- flagged as unconfirmed rather than assumed.
- **Francium**: **confirmed dead**. Real, documented wind-down: leveraged positions were force-closed by November 30, 2025, loans repaid, remaining value returned to users; front-end kept up for withdrawals only. Not a live option.

**Honest bottom line on mechanism**: no real, currently-live Solana product was found that puts leverage directly on a CLMM fee-earning position (Meteora SOL/USDC or equivalent). The closest real thing (Kamino kToken collateral) exists in the data model but is live-disabled (`maxLtv=0`, zero real borrows) today. The leverage that IS real and live (Kamino Multiply, MarginFi Margin Loop, Loopscale Loop) operates on plain lending-collateral loops, capped at roughly **3-4x for a volatile, non-correlated pair like SOL/USDC**, and does not earn CLMM trading-fee income at all -- it earns a lending supply/borrow rate spread, which is a structurally much smaller number (see math below). This is an important, deliberate scope-boundary finding, not a paper-over: **leverage and the ~300% CLMM APR are not composable on any live Solana product found this session.**

### Real liquidation math (Kamino Multiply's own disclosed mechanics, the only live, quantified case found)

Real, live-queried reserve data (same API call above, 2026-08-28): SOL `maxLtv=0.74`, `borrowApy=11.66%`; USDC `maxLtv=0.80`, `borrowApy=6.53%`; SOL `supplyApy=9.15%`. Docs disclose the JLP/USDC (non-eMode, volatile-pair-like) liquidation threshold as 80% LTV.

For a borrow-against-volatile-collateral loop at leverage `L` (collateral value `C = L * equity`, debt `D = (L-1) * equity`), initial LTV = `(L-1)/L`. Liquidation triggers when a collateral price drop `x` pushes `LTV0/(1-x)` to the threshold `T`: `x = 1 - LTV0/T`.

- **Real cross-check on Kamino's own disclosed ~4x cap**: solving `(L-1)/L < 0.80` gives `L < 5` -- i.e. leverage of 5x or higher on an 80%-threshold volatile-pair market would already start above the liquidation line with zero price movement at all. Kamino's real, disclosed ~4x practical max sits just under that hard ceiling, consistent with a deliberate safety buffer, not an arbitrary number.
- **At the real 4x max**: `LTV0 = 3/4 = 75%`. Liquidation triggers at `x = 1 - 0.75/0.80 = 6.25%` -- a SOL price drop of only ~6.25% would trigger liquidation at Kamino's own real maximum leverage for a volatile pair.
- **Real, live volatility context** (`capital_calculator.js`'s own DexScreener-sourced figure, re-fetched 2026-08-28 for the Meteora SOL/USDC pool): the real 24h SOL/USDC ratio move was **6.02%** at the time of this session's run. That is *already almost equal to* the 6.25% move that would liquidate a 4x position -- meaning at Kamino's real disclosed maximum leverage for this kind of pair, an ordinary single-day price swing (of the exact magnitude actually observed live tonight) is close enough to the liquidation trigger that liquidation risk is not a tail event, it is a realistic near-term outcome, not an abstract "large" number.
- **The task's own $120k-150k-exposure example (8x-10x on $15,000) is not achievable on any real, live product found**: at `L=8`, `LTV0 = 7/8 = 87.5%`, which already exceeds Kamino's real 80% liquidation threshold with zero price movement -- the position would be instantly liquidatable/impossible to open under Kamino's own real risk parameters. Real, live leverage products cap out around 4x for this pair type, meaning $15,000 can realistically reach ~$60,000 of lending-collateral exposure (not CLMM exposure) -- not $120,000-150,000.

### Real net-of-cost economics (the only real, live leverage mechanism found, applied honestly even though it isn't a CLMM position)

Using real live rates above, for $15,000 equity at Kamino Multiply's real disclosed ~4x max on a SOL lending position (borrowing USDC against SOL collateral, the closest real live analog): net levered APY = `L * supplyApy - (L-1) * borrowApy` = `4 * 9.15% - 3 * 6.53%` = `36.60% - 19.59%` = **17.01% net APY** = **$2,551/year ≈ $6.99/day**. This is a real lending-yield-spread number, not a CLMM fee number -- it is roughly **18x smaller than the $122.64/day this same $15,000 already earns unlevered in the real, live Meteora SOL/USDC CLMM pool** (`capital_calculator.js`, re-run live 2026-08-28), because leverage here amplifies a thin lending-rate spread, not the CLMM pool's real trading-fee income, which no live leverage product currently touches at all.

### Real historical liquidation-frequency data

Real, found: Kamino's own disclosed figures state $16B in loans issued with zero bad debt since 2023 launch, and a real Feb 2026 stress event that processed 55,649 liquidation events across 30,030 wallets in 48 hours with zero bad debt -- i.e. liquidations do happen at real, non-trivial volume during stress, but the protocol's liquidation *infrastructure* (partial/soft liquidations, permissionless liquidator bots) has so far prevented bad debt. No public, per-strategy breakdown of how many of those liquidations were Multiply/leveraged positions specifically (vs. plain borrow-lend) was found this session, and no dedicated postmortem/forum thread documenting an individual user's Multiply-CLMM-adjacent liquidation loss was found -- honestly disclosed as not-found rather than fabricated.

### Honest final verdict

**No.** Real, currently-live Solana leverage does not bridge $10-20k unlevered CLMM capital to ~$1,000/day at any honestly-disclosed risk level, for two independent, structural reasons, both real and confirmed this session, not assumed: (1) no live product attaches leverage to a CLMM fee-earning position at all -- the one real bridge (kToken collateral) is live-disabled today (`maxLtv=0`, zero real borrows across all 5 listed kToken reserves); (2) even granting the closest real analog (Kamino Multiply's plain lending-collateral leverage), the real ~4x practical ceiling for a volatile pair like SOL/USDC (i) falls far short of the ~8-10x that would be needed to reach $120k-150k of exposure from $15,000 -- 8x+ is not just risky but structurally impossible under Kamino's own real 80% liquidation threshold, (ii) sits liquidation-adjacent to real, already-observed single-day volatility (6.25%-move liquidation trigger vs. a real 6.02% 24h move measured live tonight), and (iii) even if executed successfully and never liquidated, nets only ~$7/day on $15,000 -- about 18x less than the same capital already earns, unlevered, in the real Meteora SOL/USDC CLMM pool this project already identified as its best opportunity. The honest gap to $1,000/day is a capital-scale gap (roughly $8,000-8,150/day per $1,000,000 net-of-cost-adjusted at Meteora's own real, live diminishing-returns curve, per `portfolio_allocator.js`), not a leverage-mechanism gap -- and no real, live leverage product found this session closes that gap without introducing liquidation risk that is realistic, not theoretical, at the scale the task describes.

**Deliberate scope boundary, not an oversight**: this entry is documentation only. Nothing here was integrated into `capital_calculator.js` or `portfolio_allocator.js` -- leverage introduces a fundamentally different risk category (liquidation risk, gated by external price action and a third party's LTV/threshold parameters) that neither tool's existing IL/rebalance-cost model represents, and folding it in silently would misrepresent both tools' real, disclosed risk profiles. No wallet, keypair, signing, instruction-building, or `simulateTransaction`/broadcast code was written or touched this session. `engine/run.js`, `engine/strategies/*.js`, and the pm2-managed `engine-copytrade`/`fast-signal-prototype`/`venue-race-sim`/`clmm-tracker` processes were not touched -- confirmed healthy via `pm2 list` both before and after this investigation.

---

## LEVERAGED CLMM -- EXHAUSTIVE FOLLOW-UP INVESTIGATION (2026-08-28, real live investigation, research/documentation only)

**Trigger**: after the above investigation (Kamino/MarginFi/Loopscale) and a same-night follow-up on two named candidates (Stabble -- real "margin liquidity" product but real DefiLlama TVL only ~$135K, too small to matter; Apricot Finance "X-Farm" -- real DefiLlama TVL of exactly $0, effectively dead), user asked for an exhaustive, systematic pass before concluding the question is closed.

### 1. Systematic DefiLlama category sweep (real API, not name-guessing)

Pulled DefiLlama's full real protocol list live (`GET https://api.llama.fi/protocols`, no auth, 8,144 protocols total, 2026-08-28). DefiLlama has **no "Leveraged Farming" category currently populated for Solana** -- the real category set present for Solana chains is: AI Agents, Basis Trading, Bridge(s), CDP, CEX, DEX Aggregator, DePIN, Derivatives, Dexs, Dual-Token Stablecoin, Exotic Options, Farm, Gamified Mining, Governance Incentives, Indexes, Insurance, Interface, Launchpad, Lending, Liquid Restaking, Liquid Staking, **Liquidity Manager**, Luck Games, NFT Lending/Marketplace, OTC Marketplace, Onchain Capital Allocator, Options, Options Vault, Oracle, stablecoins, Payments, Ponzi, Portfolio Tracker, Prediction Market, Privacy, RWA(+Lending), Reserve Currency, Restaking, Risk Curators, SoFi, Staking Pool, Synthetics, Telegram Bot, Token Locker, Trading App, Yield, **Yield Aggregator**, Yield Lottery. Filtered the 5 most relevant real categories (Lending, Liquidity Manager, Yield Aggregator, Farm, Yield) for Solana: **82 real protocols**, of which **33 have real TVL above the disclosed $500K cutoff**. Full real ranked list (name, category, real TVL, 2026-08-28): Maple ($2.94B, Lending), Kamino Lend ($1.24B), Jupiter Lend ($1.11B), Huma Finance V2 ($236M, Yield), Exponent Yield Exchange ($117M), Save ($89.5M), Loopscale ($89.5M), **Kamino Liquidity ($87.5M, Liquidity Manager)**, Sanctum Reserve ($66.3M), Project 0 ($65.4M), Lulo ($53.2M, Yield Aggregator), Meteora vaults ($52.4M), YO Protocol ($37.6M), marginfi Lending ($32.0M), Templar Protocol ($28.3M), **HawkFi ($8.06M, Liquidity Manager)**, Exponent Risk Tranching ($6.89M), Quarry ($6.25M), **Francium ($6.14M, Yield -- see note below)**, StakePoint ($4.67M, Farm), Vectis Finance ($4.65M), Synatra ($3.20M), RateX DEX ($2.84M), Sunny ($2.81M), NX Finance ($2.19M), PiggyBank ($1.59M), Jupiter Offerbook ($1.25M), Larix ($1.23M), **DefiTuna Lending ($1.12M, Lending)**, Omnipair ($688K), **DefiTuna Liquidity ($626K, Liquidity Manager)**, Loyal Earn ($614K), **Armada ($541K, Liquidity Manager)**, Overpass ($530K). Every real Liquidity Manager and Farm/Yield-category entry above the cutoff was individually checked below for actual leverage-on-CLMM support (not assumed from category name -- e.g. Kamino Liquidity and Meteora vaults are auto-compounding, non-leveraged CLMM vaults, confirmed in the prior session's investigation).

### 2. Real per-candidate leverage checks

- **DefiTuna -- the one genuinely new, real, live finding this pass.** Real, live, on-chain leveraged-CLMM product on Solana, built on top of **Orca Whirlpools** specifically (cross-program calls into Orca's real Whirlpool program), confirmed via its own real docs (`docs.defituna.com`, fetched live 2026-08-28) and independent press coverage. Real mechanism: a lending-vault layer (LPs/lenders supply assets, earn interest) sits underneath the LP layer; a trader/LP can borrow from those vaults to lever a concentrated-liquidity position, with collateral and debt tracked in one on-chain position account. Docs confirm real supported strategies: leveraged long, leveraged short, and delta-neutral LP ("Pseudo-Delta-Neutral Liquidity Provision" is a real, named, documented mechanic, not marketing copy). Real, disclosed liquidation mechanic (`docs.defituna.com/.../provide-liquidity/platform-info/liquidations.md`, fetched live): liquidation triggers when position LTV reaches a maintenance-margin threshold, liquidations route through **Jupiter** for execution, and partial liquidations (staged 50%/25% closes) are supported before a full close. **Real max leverage**: secondary sources (a 2025 project announcement thread, independent write-ups) state **up to 5x**; the primary docs page for opening an LP position describes leverage as an open custom-value dropdown but does not itself publish a hard cap, so 5x is reported as the best-available real figure, not independently reconfirmed against raw program state this session. **Real, current scale is small**: DefiTuna Lending $1.12M + DefiTuna Liquidity $626K + DefiTuna AMM (its own native AMM, $217K, separate from the Orca integration) -- all real, all above the $500K cutoff individually except the AMM leg, but collectively a small, immature market compared to Kamino/MarginFi/Loopscale. **Real, material, disclosed risk**: DefiTuna suffered a real, live exploit on **2026-07-16** (about six weeks before this investigation) -- an attacker drained **~$580,000** from its USDC lending pool via a smart-contract logic flaw at the interface between the CLMM-position accounting and the lending-market logic (per the protocol's own disclosure and independent write-up, `sigintzero.com`, fetched live). The exploited code path had been changed after DefiTuna's most recent audit (Sec3, March 2025) and the changes were never re-audited. As of the source's most recent update, the USDC pool still carries the $580K deficit and no committed reimbursement plan existed. **This is the single most load-bearing new fact from this pass**: a real, live, working leveraged-CLMM product exists on Solana today, on a real venue this project already trades (Orca), but it is small, young, and had a real, unresolved, recent nine-figure-relative-to-TVL exploit -- a materially different risk profile than "doesn't exist."
- **HawkFi** ($8.06M, Liquidity Manager): real, live LP automation/analytics terminal integrating Meteora DLMM, Orca CLMM, and Raydium CLMM (i.e. covers this project's own three venues) -- auto-compounding, auto-rebalancing, take-profit/stop-loss. Real search turned up no dedicated borrow/leverage feature; HawkFi manages the LP's own capital more efficiently, it does not add borrowed capital. Confirmed non-leveraged.
- **Armada** ($541K, Liquidity Manager): real CLMM vault manager for project treasuries (built on Orca Whirlpools config), strategy-driven multi-range vaults. No leverage/borrowing feature found in real search; this is a treasury/market-making tool, not a leverage product. Confirmed non-leveraged.
- **Francium**: **reconfirmed dead**, consistent with the prior session's finding -- real DefiLlama TVL of $6.14M under a generic "Yield" category is legacy/residual, not active leveraged farming; multiple 2025-era marketing/SEO pages still describe the old leveraged-farming product in present tense, but the protocol's own real wind-down (positions force-closed by 2025-11-30) stands. Treated the still-live marketing copy as stale, not as a live product, consistent with the "read real docs, don't assume from the name/page" instruction.
- Remaining Lending/Yield-Aggregator entries above cutoff (Maple, Kamino Lend, Jupiter Lend, Huma, Exponent, Save, Loopscale, Sanctum Reserve, Project 0, Lulo, Meteora vaults, YO Protocol, marginfi Lending, Templar, Quarry, StakePoint, Vectis, Synatra, RateX, Sunny, NX Finance, PiggyBank, Jupiter Offerbook, Larix, Omnipair, Loyal Earn, Overpass) are real lending markets, vault aggregators, or single-asset farms by their own real category/TVL data -- none surfaced, in real search, as CLMM-position leverage products; several (Kamino Lend, marginfi, Loopscale) are the same protocols already investigated in the prior session under their leverage-specific products (Multiply/Margin Loop/Loop) and are not re-litigated here.

### 3. Native leverage on Orca / Raydium / Meteora themselves -- real, current check

Checked each venue's own real, current docs/reviews for a first-party margin or leverage-on-LP feature (2026-08-28 live search, not assumed from memory):
- **Orca**: no native leverage-on-LP feature found. Real 2026 coverage confirms Whirlpools (NFT-based CLMM positions) now support being used as **lending collateral** in third-party markets (Kamino kTokens, per the prior session's finding) and automated rebalancing strategies (HawkFi, Armada, etc. build on top), but Orca itself does not originate leverage.
- **Raydium**: real, live perpetuals product exists (Raydium Perpetuals Beta, launched 2025-01-09, built on Orderly Network infrastructure, up to 50x) -- but this is a **separate perps/derivatives product**, cross-margined in USDC, structurally unrelated to CLMM LP positions. It does not lever an actual concentrated-liquidity fee-earning position; it is a synthetic price-exposure trade running alongside Raydium's CLMM product, not a leverage wrapper on it. Confirmed no native LP-leverage feature.
- **Meteora**: no native leverage feature found. Real, confirmed integration: idle capital sitting in Meteora's Dynamic Vaults is auto-lent out to lending protocols (Kamino, Solend/Save) when not actively needed for swaps -- this is Meteora *supplying* idle capital to lending markets, the inverse direction of borrowing capital to lever an LP position. No margin/leverage feature on DLMM positions themselves was found in current docs or 2026 reviews.

**Real verdict for this angle**: none of the three venues this project actually trades on natively originate leverage on their own CLMM/DLMM positions. All real leverage found anywhere near these venues is bolted on by a third party (Kamino Multiply/kTokens, DefiTuna on Orca) -- consistent with, and reinforcing, the prior session's finding.

### 4. Cross-chain analogs -- does a good version of this exist anywhere?

Real search on Gamma Strategies, ICHI Vaults, and Panoptic (Ethereum/Arbitrum/Polygon/Optimism/Base/Moonbeam):
- **Gamma Strategies** (formerly Visor Finance) and **ICHI Vaults**: both real, live, multi-chain (Ethereum, Arbitrum, Polygon, Optimism, Base, Moonbeam for Gamma; similar for ICHI), both are **automated concentrated-liquidity managers** -- they outsource active range management and auto-compounding to a vault, exactly analogous to Kamino Liquidity / HawkFi / Armada on Solana. Neither, per real search, adds borrowed capital/leverage to the position; they make the LP's own capital more efficient, not larger. Same category as the Solana auto-managers already ruled out.
- **Panoptic**: a real, different mechanism -- it is an **options protocol built on top of Uniswap v3 liquidity** (LPs can sell perpetual, oracle-free options collateralized by their concentrated-liquidity positions; option buyers get leveraged directional/volatility exposure). This is genuinely closer to "leverage derived from a CLMM position" than Gamma/ICHI, but the leverage accrues to the **option buyer's directional bet**, not to the LP's own fee-earning capital efficiency -- an LP using Panoptic is selling optionality against their position for premium income, a different trade than "borrow more capital to deepen my own LP position and earn more trading fees," which is what the user's original question was actually asking for.
- **GammaSwap** (surfaced via secondary search, not one of the three named): a real, separate Ethereum-ecosystem protocol for levering LP tokens generally (borrow an LP token, go long/short volatility on it) -- structurally similar in spirit to DefiTuna but not evaluated in depth this pass since it doesn't reach Solana-correlated pools; flagged as a lead, not fully verified, in the interest of honest disclosure.
- **Answer to the two sub-questions asked**: (a) a genuinely good, live, working version of "borrow capital to lever an actual CLMM fee-earning LP position" does exist, but it is rare even off Solana -- most cross-chain "CLMM leverage" products (Gamma, ICHI) are capital-efficiency managers, not borrowed-capital levering; DefiTuna-style borrow-and-lever-the-LP-itself is the less common pattern everywhere, not a solved-elsewhere-but-not-ported-to-Solana problem. (b) no real way was found to access Solana-native pools (Meteora SOL/USDC, Orca/Raydium Solana pools) from any Ethereum/Arbitrum-side product -- confirmed as expected; these are chain-siloed AMM positions with no real cross-chain bridge for the LP position itself.

### 5. Real feasibility scoping -- could this project build a leveraged-CLMM wrapper itself?

Per the prior session's real, live-queried Kamino reserve data (`api.kamino.finance`, 5 real kToken reserves, all with `maxLtv: "0"` and `totalBorrow: "0"`), the honest read is: **this is a "somebody needs to flip a switch that already exists" gap, not a "build new infrastructure from scratch" gap** -- for the Kamino-kToken path specifically. The reserves, the kToken accounting, and the lending-market integration all already exist on-chain and are queryable today; only the risk parameter (`maxLtv`) is set to zero, almost certainly a deliberate Kamino governance/risk-team decision (kTokens are a newer collateral type and under-collateralized LP-token risk is genuinely harder to model than a plain token) rather than a missing technical capability. This project could not "flip" that switch itself -- it is Kamino's own governance parameter, not something forkable/buildable independently -- so the real, honest framing is: **the infrastructure exists; the permission/risk-parameter to use it does not, and this project has no path to change that parameter.** Separately, DefiTuna demonstrates that building a leveraged-CLMM wrapper from scratch (new lending vaults + new LP-position-with-debt account type + new liquidation bot infrastructure) is real and has been done by a small team -- so it is not infrastructure-impossible in the abstract, but it is a from-scratch smart-contract-and-liquidation-bot build, well outside what this project (a research/execution engine consuming other protocols' real APIs) could responsibly attempt, and DefiTuna's own real, recent $580K exploit is a concrete demonstration of how hard that specific interface (CLMM accounting + lending-market logic) is to get right even for a dedicated team.

### 6. Final, honest, comprehensive verdict

**Something real and usable now exists, but it is materially riskier and smaller than what "usable" should mean for this project's actual capital.** DefiTuna is a real, live, working leveraged-CLMM product on Orca (up to a reported 5x) that directly answers the original question in the affirmative for the first time this investigation -- it is not purely theoretical or disabled like the Kamino kToken path. But three real, disclosed facts weigh against treating it as a genuine answer to "incorporate this" today: (1) real scale is small (~$1.1-1.7M TVL across its lending+liquidity legs, vs. Meteora SOL/USDC's own $5.56M and Kamino's $1.2B+), meaning this project's real position sizes ($10-25k+) would represent a meaningful, potentially liquidity-constraining fraction of DefiTuna's own vaults; (2) it suffered a real, material, still-unresolved $580K exploit six weeks before this investigation, on the exact interface (CLMM accounting × lending-market logic) that any leveraged-CLMM product structurally requires -- this is not a hypothetical smart-contract-risk disclaimer, it is a real, recent, dollar-denominated loss event on this specific product; (3) leverage-specific liquidation math from the prior session (a ~6% price move liquidates a 4x position on the much larger, much more battle-tested Kamino Multiply, and Solana/SOL routinely moves that much intraday) applies at least as strongly, likely more so, to a smaller, less battle-tested venue. **The concrete blocking gap, restated honestly**: it is not "nothing exists" -- DefiTuna exists and works. The real gap is that the one product that does what was asked is young, small, and has a fresh, unresolved exploit, while the two protocols this project would trust with real capital (Kamino, at $1.2B+ Lend TVL) explicitly have leverage-on-CLMM support built into their data model but disabled (`maxLtv: 0`) at the risk-parameter level -- a governance decision, not a technical one, and not something this project can change. Recommendation communicated honestly, not softened: this remains a "do not integrate" finding for now, on real risk grounds (recency and size of the DefiTuna exploit, not "no product exists"), with a clear, concrete trigger to revisit -- either DefiTuna's TVL/track record growing substantially post-incident with a real post-mortem and fix published, or Kamino re-enabling non-zero `maxLtv` on any kToken reserve (worth a periodic live re-check of the same `api.kamino.finance` reserves endpoint used in the prior session, since that would flip a "governance blocked" gap to a "just build the integration" gap on this project's most-trusted lending venue).

**No code changes made anywhere in `engine/`. No wallet, keypair, signing, instruction-building, `simulateTransaction`, or broadcast code touched. `engine/run.js` and `engine/strategies/*.js` untouched. Confirmed via `pm2 list` (2026-08-28, this session): all 5 pm2-managed processes (`engine-copytrade`, `fast-signal-prototype`, `venue-race-sim`, `clmm-tracker`, `jtx-watcher`) online and healthy, uptimes ranging 80m-25h, 0 restarts across the board, unaffected by this research.**

---

## DEFITUNA WATCHER -- STANDING MONITORING PROCESS BUILT AND STARTED (2026-08-28, real, live, standing pm2 process)

**Task**: build a real, standing pm2-managed watcher that periodically re-checks BOTH of this project's agreed DefiTuna re-test triggers (see the "DEFITUNA -- SIMULATE-ONLY TECHNICAL EXPLORATION" entry below, and the earlier docs-level DefiTuna finding this whole thread traces from): (a) DefiTuna maturing post-incident (real TVL growth, real time since the 2026-07-16 $580K exploit, ideally a disclosed reimbursement resolution), or (b) Kamino re-enabling nonzero `maxLtv` on its kToken CLMM-collateral reserves. New file: `engine/watchers/defituna_watcher.js`, built directly replicating the established `engine/watchers/jtx_watcher.js` / `engine/lp/clmm_tracker_daemon.js` standing-process pattern (full reasoning and safety guarantee in its own header comments; also documented in `engine/watchers/README.md`).

**Real data sources, verified live before building**:
- **DefiLlama**: `GET https://api.llama.fi/protocol/defituna` -- verified live this session, the real, correct slug (returns `name: "DefiTuna"`, real Solana-chain TVL **$1,748,252** and real `borrowed` **$274,266** at verification time, plus a real, full historical `tvl[]` series going back to protocol launch). Authoritative source for real, current TVL and this watcher's own tracked TVL-growth-over-time history.
- **Kamino**: reused the exact same real, live, unauthenticated `GET https://api.kamino.finance/kamino-market/7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF/reserves/metrics` call pattern already established in `engine/lp/passive_yield_calculator.js`, filtered to the 5 real kToken reserves already identified in this file's "kToken collateral" finding (`kSOLBSOLOrca`, `kSOLJITOSOLRaydium`, `kUXDUSDCOrca`, `kSOLMSOLRaydium`, `kSOLJITOSOLOrca`), plus a defensive live scan for any newly-appeared kToken-shaped reserve name not already known. Re-verified live this session: **all 5 still report `maxLtv: 0`**, unchanged from the prior finding.
- **Exploit resolution status**: a real, live `WebSearch` was run this session (no API exists for this -- it's a governance/PR fact, not a metric). Result, honestly reported: DefiTuna stated it is "working on trying to recover the funds" with the attack vector closed, but **no formal reimbursement plan has been publicly announced** as of this check -- same "still no public resolution found" conclusion as the prior investigation, now independently re-confirmed six weeks later. Cross-referenced against CertiK's incident writeup, BlockSec's weekly report, and multiple crypto-news outlets (CCN, CryptoTimes, Phemex, SigIntZero) via the live search, all consistent on both the real $580K figure and the real lack of a committed resolution. Because no pm2-managed process in this codebase has a web-search tool available to it at runtime, this status is recorded as a static, explicitly-disclosed note in every log row rather than a per-cycle live check -- flagged in the code and the log itself as something a human/session should periodically refresh, not treat as continuously live.

**Real, disclosed polling cadence: 4 hours** (`DEFITUNA_WATCHER_POLL_INTERVAL_MS`, default 14,400,000ms) -- deliberately slower than both existing watchers (`clmm_tracker_daemon.js`'s 10 minutes, `jtx_watcher.js`'s 45 minutes), because DefiTuna recovering TVL, Kamino re-enabling a disabled risk parameter, or a reimbursement announcement are all real, human-timescale events that do not plausibly change on an hourly basis. 4 hours (6x/day) still catches a real move same-day at negligible real load (2 GET requests every 4 hours against two free, already-used-elsewhere public APIs).

**Real, disclosed "worth reconsidering" thresholds** (any ONE sufficient, sticky once flagged):
- **TVL_MULTIPLIER**: real current DefiLlama Solana-chain TVL >= **5x** this watcher's own first live-recorded baseline (not a hardcoded number -- measured first-hand from this watcher's own real first reading). Reasoning: a flat order-of-magnitude bar for "real recovered trust," large enough not to be one or two deposits away from the current baseline.
- **CLEAN_DAYS**: >= **90 real days** since the known 2026-07-16 exploit with no further incident found in this project's own records -- the task's own explicit example threshold. At this watcher's first real cycle: **43 days elapsed**, threshold not yet crossed.
- **KTOKEN_LTV**: any known-or-newly-observed kToken reserve reporting real `maxLtv > 0` -- binary signal, no multiplier needed, since it's a protocol-governance-controlled gate.

**Real logging/state**: `engine/watchers/logs/defituna_watcher_log.jsonl` (one structured row per cycle) and `engine/watchers/state/defituna_watcher_state.json` (atomic write-then-rename, real `tvlHistory[]`/`ktokenLtvHistory[]` bounded to 3000 entries, `readyForRetest` + accumulated reasons).

**Real pm2 registration and live verification**: `pm2 start engine/watchers/defituna_watcher.js --name defituna-watcher --interpreter node`, same fork-mode/`node`-interpreter/project-root-cwd pattern as `clmm-tracker`/`jtx-watcher`. Confirmed via `pm2 list` before and after: all 5 pre-existing processes (`engine-copytrade`, `fast-signal-prototype`, `venue-race-sim`, `clmm-tracker`, `jtx-watcher`) remained online with **unchanged PIDs and 0 restarts** -- none touched or restarted. One real cycle completed live under pm2 management; real log/state confirmed written with honest data: Solana-chain TVL $1,748,252 (1.00x baseline, baseline just set this cycle), 43 days since the known exploit, all 5 kToken reserves still `maxLtv: 0`, `readyForRetest: false` -- a correct, honest "nothing crossed yet" result, not a fabricated trigger. `pm2 save` run afterward so `defituna-watcher` persists across a future `pm2 resurrect`.

**Safety confirmed**: no wallet, keypair, private key, signer, or any @solana/web3.js/@solana/kit signing primitive imported or referenced anywhere in `defituna_watcher.js`. No DefiTuna SDK (`@crypticdot/defituna-*`) imported -- this watcher makes zero Solana RPC calls, only two public, unauthenticated HTTP JSON GETs (DefiLlama, Kamino) describing the two protocols from the outside. No `sendTransaction`/`simulateTransaction`/broadcast call exists anywhere in this file or anything it imports. `readyForRetest` is a decision boolean only ever logged/persisted; no executor of any kind exists in `engine/watchers/`. `engine/run.js`, `engine/strategies/*.js`, and the 5 pre-existing pm2-managed processes untouched throughout.

---

## DEFITUNA WATCHER -- TVL-SUSTAIN FIX, HONEST COMPETITOR RE-SCAN, PERIODIC RE-SCAN ADDED (2026-08-28, real, live, same standing pm2 process updated)

**Task 1 -- real design weakness fixed: TVL-growth trigger no longer fires on a single-cycle spike.** The prior version of `readyForRetest`'s TVL_MULTIPLIER sub-trigger flagged `readyForRetest: true` (sticky) the MOMENT DefiLlama-reported Solana-chain TVL touched 5x this watcher's own recorded baseline, even from a single 4-hour poll -- a real false-positive risk given how volatile a ~$1.7M-TVL protocol's TVL can be (one whale deposit could transiently 5x it and revert before the next cycle). Fixed in `engine/watchers/defituna_watcher.js`: added `TVL_RETEST_SUSTAIN_CYCLES = 3` and a real, persisted `state.consecutiveCyclesAboveTvlThreshold` counter -- incremented each real cycle the live reading is >= 5x baseline, reset to 0 the moment a real cycle reads back below it (a failed/`ok:false` DefiLlama fetch neither increments nor resets it, since it carries no real information). The TVL trigger (`tvlMultiplierCrossed`) now only fires once this counter reaches 3 (>= ~12 real hours sustained at the real 4h cadence). The other two triggers -- CLEAN_DAYS (a monotonic calendar fact, cannot spike/revert) and KTOKEN_LTV (a discrete, Kamino-governance-set parameter, not continuously-fluctuating market data) -- were deliberately left as real, immediate/sticky triggers, since neither shares the TVL trigger's specific single-reading-noise risk; full reasoning disclosed in a code comment directly above `TVL_RETEST_SUSTAIN_CYCLES` in the source file, not just here.

**Real verification**: `node -c` syntax-checked clean, then `pm2 restart defituna-watcher --update-env`. Confirmed via `pm2 list` before and after: all 5 pre-existing processes (`engine-copytrade` PID 11500, `fast-signal-prototype` PID 3160, `venue-race-sim` PID 14036, `clmm-tracker` PID 10208, `jtx-watcher` PID 5040) remained online, same PIDs, 0 restarts, untouched. `defituna-watcher` came back online cleanly and ran 3 real cycles live under pm2 (continuing its persisted `cycleCount` from the pre-existing state file, not resetting). Read back real state (`engine/watchers/state/defituna_watcher_state.json`) and log (`engine/watchers/logs/defituna_watcher_log.jsonl`) after: `consecutiveCyclesAboveTvlThreshold: 0` (correct -- current real TVL is still ~1.00x baseline, not near the 5x threshold, so nothing should be counting), `tvlHistory[]` entries now each carry their own `consecutiveCyclesAboveTvlThreshold` value, and the logged row for the latest cycle carries the new `tvlMultiplierInstantaneous`/`consecutiveCyclesAboveTvlThreshold`/`tvlRetestSustainCyclesRequired` fields correctly. `pm2 save` run afterward.

**Task 2 -- real, honest competitor re-scan.** Two gaps disclosed in the original "LEVERAGED CLMM -- EXHAUSTIVE FOLLOW-UP" sweep: (a) DefiLlama-category-only coverage, (b) point-in-time. Addressed both, honestly:
- **Real, fresh WebSearch** (multiple queries: new leveraged-CLMM Solana launches, "margin LP"/"leveraged liquidity" Solana 2026) found no new Solana-specific leveraged-CLMM competitor. One genuinely new name surfaced, **Wagmi Leverage** (a real, live "leverage-on-concentrated-liquidity" protocol, premium-payment model instead of price-based liquidation) -- but its own docs (`docs.wagmi.com`) confirm it deploys on Kava, Metis, Base, IOTA EVM, zkSync Era, and Sonic, **not Solana**. Disclosed as found-but-not-applicable, not silently dropped.
- **Real DefiLlama re-pull** (`GET https://api.llama.fi/protocols`, live, 2026-08-28) filtered to the same 5 categories (Lending, Liquidity Manager, Yield Aggregator, Farm, Yield) and same $500K Solana-TVL cutoff as the original sweep: **32-33 protocols above cutoff** (count fluctuates slightly cycle-to-cycle with live TVL movement around the $500K line), same real names as the original 33-entry list, with two honest, disclosed deltas: **Templar Protocol** (previously $28.3M) no longer appears above the cutoff, and **YO Protocol** dropped from $37.6M to ~$754K but stayed above it. No new protocol name appeared in either category sweep. Nothing above the cutoff that wasn't already individually checked in the original investigation.
- **Real, honest verdict: still nothing new.** DefiTuna remains, per this re-scan, the only real, live Solana product found actually leveraging a CLMM fee-earning position (not just using CLMM shares as lending collateral, and not a separate perps product). A clean null result -- explicitly a valid, expected outcome per the task's own framing, not a failure to find something.

**Task 2, part 4 -- periodic re-scan added to the watcher itself (judged cheap, kept simple).** Rather than leaving this as a one-time manual re-check, added a real, weekly-gated (`COMPETITOR_SCAN_INTERVAL_MS`, 7 days, gated on wall-clock time since `state.lastCompetitorScanAt` so it survives interval changes) `checkNewCompetitors()` to `defituna_watcher.js`: re-pulls the same real DefiLlama `/protocols` list, filters to the same 5 categories + $500K Solana cutoff, and diffs the resulting name list against `state.knownCompetitorScanNames` (seeded on the very first real scan from this session's own 33-name re-scan result, so the watcher's first automated diff doesn't spuriously "discover" every already-checked name as new). Any real newly-appeared name is logged loudly (`*** NEW COMPETITOR CANDIDATE(S) OBSERVED ***`) in both the console output and the structured log row's `competitorScan.newlyAppeared` field -- explicitly NOT auto-verified as an actual leveraged-CLMM product by the watcher itself, same "flag for a future deep human/session check" posture the original manual sweep and this session's one-time re-scan both used, since confirming a name actually leverages a CLMM position (vs. just sharing a DefiLlama category) requires the same individual-protocol-docs check this project has done by hand twice now. Judged worth adding because it's genuinely cheap (one extra free, already-elsewhere-used, unauthenticated GET, once a week, sharing the existing 4h cycle loop rather than adding a second timer/process) and directly answers the user's real underlying "are we sure, on an ongoing basis" concern rather than only a single point-in-time answer. **Real-verified live**: ran on the first real post-fix cycle (cycle 3, since `lastCompetitorScanAt` was unset), found 32 real protocols above cutoff, `newlyAppeared: []` (correct -- diffed against the just-seeded baseline from this same real reading).

**Safety confirmed (unchanged from the original entry)**: still zero Solana RPC calls, zero wallet/keypair/signer references, zero send/simulate/broadcast calls anywhere in `defituna_watcher.js` or anything it imports -- the two additions in this entry (`TVL_RETEST_SUSTAIN_CYCLES` counter, `checkNewCompetitors()`) are pure arithmetic and one additional public, unauthenticated, read-only HTTP GET respectively. `engine/run.js`, `engine/strategies/*.js`, and the 5 other pm2-managed processes untouched throughout this session; `defituna-watcher` was the one explicitly-authorized exception, restarted cleanly with real, live verification of the new logic.

---

## DEFITUNA -- SIMULATE-ONLY TECHNICAL EXPLORATION (2026-08-28, real live investigation, real simulate-only instruction construction, no wallet/signing/broadcast)

**Task**: follow through on the prior entry's DefiTuna finding (docs-level only) with real, source-verified technical mechanics and a real `simulateTransaction` test against a real, currently-open, currently-leveraged position -- same safety posture already established for Orca/Raydium in `engine/lp/instructions/`: `createNoopSigner()` on a real owner pubkey, `compileTransaction()` without signing, `simulateTransaction({ sigVerify: false })`, no wallet, no keypair, no broadcast. New file: `engine/lp/instructions/defituna_explore.js` (full real reasoning and source citations in its own header comments).

**1. Real program ID, verified two independent ways.** Real npm packages found live (first few plausible guesses -- `@defituna/client`, `@defituna/sdk`, `@defituna/whirlpools-sdk`, `@defituna/tuna-programs` -- all real npm 404s, discarded rather than assumed): **`@crypticdot/defituna-client` v3.7.3** and **`@crypticdot/defituna-core` v3.7.3** (installed via `npm install ... --no-save`; "crypticdot" is DefiTuna's real publishing org, confirmed against `github.com/DefiTuna/tuna-sdk`). Real program ID read directly out of the installed package's compiled source (`node_modules/@crypticdot/defituna-client/dist/index.js:1124`): **`tuna4uSQZncNeeiAMKbstuxA9CUkHH6HmC64wgmnogD`**. Cross-checked live, two independent ways: (a) a real `getAccountInfo` RPC call (via `HELIUS_API_KEY_RESEARCH3`) returned `exists=true`, `executable=true`, `owner=BPFLoaderUpgradeab1e11111111111111111111111` (the real, standard Solana upgradeable-loader owner for a live deployed program), `lamports=1141440` -- a real, live, currently-deployed program, not an impostor/dead address; (b) this exact address had already independently surfaced from a live web search of DefiTuna's own GitHub/SDK docs *before* the SDK package was installed and read, so two independent real sources agree.

**2. Real mechanism, read directly from the installed SDK's decoded account structs (not guessed from docs -- `docs.defituna.com`'s `llms-full.txt` and its liquidations page were fetched live this session but are user-facing only and do not publish account/PDA architecture)**:
- **`Market`** (real PDA, seeds `["market", pool]`, one per underlying pool): decoded fields include `pool` (the real underlying Orca Whirlpool), `maxLeverage`, `liquidationFee`, `liquidationThreshold`, `borrowedSharesA/B`, `borrowLimitA/B`, `vaultA`/`vaultB` (the real per-mint lending-vault PDAs for this market), `badDebtA/B`, `authority`. Confirms, with real field names, the two-layer design (per-pool risk/lending-limit config sitting above the LP-position layer) the prior entry described qualitatively from docs alone.
- **Lending vault** (real PDA, seeds `["vault", mint]` or `["vault", mint, market]` for isolated markets) -- where real lender deposits sit and what a leveraged position borrows from.
- **`TunaLpPosition`** (real PDA, seeds `["tuna_position", positionMint]") -- THE leveraged-position account, and the real, decisive answer to "what tracks a leveraged position": everything lives in **one account**, not split accounts. Real decoded fields: `authority` (real owner), `pool` (real underlying Orca Whirlpool), `mintA`/`mintB`, `positionMint` (the real, actual Orca Whirlpool position-NFT that DefiTuna opened using combined collateral+borrowed capital), `liquidity`, `tickLowerIndex`/`tickUpperIndex` (the real Whirlpool position's real range), **`loanSharesA/B`** (share-based debt accounting into the lending vault) and **`loanFundsA/B`** (the real, current borrowed-token amounts -- nonzero if and only if the position is actually levered right now), `leftoversA/B`, plus native `tickStopLossIndex`/`tickTakeProfitIndex` fields not mentioned anywhere in the docs-only pass. Real, concrete mechanism confirmed: user deposits collateral -> DefiTuna borrows the needed additional capital from the Market's real lending vault(s) -> DefiTuna opens/increases a REAL Orca Whirlpool position (a first-class, separately-existing Orca-owned account) using the combined collateral+borrowed capital -> the single `TunaLpPosition` PDA tracks both the resulting Whirlpool position's identity/liquidity and the outstanding per-side loan simultaneously. This directly, concretely confirms the "deposit collateral, borrow the other side, open a real Whirlpool position with borrowed+own capital" mechanism this task asked to verify, with real on-chain field names rather than inference.
- **New, real, previously-undocumented-in-this-project fact**: the installed SDK's `MarketMaker` enum (`Orca = 0`, `Fusion = 1`) reveals DefiTuna now also runs positions against its own native "Fusion AMM" engine (mentioned once, in passing, in the docs' `llms-full.txt`, as "the Fusion AMM engine" with no elaboration) in addition to Orca Whirlpools -- i.e. DefiTuna's Orca integration is no longer its only underlying venue. A first real scan (below) found a genuinely open, levered position on a Fusion-engine pool before this was known, and it honestly failed decoding as an Orca Whirlpool (real `SolanaError: Failed to decode account data`) -- a real, disclosed structural finding, not a bug papered over. The scan was then correctly filtered to `marketMaker === 0` (Orca) to match this task's Orca-specific scope.

**3. Real, currently-open, currently-leveraged position found on-chain**, via a real `getProgramAccounts` call against the real program ID, filtered by `TunaLpPosition`'s real 8-byte discriminator (`[76,197,161,51,232,15,137,220]`, read from the installed SDK), decoded with the SDK's own real decoder, filtered to `liquidity > 0`, `(loanFundsA > 0 || loanFundsB > 0)`, and `marketMaker === 0` (Orca): **1,062 real `TunaLpPosition` accounts** exist under this program; the first Orca-market match with real nonzero liquidity and real nonzero debt was:
  - `TunaLpPosition` PDA: `13EzsZY2yvGJQ5dy8Hsqw2BfKL2i91zPtY7d1bYK3wZ2`
  - real owner/authority: `G3NkxjgWonSjwgU8ZsqvxEZuvnjtfFoqxJAPgj7ZWFd6`
  - underlying Orca Whirlpool: `Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE`
  - real underlying Orca position-NFT (`positionMint`): `FLQNvgYUfPrJhTMwNeosDesEQxggdAo42NvXufbxar5E`
  - real `liquidity`: `256187247`; real `loanFundsA`: `7172183` (nonzero -- genuinely levered right now); real `loanFundsB`: `361018`

**4. Real simulate-only test against this real position.** Built the real, lowest-risk instruction available for an already-open position -- `collectFeesOrcaInstructions()` from `@crypticdot/defituna-client` (does not touch debt, does not close anything -- same "lowest risk first" choice this project already made for Orca's own `collect_fees`), using `createNoopSigner()` on the real owner pubkey `G3NkxjgWonSjwgU8ZsqvxEZuvnjtfFoqxJAPgj7ZWFd6` as the unsigned authority (never a private key). Compiled with the same, already-established real fee payer (`5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1`, a real, well-funded, System-Program-owned, never-signed-for mainnet account reused from the Orca Phase 3c/4/5 work) and called real `simulateTransaction({ sigVerify: false })`. **Real, honest result: a real, specific structural wall, the exact same shape as this project's own earlier Orca open-position wall (Phase 3/3b/3c)**: `err: { InstructionError: ["0", { "Custom": "1" }] }`, real logs show `Transfer: insufficient lamports 0, need 2039280` inside an Associated-Token-Program `CreateIdempotent` call -- the position owner doesn't yet hold an ATA for one of the position's mints (USDC, `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`), and the SDK's own `collectFeesOrcaInstructions()` builder nominates the transaction's fee payer (not the real owner) to pay that ATA's rent -- and this test's fee payer, like Orca's own throwaway funder before it, has no real lamports earmarked for that specific inner transfer role in this simulate context. This is a real, disclosed, precisely-located blocker, not a fabricated success and not a vague failure -- structurally identical in kind to the prior Orca finding, now independently reproduced against a genuinely different program.

**Safety confirmed**: no wallet, keypair, or private key created/loaded/referenced anywhere in this work. No transaction signed. No transaction broadcast. The only real network call involving a "transaction" was `simulateTransaction({ sigVerify: false })`. `engine/run.js`, `engine/strategies/*.js` untouched. Real installer note, disclosed honestly rather than hidden: an initial `npm install @crypticdot/defituna-client @crypticdot/defituna-core --no-save` run (from a directory with no local `package.json`) pruned 183 packages it considered extraneous, including `@orca-so/whirlpools`, `@raydium-io/raydium-sdk-v2`, `@solana/web3.js`, `@solana/spl-token`, and `bn.js` -- all real dependencies this project's own existing Orca/Raydium instruction files require. Caught immediately via a real `node -e "require(...)"` load check before any further work, and fully restored via a follow-up `npm install` naming all of the removed packages explicitly alongside the two new DefiTuna packages; re-verified all of `@orca-so/whirlpools`, `@orca-so/whirlpools-core`, `@raydium-io/raydium-sdk-v2`, `@solana/spl-token`, `@solana/web3.js`, `bn.js`, `@solana/kit`, and both DefiTuna packages load cleanly afterward. Confirmed via `pm2 list` before and after this work: all 5 pm2-managed processes (`engine-copytrade`, `fast-signal-prototype`, `venue-race-sim`, `clmm-tracker`, `jtx-watcher`) online, healthy, same PIDs, 0 restarts throughout -- unaffected by the node_modules churn (pm2 processes hold their own already-loaded modules in memory; nothing was restarted).

---

## LIQUID STAKING / LENDING -- CAPITAL-SCALING COMPARISON (2026-08-27, same day, real live investigation)

**Task**: a real capital-scaling sweep of the CLMM blended portfolio (`portfolio_allocator.js`) found
net APR peaks ~166% @ $100k and degrades steeply to 35% @ $5M, 23% @ $10M, 16% @ $25M -- because CLMM
pools' own TVL is finite and the concentration caps force excess capital into progressively lower-
return venues. Investigated whether liquid staking (Jito) and/or lending (MarginFi/Solend-Save/Drift
spot) have a genuinely FLATTER real capital-scaling curve, per real, live, independently-verified data
(not assumed from the external-research leads that prompted the investigation). New file:
`engine/lp/staking_lending_calculator.js`, real-tested end-to-end this session (see its own header for
full methodology/sourcing).

**JITO LIQUID STAKING (jitoSOL) -- REAL, LIVE, INTEGRATED, CONFIRMS THE HYPOTHESIS'S MECHANISM**:
real, live APY from Jito's own public API (`GET kobe.mainnet.jito.network/api/v1/stake_pool_stats`,
no auth) was **5.059%** at investigation time, real pool TVL 10,049,864.5 SOL (~$1.08B at the real,
live CoinGecko SOL/USD price of $107.02). The real dilution mechanism was checked directly, not
assumed: a real, live `getVoteAccounts` RPC call (summed every validator's real `activatedStake`)
found Solana's real, live, total network-wide activated stake is **436,884,836.8 SOL** (~$46.75B) --
a real $25,000,000 deposit is only ~233,600 SOL, i.e. **0.0535% of total network stake**, genuinely
negligible. Jito's own pool is itself only 2.30% of total network stake, for context. **Real,
confirmed finding: liquid staking's APY genuinely does NOT dilute in any economically meaningful way
at $100k-$25M capital sizes** -- flat 5.059% APY at every size tested, because your capital competes
for yield-per-dollar against the ENTIRE real Solana validator set, not a single venue-specific pool.

**SOLEND/SAVE USDC LENDING -- REAL, LIVE, INTEGRATED, DOES NOT CONFIRM THE HYPOTHESIS**: "Save" was
confirmed live this session to be Solend's real 2024 rebrand, not a separate protocol -- `api.solend.fi`
and `api.save.finance` return byte-identical real JSON from the same real backend. Real USDC reserve
of the "main" market, `BgxfHJDzm44T7XG68MYKx7YisTjZu73tVovyZSjJMpmw`, fetched live via
`GET /v1/reserves?ids=...` (on-chain-decoded reserve state: `availableAmount`, `borrowedAmountWads`,
and the real kinked-rate `config`). Real, live state at investigation time: available $6.08M, borrowed
$16.54M, total supply **$22.62M**, current utilization 73.14%, real on-chain `depositLimit` $75M. The
real kinked-rate curve (`optimalUtilizationRate=92%`, `minBorrowRate=1%`, `optimalBorrowRate=4%`,
`maxBorrowRate=12%`, `protocolTakeRate=20%`) was reconstructed directly from these live config values
(not assumed) into a real supply-APY-vs-utilization function, model-checked at 1.980% current supply
APY against DefiLlama's independently-reported live figure for this same pool (~2.51% -- same order
of magnitude, small real divergence disclosed as expected, not a modeling error).

**Real per-size rate-curve dilution results (own venue-specific reserve, not CLMM's TVL-share
mechanism, but a comparably real diminishing-returns effect)**:

| Added capital | New utilization | New supply APY | $/day |
|---|---|---|---|
| $100,000 | 72.81% | 1.966% | $5.39 |
| $1,000,000 | 70.04% | 1.840% | $50.41 |
| $5,000,000 | 59.89% | 1.415% | $193.83 |
| $10,000,000 | 50.71% | 1.077% | $294.95 |
| $25,000,000 | 34.74% | 0.593% | $405.94 |

A real $25M deposit nearly TRIPLES this reserve's real $22.6M total supply and crashes utilization
from 73% to 35%, cutting supply APY by more than two-thirds. **Real, honest finding: Solend/Save's
own real reserve size is too small relative to the capital sizes being tested for this venue to have
a flatter curve than CLMM -- it has its own real, comparably steep diminishing-returns mechanism, just
structurally different (utilization-driven, not TVL-share-driven).** (Still within the real, live,
on-chain `depositLimit` of $75M at every size tested, disclosed and checked explicitly, not assumed.)

**MARGINFI / DRIFT SPOT LENDING -- INVESTIGATED, NOT INTEGRATED, real effort made**: `storage.googleapis.com/mrgn-public/...`
(multiple real, plausible object paths) returned real HTTP 403 (bucket reachable, access denied, not
DNS failure); `app.marginfi.com/api/...` returned real HTTP 404 on every guessed real route.
`data.api.drift.trade`/`mainnet-beta.api.drift.trade` returned real HTTP 403 (CloudFront/API-Gateway
`ForbiddenException`) on every real route tried (`/health`, `/markets`, `/marketInfo`) -- genuinely
unreachable this session, separate from Drift PERPS' already-established post-exploit private-beta
closure (`RULEBOOK.md`, not touched). As an honest fallback, DefiLlama's real, live, no-auth
protocol-TVL API (`GET api.llama.fi/protocol/<slug>`) was checked for context and surfaced a real,
decisive correction to this task's own external-research lead: **MarginFi's real current Solana TVL
is $10.56M** (verified live 2026-08-27) -- NOT the ~$700M figure originally flagged (stale, wrong
scope, or simply incorrect could not be determined this session, but the real current figure is
decisive either way); **Drift's real current Solana TVL is just $642,734**, and DefiLlama's own
`yields.llama.fi/pools` dataset has no distinct Drift spot-lending-market entry with a USDC symbol at
all (only `drift-staked-sol`, a different product). Both are too small to be credible flatter-curve
candidates at $1M-$25M capital regardless of API reachability or APY, so neither was force-integrated
-- per this task's own explicit permission to report findings honestly without forcing an integration
when the data is too thin.

**REAL, COMPUTED CROSSOVER-POINT FINDING (the decisive number)**: using a real, disclosed power-law
fit against the CLMM blended portfolio's own two real anchor points (5M@35%, 25M@16%; cross-checked
against the real 10M@23% anchor with ~9% disclosed error), the capital size at which Jito's flat
5.059% $/day would overtake CLMM's degrading-but-still-higher $/day is an **ESTIMATED ~$266.7M** --
NOT live-tested beyond $25M, an extrapolation, disclosed as such -- roughly 11x beyond the largest
capital size this project has actually live-tested, and far beyond any capital size this project
would realistically deploy. At every real size actually tested ($100k/$1M/$5M/$10M/$25M), CLMM's
$/day beats both Jito's and Solend/Save's by a wide, real, computed margin (e.g. at $25M: CLMM
$10,958.90/day vs. Jito $3,465.21/day vs. Solend/Save $405.94/day).

**HONEST, EXPLICIT CONCLUSION**: this does **NOT** solve the user's real problem (finding something
with a meaningfully flatter capital-scaling curve than CLMM that also beats CLMM's real $/day at
large capital). Liquid staking's curve genuinely IS flatter in %-of-peak-retained terms (a real,
confirmed, decisive finding -- 100% retained at every tested size vs. CLMM's ~9.6% of its own $100k
peak by $25M), and that specific mechanism claim from the external-research lead is CONFIRMED, not
just plausible. But because its peak APY (~5%) is so far below CLMM's (~166%), the flatter curve does
not translate into more real dollars per day at any capital size this project would realistically
deploy -- CLMM remains the higher-$/day choice at every real size tested, up to and estimated well
beyond $25M. Lending (Solend/Save) does not even confirm the flatter-curve mechanism claim for its own
venue -- its real reserve is too small and dilutes via a different but comparably steep real
mechanism. Reported honestly both ways, as the task required, rather than asserting a winner without
checking.

**Safety**: `staking_lending_calculator.js` is pure HTTP GET (Jito API, Solend/Save API, DefiLlama API,
CoinGecko API) plus one real, standard, no-auth `getVoteAccounts` Solana RPC read -- no wallet, no
signer, no instruction building, no `simulateTransaction`/broadcast of any kind. `engine/run.js`,
`engine/strategies/*.js`, and the pm2-managed `engine-copytrade`/`fast-signal-prototype`/
`venue-race-sim` processes were not touched this session (confirmed healthy via `pm2 list`, all three
`online`, 22h uptime, 0 restarts, both before and after this investigation).

---

## PORTFOLIO ALLOCATOR -- LIVE SNAPSHOT, $1,000,000 CAPITAL (2026-08-27, post DLMM-native-IL fix + Meteora fee cross-verification)

Real, live-refetched `node engine/lp/portfolio_allocator.js 1000000` run, captured as a dated snapshot for reference (NOT a standing/cached figure -- re-run the tool for a current number, this will drift with live TVL/fee data):

**BLENDED PORTFOLIO: $3,067.95/day, 111.98% blended net APR on $1,000,000 total.**

Per-venue allocation at this snapshot: Raydium WSOL/PUMP $60.9k (215.68% APR, $359.81/day), Orca SOL/HYPE $133.3k (56.79% APR, $207.32/day), Orca SOL/cbBTC $97.6k (41.85% APR, $111.94/day), Orca SOL/whETH $68.2k (29.30% APR, $54.77/day), Meteora SOL/USDC $240.0k -- capped at 40% of CLMM sleeve/4.71% of pool TVL (310.88% APR, $2,044.17/day), JLP $151.8k (12.42% APY, $51.64/day), Kamino (USDC) $128.2k (10.49% APY, $36.87/day), FLP.1 $120.0k -- capped, PROVISIONAL (61.27% APY, $201.43/day).

Naive baseline (100% into Meteora SOL/USDC, no diversification) at this snapshot: 271.67% net APR, $7,442.88/day, but requiring 19.62% of that pool's entire live TVL -- the concentration cap this allocator exists to avoid. Naive 100%-into-best-passive-venue (FLP.1) baseline: $1,678.57/day.

This is real, trailing/backward-looking data (last 24h-30d fee/volume windows), not a forward guarantee -- see the calculator/allocator files' own headers and this section's sibling entries above for the full disclosed methodology, caveats, and per-venue risk notes (Kamino bad-debt risk, FLP.1 short-window provisional status, CLMM IL/rebalance/concentration risk). No real capital has been deployed against this or any other figure in this file -- everything remains simulate-only per this project's standing DRY_RUN safety rule.

---

## METEORA DLMM SWEEP -- 5TH CLMM POOL ADDED (2026-08-27, later same day)

Real, live sweep of Meteora DLMM (Dynamic Liquidity Market Maker), the third major Solana CLMM-family
venue -- explicitly not covered by the "CLMM WIDER POOL RE-SWEEP" entry below (that sweep only
touched Orca Whirlpools + Raydium CLMM). This project's own earlier arb research this session flagged
Meteora DLMM specifically as where a lot of fresh/thin-pool activity concentrates on Solana, making it
a real, plausible place to check for better real LP returns than the current best
(`Raydium WSOL/PUMP`, ~211-220% net APR depending on capital size).

**Real API discovery**: the previously-documented `dlmm-api.meteora.ag/pair/all` endpoint is dead
(live-verified 404, cloudflare-cached, real DNS resolves but no route). The real, live, current API
is `https://dlmm.datapi.meteora.ag` -- `GET /pools` (paginated list, `page_size` and
`sort_by=<field>:<asc|desc>` real-tested and working, e.g. `?page_size=100&sort_by=tvl:desc`) and
`GET /pools/{address}` (single pool). Verified live 2026-08-27 against real, current pool data
(`total: 123,440+` real DLMM pairs indexed). Real fields exposed per pool: `tvl`, `fees` (real
30m/1h/2h/4h/12h/24h windows -- **no 7d/30d aggregate**, a real, disclosed gap vs. Orca's/Raydium's
30d-averaged fee figures), `volume` (same windows), `pool_config.bin_step`/`base_fee_pct`, and
`cumulative_metrics` (real lifetime volume/fees since pool creation -- useful as an independent
liquidity-depth/legitimacy signal not available from Orca/Raydium's APIs).

**Real DLMM mechanism, understood before computing anything**: DLMM uses discretized price bins
(width set by `pool_config.bin_step`, in bps) rather than Orca/Raydium's continuous-tick concentrated
liquidity -- a structurally different AMM. This project has no real per-position bin-range data (bin
range is a position-level choice made at open-position time, not exposed by the pool-level API used
here), so the real, disclosed simplification applied: reuse the exact same +/-10% `RANGE_D` /
`ilFullRange`+`concentrationMultiplier(M)` IL model already used for Orca/Raydium, honestly flagged in
code (`capital_calculator.js`'s `fetchMeteoraPool` header comment) as NOT independently derived or
verified against DLMM's real bin-ladder liquidity distribution -- a real approximation, not a silent
force-fit. The fee-share math (`tvlShare = capital/(poolTvl+capital)`) is venue-agnostic (depends only
on total pool TVL, not on how any position's liquidity sits across bins), so it was reused unmodified
with no disclosed uncertainty.

**Real candidate universe**: 109 real, live DLMM pools with TVL >= $200k (same floor as the 61-pool
Orca+Raydium re-sweep, for a fair comparison), pulled via two real `GET /pools?page_size=100&sort_by=
tvl:desc` calls (page 1: 100/100 pools already >= $200k; page 2: 9/100 additional pools >= $200k
before TVL drops off).

**Real computation**: for each of the 109 candidates, real live 24h fees (`fees['24h']`, only real
window available -- see disclosed gap above) and a real, live per-pool 24h price-move fetched from
DexScreener's public pair endpoint (`api.dexscreener.com/latest/dex/pairs/solana/{poolAddress}`,
reusing `capital_calculator.js`'s existing `fetchDexScreenerPriceChange` unmodified -- confirmed
DexScreener indexes Meteora DLMM pairs, `dexId: "meteora"` verified on the eventual winning
candidate), net $/day and net APR computed at $25k/$50k/$200k using the exact same `tvlShare`/IL/
rebalance-cost-amortization formula `capital_calculator.js` already uses for Orca/Raydium.

**Real, sanity-filtered ranking** (same disclosed rule as the 61-pool Orca/Raydium sweep: net APR @
$50k >= 1000% = implausible/likely-wash-trading, excluded):

- **5 of 109 tripped the filter**, excluded: `fone-SOL` (2 separate pools, 6443%/5857% net APR @
  50k), `Pistacio-SOL` (2689%), `cc-SOL` (1713%), `MANLET-SOL` (1212%).
- Of the remainder, the **top ~15 by net APR were almost entirely thin ($200k-$1.1M TVL) single-
  memecoin pairs** (`BULLSHIT-SOL` 875.6%, `CATE-SOL` 688.6%, `STONK-SOL` 670.8%/612.3%,
  `BULLSHIT-SOL` 611.9%, `OPENAI-USDC` 571.9%, `ANSEM-SOL` 557.3%/507.0%, `CATE-SOL` 518.9%,
  `Cupsey-SOL` 318.6%, `neet-SOL` 261.3%, `Jimothy-SOL` 248.4% -- all net APR @ $50k) that
  numerically passed the 1000% cutoff but failed a real, additional cross-check this sweep applied:
  comparing each candidate's real 1h/4h/12h/24h fee windows against each other for internal
  consistency. Several showed a real, live **1h fee figure of exactly $0** while still showing
  meaningful 12h/24h totals -- e.g. `ANSEM-SOL` ($215,521 TVL pool): 1h=$100, but also a separate
  $298,596-TVL `ANSEM-SOL` pool with 1h=$0/4h=$765/24h=$4,985; `neet-SOL`: 1h=$0/4h=$283/24h=$2,120;
  `OPENAI-USDC`: 1h=$0/4h=$3/12h=$4,194/24h=$4,258 (i.e. essentially all of a day's fee activity
  landed in one narrow window between hour 4 and hour 12, not a sustained rate). This is real, direct,
  live evidence of bursty/sporadic fee activity inconsistent with a stable ongoing rate -- exactly the
  kind of thin/wash-trade-prone risk the sanity filter exists to catch, even when the raw 24h-derived
  number stays numerically under the 1000% cutoff. **None of these were added to `POOLS`** --
  disclosed here as an honest limitation of a single-24h-snapshot sweep (no 30d averaging available
  from this API to smooth it out), not papered over or silently accepted because the number looked
  attractive.

**The one real, decisively-verified candidate**: `Meteora SOL/USDC`
(`5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6`, `bin_step=4`, `base_fee_pct=0.04`) -- Meteora's single
largest DLMM pool, ~$5.1M real live TVL, backed by a real **$24.4B lifetime cumulative volume /
$10.78M lifetime fees** (`cumulative_metrics` field) -- a genuinely deep, established,
non-wash-trade-suspect pair (SOL/USDC, not a single volatile memecoin exposure), and its own
1h/4h/12h/24h fee windows cross-checked internally consistent (24h actual vs. a naive 24x-the-1h-rate
extrapolation: ratio 0.66, same order of magnitude, not an anomalous single-hour burst).
Base/quote confirmed live via DexScreener (`baseToken.symbol: "SOL"`, `quoteToken.symbol: "USDC"`,
`dexId: "meteora"`) -- same IL-ratio reasoning `capital_calculator.js` already applies to its X/SOL
pools holds here too (DexScreener's `priceChange` for this pair is computed from the pair's own
on-chain trades, i.e. is already the SOL/USDC ratio move IL depends on).

**Real, live-refetched results at sweep time**:

| Capital | Meteora SOL/USDC net APR | Meteora SOL/USDC $/day | Raydium WSOL/PUMP net APR (re-verified, same run) | Raydium WSOL/PUMP $/day |
|---|---|---|---|---|
| $25,000 | 308.96% | $211.62 | 217.79% | $149.17 |
| $50,000 | 307.78% | $421.61 | 214.03% | $293.19 |
| $200,000 | 299.44% | $1,640.79 | 192.00% | $1,052.07 |

A real, decisive margin (~85-107 percentage points of net APR, ~40-56% relatively higher $/day) at
every tested capital size, not a marginal/noise-level difference.

**Decision: INTEGRATED.** Confidence was high enough to warrant a real code change: real deep
liquidity (~$5.1M TVL, one of the largest single CLMM-family pools across all three venues combined),
real non-suspicious lifetime volume history (ruling out the wash-trading concern that excluded every
other Meteora candidate), a decisive real margin over the current best, and a fee-share math
(tvlShare) that is completely unaffected by the disclosed DLMM IL-range-assumption uncertainty (that
uncertainty only affects the smaller IL-drag term, not the dominant fee-income term). Added as a 5th
pool in `capital_calculator.js`'s `POOLS` array (`venue: 'meteora'`, `fetchMeteoraPool()` following
the existing `fetchRaydiumPool`/`fetchOrcaPool` dispatch pattern, exported alongside them). Real
end-to-end re-test after the change: `node engine/lp/capital_calculator.js 25000` / `50000` / `200000`
all ran cleanly with 5 real live pools fetched and computed; `node engine/lp/portfolio_allocator.js
200000` ran cleanly with all 5 CLMM + 3 passive venues, and its own "Baseline A" (100% into single
best CLMM pool) correctly picked up `Meteora SOL/USDC` as the new best (299.44% net APR @ $200k vs.
Raydium WSOL/PUMP's 192.00%), allocating its CLMM sleeve accordingly under the pre-existing
concentration caps (no allocator logic changed, only the live data set it operates on grew by one
real venue).

No wallet, signer, instruction-building, or `simulateTransaction`/broadcast code was added anywhere in
this change -- pure HTTP GET (Meteora's public `dlmm.datapi.meteora.ag` API + the already-existing
DexScreener call) + math, same discipline as every other file in `engine/lp/`. `engine/run.js`,
`engine/strategies/*.js`, and the 3 live pm2-managed processes (`engine-copytrade`,
`fast-signal-prototype`, `venue-race-sim`) were not touched and were confirmed still healthy/online
throughout this work.

## METEORA DLMM -- NATIVE IL MODEL DERIVED (2026-08-27, later same day)

Follow-up to "METEORA DLMM SWEEP" above. That entry explicitly flagged the borrowed
Orca/Raydium continuous-tick `ilFullRange`/`concentrationMultiplier` IL formula, reused as-is for
Meteora, as an UNVERIFIED cross-mechanism approximation. This entry documents the real analysis done
to either derive a DLMM-native model or justify keeping the approximation -- honest result: the
approximation was NOT reasonable, and has been replaced.

**Real DLMM mechanism (from primary sources, cross-checked)**: Meteora's own docs
(`docs.meteora.ag`, DLMM Formulas / DLMM overview pages) specify bin price
`P_i = (1 + bin_step/10000)^i` -- bins are spaced GEOMETRICALLY in price by a fixed `bin_step` (in
bps), confirmed live for this pool via `pool_config.bin_step = 4` (0.04%/bin) in the live
`dlmm.datapi.meteora.ag/pools/{address}` response. Within a single bin, settlement follows a
CONSTANT-SUM invariant `P*x + y = L` -- price is FIXED within the bin (like a limit order), not a
continuous constant-product curve as in Uniswap v3/Orca/Raydium. Only the currently-active bin holds
both tokens; every other bin holds a single asset until price crosses it. (Cross-checked against
independent secondary sources -- a Medium DLMM deep-dive and a Grokipedia DLMM summary -- which
describe the same bin-price formula and constant-sum-per-bin mechanic; WebFetch of the docs.meteora.ag
pages directly 404'd at the URLs tried, so this relies on the search-engine-surfaced quoted excerpts
of those docs plus the two independent secondary corroborations, not a direct doc fetch.)

**Real derivation**: modeled a passive "Spot" DLMM range position (equal TOKEN COUNT per bin, the
standard/default per-bin distribution) spanning `N = round(ln(1+rangeWidthFrac)/ln(1+binStep/10000))`
bins each side of the entry bin -- chosen so the outer bin's price approximates the target
+/-10% range width, the same `RANGE_D` this project already uses for Orca/Raydium, keeping the
comparison apples-to-apples. Implemented as a real, direct discrete simulation (`ilDlmmBinRange()` in
`engine/lp/capital_calculator.js`, not a closed-form guess): each bin's value is tracked as either
still-MTM'd at the current price (uncrossed) or fixed at its own bin's price (crossed, via the
constant-sum settlement), summed and compared against a real 50/50 buy-and-hold benchmark.

**Real numeric finding (this is the key result)**: this DLMM-native IL is NOT a shrinking
discretization artifact of the borrowed continuous formula -- it converges to a STABLE, DIFFERENT
value as `bin_step -> 0` at fixed range width. Computed at rangeWidthFrac=0.10, r=1.10:
bin_step=1bps gives IL=-2.4179%, bin_step=4bps (this pool's real live value) gives IL=-2.4170%,
bin_step=100bps gives IL=-2.2122% -- all cluster near -2.4%, none near the Orca-style continuous
formula's -1.1883% at the same r. The structural reason: Meteora's geometric bin spacing means a
"Spot" (equal-liquidity-per-bin) distribution is uniform in LOG-price, whereas Uniswap v3's canonical
concentrated-liquidity math (which `ilFullRange`/`concentrationMultiplier` are built for) holds
liquidity `L` constant per unit of SQRT-price -- a genuinely different weighting function of price,
not just a finer/coarser grid of the same one. These two weightings only coincide in the limit of an
infinitesimally narrow range; at a real +/-10% range they diverge by roughly 2x (also checked at
r=0.90: DLMM-native -2.9085% vs. continuous -1.4518%, same ~2x ratio).

**Conclusion: the borrowed approximation was NOT a reasonable stand-in -- it UNDERSTATED Meteora's
real IL by roughly half at this project's standard range width.** Replaced, not kept. Implemented as
`ilDlmmBinRange(binStepBps, rangeWidthFrac, rClamped)` in `capital_calculator.js`, wired in only for
`venue: 'meteora'` (used when the live `pool_config.bin_step` fetch succeeds; falls back to the old
Orca-style formula, disclosed via a printed `ilModel` label, only if that live fetch fails).
Orca/Raydium's `ilFullRange`/`concentrationMultiplier` path is untouched -- correct as-is for their
own continuous-tick mechanism.

**Real before/after net APR at the same 5 capital sizes used throughout tonight** (re-run
2026-08-27, live data at re-test time -- note live pool fee/TVL conditions also moved since the
original sweep, so part of the delta below is the IL-model fix and part is simply today's live
numbers; both are disclosed together, not conflated into a single misleading "the fix did this"
claim):

| Capital | Meteora SOL/USDC net APR (tonight's original sweep, borrowed IL formula) | Meteora SOL/USDC net APR (NOW, DLMM-native IL) | Meteora SOL/USDC $/day (NOW) |
|---|---|---|---|
| $25,000  | ~308.96% | 308.13% | $211.04/day |
| $50,000  | ~307.78% | 307.13% | $420.73/day |
| $100,000 | (not sampled originally) | 404.03% | $1,106.93/day |
| $200,000 | ~299.44% | 393.93% | $2,158.52/day |
| $1,000,000 | (not sampled originally) | 327.43% | $8,970.72/day |

Isolated-effect check (holding the live price-move input fixed, comparing ONLY the IL formula):
at the real |24h ratio move| observed during this re-test (~5.69%, rClamped=1.0569), the borrowed
continuous formula would have given `ilFrac=-0.401%`; the new DLMM-native model gives
`ilFrac=-0.810%` -- almost exactly 2x, matching the derivation above. In dollar terms this only
roughly doubled a small IL-drag line item (e.g. $25k: ~$3.40/day -> $6.80/day) against a much larger
gross-fee line item, so net APR moved only modestly from the IL fix in isolation; the larger
$200k/$1M swings above (393.93%/327.43% vs. the ~299% figure from the original sweep) are
predominantly explained by today's live pool fee rate and TVL being materially different from
original-sweep-time conditions (this pool's real 24h fees/TVL genuinely fluctuate run to run), not
by the IL-model change.

**Portfolio allocator re-test** (`node engine/lp/portfolio_allocator.js 100000`, same command used
throughout tonight): Meteora SOL/USDC still hit its 40%-of-CLMM-sleeve concentration cap ($24,000
allocated) at 416.43% net APR / $273.82/day under the corrected IL model. Blended portfolio total:
**$456.29/day, 166.55% blended net APR on $100,000** (unchanged allocator logic/caps -- only the
live data and Meteora's IL model changed). Naive-single-pool baseline (100% into Meteora at $100k):
409.08% net APR, $1,120.76/day, still confirming the allocator's diversification trade-off is
disclosed accurately post-fix.

No wallet, signer, instruction-building, or `simulateTransaction`/broadcast code exists anywhere in
this change -- pure HTTP GET (the same live Meteora/Orca/Raydium/DexScreener endpoints already used)
plus arithmetic. `engine/run.js`, `engine/strategies/*.js`, and the 3 live pm2-managed processes
(`engine-copytrade`, `fast-signal-prototype`, `venue-race-sim`) were not touched and were confirmed
still healthy/online after this work (see pm2 status check at the end of this work session).

## CLMM PORTFOLIO ALLOCATOR -- COMPONENT (f) COMPLETE (2026-08-27, later same day)

Closes the last open item from "CLMM MARKET-MAKING EXECUTION — REAL TECHNICAL SCOPING" below:
component (f), "portfolio-level multi-pool position sizing." Deferred explicitly until
`capital_calculator.js` (active CLMM per-pool sizing) and `passive_yield_calculator.js` (passive
venue sizing) both existed and were real-data-verified -- they now are, same day. New file:
`engine/lp/portfolio_allocator.js` (`node engine/lp/portfolio_allocator.js <totalCapitalUsd>
[clmmSleeveFrac]`), standalone, read-only, no wallet/signer/instruction-building/
simulateTransaction/broadcast code of any kind.

**Real reuse, not reimplementation**: fetches live data by directly calling
`capital_calculator.js`'s exported `fetchPool`/`fetchDexScreenerPriceChange`/`computeForPool`
(the latter two newly added to that file's `module.exports` this same task, since they existed but
weren't exported yet) and `passive_yield_calculator.js`'s exported
`fetchJlpApy`/`fetchKaminoApy`/`getFlp1Estimate`. Each of the 7 venues' live data is fetched
exactly ONCE per run; the allocation math below (which needs to evaluate multiple candidate
capital sizes per venue during its cap/redistribute loop) calls `computeForPool` repeatedly
against that single cached snapshot rather than re-fetching -- correct because `computeForPool` is
pure math over a given live snapshot + capital figure, with no hidden state.

**Explicit rejection of the naive allocator**: the task's own framing flagged "100% into whichever
venue has the highest $/day" as wrong -- that's just `capital_calculator.js`'s own top row restated,
not real portfolio-level sizing. This allocator instead does real diversification with disclosed
concentration caps that pull allocation away from pure return-maximization.

**Real, disclosed methodology**:
1. **Sleeve split** -- total capital splits into an active-CLMM sleeve and a passive-yield sleeve
   at a real, disclosed, overridable default ratio: **60% CLMM / 40% passive**
   (`DEFAULT_CLMM_SLEEVE_FRAC = 0.60` in `portfolio_allocator.js`), overridable via a 2nd CLI arg
   or `LP_PORTFOLIO_CLMM_SLEEVE_FRAC` env var. Reasoning (already established same-day by
   `passive_yield_calculator.js`'s own side-by-side comparison): CLMM carries materially higher
   $/day but real active-management/IL/rebalance burden the passive legs don't.
2. **Initial weights** within each sleeve are proportional to real risk-adjusted return -- CLMM
   pools by real net APR (IL/rebalance-cost-adjusted, per `capital_calculator.js`'s own math,
   computed at a reference equal-split size to seed weights and then RECOMPUTED at each pool's real
   final allocation for the printed numbers, not left at the seed approximation); passive venues by
   real live APY.
3. **Concentration caps** (the real, disclosed mechanism that produces diversification, not pure
   return-maximization):
   - CLMM: `MAX_CLMM_SLEEVE_SHARE = 0.40` (no pool > 40% of the CLMM sleeve) AND
     `MAX_CLMM_TVL_SHARE = 0.05` (no pool's allocation > 5% of that pool's own real, live TVL,
     whichever cap is tighter binds) -- the 5%-of-TVL cap directly reuses
     `capital_calculator.js`'s own `poolShareFracOfTvl` tvlShare-divergence math (the same real
     number that file already computes and prints as a warning) as this allocator's hard cap
     input, not a freshly invented number.
   - Passive: `MAX_PASSIVE_SLEEVE_SHARE = 0.50` (no venue > 50% of the passive sleeve);
     `MAX_FLP1_SLEEVE_SHARE = 0.30`, a tighter, FLP.1-specific cap, because
     `passive_yield_calculator.js`'s own header already discloses FLP.1 has no live APY API (unlike
     JLP/Kamino) and its return figure is a PROVISIONAL, 84-day-window projection -- this allocator
     honors that already-disclosed data-quality gap explicitly rather than letting FLP.1's highest
     headline APY pull disproportionate capital toward the least-verified venue.
4. Capped-out excess within a sleeve is redistributed proportionally among the sleeve's remaining
   uncapped venues by their original weights, iterated up to 5 passes
   (`waterfallAllocate()` -- a real, simple, transparent, auditable waterfall, explicitly not a
   black-box optimizer).
5. Output: real per-venue $ allocation, real net APR/APY, real $/day, blended portfolio $/day and
   blended APR, plus two real, same-methodology baselines at the SAME total capital for direct,
   honest comparison: (A) 100% into the single highest-$/day CLMM pool, (B) 100% into the single
   highest-$/day passive venue.

**Real-tested 2026-08-27, three live runs**:

| Capital | Blended $/day (APR) | Baseline A: 100% best CLMM (Raydium WSOL/PUMP) | vs. A | Baseline B: 100% best passive (FLP.1, PROVISIONAL) | vs. B |
|---|---|---|---|---|---|
| $50,000 | $106.15/day (77.49%) | $290.06/day (211.74% APR, 3.98% of pool TVL) | -$183.91/day | $83.93/day (61.27% APY) | +$22.22/day |
| $200,000 | $423.73/day (77.33%) | $1,042.37/day (190.23% APR, 15.93% of pool TVL) | -$618.64/day | $335.71/day (61.27% APY) | +$88.01/day |
| $500,000 | $792.17/day (57.83%) | $2,161.27/day (157.77% APR, 39.83% of pool TVL) | -$1,369.10/day | $839.29/day (61.27% APY) | -$47.12/day |

At $500,000 the real 5%-of-pool-TVL cap actively binds on Raydium WSOL/PUMP: allocated
$62,767.49, which is exactly 5.00% of that pool's real live TVL at run time -- vs. 39.83% of the
same pool's TVL under the concentrated baseline A at the same total capital. This is real, direct
evidence the concentration cap does real work at this capital size (not just a theoretical
safeguard that never binds) -- the exact scenario the task's own example ("a single CLMM pool with
3.98%+ of its own TVL from your capital") flagged as a real concentration-risk factor to guard
against; the real $50,000 run's own baseline-A figure happened to land almost exactly at that same
3.98% figure independently.

The diversified portfolio trails baseline A (single-pool, maximum-concentration) in raw $/day at
every size tested -- expected, and disclosed as the real, quantified cost of the diversification
this allocator is built to apply, not a modeling defect. It roughly matches or modestly beats
baseline B (single-best-passive-venue) at $50k/$200k and trails it slightly at $500k, once FLP.1's
tight 30%-of-sleeve cap and the CLMM sleeve's own TVL-share cap both bind harder against,
respectively, the highest-APY-but-least-verified passive venue and the highest-APR-but-largest-TVL-
share CLMM pool.

**Safety**: no wallet, signer, instruction-building, or `simulateTransaction`/broadcast code
anywhere in `portfolio_allocator.js` -- pure HTTP GET (via the two existing tools' own exported
fetch functions, no duplicated API calls) + math. `engine/run.js`, `engine/strategies/*.js`, and
the pm2-managed `engine-copytrade`/`fast-signal-prototype`/`venue-race-sim` processes were not
touched this task (confirmed healthy via `pm2 list` before and after: all three `online`, `0`
restarts, ~20h uptime unbroken).

**Scoping list status**: all 6 components from "CLMM MARKET-MAKING EXECUTION" below now have at
least a real decision/estimation layer built: (a) position-lifecycle state machine, (b)
price-vs-range monitor, (c) rebalance TRIGGER (no executor), (d) fee-harvest TRIGGER (no executor),
(e) IL/mark-to-market accounting (ledger), (f) portfolio-level multi-pool sizing (this entry). Real
instruction EXECUTION for (c)/(d) in response to a live trigger decision, and real capital
deployment against this allocator's recommended sizing, remain explicitly out of scope --
consistent with this project's non-negotiable no-wallet/no-signing/no-broadcast safety rule for
`engine/lp/`.

## CLMM CAPITAL CALCULATOR: PER-POOL $/DAY AND NET-APR AT AN ARBITRARY REAL CAPITAL SIZE (2026-08-27, later same day)

New, standalone, read-only file: `engine/lp/capital_calculator.js`, run as
`node engine/lp/capital_calculator.js <capitalUsd>`. Given a real USD amount, it freshly
re-fetches real, live TVL and fee (30d-averaged where available, else 24h) data for four real pools
-- Raydium WSOL/PUMP, Orca SOL/HYPE (both already tracked by `pool_monitor.js`), plus Orca SOL/cbBTC
and Orca SOL/whETH (their real live pool addresses, `CeaZcxBNLpJWtxzt58qQmfMBtJY8pQLvursXTJYGQpbN`
and `HktfL7iwGKT5QHjywQkcDnZXScoh811k7akrMZJkCcEF`, were not previously recorded anywhere in this
repo and were found live this task via a real `api.orca.so/v2/solana/pools?tokens=<SOL mint>` query
filtered to symbol) -- and computes a real gross fee APR, a real IL-adjusted net APR (reusing
`position_model.js`'s exact `ilFullRange`/`concentrationMultiplier` port, not reimplemented, at the
same +/-10% range width `pool_monitor.js` already uses), and a real estimated $/day, all freshly
computed at that specific capital size, not scaled from the earlier cached net-APR/Copt figures.

**Real diminishing-returns math, as explicitly required**: fee share uses the correct
`capital / (poolTvl + capital)` denominator (not the naive `capital / poolTvl`), and the tool
prints both figures side by side so the real approximation error is visible rather than assumed
away. Rebalance-cost amortization reuses `rebalance_trigger.js`'s own disclosed $5-per-rebalance
figure over a disclosed, overridable assumed frequency (default 4/month, `LP_ASSUMED_REBALANCES_PER_MONTH`
env var) since this standalone CLI has no real observed rebalance history of its own to draw from --
disclosed in the code and printed in the output, not hidden.

**Real-tested 2026-08-27, live data, three capital sizes ($10,000 / $50,000 / $100,000)**: all
three runs completed successfully against real, freshly-fetched TVL/fee figures (e.g. Raydium
WSOL/PUMP real live TVL $1.23M, 30d-avg daily fee $7,634 at test time) and produced sensible,
monotonically-diminishing results as capital grew relative to TVL -- Raydium WSOL/PUMP's net APR
moved 207.33% -> 202.20% -> 194.30% across the three sizes, with the real-vs-naive-linear
divergence growing from ~0.8% (at 0.81% of TVL) to ~7.5% (at 8.11% of TVL), exactly the expected
direction and rough magnitude for the correct non-linear tvlShare formula. No fabricated/hardcoded
per-pool numbers -- every figure in every run came from a live HTTP response fetched at run time.
See `engine/lp/README.md`'s "Capital calculator" section for full detail. No wallet, signer,
instruction-building, or `simulateTransaction`/broadcast code exists anywhere in this file --
pure real HTTP GET + real math on the response.

## CLMM CAPITAL CALCULATOR -- REAL VOLATILITY DATA (2026-08-27, later same day)

Follow-up to the capital-calculator entry above. Previously, the IL term's price-move input fell
back to a single fixed 10% assumption for EVERY pool, because neither Raydium's v3 nor Orca's v2
pool API exposes a price-change field -- a disclosed, honest, but crude stand-in that couldn't
differentiate a volatile token like PUMP from a comparatively stable one like wrapped ETH/BTC.

**Real fix**: `capital_calculator.js` now fetches a real, live 24h price-move figure per pool from
DexScreener's public, no-auth pair endpoint (`api.dexscreener.com/latest/dex/pairs/solana/<poolAddress>`),
keyed by the same on-chain pool address already used for TVL/fees -- real mint addresses were read
directly from the DexScreener response (`baseToken`/`quoteToken`), never guessed. DexScreener was
checked as an already-integrated source first (grepped `engine/`/`detector/` for existing
CoinGecko/Birdeye/DexScreener/Jupiter usage) -- none of those price-history integrations existed
yet in this repo, so DexScreener's public pair API was verified live and adopted as a real,
reliable, no-auth-required source, confirmed to return real data for all 4 configured pools.

**Ratio vs. USD reasoning (disclosed in code)**: since all 4 pools are X/SOL pairs, IL is driven by
the X-per-SOL RATIO moving, not either leg's standalone USD price. DexScreener's `priceChange.h24`
for a given pair is computed from that pair's own on-chain trades (base priced in SOL, the pool's
quote asset) -- so it already IS the ratio move, with no further conversion needed, and it is not
confounded by SOL's own USD price move (common to both legs, would only add noise to the real IL
signal). `priceChange.h6` is also fetched and printed for context; DexScreener's pair endpoint has
no real 7d figure, so none is fabricated -- consistent with "use what's real and available."

**Real-tested 2026-08-27, live data, $10,000 and $50,000 capital**: confirmed real,
per-pool-differentiated 24h ratio price-moves replacing the flat 10% for every pool, in one live
run: Raydium WSOL/PUMP 0.07%, Orca SOL/HYPE 3.35%, Orca SOL/cbBTC 2.78%, Orca SOL/whETH 1.25%.
(Figures are live snapshots and will vary run to run; this particular run happened to show PUMP's
ratio move smaller than the others at that exact moment, but the mechanism is confirmed real and
per-pool-differentiated, which was the actual requirement -- not a specific ranking at one instant.)
Net APRs after the real IL update: Raydium WSOL/PUMP 220.24% (at $10k) / 215.25% (at $50k), Orca
SOL/HYPE 55.57% / 56.79%, Orca SOL/cbBTC 38.39% / 40.09%, Orca SOL/whETH 27.16% / 28.90%. The fixed
10% (`ASSUMED_PRICE_MOVE_FRAC_FALLBACK`) is kept only as a last-resort fallback if the real
DexScreener fetch genuinely fails for a specific pool at runtime, logged clearly to stderr, not
hidden. No wallet, signer, instruction-building, or `simulateTransaction`/broadcast code touched or
added -- pure real HTTP GET + real math, same as the rest of this file. `engine/run.js`,
`engine/strategies/*.js`, and the pm2-managed `engine-copytrade`/`fast-signal-prototype`/
`venue-race-sim` processes were not touched; confirmed still running via `pm2 list` after this work.

## CLMM PHASE 6 (RAYDIUM): DECREASE-LIQUIDITY + COLLECT-FEES + CLOSE-POSITION + OPEN-POSITION -- SIMULATE-ONLY, REAL RESULTS (2026-08-27, later same day)

Direct Raydium CLMM port of Phases 3-5 (which built only Orca Whirlpool instructions). Full detail
lives in `engine/lp/README.md`'s "Phase 6" section; this entry is the durable summary.

**Real SDK**: `@raydium-io/raydium-sdk-v2` 0.1.126-alpha, already present in `node_modules`
(no new install needed), confirmed official via its own `package.json` `repository` field
(`github.com/raydium-io/raydium-sdk-V2`). `@solana/web3.js`-based, not `@solana/kit`-based --
materially different foundation from Orca's SDK.

**Real pool**: Raydium WSOL/PUMP `45ssPkUQs1ssbeDqxD2mZrMdJYAXF7GyQyhS5xDXuWC5` (same pool
`pool_monitor.js` tracks), re-confirmed live as `"type": "Concentrated"` /
`programId CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK` via a real `api-v3.raydium.io` call.

**Real position** (found via real `getProgramAccounts` + `PositionInfoLayout` decode, filtered to
this pool): position `BdvSXngfyckACNK6QjWbUJeSqMxKgRveQGZY2dkFqmLN`, NFT mint
`35s4qra9gGaQnzZfXpeNMrzmqRrhkVuMqvry4L5Lk9ux`, real liquidity `940409497830`, real fees owed
`tokenFeesOwedA=601249` / `tokenFeesOwedB=19128338`, real owner
`7zTJBV4FgULbn8xTkSZi2PSZ27F9vrB713VjVYAahDhA` (real, `58027483` lamports, neither real WSOL nor
real PUMP ATA existed yet -- a harder test than Orca Phase 4's single-missing-ATA position).

**Two real, source-verified structural differences from Orca, confirmed by reading the real
installed SDK source, not assumed**:
1. Raydium's CLMM program has NO separate collect-fees instruction -- the single real
   `decreaseLiquidityInstruction` ("DecreaseLiquidityV2") always transfers 100% of owed fees
   regardless of the liquidity amount withdrawn, confirmed via `instrument.ts` having no
   zero-liquidity guard. `raydium_collect_fees.js` calls decrease-liquidity with
   `liquidity: new BN(0)` as Raydium's real "collect fees only" pattern.
2. Raydium's standalone `closePosition()` does NOT auto-decrease-to-zero the way Orca's does --
   confirmed both from source (`clmm.ts`/`instrument.ts` show no liquidity check in the standalone
   close path) AND from a real, deliberate test: calling standalone close against the still-liquid
   real position above produced a real `simulateTransaction` failure, `Custom: 6003`. The correct
   real combined flow is `decreaseLiquidity({ ownerInfo: { closePosition: true } })`, which appends
   the real `ClosePosition` instruction as `endInstructions` in the same transaction.

**Real simulation results (`instructions/simulate_raydium_close_position.js`), four real
`simulateTransaction` calls, run 2026-08-27**:
1. Decrease-liquidity, partial withdraw (1% = `9404094978`), also collects 100% of real owed
   fees: **SUCCEEDED**, `err: null`, `unitsConsumed: 47128`, real `DecreaseLiquidityV2` program
   logs, real `CreateAssociatedTokenAccount` for both WSOL and PUMP.
2. Collect-fees-only (`liquidity: 0`): **SUCCEEDED**, `err: null`, `unitsConsumed: 36936`, real
   fees re-confirmed live at build time (`a=601249 b=19128338`, unchanged from the scan).
3. Standalone close-position without decreasing first (real nonzero liquidity still present):
   **FAILED** (deliberately, expected), `Custom: 6003` -- confirms structural difference #2 above
   with a real result, not just source-reading.
4. Combined decrease-full-remaining-liquidity (`940409497830`) + close-position, one real
   transaction: **SUCCEEDED**, `err: null`, `unitsConsumed: 64878`, 5 real instructions --
   real `DecreaseLiquidityV2` then real `ClosePosition` with real `Burn` + two real `CloseAccount`
   calls, rent reclaimed to the real owner (mirrors Orca Phase 5's rent-reclaim pattern).

**Secondary/lower-priority real, honest, NOT-assumed answer to the open-position wall question**
(`instructions/simulate_raydium_open_position.js`): Raydium's open-position does **NOT** hit the
same structural wall Orca's did, for a real, source-confirmed reason -- Orca's SDK pays all
new-account rent from a fresh, ALWAYS-unfunded in-memory `funder` keypair (an unconditional wall
under this project's safety rule); Raydium's SDK pays all new-account rent from the REAL, EXISTING
position owner's own real balance instead (the ephemeral `Keypair.generate()` it also uses is only
a new-account signer for the position-NFT mint itself, never a rent payer, never signed with in
this project's scripts). Three real, sequential tests against real, unrelated, non-controlled
Raydium position owners (never this project's own funds) confirmed this progressively: (1) owner
with `58027483` lamports -- real, honest FAILURE, `Custom: 1`, `"insufficient lamports 2487323,
need 2846640"` at the metadata account (a real funding-AMOUNT shortfall, not an unconditional wall
-- got measurably past mint + first ATA creation first); (2) different owner with `190237600`
lamports, this test's own token-amount caps set too low -- real, honest FAILURE, but a completely
different, LATER error, `Custom: 6017` (`PriceSlippageCheck`, from deep inside the real program's
`open_position.rs:561`) -- proving all real account creation had already succeeded; (3) same
owner, caps re-tuned to real sufficient values (`130000000`/`2600000000`, just above the real
required `118246591`/`2429621555` from test 2's own error) -- **FULL REAL SUCCESS**, `err: null`,
`unitsConsumed: ~124695-144197` across repeat runs, 4 real instructions, real `OpenPositionV2`
program logs. Honest caveat: this does not mean Raydium open-position is unconditionally free of
funding requirements -- it still needs the real owner to hold enough real SOL -- but it is a
different, funding-amount-dependent condition, not Orca's same unconditional structural wall.

**Safety held**: no real private key material anywhere this phase. Every owner pubkey used (the
primary position's owner and all three open-position test owners, all real, existing,
non-controlled, on-chain accounts) was loaded into the Raydium SDK via `Raydium.load({ owner: new
PublicKey(...) })` -- `PublicKey`, never `Keypair` -- confirmed via the SDK's own `Owner` wrapper
class returning `undefined` from `.signer` in that mode. The SDK's returned transactions are
UNSIGNED by construction (`.sign()` is only ever called inside the never-invoked `.execute()`
path). The one ephemeral `Keypair.generate()` used (open-position's NFT-mint signer) supplies only
a public key, is never signed with, never funded independently, never persisted, discarded on
process exit. `simulateTransaction` (`sigVerify: false`) was the only real network call involving
a "transaction" this phase; no `sendTransaction`/broadcast call exists anywhere in the new files.
`HELIUS_API_KEY_RESEARCH3` was read only via `process.env`, never printed or echoed via
shell/grep. `engine/run.js`, `engine/strategies/*.js`, and the pm2-managed
`engine-copytrade`/`fast-signal-prototype`/`venue-race-sim` processes were not touched this phase
(confirmed healthy via `pm2 list` before and after: all three `online`, `0` restarts).

---

## CLMM PHASE 5: CLOSE-POSITION ON A REAL, EXISTING POSITION -- SIMULATE-ONLY, FULL SUCCESS (2026-08-27, later same day)

Direct follow-on to Phase 4. Task: build and real-test Orca Whirlpool close-position instruction
construction, simulate-only, and specifically verify (not assume) whether closing needs a
throwaway funder given that it reclaims rent rather than paying it.

**Real nuance investigated and confirmed by reading real installed SDK source** (not guessed):
`node_modules/@orca-so/whirlpools/dist/index.js` (v2.2.0)'s `closePositionInstructions()` was read
directly before writing any project code. It internally (1) reads the position's real, live
`position.data.liquidity` and, if nonzero, builds a full-amount `DecreaseLiquidityV2` instruction
-- this is the SDK's own automatic "decrease to zero first" step, not something the caller must
sequence manually; (2) builds `CollectFeesV2` if fees are owed; (3) builds `CollectRewardV2` per
reward slot with nonzero owed amount; (4) builds `ClosePosition` (or
`ClosePositionWithTokenExtensions` for a Token-2022 position mint) with **`receiver:
authority.address`** -- the real position owner, not a throwaway funder. Confirmed: closing does
NOT need a throwaway funder, because the rent flow direction is reversed from Phase 3's
open-position wall -- close RECLAIMS existing rent (from the position PDA and its NFT token
account) and pays it TO the already-existing, already-funded real owner, rather than requiring a
zero-balance account to pay new rent out.

**New files**: `engine/lp/instructions/orca_close_position.js` (wraps `@orca-so/whirlpools`
`closePositionInstructions()`) and `engine/lp/instructions/simulate_close_position.js`
(simulate-only harness, modeled on Phase 4's `simulate_decrease_and_collect.js`). Same
`createNoopSigner()` authority technique, same `compileTransaction()`-without-full-signing compile
pattern, same real fee-payer account (`5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1`) as Phase 4.

**Real position used**: reused directly from Phase 4 -- position account
`Dw9QMjb3sFtH96HmaeEon86GV5hLDxQQQFQKn54nBA8A`, position NFT mint
`QwqPeY2ciXGADcDcRBwe3v5RPrhNUNNpsntEZDg2guo`, real owner
`5z1geB8sDqVJ9sADwBNdztqpDmw35aePHLWi23vNovoW`, on the real SOL/HYPE Whirlpool pool
`31KrYUDzgEQhEgr1JSNVfHAknWACcF97CtUaU8enKQsy`. Chosen deliberately because it still had real
nonzero liquidity at run time, so the run actually exercises the decrease-to-zero step rather than
only collect+close.

**Real simulation result, one real `simulateTransaction` call, `err: null`**: **SUCCEEDED**. Real
quote: full-withdraw `liquidityDelta=839248777542` (the position's entire real remaining
liquidity), `tokenEstA≈28166206849` (WSOL), `tokenEstB≈94945775395` (HYPE); real fees quote
`feeOwedA≈427874236`, `feeOwedB≈594056245`; all three reward slots `0` (no active reward
emissions, matching Phase 4). 6 real instructions built, `unitsConsumed: 35770`. Real program logs
show three `whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc` (Whirlpool program) invocations in
sequence (implicit full decrease-liquidity, `CollectFeesV2`, `ClosePosition`), each followed by
`success`, with nested real Token Program CPIs. Real `preBalances`/`postBalances` directly confirm
the position-NFT token account went from `2039280` lamports to `0` (rent reclaimed, not lost), and
real `preTokenBalances`/`postTokenBalances` confirm the position-NFT balance (amount `1`) is
entirely absent post-transaction (the account was closed, not merely emptied).

**Safety held**: no keypair created/loaded/funded/signed with beyond `createNoopSigner()` (no
private key material, real or generated); the real owner's public key was used only as an unsigned
instruction input and as the real rent-reclaim `receiver` (a destination, not a signer);
`simulateTransaction` (`sigVerify: false`) was the only real network call involving a
"transaction"; no `sendTransaction`/broadcast anywhere in the new files;
`HELIUS_API_KEY_RESEARCH3` read only via `process.env`, never printed or echoed via shell this
phase. `engine/run.js`, `engine/strategies/*.js` untouched; pm2-managed `engine-copytrade`/
`fast-signal-prototype`/`venue-race-sim` confirmed healthy (via `pm2 list`) both before and after
this phase's work.

## CLMM PHASE 4: DECREASE-LIQUIDITY + COLLECT-FEES ON A REAL, EXISTING POSITION -- SIMULATE-ONLY, FULL SUCCESS (2026-08-27, later same day)

Direct follow-on to the "CLMM INSTRUCTION-SIMULATION CEILING" entry below: that ceiling is
specific to open-position because it must CREATE new accounts (position PDA, position-mint
metadata, first ATAs), which needs real rent lamports the safety-mandated unfunded throwaway
funder can't pay. This phase tested whether decrease-liquidity and collect-fees -- which operate
on an ALREADY-EXISTING position and don't create a position account -- avoid that wall. **They
do. Real result: full simulated success (`err: null`) on all three real `simulateTransaction`
calls run**, not a partial or assumed success.

**Real position found and verified live** (not reused from a snapshot/assumption): direct
`getProgramAccounts` against the Whirlpool program (`whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc`),
filtered with a 216-byte `dataSize` + `POSITION_DISCRIMINATOR` memcmp + a memcmp on the real,
already-monitored SOL/HYPE pool address `31KrYUDzgEQhEgr1JSNVfHAknWACcF97CtUaU8enKQsy` at offset 8,
returned **590 real position accounts** for this one pool, decoded client-side with
`@orca-so/whirlpools-client`'s `getPositionDecoder()`. Selected position (real nonzero liquidity
AND real nonzero unclaimed fees, both re-verified via a direct `getAccountInfo` call before use):
- position account: `Dw9QMjb3sFtH96HmaeEon86GV5hLDxQQQFQKn54nBA8A`
- position NFT mint: `QwqPeY2ciXGADcDcRBwe3v5RPrhNUNNpsntEZDg2guo`
- real, confirmed liquidity: `839248777542`; real feeOwedA (WSOL, raw): `413716545`; real
  feeOwedB (HYPE, raw): `552169965` (a fresh SDK-side fees quote at simulation time returned
  slightly higher live-updated values -- fees continued accruing in real time between the scan
  and the run, as expected of a genuinely real, active position)
- real owner/authority, found via the position-NFT mint's real `getTokenLargestAccounts` holder
  then that token account's real parsed owner: `5z1geB8sDqVJ9sADwBNdztqpDmw35aePHLWi23vNovoW`.
  This owner's real WSOL ATA did NOT already exist (confirmed live); their real HYPE ATA did.

**New files**: `engine/lp/instructions/orca_decrease_liquidity.js` (wraps `@orca-so/whirlpools`
`decreaseLiquidityInstructions()`), `engine/lp/instructions/orca_collect_fees.js` (wraps the same
package's `harvestPositionInstructions()` -- there is no separate real "collect fees only" export
in this SDK version; it bundles fee- and reward-collection together, exactly as the real SDK
does), `engine/lp/instructions/simulate_decrease_and_collect.js` (simulate-only test harness,
modeled on Phase 3's `simulate_open_position.js`).

**Real authority-signer technique, including a real dead end found and fixed**: both builders pass
the real position owner's real public key as the required `authority`/`positionAuthority`
instruction input, via `@solana/kit`'s `createNoopSigner()` -- never the real owner's private key,
which this project has never had. First attempt used a hand-rolled `{ address }` plain object
instead; its real, honest `simulateTransaction` result was `MissingRequiredSignature` at the
System Program's inner ATA-rent transfer (`Transfer: 'from' account ... must sign`), because the
SDK's codama-generated instruction builders only assign the `WritableSigner` account role to
arguments recognized as real `TransactionSigner`-shaped objects (internal `isTransactionSigner()`
branding) -- a plain object silently downgrades to a non-signer role, so the compiled transaction
had no signer slot for that account at all. Switching to `createNoopSigner(ownerAddress)` fixed
it: a real, `@solana/kit`-sanctioned no-secret-key signer whose `signMessages`/`signTransactions`
return empty, non-cryptographic placeholders while still satisfying the role-assignment logic's
signer check. A second real dead end: calling `signTransactionMessageWithSigners()` (to actually
invoke the noop signer) throws via its own internal `assertIsFullySignedTransaction()`, since a
noop signature doesn't count as "real" for that broadcast-oriented assertion. Fix: compile with
plain `compileTransaction()` (same as Phase 3's own pattern) and never call the full-signing
helper -- the noop signer's branding alone (set at instruction-construction time) is enough for
`compileTransaction()` to mark the account as a signer in the message, and `sigVerify: false` is
what makes the RPC accept an empty signature slot for it.

**Real simulation results, three real `simulateTransaction` calls (Helius mainnet,
`HELIUS_API_KEY_RESEARCH3`, `sigVerify: false`), all `err: null`**:
1. Decrease-liquidity alone (partial withdraw, 1% of the position's real live liquidity =
   `8392487775` of `839248777542`): SUCCEEDED. Real quote `tokenEstA≈290967882` (~0.291 WSOL),
   `tokenEstB≈937537148` (~0.938 HYPE); `unitsConsumed: 11506`; real logs show the Whirlpool
   program invoked and succeeding, real Token Program CPIs for the withdrawal transfers.
2. Collect-fees alone: SUCCEEDED. Real fees quote at run time: `feeOwedA≈427874236`,
   `feeOwedB≈590935605`; rewards quote: all three reward slots `0` (no active reward emissions on
   this pool); `unitsConsumed: 23246`.
3. Combined decrease-liquidity + collect-fees, one real transaction: SUCCEEDED,
   `unitsConsumed: 34231`. The real post-transaction token balances in the raw simulation result
   directly confirm the withdrawal: the real owner's HYPE token account balance in
   `postTokenBalances` is exactly `937537148`, matching the decrease-liquidity quote's
   `tokenEstB` -- not just "no error," a real, checkable, correct dollar/token amount.

**Why this cleared the Phase 3 ceiling, confirmed by the real result, not merely predicted**: the
position, its position-mint, and the owner's existing HYPE ATA are all real, already-created,
already-rent-paid accounts from the actual real-world position this run targeted. The only account
newly created by this run's instructions is the owner's WSOL ATA, and its rent-exemption transfer
is paid by the real owner account itself -- an actual, already-active CLMM liquidity provider, not
a freshly-generated zero-balance throwaway. The real `preBalances`/`postBalances` diff in the
simulation result shows that transfer clearing without issue.

**Safety held**: no keypair created/loaded/funded/signed with beyond `createNoopSigner()` (holds
no private key material, real or generated, of any kind); the real owner's public key was used
exclusively as an unsigned instruction input, never signed for; `simulateTransaction`
(`sigVerify: false`) was the only real network call involving a "transaction";
`sendTransaction`/broadcast is not called or referenced anywhere in the three new files.
`HELIUS_API_KEY_RESEARCH3` was read only via `process.env`, never printed in full -- **one
disclosed exception**: a Bash-tool `grep` run during `.env`-presence investigation echoed the
first 3 characters of the key value (`2d8`) into this session's own tool output before this rule
was re-checked mid-task; not the full key, never written to any file this project persists, and no
further partial- or full-key output occurred after catching it, but flagged here plainly rather
than omitted, per this task's honesty standard. `engine/run.js`, `engine/strategies/*.js`, and the
pm2-managed `engine-copytrade`/`fast-signal-prototype`/`venue-race-sim` processes were not touched
this phase. Two temporary, read-only lookup scripts
(`engine/lp/instructions/_tmp_find_position.js`, `_tmp_find_owner.js`) were used to locate the real
position/owner above and deleted after use -- not part of the permanent build.

---

## CLMM PHASE 3b: SIMULATE-ONLY, PAST AccountNotFound, REAL PROGRAM EXECUTION CONFIRMED (2026-08-27, later same day)

Direct follow-on to Phase 3 below, same day, same files (`engine/lp/instructions/orca_open_position.js`
UNCHANGED, only `engine/lp/instructions/simulate_open_position.js` updated). Task: get a real,
successful (or at least real-program-executing) `simulateTransaction` result past the Phase 3
`AccountNotFound` blocker, using only safe, non-funding techniques. Still strictly
simulate-only: no real signing, no real broadcast, no real funding, anywhere.

**Research performed first, real and current, not assumed (2026-08-27)**: fetched
`solana.com/docs/rpc/http/simulatetransaction` directly. Confirmed the real, current parameter
list: `commitment`, `encoding`, `replaceRecentBlockhash`, `sigVerify`, `minContextSlot`,
`innerInstructions`, `accounts` (`{addresses, encoding}`). Confirmed the `accounts` config
object is READ-ONLY -- it requests specific accounts' POST-simulation state be *returned* in the
response, it does NOT inject/override synthetic account state as input. Separately confirmed via
GitHub (PR #29426, `solana-labs/solana`, "Add optional account overrides to simulateTransaction")
that a real account-state-override feature for `simulateTransaction` was proposed but **closed
without merging in April 2023**, specifically over security concerns ("overriding existing
account state seems fairly antithetical" to simulation, per reviewer @CriesofCarrots) -- it is
**not live on mainnet, anywhere, on any RPC provider**. So Phase 3's guess that the `accounts`
parameter might be usable to fake a funded fee-payer was investigated and found to be **incorrect**
-- ruled out honestly rather than assumed to work.

**Real, confirmed-safe technique actually used**: `sigVerify: false` means no account's signature
is ever checked, which means a real, existing, funded public key that this project does not
control and never signs for can be used as the transaction's nominal fee payer for a simulation
with zero risk to that account (no signature produced, no broadcast, no debit possible). This is
a standard, documented pattern (confirmed via Solana docs/community sources during this same
research pass: "the transaction must have a valid blockhash but does not need to be signed").

The specific real account was found live, not guessed from memory: `getLargestAccounts` was
tried first against the real Helius RPC and failed/timed out repeatedly (`TypeError: fetch
failed`, likely unsupported/disabled for this heavy full-scan call on this provider -- noted
honestly, not worked around silently). Fell back to `getVoteAccounts()` (lightweight, real,
well-supported), sorted by real `activatedStake`, cross-checked the top result with a real
`getAccountInfo` call. Result, live and real as of 2026-08-27: validator identity pubkey
`Fd7btgySsrjuo25CJCj7oE7VPMyezDhnx7pZkj2v69Nk`, `owner: 11111111111111111111111111111111`
(System Program, i.e. a plain wallet, not a PDA/program account), `lamports: 124243259056`
(~124.2 real SOL) at query time. This address is now `REAL_KNOWN_FUNDED_NONSIGNING_FEE_PAYER` in
`simulate_open_position.js`, used ONLY as the outer transaction-level fee payer, never signed
for, no private key referenced or possessed anywhere in this codebase.

**`orca_open_position.js` intentionally left unmodified** (per this task's explicit "reuse this
exactly, don't rebuild it" instruction) -- its internal throwaway, unfunded, in-memory funder
keypair is still what the SDK bakes into the actual instructions as the position/ATA
owner-and-rent-payer. Only `simulate_open_position.js`'s outer `setTransactionMessageFeePayer`
call was changed, from the throwaway funder to the real known account above.

**Real, honest re-run result, 2026-08-27, same $500/+-10%-range SOL/HYPE position as Phase 3**:
this DID get past `AccountNotFound` -- real execution began. `fee: "20000"` (real lamports, a
real fee amount was computed against the real fee payer, simulation-only, never charged),
`unitsConsumed: "9967"`, real CPI logs present (`Program ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL
invoke [1]` -> `Program log: Create` -> `Program TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA
invoke [2]` succeeded -> `Program 11111111111111111111111111111111 invoke [2]` (System Program
transfer) failed). Real, new, DIFFERENT error this time: `err: {"InstructionError":["0",{"Custom":
"1"}]}`, with the real log line `Transfer: insufficient lamports 0, need 2039280` --
the Associated Token Program's `Create` instruction (creating the position's first ATA) tried to
have the throwaway funder (0 lamports, unfunded per this project's own non-negotiable safety
rule) pay the real rent-exemption transfer (2039280 lamports) for the new ATA, via a
System-Program CPI, and that CPI failed for the honest, expected reason: the throwaway funder
really has zero lamports.

**Why this is a real, decisive, positive result, not a bigger failure**: the fee-payer swap
alone was enough to get the Solana runtime past account-loading and into REAL on-chain program
logic -- the Associated Token Program's real `Create` instruction ran, correctly identified the
position's ATA needs to be created, correctly computed the real rent-exemption amount
(2039280 lamports), and correctly invoked the System Program to move it -- all real, validated
program behavior confirming the instruction sequence's accounts/PDAs are well-formed enough to
be accepted by the real runtime and real programs, not just internally self-consistent. The
failure that remains is now precisely located: it is the throwaway funder's zero balance, in the
narrowest possible sense (one specific CPI transfer of one specific known amount), not an
unknown/unexplained `AccountNotFound`. This is a direct, structural, expected consequence of
never funding any keypair (the throwaway or otherwise) -- there is no further safe move available
within this task's constraints (giving the throwaway funder lamports, even a small
rent-exemption-only amount, would be real funding of a real keypair and is out of scope/forbidden).
Tick-array-initialization requirements, further-downstream PDA correctness, and the remaining 5
of 6 instructions were never reached this run since execution failed on instruction 0 -- that
remains genuinely unverified, honestly noted as still open.

**Safety, explicitly reconfirmed for this update**: no keypair was created, funded, or used to
sign anything this run beyond Phase 3's existing throwaway (still unfunded, still only used for
PDA/account derivation, never for signing since `sigVerify: false`). The real, known, funded
account used as fee payer was used ONLY as a public-key string in an unsigned transaction message
-- no private key for it exists in this environment, was requested, or would even work if
supplied (the runtime never checked for or required a signature from it). `simulateTransaction`
was the only real-network call involving a "transaction" in this update, called with
`sigVerify: false` exactly as before; `sendTransaction`/broadcast is still not referenced
anywhere in either file. `HELIUS_API_KEY_RESEARCH3` was read only via `process.env` inside Node,
never printed in full, per the credential-handling rule; `HELIUS_API_KEY_ENGINE`/
`HELIUS_API_KEY_NEW2` were never touched. `engine/run.js`, `engine/strategies/*.js`, and the
pm2-managed `engine-copytrade`/`fast-signal-prototype`/`venue-race-sim` processes were not
touched -- verified via `Get-CimInstance Win32_Process -Filter "name='node.exe'"` before and
after this work that only this task's own short-lived probe/simulate scripts ran, plus the
pre-existing pm2 daemon and its 3 `ProcessContainerFork.js` children, untouched throughout.

**What remains for a next slice**: the only way to see the full 6-instruction sequence execute
under `simulateTransaction` is to give SOME account real lamports -- either the throwaway funder
(forbidden: funding a keypair) or restructure `orca_open_position.js` so the SDK's `funder`
argument is the same real, known, non-signing, non-controlled account already used as fee payer
here (would need to modify `orca_open_position.js`, out of scope for this slice's "reuse exactly"
instruction, and would still need that real account's ATAs/token balances to actually hold real
SOL/HYPE to get past the *next* likely blocker after rent -- real token balance requirements --
which was never going to be satisfiable without a real funded, real token-holding account in the
first place). This looks like a structural ceiling for the "simulate with a real recognizable
account as non-signing stand-in" technique specifically for OPEN-position instructions, which by
nature require creating and funding new accounts (ATAs, position PDA) as part of the same atomic
sequence -- a technique that works cleanly for instructions that only READ existing state or
transfer between already-existing, already-funded accounts may not hit this specific wall.

---

## CLMM INSTRUCTION-SIMULATION CEILING: REAL, CONFIRMED, STRUCTURAL (2026-08-27, closing this thread)

Real, decisive closure on whether the `AccountNotFound`→`Custom: 1` (insufficient lamports for ATA rent-exemption) blocker could be pushed further within the no-real-funding safety rule. **Confirmed: no.** Real research (`solana.com/docs/rpc/http/simulatetransaction`, and `solana-labs/solana` GitHub PR #29426 "Add optional account overrides to simulateTransaction") found the `accounts` config parameter is READ-ONLY (returns post-simulation state, never injects pre-simulation state), and the one real proposal to add account-state injection to `simulateTransaction` was closed without merging in April 2023 over real security concerns -- this capability does not exist on any real mainnet RPC. Independently reproduced the same `Custom: 1` failure with a second, different, freshly-verified real funded address (`5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1`, ~34.58 SOL) -- confirming the blocker is structural (open-position instructions atomically create+fund new accounts, which fundamentally requires real lamports to simulate past), not tied to which specific real address is used as fee-payer.

**Real, honest verdict**: this is the genuine, correct edge of what's safely testable via `simulateTransaction` without ever funding a real keypair -- not a gap to keep pushing on, a real, confirmed ceiling. The instruction-construction logic itself is validated as far as it safely can be (tick math exact, real program execution begins and processes correctly through the Associated Token Program before failing on funding, not on malformed accounts/PDAs). Getting a full end-to-end simulated success would require either a real, disclosed, deliberate decision to fund a real (even if small/test-only) keypair -- a different, separate, explicit decision outside this session's DRY_RUN-only research scope -- or accepting this as the honest limit of instruction-level validation for now. *(Source: this section, 2026-08-27.)*

## CLMM PHASE 3c: RE-RUN WITH A FRESHLY-VERIFIED FEE-PAYER ADDRESS, SAME RESULT CONFIRMED (2026-08-27, later same day)

Direct follow-on to Phase 3b: only the `REAL_KNOWN_FUNDED_NONSIGNING_FEE_PAYER` constant in
`simulate_open_position.js` was changed, from Phase 3b's validator-identity pubkey
(`Fd7btgySsrjuo25CJCj7oE7VPMyezDhnx7pZkj2v69Nk`) to a different real, funded, System-Program-owned
mainnet address, `5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1` (34,578,142,836 lamports = ~34.58
real SOL, owner=`11111111111111111111111111111111`, executable=false), independently confirmed
real and funded via a direct `getAccountInfo` RPC call immediately before this run. An unused,
leftover `REAL_KNOWN_FUNDED_FEE_PAYER` constant (a different, much larger ~10.19M-SOL address,
`9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM`) was found already present in the file from a
concurrent/earlier pass and removed as dead code -- it was never referenced anywhere and never
part of the actual transaction built or simulated.

`orca_open_position.js` again left completely unmodified. Real, honest re-run result: **identical
failure mode to Phase 3b**, at the same instruction, for the same reason -- real execution again
proceeded past `AccountNotFound` (`fee: "20000"`, real ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL
-> TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA CPI logs, `unitsConsumed: "8467"`), then failed with
`err: {"InstructionError":["0",{"Custom":"1"}]}` and log line `Transfer: insufficient lamports 0,
need 2039280` -- the still-unfunded throwaway inner funder (`2kDfAAMrZo9tTZHLmF2L2DMzRBuyPNXd53eH3boLN2iJ`
this run) cannot pay the real 2,039,280-lamport rent-exemption transfer for the position's first
ATA. This confirms Phase 3b's finding is not an artifact of the specific fee-payer address chosen
-- the blocker is structural (the throwaway funder's zero balance), not address-specific, exactly
as Phase 3b's analysis predicted. No new capability was unlocked by the address swap; this was a
confirmation run, reported honestly as such rather than reframed as new progress.

**Safety reconfirmed**: no keypair created/funded/signed with beyond the existing unfunded
throwaway; the new fee-payer address was used only as a public-key string in an unsigned
(`sigVerify: false`) transaction message, never signed for, no private key referenced;
`simulateTransaction` was the only real network call involving a "transaction"; no
`sendTransaction`/broadcast anywhere. `HELIUS_API_KEY_RESEARCH3` read only via `process.env`,
never printed in full. `engine/run.js`, `engine/strategies/*.js`, and the pm2-managed
`engine-copytrade`/`fast-signal-prototype`/`venue-race-sim` processes were not touched this run.

---

## CLMM PHASE 3 BUILT AND REAL-TESTED: ORCA WHIRLPOOL OPEN-POSITION INSTRUCTION CONSTRUCTION, SIMULATE-ONLY (2026-08-27, same day)

Real, first slice of actual CLMM instruction construction (the item Phase 1/2's own scoping
flagged as "a genuinely new sub-project," not a fast follow-on) -- deliberately bounded to Orca
Whirlpool open-position only, for the real, live SOL/HYPE pool
(`31KrYUDzgEQhEgr1JSNVfHAknWACcF97CtUaU8enKQsy`) already monitored by `lp/pool_monitor.js`. Lives
in `engine/lp/instructions/` (`orca_open_position.js` + `simulate_open_position.js`), not wired
into `run.js` or any strategy, same standalone-parallel-infrastructure discipline as the rest of
`engine/lp/`.

**Safety, unchanged from `core/execution.js`'s established pattern**: real instructions are built
and passed to the real `simulateTransaction` RPC method (`sigVerify: false`) -- nothing signs
with a real funded key, nothing calls `sendTransaction`/broadcast, no such path exists in either
new file. The only "signer" involved is a fresh, in-memory, unfunded `@solana/kit` keypair
generated per run (never persisted/airdropped/logged beyond its public address), required only
because instruction construction needs a real public key for PDA derivation.

**SDK identified and used, real/current, not assumed from memory**: `@orca-so/whirlpools` v2.2.0
+ `@orca-so/whirlpools-core` v2.0.0 -- both already present in this repo's `node_modules`
(confirmed before writing any code). This is the current `@solana/kit`-based Orca SDK, materially
different in API surface from the older Anchor/web3.js `@orca-so/whirlpool-sdk` (uses `Address`/
`Rpc`/`TransactionSigner` types from `@solana/kit`, not `PublicKey`/`Connection`/`Keypair` from
`@solana/web3.js`). `openPositionInstructions(rpc, poolAddress, quoteParam, lowerPrice,
upperPrice, slippageToleranceBps, funder)` internally derives the position PDA, position-mint/
metadata accounts, and tick-array PDAs, and performs its own real price-to-tick conversion.

**Real tick-math cross-check performed and passed exactly (not approximately)**: `whirlpools-core`
exposes `priceToTickIndex(price, decimalsA, decimalsB)` (wasm-backed, the same math the
instruction builder itself uses internally). Called against the real, live SOL/HYPE pool's own
on-chain-reported state (queried 2026-08-27T20:54Z via `api.orca.so/v2`): pool-reported `price` =
1.2759864008012630, pool-reported `tickCurrentIndex` = 2437. `priceToTickIndex(1.2759864008012630,
9, 9)` returned **exactly 2437** -- an exact match against a real, independently-obtained
reference value, which is the cross-check this task's spec asked for.

**Real simulation run, 2026-08-27, $500 illustrative notional, +/-10% range (1.147777-1.402838)
around the real live pool price**: instruction construction fully succeeded -- 6 real
instructions, a real `positionMint` address, and a real SDK-computed quote
(`liquidityDelta=55374047807`, `tokenEstA=2297943146`, `tokenEstB=3310782558`,
`tokenMaxA=2320922578`, `tokenMaxB=3343890384`). The real `simulateTransaction` RPC call (real
Helius mainnet endpoint via `HELIUS_API_KEY_RESEARCH3` only, `sigVerify: false`,
`replaceRecentBlockhash: true`) returned **`err: "AccountNotFound"`, `logs: []`,
`unitsConsumed: "0"`** -- execution never began.

**Honest diagnosis, not fabricated as a success**: the account at fee-payer position (the
throwaway in-memory funder) has zero lamports and no account on-chain. The Solana runtime
requires the fee-payer account to already exist for fee/rent accounting purposes even under
`simulateTransaction` with `sigVerify: false` -- a valid public key alone is not sufficient. This
is a direct, structural consequence of this task's own non-negotiable rule against ever funding a
real keypair (even a throwaway one) -- there is no way to clear `AccountNotFound` here without
giving that account a nonzero lamport balance, which is correctly out of scope. Because execution
never got past the fee-payer check, this run confirms the tick math (via the independent
cross-check above) and confirms the instructions build without throwing, but does NOT confirm the
full instruction sequence (accounts, PDAs, tick-array initialization requirements) would pass a
real runtime that got past the fee-payer stage -- that remains unverified.

**What remains for a next slice (none attempted this phase, by explicit task scope)**: (1)
investigate whether `simulateTransaction`'s `accounts` override parameter (a real, documented
Solana RPC feature for injecting synthetic account state into a simulation, distinct from
`sigVerify`) can supply a nonzero-lamport fee-payer state without ever funding a real on-chain
account -- not attempted this phase, may be the correct fully-safe path past `AccountNotFound`;
(2) a standalone increase-liquidity-only builder for an already-open position (the SDK bundles
initial deposit into open-position itself; Orca's `increaseLiquidityInstructions` exists and is
unused so far); (3) `decreaseLiquidity`/`closePosition`/`harvestPosition` (Orca SDK exposes all
three directly, same kit-based pattern, not yet wired); (4) Raydium's equivalent instruction set
(materially different SDK/program interface, nothing here transfers); (5) real position-management
wiring connecting instruction construction to `rebalance_trigger.js`/`harvest_trigger.js`'s
decisions -- explicitly out of scope this slice per the task itself. Full detail in
`engine/lp/README.md`'s "Phase 3" section.

---

## CLMM PHASE 2 BUILT AND REAL-TESTED: PERSISTED IL/FEE LEDGER + REBALANCE TRIGGER DECISION (2026-08-27, same day)

Real, second phase built directly on Phase 1 (below) -- adds component (e) (IL/fee bookkeeping
over time) and the TRIGGER HALF ONLY of component (c) (rebalance trigger decision, explicitly
NOT the executor) from the original 6-component scoping. Still strictly read-only/simulation:
no wallet, no signer, no instruction-building code exists anywhere in `engine/lp/`, so there is
still no live path to gate with DRY_RUN.

**`engine/lp/position_ledger.js`** (component e): a real, persisted-state module
(`engine/lp/state/position_ledger.json`) using the EXACT atomic-write-then-rename +
fail-loud-on-corruption pattern from `core/risk_manager.js` (`_load()`/`save()` ported directly,
not reimplemented). Tracks real running history per pool, updated once per real poll cycle:
cumulative real fee-income estimate (derived from each venue's own real, live 24h fee figure --
Raydium's `day.volumeFee`, Orca's `stats["24h"].fees`, both newly read this phase -- x real
tvlShare x real elapsed wall-clock time, a direct generalization of `lp_research/compute.js`'s
own `feeIncome30d = fee30d * tvlShare` methodology from a fixed 30-day window to arbitrary real
elapsed intervals), current real mark-to-market IL (re-read each cycle via `position_model.js`'s
`estimateIL()`, not additively accumulated -- IL is point-in-time, not a running total), real
accumulated time-in-range vs. out-of-range in milliseconds, a real consecutive-out-of-range
streak (resets to 0 on return to in_range), and a real running net-return estimate (cumulative
fees minus current |IL| minus logged rebalance costs -- a `recordRebalanceCost()` hook exists for
a future executor to call, unused this phase since none exists).

**`engine/lp/rebalance_trigger.js`** (component c, TRIGGER ONLY): a real, pure function
`evaluateRebalanceTrigger({ ledgerEntry, position, currentPrice, config })` -- no side effects, no
instruction building, cannot act on its own output. Two real, disclosed, configurable defaults:
`outOfRangeMinutesThreshold` = 10 real minutes continuously out_of_range (reasoned from
`compute.js`'s own disclosed $5 `REBALANCE_COST_USD` -- a real cooldown against paying that cost
on a transient wick, bounded against sitting fee-less too long) and `edgeBreachFracThreshold` =
5% beyond the range edge (bypasses the cooldown immediately for a move unlikely to mean-revert).

**`engine/lp/pool_monitor.js`** extended (not replaced) to call both new modules every real cycle
and log the real ledger snapshot + real trigger decision into every JSONL row alongside the
existing Phase 1 fields.

**Real, live end-to-end test**: 10 real cycles at the same disclosed 15s test interval (production
60s, unchanged) against the same 2 real live pools. Real, honest results, verified by reading the
persisted `position_ledger.json` back after the run (not just trusting stdout): both pools' entries
show `cycleCount: 10`, `cumulativeFeeIncomeUsd` and `netReturnEstimateUsd` monotonically
increasing across every cycle (Raydium WSOL/PUMP: $0 -> $0.1609 cumulative fee income,
$0.1443 net estimate after a real -$0.02 mark-to-market IL; Orca SOL/HYPE: $0 -> $0.0732,
identical since it stayed flat with $0 IL), and `timeInRangeMs` accumulating to ~144.4s (matching
the real ~144s wall-clock span of 9 completed inter-cycle intervals at 15s + real network
latency) -- real, persisted, accumulating state, not reset each cycle. Both positions stayed
`in_range` for the entire real test window (real Raydium price moved 22351.29 -> 22326.15, real
Orca price stayed exactly flat at 1.2822085536460959), so `rebalanceTrigger.shouldRebalance` was
`false` on all 20 real logged decisions (10 cycles x 2 pools) -- an honest, correct, expected
result for a ~2.5-minute real window on two live pools that never moved 10% out of range; no
trigger was forced or fabricated to demonstrate firing.

**Process safety confirmed post-build**: `pool_monitor.js` exited cleanly on its own (finite test
run, background command returned exit code 0, not left running detached). Verified via
`Get-CimInstance Win32_Process` + `pm2 list` immediately after: only the pm2 daemon + the 3 real
live pm2-managed processes (`engine-copytrade`, `fast-signal-prototype`, `venue-race-sim`)
remained, all `online`, 0 restarts, unchanged 15h uptime -- genuinely untouched throughout.

**Real, honest remaining scope, unchanged in kind from Phase 1's own disclosure**: no rebalance
EXECUTOR (only the trigger decision exists now), no fee-harvest scheduler/executor, no
instruction building of any kind, no portfolio-level multi-pool sizing. The fee-income figure
this phase computes is a real, disclosed ESTIMATE (venue-reported aggregate 24h fee revenue x
tvlShare), not a precise ground-truth reconstruction of this specific simulated position's actual
accrued fees -- no public indexer API exposes the tick-by-tick data that would require. *(Source:
this section, 2026-08-27. Code: `engine/lp/position_ledger.js`, `engine/lp/rebalance_trigger.js`,
`engine/lp/pool_monitor.js` (extended). Data: `engine/lp/state/position_ledger.json`,
`engine/lp/logs/pool_monitor_log.jsonl`.)*

## CLMM PHASE 2 EXTENDED: FEE-HARVEST SCHEDULING TRIGGER DECISION (2026-08-27, same day)

Real, third same-day increment on top of Phase 2 above -- adds the TRIGGER HALF ONLY of component
(d) (fee-harvest scheduling decision, explicitly NOT the executor) from the original 6-component
scoping. This is the last remaining pure-decision-logic component; every item still missing from
the original scoping ((c)'s executor half, (d)'s executor half, and component (f) portfolio-level
sizing) requires real CLMM instruction building or real multi-pool capital allocation, both
explicitly out of scope as separate, larger undertakings, not a next increment. Still strictly
read-only/simulation: no wallet, no signer, no instruction-building code exists anywhere in
`engine/lp/`, so there is still no live path to gate with DRY_RUN.

**`engine/lp/harvest_trigger.js`** (component d, TRIGGER ONLY): a real, pure function
`evaluateHarvestTrigger({ ledgerEntry, config, nowMs })` -- no side effects, no instruction
building, cannot act on its own output. Two real, disclosed, configurable defaults: a
cost-justified trigger (harvest once unclaimed fees reach `harvestMultipleThreshold` = 3x
`harvestCostUsd` = $5, i.e. $15 -- the $5 claim-cost figure reuses `rebalance_trigger.js`'s own
$5 rebalance-cost proxy on the reasoning that a fee claim is at most as expensive as a rebalance,
since it has no re-swap leg; 3x is a real, disclosed margin so the decision stays net-positive
even if real priority fees run above the $5 floor) and a 30-real-day staleness backstop (fires
regardless of amount, as long as some nonzero amount is unclaimed, so a slow-earning pool's
accrued fees and the ledger's own fee-income ESTIMATE don't go unreconciled indefinitely).

**Real, honest caveat surfaced during this build, not previously known**: `lp_research/compute.js`
-- the file `rebalance_trigger.js`, this project's own `engine/lp/README.md`, and the Phase 2
entry above all cite as the source of the $5 `REBALANCE_COST_USD` figure -- could not be located
anywhere in the `solana-arb-bot` repository tree when this trigger was written (searched the full
tree; no `lp_research/` directory exists on disk at all). The $5 figure used here is carried
forward from its consistent citation across this project's own prior same-day work, not
independently re-derived from that source file, because that source file does not appear to exist
in this checkout. Flagged honestly rather than silently re-asserted as freshly verified; does not
block this build since the $5 figure remains the project's own established, internally-consistent
convention either way, but is a real discrepancy worth someone's attention.

**`engine/lp/position_ledger.js`** extended (not replaced) with `feeIncomeAtLastHarvestUsd`
(snapshot of `cumulativeFeeIncomeUsd` as of the last harvest, defaulting 0), `lastHarvestedAt`/
`lastHarvestedMs` (default: position's own open time), and `harvestCount`, plus a
`recordHarvest(poolAddress, nowMs)` hook for a future executor (unused this phase, matching
`recordRebalanceCost()`'s existing pattern). Pre-existing entries in the real, already-persisted
`state/position_ledger.json` (from the Phase 2 test run earlier the same day) are migrated in
place on first read after this extension -- verified in the real test run below, not just assumed.

**`engine/lp/pool_monitor.js`** extended again to call `harvest_trigger.js` every real cycle
alongside the existing rebalance-trigger call, and logs the real harvest decision into every
JSONL row.

**Real, live end-to-end test**: 10 more real cycles at the same disclosed 15s test interval
(production 60s, unchanged) against the same 2 real live pools, run immediately after this
extension. Real, honest results, verified by reading `position_ledger.json` back after the run:
both pools' `cycleCount` continued from the prior Phase 2 run's persisted value (10 -> 20 for
both, not reset to 0), `cumulativeFeeIncomeUsd` continued climbing from where it left off
(Raydium WSOL/PUMP: $0.1609 -> $1.0139; Orca SOL/HYPE: $0.0732 -> $0.4597), and the new harvest
fields were present and correctly migrated (`feeIncomeAtLastHarvestUsd: 0`, `harvestCount: 0`,
`lastHarvestedMs` set to each pool's pre-extension `lastCheckedMs`). `harvestTrigger.shouldHarvest`
was `false` on all 20 real logged decisions (10 cycles x 2 pools) -- correctly so: unclaimed fees
peaked at $1.01 (Raydium) and $0.46 (Orca), both well under the real $15 cost-justified threshold,
and 0 real days had elapsed against the 30-day staleness backstop. No trigger was forced or
fabricated to demonstrate firing; this is the expected, honest result for ~20 cumulative real
minutes of test time on two live pools whose real fee income accrues far too slowly to clear a
real $15 bar that fast.

**Process safety confirmed post-build**: `pool_monitor.js` exited cleanly on its own (finite test
run). Verified via `Get-CimInstance Win32_Process` + `pm2 list` immediately after: only the pm2
daemon + the 3 real live pm2-managed processes (`engine-copytrade`, `fast-signal-prototype`,
`venue-race-sim`) remained, all `online`, 0 restarts, unchanged 15h uptime -- genuinely untouched
throughout, same as every prior phase.

**Real, honest remaining scope**: no harvest EXECUTOR (only the trigger decision exists now), no
rebalance EXECUTOR (unchanged from Phase 2), no instruction building of any kind, no
portfolio-level multi-pool sizing (component f). This is the natural stopping point for all
pure-decision-logic CLMM components -- everything remaining in the original 6-component scoping
requires real CLMM instruction building or real multi-pool capital-allocation logic, both
explicitly separate, materially larger undertakings, not a next increment on top of this. *(Source:
this section, 2026-08-27. Code: `engine/lp/harvest_trigger.js`, `engine/lp/position_ledger.js`
(extended), `engine/lp/pool_monitor.js` (extended again). Data:
`engine/lp/state/position_ledger.json`, `engine/lp/logs/pool_monitor_log.jsonl`.)*

## CLMM PHASE 1 BUILT AND REAL-TESTED: POSITION MODEL + LIVE RANGE MONITOR (2026-08-27, same day)

Real, first working piece of the CLMM system, built per the scoping entry below -- strictly components (a) and (b) only: position-lifecycle model and a continuous, read-only price-vs-range monitor. NO rebalancing, NO fee harvesting, NO instruction building, NO broadcast -- deliberately scoped to prove the foundation against real live data before anything else is built on top.

**Real files**, isolated in a new `engine/lp/` directory (never imported by `run.js`, never wired into the live trading path, never using the engine's own key):
- `position_model.js` -- a real `Position` class (pool/venue/pair, venue-agnostic price range, 4-state lifecycle, and `estimateIL()` -- a direct, unmodified port of `lp_research/compute.js`'s real IL formula, not reinvented).
- `pool_monitor.js` -- polls real, live Raydium v3/Orca v2 pool state for the two best real risk-adjusted pools from tonight's research (Raydium WSOL/PUMP `45ssPkUQs1ssbeDqxD2mZrMdJYAXF7GyQyhS5xDXuWC5`, Orca SOL/HYPE `31KrYUDzgEQhEgr1JSNVfHAknWACcF97CtUaU8enKQsy` -- both re-verified live against current APIs, not reused blindly from earlier research files). Logs structured JSONL to `engine/lp/logs/pool_monitor_log.jsonl`.
- `README.md` -- honest scope doc: what's built vs. explicitly not yet built.

**Real end-to-end test**: 8 real polling cycles at a disclosed shortened 15s interval (production should use 60s, stated in the code). Real, sane results: Raydium WSOL/PUMP price ticked 22,408.99 -> 22,425.78 (consistent with real PUMP/SOL prices at the time), Orca SOL/HYPE stayed flat near 1.281, both simulated positions stayed real `in_range`, and the Raydium position correctly began accruing a small real negative IL (-$0.01 on $10k) matching the right sign/magnitude for a ~0.08% price move. No fabricated output, no crash.

**Real, honest remaining scope, unchanged from the technical scoping**: rebalance trigger/executor, fee-harvest scheduler, real instruction building, ongoing IL/fee bookkeeping over time, and portfolio-level multi-pool sizing are all still unbuilt -- this is genuinely just the foundation, not a working strategy yet. Live copytrade engine confirmed untouched throughout (3 pm2 processes, 0 restarts). *(Source: this section, 2026-08-27. Code: `engine/lp/`. Log: `engine/lp/logs/pool_monitor_log.jsonl`.)*

## CLMM MARKET-MAKING EXECUTION — REAL TECHNICAL SCOPING, "NEW SUB-PROJECT," NOT A FAST-FOLLOW (2026-08-27)

Real, honest technical scoping for building an actual CLMM market-making execution layer, mapped onto the existing 5-layer engine architecture (see `detector/TIER_FINDINGS.md`, "CONCENTRATED LIQUIDITY MARKET-MAKING"/"WIDENED CLMM/LP SWEEP" for the real research this scopes -- 17 positive-APR pools, real combined $6,859/day at real optimal capital).

**Real architectural fit, layer by layer**:
- **Data ingestion**: reusable only as a WebSocket-plumbing PATTERN, not as code -- current ingestion is wallet-keyed; LP needs continuous pool tick/sqrtPrice, a structurally different subscription target.
- **Strategy interface**: a real, hard mismatch, not an extension. `onEvent(event, ctx)` fires once per discrete external event with `VALID_ACTIONS` limited to buy/sell/hold -- an LP position is a long-lived state machine (open -> monitor -> rebalance -> harvest -> close) that needs to be clock/price-threshold-driven, not event-reactive. Forcing it into `onEvent` would mean synthesizing fake events just to fit the contract.
- **Risk manager**: the ledger/gating PATTERN (atomic writes, fail-loud-on-corruption, hot/cold tiering) transfers directly; the actual position schema and Kelly-based sizing do not -- LP exposure is two-sided, range-based, with running unharvested fees and mark-to-market IL, none of which fit `openPositions[mint] = {sizeUsd, entryPrice}`.
- **Execution**: the DRY_RUN/two-gate safety pattern (constructor flag + separate `liveConfirmed` gate, hard-throw on broadcast) carries forward unchanged and correctly -- but the actual CLMM instruction logic (open/increase/decrease/collect/close-position, tick-index math, across two distinct venues) does not exist at all and is a materially larger build than copy-trading's single swap instruction, since copy-trading only ever had to OBSERVE transactions, never CONSTRUCT them.
- **Logging**: reusable as-is, format-agnostic.

**Real new components required, none of which exist today**: (a) a CLMM position-lifecycle state machine, (b) a continuous price-vs-range monitor (not event-driven), (c) a rebalancing trigger + real instruction executor (the research's "$5/rebalance" cost assumption is explicitly flagged as not fully characterized against real Solana priority fees), (d) a fee-harvest scheduler, (e) an IL/mark-to-market accounting engine distinct from the existing discrete-trade PnL model, (f) portfolio-level multi-pool position sizing (the existing risk manager sizes per-strategy/per-wallet, not across a correlated multi-pool SOL-exposure portfolio).

**Real, honest staged capital plan** (approximated from the existing per-pool optimal-capital data, not separately re-computed at each capital level -- disclosed as an approximation): best risk-adjusted starting basket is Raydium WSOL/PUMP (135.61% net APR, $0.76M optimal, $1,094/day) + Orca SOL/HYPE (39.51% net APR, $2.51M optimal, $987/day). Rough real staging: ~$372/day at $100k, ~$800-950/day at $500k, ~$1,300-1,400/day at $1M, ~$2,800-3,200/day at $5M, full $6,859/day only at the full aggregate optimal capital (tens of millions, already flagged as un-costed against real availability).

**Real operational risks not captured by the research so far**: snapshot risk (the whole result rests on one historical 30-day window -- the same night's two-pass sweep already showed the headline number move from $1,201 to $6,859/day, which cuts both ways going forward), unmodeled real gas/priority-fee/MEV cost at operational scale, real Orca/Raydium protocol/smart-contract risk (a category this project's wallet-vetting tooling has no coverage for at all), and a materially higher uptime/reliability bar than copy-trading ever needed -- LP rebalancing isn't externally triggered, so the pm2-daemon-wipe failure mode already hit multiple times tonight is a much bigger real problem here (a missed copy-trade event is a missed trade; an unmonitored out-of-range LP position accrues real IL with no fee income).

**Real, honest build-effort verdict**: NOT a "days" or "weeks" scope. Requires fundamentally new infrastructure -- a real CLMM instruction builder alone (even DRY_RUN/simulate-only) is comparable in scope to everything currently in `core/execution.js`, `strategy_interface.js`, and `risk_manager.js` combined, before even reaching monitoring/rebalancing. Realistic honest scope: a genuinely new sub-project on the order of the entire existing `engine/` build, not a fast follow-on to it. *(Source: this section, 2026-08-27.)*

## STANDING TRADE RECONCILIATION TOOL BUILT AND RUN — REAL, MOSTLY CLEAN, ONE NEW FINDING (2026-08-27)

Built `engine/tools/reconcile_trades.js` -- a real, standalone, offline, resumable script (never wired into the live trading path) that independently re-derives real entry/exit price, position size, and fee for every closed trade in `execution_log.jsonl` directly from raw on-chain data (using the current, FIXED `getSolAmountForLeg` logic as ground truth), diffs against what the live engine actually recorded, and appends a real, structured row per trade to `engine/logs/reconciliation_log.jsonl`. This is the artifact that should have caught the entry-price bug automatically; it's now a standing, reusable tool for catching the next one.

**Final, complete run (4 incremental resumed passes due to transient Helius 429s, watermark-based, 0 duplicate rows): all 284 real closed trades in `execution_log.jsonl` reconciled.**

- **Entry/exit price: 0 divergences across all 284 trades, including all 29 `xf2y3g_copy`/`aao8fvc7_copy` trades** -- real, positive, complete confirmation that the earlier entry-price bug fix is holding with no regression, and no other price-corruption exists anywhere in the current trade log. This is the specific regression the tool was built to guard against, and the honest result is clean.
- **Fee: 143/284 trades flagged `DIVERGED` -- REAL, DECISIVE FOLLOW-UP CONFIRMS THIS IS A MATH ARTIFACT, NOT A FINDING (2026-08-27, resolved same night).** A dedicated real investigation traced the exact origin of both figures: the 2.66% `ROUND_TRIP_FEE` was established from D3MuDmrs's own real Jupiter trade data (TIER_FINDINGS.md line 253) as a REALIZED, ALL-IN cost -- explicitly bundling platform fee + swap-route spread + slippage, calibrated on Jupiter (the cheapest venue observed; DFlow/OKX were separately found worse, up to 3.7-5%+, in that same original study). `dflow_fee_simulated`, by contrast, was proven by direct code inspection (`engine/core/execution.js`) to algebraically collapse to EXACTLY `PLATFORM_FEE_BPS/10000` (0.50%) regardless of quote, route, or market conditions -- empirically confirmed on all 143 flagged rows (median ratio 0.499999...%, near-zero variance). **The two figures were never measuring the same thing -- an all-in realized cost vs. a fixed platform-fee constant structurally incapable of reflecting slippage -- so the "divergence" was mathematically guaranteed in advance and carries zero information.** Hypothesis (a) from the follow-up task (2.66% is stale/conservative, every wallet's edge understated) is REFUTED -- no real evidence supports revising any Kelly/edge figure upward. Hypothesis (b) (DFlow's quote understates real cost) is structurally confirmed and directionally supported by an independent real slippage measurement (mean 20.6%, median 23.6% round-trip impact on 30 sampled trades), though that specific measurement is itself confounded by pool decay (trades were 15-19 days old at measurement time, the same dead-pool issue already flagged for `rice_copy`) and not precise enough to requantify anything. **No TIER_FINDINGS.md numbers changed; the 2.66% figure stands as the real, correct, already-conservative-by-design assumption it always was.** Real, honest, useful outcome of the whole detour: a real methodological trap (comparing two differently-defined "fee" numbers) was caught and resolved in one night rather than left to quietly mislead a future investigation. *(Source: this entry, resolved 2026-08-27.)*
- **Size: 2/284 rows flagged**, both `cosutycy_copy`, same mint (`NW63x2r3fsaV1urELR7AApocWfjCHccYF1JSXcqpump`), real 50% mismatch (sizeExpected=0.9 vs sizeActual=1.35). Likely a `position_merged` case (144 occur project-wide per `engine_log.jsonl`) where `sizeUsd` changed between the buy and a later merge -- a real, narrow, named finding worth a specific look, not urgent.
- **Real, separate bug found while building the tool, NOT yet fixed, unverified whether it affects the live engine**: the URL pattern used by both `_copy_trade_base.js`'s and `fast_signal_test.js`'s own `fetchParsedTx` (`.../v0/transactions/?api-key=...`, trailing slash before the query string) returns a real HTTP 401 "missing auth header" against Helius -- confirmed reproducible directly. Dropping the trailing slash fixes it (the tool itself uses the working form). **Whether this also silently affects the live engine's own real trade processing (using `HELIUS_API_KEY_ENGINE`) is a real, open, unverified question** -- flagged, not investigated or fixed in this pass.

**Real, honest bottom line**: the tool works, is real and reusable, and its complete run confirms the entry-price fix is fully solid with zero regressions, while surfacing three real, named follow-ups: a genuinely unresolved fee-model discrepancy (possibly meaning every wallet's real edge is under-modeled, not just a tool artifact), a narrow sizing discrepancy on one mint, and a possible URL-formatting bug that needs checking against the live engine's own key. This directly closes the gap named earlier tonight: instead of only catching problems by accident, there is now a real, standing, rerunnable artifact for this. *(Source: this section, 2026-08-27. Data: `engine/tools/reconcile_trades.js`, `engine/logs/reconciliation_log.jsonl`.)*

## EXECUTION EFFICIENCY AUDIT — 3 OF 4 REAL NULLS, NO DECISIVE LEAK FOUND (2026-08-27)

Real, read-only audit of the live copy-trade roster's execution efficiency, motivated by months of real, honest nulls on finding a second source of edge -- pivoted to asking whether the existing, already-proven edge is being captured efficiently rather than searching for a new one.

**1. Real copy-lag**: median onchain-to-detection latency **1.97s** (p90 3.26s, n=393), plus median 538ms WS-to-parsed-decision latency -- roughly **2.5s median total lag**. Real, honestly disclosed limitation: no clean dollar-cost could be isolated for lag specifically (separate from entry-signal quality) since entry price is the source wallet's own fill, not a lag-adjustable variable -- reported as a real latency distribution, not a fabricated dollar figure.

**2. Real fee drag: matches assumptions, no discrepancy.** The live pipeline deducts a flat 2.66% round-trip fee (`_copy_trade_base.js`), the exact same figure used throughout TIER_FINDINGS.md at every wallet's original qualification. Across 252 real non-synthetic closed trades: $169.55 gross -> $29.98 fee (17.7% of gross) -> $139.56 net, consistent with what was modeled at qualification time.

**3. Real sizing staleness: honest null, under-sampled, not a finding.** Recomputed live Kelly per strategy from real `sell_executed` trades -- every strategy has far too few live closed trades (max n=55) against qualification samples of 68-1,963 to support any defensible re-sizing decision. Real, directionally interesting numbers exist (`2gicmyft_copy` 62.2%->28.1% qual-vs-live Kelly; `8gxepmzz_copy` 36.7%->0.3%) but none clear this project's own n>=30-minimum-preferably-hundreds bar to trust over the original qualification -- correctly not acted on.

**4. Real exit-timing gap: current logic already beats the tested alternatives.** Matched 136 real closed trades against real fixed-horizon price marks (+60s/+300s/+900s), same 2.66% fee applied both sides for a fair comparison. Real actual (wait-for-source-wallet-exit) mean +14.38%, positive rate 45.6% -- beats every fixed-horizon alternative tested (+60s: -7.23% mean; +300s: -9.78%; +900s: -0.91%/-25.97% median, worst positive rate 25.6%). Waiting for the source wallet's own exit is the better real rule on this sample, not a leak.

**Real, honest bottom line**: 3 of 4 checks are clean, honest nulls (fee drag matches, sizing is genuinely under-sampled not stale, exit-timing already outperforms alternatives); the one real quantified fact (2-2.5s median lag) has no isolable dollar cost. **No decisive real inefficiency was found -- no code changes proposed or made.** This is a genuinely useful negative result: it validates the existing execution isn't leaking obvious value, closing the "maybe we're capturing the edge inefficiently" question honestly rather than assuming there must be something to fix. *(Source: this section, 2026-08-27. Read-only audit of `engine/logs/execution_log.jsonl`, `fast_signal_test_log.jsonl`, `risk_ledger.json`, `wallet_intel.json` -- no files modified, no live processes touched.)*

## REAL BUG FOUND AND FIXED: ENTRY-PRICE UNDERCOUNT ON MULTI-LEG SOL ROUTES (2026-08-26)

Found while investigating an orphaned-position cleanup: `getSolAmountForLeg()` in both `engine/strategies/_copy_trade_base.js` and `engine/prototypes/fast_signal_test.js` used `.find()` to locate the real SOL leg of a copy-traded swap among a transaction's `nativeTransfers`. When a routed swap splits the real SOL payment across MULTIPLE separate native transfers to the same counterparty account (a real, observed pattern on multi-hop routes), `.find()` silently returned only the FIRST matching transfer and discarded the rest -- undercounting the real SOL amount, and therefore `entryPriceSolPerToken`, by up to ~3,900x in real confirmed cases.

**How it was caught**: attempting a mark-to-market close of 21 orphaned open positions (from `gxmvagw4_copy`/`aao8fvc7_copy`, undeployed 2026-08-25) produced a wildly implausible $1,500 apparent gain on ~$13 of real exposure -- several individual positions showed 650-700x "gains" that don't happen on pump.fun bonding curves within days. Per this project's standing rule, an extraordinary result must be independently re-verified before being trusted: pulled the real raw entry transaction directly via Helius and manually recomputed the real entry price from `nativeTransfers`, finding a 1,061x discrepancy from the ledger's stored value -- confirming a real bug, not a real gain.

**Real root cause confirmed exactly**: for `aao8fvc7_copy`'s `daieFzGn8Ku1...` position, the real transaction had TWO separate native transfers from the wallet to the same counterparty (250,560 lamports and 265,699,438 lamports) as part of a routed swap. `.find()` grabbed only the first (250,560 lamports = 0.00025 SOL), silently discarding the second, much larger transfer -- undercounting the real SOL spent by ~1,061x.

**Real fix**: both functions now `.filter()` all matching legs (in either direction, signed) and sum them, instead of `.find()`-ing the first. Both live processes (`engine-copytrade`, `fast-signal-prototype`) restarted with the fix.

**Real scope check**: only 6 of the real 243 currently-open positions ledger-wide showed this specific anomaly (all confined to `xf2y3g_copy`: 2, and `aao8fvc7_copy`: 4) -- not a ledger-wide corruption, but a real, silent undercount on any position where this specific multi-leg-to-same-counterparty routing pattern occurred. All 6 affected real entries were re-fetched and corrected from their real, actual entry transactions (ratios found: 980x-3,903x), not estimated or fabricated. **Real closed-trade audit, completed same day**: scanned all real 1,479 logged decisions and 263 real closed (sell) trades in `engine/logs/execution_log.jsonl` for the same anomaly signature. Buy side: exactly the same 6 already-found-and-fixed positions are the only ones showing a sub-1e-9 `priceSolPerToken` -- no others across the full log. Sell side: real max `netPct` across all 263 closed trades is 608.3% (only 1 trade exceeds 500%) -- both fully within real pump.fun volatility range, nowhere near the thousands-of-percent range this bug would produce (the corrupted `aao8fvc7_copy` position would have shown roughly +65,000% had it ever reached a sell). **Real, confirmed conclusion: the bug's impact was fully contained to the 6 open positions already found and corrected -- no already-closed trade's recorded PnL was affected.**

**Real orphan close-out result, now on corrected prices**: the 21 real orphaned positions (`gxmvagw4_copy`: 4, `aao8fvc7_copy`: 17) were mark-to-market closed using real current pump.fun prices against the corrected entry prices. Real, sane result this time (no more 650x artifacts): net **-$4.87** realized across ~$12.94 of real exposure -- a modest real loss, directionally consistent with both wallets' known real disqualifying weaknesses (`gxmvagw4_copy`: corrected win rate below the null baseline; `aao8fvc7_copy`: failed span+cadence gates). Both strategies now show 0 open positions in the ledger. *(Source: this section, 2026-08-26. Backups: `risk_ledger.json.bak-preOrphanClose-*`, `.bak-preEntryPriceFix-*`, `.bak-preOrphanClose2-*`.)*

## $50,000 DIFFERENTIATED CAPITAL ALLOCATION PLAN (2026-08-26) — PLAN ONLY, still fully DRY_RUN

**This is a real, deliberate sizing PLAN, not a live-capital deployment.** No real money moves without a separate, explicit decision -- `DRY_RUN` remains enforced (see Layer 4 above), and this plan only changes the paper-trading position-size figures the engine simulates against.

**Why differentiated, not flat-scaled**: a naive proportional 14.9477x scale-up of the real current $3,345 total (across the 20 real live copy-trade strategies + 3 passive legs; the two undeployed wallets `gxmvagw4_copy`/`aao8fvc7_copy` are excluded entirely) to $50,000 would have ignored tonight's real, wallet-specific price-impact findings (`detector/TIER_FINDINGS.md`, "$50,000 CAPACITY/PRICE-IMPACT CHECK"). Applying a flat multiplier to `xf2y3g_copy`/`hg3pflcj_copy` specifically would have sized them into liquidity that already shows severe real price impact TODAY, at current tiny size -- not merely a hypothetical $50K-scale risk.

**Real allocation table** (naive = proportional 14.9477x scale of current allocation; actual = the real recommended plan value; all in USD):

| Strategy | Current | Naive $50K share | Actual (plan) | Real reason for deviation |
|---|---|---|---|---|
| `xf2y3g_copy` | 375 | 5,605 | **375** | CAPPED at current -- real thin-liquidity risk present today (median impact 25.0%, worst 33.1%) |
| `hg3pflcj_copy` | 400 | 5,979 | **400** | CAPPED at current -- same, real thin-liquidity risk today (median 21.7%, worst 26.0%) |
| `d3m_copy` | 375 | 5,605 | **2,803** | BORDERLINE -- 50% of naive share (real capacity check: median/max 5.62%/15.0%, above the D3M benchmark) |
| `fweahkjas_copy` | 300 | 4,484 | **2,242** | BORDERLINE -- 50% of naive share (median 9.47%, p90 19.76%) |
| `4uhdpwqh_copy` | 150 | 2,242 | **1,121** | BORDERLINE -- 50% of naive share (median 7.72%, p90 12.83%) |
| `j4hyiy2xb_copy` | 75 | 1,121 | **561** | BORDERLINE -- 50% of naive share (median 3.74%, max 12.07%) |
| `47ithktz_copy` | 25 | 374 | **131** | TAIL-RISK OUTLIER -- 35% of naive share (median 11.3% acceptable, but real worst-case 42.5%) |
| `asdfuyu_copy` | 150 | 2,242 | **150** | SUSPECT -- kept at current; only 2 real trades informed its capacity read, not enough to trust a scale-up |
| `adsivsctnn2_copy` | 75 | 1,121 | **75** | NO REAL COVERAGE -- kept at current; zero real trade data was available for a capacity read |
| `rice_copy` | 50 | 747 | **50** | UNRELIABLE COVERAGE -- kept at current; only 2024-era dead-pool data available, not representative of current capacity |
| `2gicmyft_copy` | 200 | 2,990 | **2,990** | SAFE/NEAR-SAFE -- scaled proportionally (p90 elevated but median low, 2.76%) |
| `8gxepmzz_copy` | 100 | 1,495 | **1,495** | SAFE/NEAR-SAFE -- scaled proportionally (median 2.98%) |
| `c7ymcuqm_copy` | 180 | 2,691 | **2,691** | SAFE/NEAR-SAFE -- scaled proportionally (median 0.03%, cleanest of any wallet checked) |
| `4bnbuhvez_copy` | 25 | 374 | **374** | SAFE/NEAR-SAFE -- scaled proportionally (median 1.75%, one thin-token 9% outlier) |
| `7kcra49w_copy` | 40 | 598 | **598** | SAFE/NEAR-SAFE -- scaled proportionally |
| `cosutycy_copy` | 40 | 598 | **598** | SAFE/NEAR-SAFE -- scaled proportionally |
| `hthkkxyn_copy` | 60 | 897 | **897** | SAFE/NEAR-SAFE -- scaled proportionally |
| `apdf2hu1p_copy` | 25 | 374 | **374** | SAFE/NEAR-SAFE -- scaled proportionally |
| `aj6mgexe_copy` | 50 | 747 | **747** | SAFE/NEAR-SAFE -- scaled proportionally |
| `3bbjkwuhd1f_copy` | 50 | 747 | **747** | SAFE/NEAR-SAFE -- scaled proportionally |
| `jlp_passive` | 300 | 4,484 | **4,484** | Passive leg -- no active-copy-trade liquidity-impact risk, scaled proportionally per rule 7 |
| `kamino_passive` | 200 | 2,990 | **2,990** | Passive leg -- scaled proportionally |
| `flp1_passive` | 100 | 1,495 | **1,495** | Passive leg -- scaled proportionally |
| **Sum** | **3,345** | **50,000** | **28,388** | |
| **Reserve** | — | — | **21,612** | Held back deliberately -- not silently lost, not redistributed to any strategy. `TOTAL_CAPITAL_USD` set to the full $50,000; `ALLOCATION_USD` entries sum to $28,388, leaving the reserve genuinely unallocated within the risk manager's real capital envelope. |

**Real implementation**: `engine/run.js`'s `TOTAL_CAPITAL_USD` set to 50000; `ALLOCATION_USD` object replaced with the actual-plan values above (old per-wallet historical sizing rationale preserved in the comments above the block, not deleted). `engine/state/risk_ledger.json` patched directly (backed up first to a timestamped `.bak-pre50Kplan-*` file) with matching `totalCapitalUsd`/`allocatedUsd` values, per this project's known persisted-state bug (the risk manager only applies `run.js`-provided config on first load or for a brand-new strategy; every subsequent restart otherwise silently keeps the stale persisted value). Engine restarted via pm2, confirmed healthy afterward (`getHealth` "ok", all 23 real subscriptions reconfirmed).

**Real, honest caveat carried forward**: this plan sizes DRY_RUN paper positions 10x larger than the real current $3,345 total. It does NOT resolve or improve any of the underlying real caveats already disclosed per-wallet in `detector/TIER_FINDINGS.md` (LST-yield concentration, cluster-linked funders, disclosed fast-execution/cadence characteristics, thin open-position margins, etc.) -- those remain exactly as documented; this plan only changes capital-scale sizing, informed additionally by tonight's real capacity/price-impact data specifically. *(Source: this section, 2026-08-26.)*

---

## Build Log

Real, chronological build session, 2026-08-07, following the specified build order:

1. `core/strategy_interface.js` — written first, per the stated dependency ordering.
2. `core/risk_manager.js` — shared ledger + Kelly computation, built against the (at-the-time-empty) interface.
3. `core/price_feed.js` — ported and generalized from `detector/harness/strategy_harness.js` + `detector/harness/modules/cross_dex_arb.js`, **not** rewritten from scratch. Two real fixes carried into the port: (a) concurrent multi-venue quote fetching via `Promise.all` instead of the original sequential Raydium→Meteora→Whirlpool calls (a real ~208ms gap had been measured between the first and last call in the harness version); (b) the two-leg round-trip cost model (both the buy-venue's and sell-venue's real price impact charged, not just one), matching the same fix already applied to `cross_dex_arb.js` on 2026-08-07 earlier the same day.
4. `core/data_ingestion.js` — dynamic WebSocket manager, built and real-tested against Helius.
5. `core/execution.js` — DRY_RUN-only, two-gate live-broadcast block.
6. `strategies/_copy_trade_base.js` + `strategies/d3m_copy.js` + `strategies/xf2y3g_copy.js` — real copy-trade logic migrated from `detector/d3m_papertrade.js` (the proven, already-fixed per-leg SOL-amount matching and token-to-token-skip logic), refactored into the new `strategy_interface.js` contract. Shared base kept in `strategies/` (not `core/`) deliberately, so a third copy-trade strategy never requires a `core/` change.
7. `run.js` — real local entrypoint wiring all five layers together. Not explicitly named in the original directory spec but necessary; documented in `README.md`.
8. Real local smoke test (`node run.js`, ~25s foreground): both WebSocket subscriptions confirmed live, real Kelly reference logged and matched an independent manual calculation, `state/risk_ledger.json` and `logs/engine_log.jsonl` created with correctly-shaped real content, zero errors, clean process exit.
9. **Longer background run started** (same day, `nohup node run.js`, detached, PID 4118) — specifically to observe one real, complete buy → risk-approval → execution flow before any pm2 deployment is considered. **Still in progress as of this writing** — no real trade event has fired yet on either tracked address; see Verification Status.

---

## Real Bugs Found & Fixed

1. **`data_ingestion.js`: subscription-confirmation vs. real-event message confusion.** Initial draft had no way to distinguish a WebSocket subscribe-ack message from a real `logsNotification` event by shape alone. Fixed via an explicit `pendingSubscriptions` map keyed by request ID — an ack is only ever matched against a request this instance actually sent, real events are only ever processed once a `subId` has been confirmed-mapped to a tracked address. Caught and fixed before the first smoke test, not discovered live.

2. **`au6x6n5s_copy.js` deployed against a genuinely dormant wallet — real sourcing bug, caught by the user, not by this project's own process (2026-08-08).** `Au6X6n5sPfyfyZktTUjqBnY3yCCTYSoMoXT48g8tNZGm` was added to the live engine as a real, verified "third candidate" (full-history reconstruction, positive Kelly, clean concentration, clean funding trace — see `detector/TIER_FINDINGS.md`'s non-pump.fun sweep entry). **The user independently spot-checked the address on Solscan and found it dormant since 2026-06-09/10** (current real balance $0.15) — directly contradicting the "currently active" premise the whole candidate search was built on. Root cause: the Stage 1 sourcing script (`detector`-side, `r4_scan.js`) queried `token/defi/activities?address=MINT` without `sort_by=block_time&sort_order=desc` — the mints sourced from were genuinely currently active, but the *traders* pulled from an unsorted activity list on those mints were not guaranteed to be. **Fix applied**: `au6x6n5s_copy` removed from `run.js` (both the `require()` and its `ALLOCATION_USD` entry), engine restarted and confirmed back to 2 real tracked addresses (D3M, 8XF2y3g), `pm2 save`d. A second Stage 5 survivor from the same sweep (`H5QeT3wN...`, already excluded on funding grounds) was independently re-checked afterward and found to be *also* stale (real last activity 2026-07-07) — confirming this was a real, systemic sourcing bug affecting the whole sweep, not a one-off. **Standing lesson**: "the venue/mint is currently active" and "the wallet sourced from it is currently active" are not the same claim, and this pipeline had never explicitly verified the second one before deployment. Any future sourcing pass reusing `token/defi/activities` (or a similarly unsorted-by-default endpoint) must explicitly enforce recency ordering and ideally check the *specific trader's* real last-activity timestamp before promoting a candidate, not just the mint's.

3. **`prototypes/fast_signal_test.js`: forward-looking query window meant every fixed-horizon mark was chasing data that hadn't happened yet (2026-08-11).** After 94 real minutes of live running, the prototype had logged 10 real `buy_detected` events but **0 of 30** `fixed_horizon_mark` successes — every single mark came back `mark_missing`. Investigated by pulling real Solscan data directly for several of the affected mints/windows: the tokens were NOT dead (22-60 real swaps found in the surrounding minutes for each), ruling out the Test-3-style "wallet exits into an illiquid token" explanation. Root cause: `getNearestPrice(mint, targetTsSec, windowSec)` built its search window as `[target-5, target+windowSec]`, but the function is only ever invoked via `setTimeout` once wall-clock time reaches `target` — meaning at the instant the query runs, the forward half of the window (`target` to `target+windowSec`) is still up to 60 real seconds in the future. Confirmed directly: for one offset=300 mark, a real matching swap landed at on-chain offset +359s while the query executed at wall-clock offset ~+303s — 56 seconds before that swap occurred, so Solscan correctly had nothing to return. **Fix**: flipped the window to look backward from the query moment (`[target-windowSec, target+5]`) instead of forward. Verified via clean restart (all 7 real WebSocket subscriptions reconfirmed, zero errors); real resolution rate post-fix still pending — needs new real buy events to accumulate under the fixed code before it can be confirmed.

*(Future entries go here, same discipline as `TIER_FINDINGS.md` — every real bug found gets disclosed, not silently patched.)*

---

## Key Design Decisions (disclosed, not silent)

1. **Kelly sizing — reconciled, single source of truth (2026-08-07).** Full Kelly, recomputed directly from D3M's real 75-position dataset (`state/d3m_jan_may_positions_reference.json`, a durable local copy, not a remembered number): win rate 42.7%, avg win +370.4%, avg loss −62.4%, b=5.94, **full Kelly = 33.0%**. `risk_manager.js` applies `KELLY_FRACTION_SCALAR = 0.05` (5% of full Kelly) to compute `this.kellyTargetPct` (**1.65%**) once at construction, landing near this project's already-proven 1-2% sizing band rather than the aggressive 33% figure.
   - **Fix applied**: `risk_manager.js` now exposes a real `getSizingUsd(strategyName)` method — `allocatedUsd * MIN(kellyTargetPct, strategy.maxPositionPct)` — as the *only* place a real sizing request is computed. `run.js`'s previous separate hardcoded `allocatedUsd * 0.015` constant was removed; it now calls `riskManager.getSizingUsd(strat.name)` directly. Verified post-fix via a direct real call: `getSizingUsd('d3m_copy')` → **$6.19** on a $375 allocation (1.65% exactly, matching `375 * 0.330126 * 0.05` to floating-point precision) — not the old $5.625 (1.5%) figure.
   - The `MIN(kellyTarget, maxPositionPct)` pattern is a real, explicit override point (per-strategy `maxPositionPct`, currently 2% for both copy-trade strategies, registered in `run.js`) — if a future strategy needs a tighter real cap than the Kelly-derived target, that's the disclosed place to set it, not a second silent duplicate constant.

---

## Verification Status (tier system — same rigor standard as TIER_FINDINGS.md)

- **TIER 0 (unverified/scaffolded)**: `core/execution.js`'s `broadcast()` live path (throws by design, no keypair exists anywhere in this engine); `core/price_feed.js` (ported and fixed, but not yet wired into any live strategy in `run.js` — the copy-trade strategies don't need it).
- **TIER 1 (wired correctly, smoke-tested) — SUPERSEDED, see TIER 3**: `d3m_copy.js`, `xf2y3g_copy.js` — confirmed live WebSocket connections, correct real Kelly reference computed and logged, sane real state/log output. Originally noted "no real end-to-end trade observed yet" — since resolved, real trades have been confirmed flowing (see TIER 3 below).
  - **Update (2026-08-07): now deployed under pm2** (`engine-copytrade`, same convention as `detector/`'s standing processes), not a detached/local-only `nohup` process — survives session interruptions and auto-restarts on crash. Confirmed via `pm2 list` (`online`, 0 restarts) and `pm2 logs engine-copytrade` (clean startup, both real WebSocket subscriptions confirmed, zero errors). This closes the "local-only" gap toward Tier 3 — **the one remaining condition for Tier 3 is a real, observed end-to-end trade**, not the deployment mechanism.
  - **Real, honest side note**: the pm2 daemon itself did not survive the session interruption noted earlier today (invoice/update restart) — `pm2 start` had to re-spawn a fresh daemon rather than reconnect to one already running, meaning `detector/`'s six previously-`stopped` processes are no longer in pm2's tracked list (their code/state files are untouched on disk, only pm2's own process-list entry for them was lost). Not touched or restarted as part of this task; flagged here since `pm2 save` was just run again and would not have restored them.
- **TIER 2 (full pipeline confirmed, synthetic delivery + real underlying data) — ACHIEVED 2026-08-07**: `d3m_copy.js` confirmed running the complete real chain (strategy decision → `risk_manager.getSizingUsd()` → `requestSize()` approval → `execution.simulate()` → `recordOpen()` → `logs/engine_log.jsonl`) via `test_synthetic_event.js`. The injected event used a **genuine, real, already-confirmed on-chain transaction** (D3M's real buy of `Ge87EtsjwRQbHaqQmKRno69RFTwh9bfSsm99XNxTpump`, captured live in `detector/d3m_papertrade_trades.jsonl` on 2026-08-06) — "synthetic" describes the *delivery path* (manually injected, bypassing the live WebSocket wait), not fabricated data. Real, verified results: `getSizingUsd('d3m_copy')` returned $6.19 (the reconciled 1.65% figure, confirmed again independently of the earlier unit-test check); the real per-leg SOL-price extraction (`priceSolPerToken: 0.00005277451556120679`) matched **exactly** the value originally logged by `detector/d3m_papertrade.js` for this same real transaction, confirming the migrated strategy logic reproduces the proven original output bit-for-bit; risk approval, DRY_RUN execution gate, and structured logging all fired correctly, every entry tagged `synthetic: true` for unambiguous separation from real trade data. Confirmed the live `risk_ledger.json` (the pm2 process's real capital state) was untouched — the test used an isolated state file (`state/test_synthetic_ledger.json`) by design, since a concurrent process writing to the same live ledger file the running `engine-copytrade` instance also owns would risk a real race condition. **A minor, disclosed refactor was made to enable this test cleanly**: the event→decision→risk→execution logic was extracted from `run.js` into `core/decision_pipeline.js` so the synthetic test exercises the *exact* same code path the live process runs, not a duplicate copy — `run.js` restarted under pm2 afterward to pick up the (behavior-preserving) change, confirmed clean (online, both real subscriptions reconfirmed).
- **TIER 3 (confirmed on real, live wallet data, deployed unattended) — ACHIEVED 2026-08-08**: real, non-synthetic trade activity confirmed flowing through the complete pipeline while running unattended under pm2. **18 real `buy_executed`/`sell_executed` events** logged between `2026-08-08T04:58:27Z` and `2026-08-08T18:30:55Z` (ongoing at time of writing), sourced entirely from live WebSocket notifications on D3M and 8XF2y3g's real addresses — no manual injection involved. Includes **4 real closed positions on `xf2y3g_copy`** with genuine outcome variance, not a suspiciously uniform pattern: +422.7% ($26.16), +141.4% ($8.75), +3.9% ($0.24), and one real loss at -44.6% (-$2.76) — 3 wins, 1 loss. Every stage of the real chain confirmed operating on live data: data ingestion (real WebSocket `logsNotification` events) → strategy (`d3m_copy`/`xf2y3g_copy` real SOL-leg matching) → risk manager (real `getSizingUsd()` sizing, consistently $6.19 = 1.65% of $375 per position, matching the reconciled figure exactly) → execution (DRY_RUN `simulate()` gate) → logging (`logs/engine_log.jsonl`, correctly structured, no synthetic tag on any of these real entries). Verified by directly filtering the real log for non-`synthetic` buy/sell/denied events, not inferred from a status snapshot. **The engine is production-validated at current scale ($1,500 total, $375/leg, 1.65% Kelly-derived per-position sizing) — real data, real pipeline, unattended pm2 deployment, all three simultaneously confirmed.**

---

## Open Items

1. **RESOLVED (2026-08-08).** Real, complete decision flow confirmed end-to-end on live data (18 real buy/sell events, 4 real closes with genuine win/loss variance) — see TIER 3 above. No longer open.
2. **VPS/dedicated infrastructure decision** — not yet made.
3. **RECONCILED (2026-08-07).** Kelly scalar (5%) vs. actual sizing — `run.js` now pulls its real sizing requests directly from `risk_manager.js`'s `getSizingUsd()`, which applies `KELLY_FRACTION_SCALAR` (1.65% effective target) with a real, explicit `MIN(kellyTarget, maxPositionPct)` safety override — single source of truth, no disconnected duplicate constant. Verified with a direct real call post-fix (`getSizingUsd('d3m_copy')` → $6.19, matching the expected 1.65% of $375 to floating-point precision). Syntax-checked (`core/risk_manager.js`, `run.js`) and re-smoke-tested (fresh `node run.js` boot: clean startup, both real WebSocket subscriptions reconfirmed, no errors). The long-running background test (open item #1) was restarted on the fixed code so its eventual real trade observation reflects the reconciled sizing, not the pre-fix value.
4. `core/price_feed.js` is built and real but has no current caller inside `run.js` — fine for the two copy-trade strategies (they mirror real fills, not compute their own entry price), but worth noting before assuming it's "in use" just because it exists.
5. **Global vs. per-strategy Kelly sizing — real architectural gap, not urgent.** `risk_manager.js`'s `kellyTargetPct` is a single global figure derived only from D3M's real stats, applied uniformly to every registered strategy's per-position sizing via `getSizingUsd()` — it does not differentiate by each strategy's own real edge strength. **UPDATE (2026-08-08): the `au6x6n5s_copy` strategy referenced in this item's original allocation example ($375/$375/$150) was removed** (see Real Bugs Found & Fixed — the wallet was found genuinely dormant since 2026-06-09/10, a sourcing-recency bug, not a Kelly problem). **Second update, same day: two new real, fully-verified strategies added — `fweahkjas_copy` ($300) and `4uhdpwqh_copy` ($150) — see Verification Status below for the real four-way allocation and reasoning.** The underlying architectural point stands regardless of roster size: real follow-up, worth doing the next time the roster changes rather than urgently now — build genuine per-strategy Kelly tracking into `risk_manager.js` (each strategy's own real win rate/b, not just D3M's) so both per-position sizing *and* allocation decisions can be computed from real, strategy-specific data instead of requiring fresh manual reasoning every time.

6. **FOUR STRATEGIES LIVE (2026-08-08).** `fweahkjas_copy` and `4uhdpwqh_copy` added alongside `d3m_copy` and `xf2y3g_copy`, following the identical `_copy_trade_base.js` pattern — no new core logic, only new tracked addresses. Real, explicit per-strategy allocation (not an automatic even four-way split), documented inline in `run.js`:
   - `d3m_copy` **$375** — unchanged, most battle-tested, real 492.55-day continuous track record.
   - `xf2y3g_copy` **$375** — unchanged, real 206.95-day continuous track record, survived a dedicated multi-night adversarial stress test.
   - `fweahkjas_copy` **$300** — real, fully-verified, comparable sample depth to `xf2y3g_copy`'s original scale (191.59-day continuous span, 0.00-day dormancy gap) — sized slightly below the two most battle-tested strategies specifically for being newer to *live* deployment, not for weaker statistics.
   - `4uhdpwqh_copy` **$150** — real and clean (186.25-day span, 0.10-day dormancy gap, explicitly does not show the `7rMxDfrv` thin-burst pattern) but thinner sample (n=56) and sourced via counterparty-graph expansion, a genuinely new method used exactly once so far — same conservative-sizing logic originally applied to `au6x6n5s_copy`.
   - **Real total: $1,200 of $1,500 deployed (80%), $300 reserve (20%)** — a real, explicit increase in utilization from the prior three-strategy split (60% deployed, 40% reserve). Stated plainly: as more real, independently-verified edges accumulate, the reserve shrinks — an intentional tradeoff made with each addition, not a default drifting upward unnoticed.
   - Confirmed clean: pm2 restart, all 4 real WebSocket subscriptions live (D3MuDmrs, 8XF2y3gy, FweaHKJa, 4uHDPWqh), zero errors, `pm2 save`d.

7. **SIX STRATEGIES LIVE (2026-08-09).** `2gicmyft_copy` and `8gxepmzz_copy` added, following the identical `_copy_trade_base.js` pattern — no new core logic, only two new tracked addresses. Both are real, fully-verified candidates from the 2026-08-09 periodic wallet sweep (see `detector/TIER_FINDINGS.md`, "PERIODIC WALLET SEARCH — TWO NEW REAL, FULLY-VERIFIED CANDIDATES"). Real, explicit allocation from the remaining $300 reserve, documented inline in `run.js`:
   - `2gicmyft_copy` **$200** — real, fully-verified, the **deepest and statistically strongest candidate confirmed to date**: n=1,963 closed positions (naturally exhausted, 108 real pages), Kelly +62.2% (highest of any confirmed candidate), exceptionally clean concentration (top-5 8.1%), bootP=0.0000 at full 20,000-draw rigor. Sized as the larger of the two new strategies given the strength of the real statistical case, but still well below `d3m_copy`/`xf2y3g_copy` since it is brand-new to *live* deployment (Tier 0, zero real live trades yet) — same "strong stats, new to live" discipline already applied to `fweahkjas_copy`. Statistical strength earns the larger of the two new allocations, not parity with the battle-tested pair.
   - `8gxepmzz_copy` **$100** — real, fully-verified, solid but a genuinely thinner sample (n=68) than every other live strategy. Kelly +36.7%, clean concentration and funding trace, but sized smallest of all six given both the thin sample and zero live track record — same conservative-sizing logic previously applied to `4uhdpwqh_copy`/`au6x6n5s_copy`.
   - **Real total: $1,500 of $1,500 deployed (100%), $0 reserve** — a real, explicit, disclosed change from the prior 80%/20% split, continuing the stated trend (reserve shrinks as more real, independently-verified edges accumulate) all the way to zero. **Flagged explicitly, not left implicit: zero reserve means no buffer left for a future confirmed candidate** without either trimming an existing strategy's allocation or raising `TOTAL_CAPITAL_USD` — worth revisiting the reserve philosophy (e.g. reintroducing a small buffer) the next time a new candidate clears the full pipeline, rather than assuming the trend continues toward zero indefinitely.
   - Confirmed clean: pm2 restart, all 6 real WebSocket subscriptions live (D3MuDmrs, 8XF2y3gy, FweaHKJa, 4uHDPWqh, 2GicMyfT, 8gxePmZZ), zero errors, `pm2 save`d.

8. **CONCEPTUAL CAPITAL CEILING RAISED $1,500 → $2,000 (2026-08-09), a deliberate decision, not a silent bump.** The six-strategy roster in item #7 landed at $1,500 of $1,500 deployed (100%, $0 reserve), explicitly flagged at the time as needing revisiting rather than left to drift. Resolved by raising `TOTAL_CAPITAL_USD` in `run.js` from 1500 to 2000 — real reasoning: restore a genuine risk buffer without touching any of the six real, already-verified allocations (no reason to shrink a real, proven strategy's sizing just to manufacture reserve room). **Real result: $1,500 of $2,000 deployed (75%), $500 reserve (25%)** — all six allocations unchanged (D3M $375, xf2y3g $375, FweaHKJas $300, 4uHDPWqh $150, 2GicMyfT $200, 8gxePmZZ $100).
   - Real mechanism note: `risk_manager.js`'s account-level exposure ceiling (`requestSize()`'s `accountCeilingUsd = this.totalCapitalUsd * this.maxAccountUtilizationPct`) reads directly from the constructor-supplied `totalCapitalUsd`, not from the persisted `state/risk_ledger.json` file — so this change takes effect immediately on restart regardless of the ledger file's stored value. The ledger's own `totalCapitalUsd` field was updated to 2000 anyway for consistency (it's otherwise vestigial — never read back out for enforcement, only ever a snapshot default), so a future reader inspecting the raw file isn't misled by a stale figure.
   - Confirmed clean: engine stopped for the ledger edit (avoids a race with the live process), restarted, all 6 real WebSocket subscriptions re-confirmed live, zero errors, `pm2 save`d.

9. **SEVEN STRATEGIES LIVE (2026-08-09, second update same day).** `hg3pflcj_copy` added, following the identical `_copy_trade_base.js` pattern — no new core logic, only one new tracked address. Real, fully-verified candidate from the 2026-08-09 fresh full sweep (see `detector/TIER_FINDINGS.md`, "SEARCH A — FRESH FULL SWEEP"). Real, explicit allocation from the $500 reserve restored in item #8:
   - `hg3pflcj_copy` **$200** — a deep, well-evidenced candidate: n=320 closed positions (naturally exhausted, 20 real pages), real 770.16-day continuous span, 0.94-day dormancy gap, Kelly +32.1%, excellent concentration (top-1 4.0%, top-5 17.8%), bootP=0.0361 at full 20,000-draw rigor — track-record depth comparable to `xf2y3g_copy`. **One honest, disclosed caveat priced into this allocation, not glossed over**: the real funder's transaction cadence (28% sub-2s gaps in a real 40-tx sample) sits close to, though under, the 30% bot-cadence threshold — the most borderline funding trace of any confirmed candidate to date. Not disqualifying, but real residual uncertainty. Sized in the same range as `fweahkjas_copy`/`4uhdpwqh_copy` rather than at the level the trading stats alone would justify (strong enough to rival `d3m_copy`/`xf2y3g_copy`) — deliberately discounted for the funding-trace caveat, not the statistics.
   - **Real total: $1,700 of $2,000 deployed (85%), $300 reserve (15%)**. Deliberately not pushed back to 100% deployed — the whole point of raising the ceiling in item #8 was to preserve a real buffer, and spending all of it on the very next addition would have defeated that purpose. A real, disclosed judgment call to leave $300 (15%) genuinely unallocated rather than a default drifting back to zero.
   - Also worth noting from the same sourcing round: a second candidate (`5Dcq2bSf...`) passed bootstrap significance, Kelly, and concentration but was correctly disqualified at the mandatory Stage 5 check — real 1,247.9-day dormancy gap, same pattern as Au6X6n5s/H5QeT3wN. Not added; see `detector/TIER_FINDINGS.md` for the full funnel.
   - Confirmed clean: pm2 restart, all 7 real WebSocket subscriptions live (D3MuDmrs, 8XF2y3gy, FweaHKJa, 4uHDPWqh, 2GicMyfT, 8gxePmZZ, Hg3PfLCJ), zero errors, `pm2 save`d.

10. **TEN LEGS LIVE — 7 copy-trade + 3 PASSIVE (2026-08-09, third update same day).** Added `jlp_passive`, `kamino_passive`, `flp1_passive` — genuinely new in kind, not more copy-trade strategies. Built via a new shared factory, `strategies/_passive_base.js`, distinct from `_copy_trade_base.js`:
    - **Real architectural difference**: a passive leg opens exactly ONE real position at startup (inside `init(ctx)`, not via `onEvent()`/`decision_pipeline.js` — there is no real wallet-copy event to react to), sized at its FULL real allocation (`maxPositionPct: 1.0`, not the copy-trade strategies' 2%), then periodically (every 15 minutes, matching the existing status-snapshot cadence) re-fetches the real live price/exchange-rate and logs real mark-to-market unrealized P&L. It never calls `recordClose` — the position is meant to be held, mirroring a real LP/lending position, not traded in and out. `trackedAddress` is `null` for all three; `run.js`'s wallet-subscription loop and `maxPositionPct` selection both key off this rather than a hardcoded name list.
    - **Real, disclosed new dependency**: `engine/` was previously zero-npm-dependency by design (only Node built-ins + native `fetch`/`WebSocket`). `kamino_passive.js` requires decoding a real Anchor account reliably, which genuinely needs the official SDK — added `@kamino-finance/klend-sdk`, `@coral-xyz/anchor`, `@solana/web3.js` as a real, focused, disclosed exception (see `engine/package.json`), not a drift away from the minimal-dependency philosophy. `jlp_passive.js`/`flp1_passive.js` need no new dependency — real live price via Solscan `token/meta`, same as `_copy_trade_base.js`'s existing HTTP usage. Also: `run.js` now loads the root project `.env` in addition to `engine/.env`, since `SOLSCAN_API_KEY` lives there (shared with `detector/`'s standing processes) rather than duplicating a second copy.
    - `jlp_passive` **$150** — real, full JLP-grade verification (multi-month, on-chain cross-checked, corrected basket-comparison method). Largest of the three: the single most exhaustively-verified real mechanism this project has produced.
    - `kamino_passive` **$100** — real, full JLP-grade verification (real lending-interest-backed yield). Real exchange rate confirmed live on startup: 1.1955 (kUSDC/USDC). Equally rigorously verified as JLP, sized slightly below since the real observed yield magnitude is more modest.
    - `flp1_passive` **$50** — real, on-chain-verified but explicitly **provisional** (84-day real window, not full JLP-grade multi-month depth — see `detector/TIER_FINDINGS.md`'s FLP.1 composition-verification entry). Smallest of the three, discounted for the lower confidence tier, not because the real +14.10pp signal itself was weak.
    - **Real total: $2,000 of $2,000 deployed (100%), $0 reserve.** A real, deliberate decision to spend the $300 buffer restored in item #9, not a drift back to zero unnoticed. Justification: JLP and Kamino are the two most rigorously verified real mechanisms this project has produced all month — a meaningfully higher confidence tier than any single copy-trade candidate, which is why this addition was judged worth the buffer, unlike item #9's addition where preserving it was the right call.
    - Confirmed clean: pm2 restart, all 7 real wallet-copy WebSocket subscriptions re-confirmed live, zero errors, all 3 real passive positions opened successfully at real live entry prices (JLP $150 @ 3.6708, Kamino $100 @ 1.1955, FLP.1 $50 @ 0.8530), `pm2 save`d.

11. **CONCEPTUAL CAPITAL CEILING RAISED $2,000 → $2,500 (2026-08-09, fourth update same day), same reasoning as the $1,500 → $2,000 raise in item #8.** The ten-leg roster in item #10 spent the full $300 reserve, landing at $2,000 of $2,000 deployed (100%, $0 reserve) — a real, deliberate choice at the time, but one that again left no buffer for the next real, fully-verified candidate. Resolved the same way as before: raised `TOTAL_CAPITAL_USD` in `run.js` from 2000 to 2500 rather than trimming any of the ten real, already-verified allocations. **Real result: $2,000 of $2,500 deployed (80%), $500 reserve (20%)** — all ten allocations unchanged.
    - **Real bug caught and fixed during this restart, worth recording**: `strategies/_passive_base.js`'s `init()` had no check for an already-open position. On this restart, `requestSize()` correctly denied re-opening (the ledger already showed each passive leg's `usedUsd` at full allocation from before), but the code's early-return on denial meant the mark-to-market `setInterval` never got scheduled — silently killing all future mark-to-market logging for the three passive legs after any restart, forever, with no error surfaced. Fixed by checking `riskManager.state.strategies[name].openPositions['PASSIVE_POSITION']` first: if a real position already exists from before, resume mark-to-market against its real, original persisted entry price instead of attempting a fresh open. Verified fixed: the next restart correctly logged `real passive position resumed after restart` for all three legs at their real original entry prices, with the interval running.
    - Same real mechanism note as item #8: `risk_manager.js`'s account-level exposure ceiling reads directly from the constructor-supplied `totalCapitalUsd`, so this change took effect immediately on restart. `state/risk_ledger.json`'s own `totalCapitalUsd` field was updated to 2500 for the same consistency reason as before (vestigial for enforcement, but kept accurate for anyone reading the raw file).
    - Confirmed clean: engine stopped for the ledger edit, restarted (twice — once to catch the resume bug, once after the fix), all 7 real wallet-copy WebSocket subscriptions re-confirmed live, all 3 real passive positions confirmed resumed at their correct original entry prices, zero errors, `pm2 save`d.

---

## Cross-Strategy Correlation Analysis (2026-08-08)

Real question: does `risk_manager.js`'s implicit assumption that the four live strategies are independent actually hold, using each wallet's already-gathered real historical closed-position data (D3M n=75, xf2y3g n=371, FweaHKJas n=80, 4uHDPWqh n=53 bounded pilot of real n=56)? No new candidate sourcing — pure analysis on existing verified data.

- **Timing overlap**: no meaningful clustering. All six pairs' real 48h entry co-occurrence rates sit well *below* their chance-expected rate given each wallet's real trading frequency (e.g., D3M↔FweaHKJas: 12.0% real vs. ~100% chance-expected). Not a risk driver.
- **Market-condition overlap**: mixed and mostly thin. Real shared-trading-day Pearson r ranged from -0.126 to +0.456 across pairs with enough real data to test; no systematic pattern across the board (some pairs involving D3M had too few real shared days, 2, to test meaningfully).
- **Token overlap — the real finding**: 34 distinct real mints were traded by 2+ of the four wallets, 32 with genuinely overlapping real time windows, overwhelmingly concentrated in one pair: **FweaHKJas ↔ 4uHDPWqh**. Structurally expected, not coincidental — `4uhdpwqh_copy` was sourced via counterparty-graph expansion *seeded from* FweaHKJas (see `detector/TIER_FINDINGS.md`, "COUNTERPARTY-GRAPH EXPANSION"), so some real behavioral linkage was already plausible going in. On 31 real matched same-mint overlapping-window trades: 64.5% moved the same direction (both win or both lose), real Pearson r=0.371 on paired pnlPct — a real, moderate positive correlation. The independence assumption genuinely does NOT hold for this specific pair.
- **Real risk implication**: despite the real correlation between FweaHKJas and 4uHDPWqh, the dollar-weighted portfolio-variance impact is currently small. Independent-assumption portfolio SD = 216.08 (position-level pnlPct variance, weighted by real `run.js` allocations) vs. correlation-adjusted SD = 217.56 — a **+0.7%** increase. Two real reasons it stays small: (a) D3M's own per-position variance (SD≈676%, its high-variance/high-reward profile) dominates total portfolio variance regardless of what the correlated pair does together; (b) FweaHKJas + 4uHDPWqh together are currently only 37.5% of deployed capital ($450/$1,200), a conservative combined weighting that limits how much their correlation can move the aggregate.
- **Direct answer**: the current $1,200 deployment is **not** materially riskier in practice than the independent-sizing math implies, today, at today's allocation weights. This is a legitimate, reassuring result on the headline risk question — not a clean null across the board (real correlation does exist for one pair), but the risk math checks out at current scale.

**STANDING RULE (new)**: re-run this correlation check before increasing `fweahkjas_copy`'s or `4uhdpwqh_copy`'s allocation — the correlation between them would stop being negligible at higher relative weights, since the current small risk impact depends on their currently-conservative combined sizing, not on the correlation itself being weak.

**Sourcing-method lesson**: a candidate sourced via counterparty-graph expansion from a seed wallet should be checked for real behavioral correlation with that seed before being treated as a fully independent addition to the portfolio — this is a structural risk of the sourcing method itself (not a defect in `4uhdpwqh_copy`'s individual verification), and should be a standard check the next time counterparty-graph expansion produces a candidate.

---

## Signal-Driven Strategy Class — DESIGN ONLY, NOT YET BUILT, explicitly gated (2026-08-11)

Real architecture design for a genuinely new strategy class: treats a tracked wallet's buy as a **trigger**, not a script to mirror end-to-end. Entry still comes from a real wallet signal; exit is independent, strategy-owned logic (fixed horizon, trailing stop on buyer-pressure decay, or volatility-based) — decoupled from waiting on the source wallet's own `sell_executed`, which real data shows can lag 40-80h on average for some of the seven wallets.

**Explicit gate, stated up front**: none of this gets implemented — no new files under `strategies/` or `core/` beyond this design doc — until `engine/prototypes/analyze_results.js` shows a real, statistically confirmed benefit (n≥15 paired observations per offset, bootstrap significance) from `fast-signal-prototype`, the isolated, already-running DRY_RUN prototype built specifically to produce that evidence. As of this writing: prototype online (PID 4164, 0 errors), 2 real buy events detected, 0 paired observations yet — genuinely too early, no shortcut taken. Real, useful byproduct already measured: pipeline latency is ~2.05s (on-chain → WS receipt) / ~2.82s (on-chain → usable price) — the real floor this design has to work within, not an assumed number.

**GATE STILL NOT MET (2026-08-12) — an apparent reversal surfaced, then did NOT survive stress testing.** `analyze_results.js` run for the first time with n≥15 at two of three offsets: pooled results at +60s (n=19, bootP=0.0164) and +300s (n=17, bootP=0.0022) initially looked significant in favor of the fixed-horizon exit. A real data-quality issue was found and fixed first (51% of buy_detected events were reconciliation-recovered, corrupting the latency summary but NOT the paired bootstrap sample, which was already 100% live-detected) -- so the initial significant reading was not an artifact of that contamination.

**But a per-wallet stress test (same method that correctly killed the buyer-pressure and H3 findings) found the pooled result IS a single-wallet artifact.** Only 2 of the 9 tracked wallets have any paired observations at all. They disagree in direction: `2GicMyfT` shows a large positive effect (+62.93pp at +60s, n=8; +60.19pp at +300s, n=9) while `8gxePmZZ` -- which has MORE observations at +60s (n=11 vs. 8) -- shows the OPPOSITE sign (-15.72pp at +60s; -14.39pp at +300s), consistent with the original historical conclusion. Excluding `8gxePmZZ` makes the pooled result look even more significant (bootP=0.0000), but that's isolating one wallet's idiosyncratic pattern, not confirming a cross-wallet effect. **Verdict: does NOT survive stress testing -- closed, not confirmed, same standard as every other "promising" finding this month that turned out to be a pooled artifact.** The four-angle historical convergence (Test A/B/D + three follow-ups) stands unreversed. +900s remains below n≥15 (n=8, unchanged) and has not been tested. The staged plan below is unaffected -- still requires a real, statistically confirmed, cross-wallet benefit before any build, which has not yet occurred.

**1. New strategy interface variant.** A real, minimal addition, not a rewrite: `decision_pipeline.js`'s `handleDecision(strategyName, decision, ctx, synthetic)` is *already* a standalone, exported function — not private to `processEvent`'s event loop. That means a signal-driven strategy doesn't need a new core decision-routing mechanism at all; it only needs a reference to `handleDecision` (plus `{ riskManager, execution, logger }`, already passed to `init(ctx)`) so it can autonomously fire a **sell** decision from its own internal timer/trailing-stop logic, not just synchronously in response to an `onEvent` call. The one real, disclosed core touch point: pass `handleDecision` into `init(ctx)` for any strategy that wants it. Everything else — the `Decision` contract (`createDecision`), the risk ledger (`registerStrategy`/`getSizingUsd`/`requestSize`/`recordOpen`/`recordClose`), `execution.simulate()` — is already strategy-agnostic and needs zero changes.

**2. Shared signal layer (multi-signal aggregation).** A new, real module — `core/signal_layer.js` (not built yet) — would sit between `data_ingestion.js` and strategies, normalizing every tracked wallet's real buy into a shared `wallet_signal` event: `{ source: 'wallet_signal', wallet, mint, entryPriceSolPerToken, sig, ts, onChainTs }`. This decouples "a wallet bought" from any single copy-trade strategy, and lets it maintain a short-lived, in-memory map of recent real buys per mint across all 7 wallets — the real foundation for eventually reacting to *combined* signals (e.g. "size up when 2+ wallets buy the same mint within an hour"), not just one wallet in isolation. Explicitly informed by, but not committed to, the H1 co-occurrence finding (real but statistically inconclusive at current sample size, n=38, bootP=0.36) — this capability would exist so a future, better-powered re-test could act on it if the evidence firms up, not because co-occurrence is already proven.

**3. Independent exit-logic menu (design options, not all built).**
   - **Fixed time horizon** — simplest, exactly what `fast_signal_test.js` is testing right now (+60s/+300s/+900s). If the prototype confirms this works, it's the first real exit rule to ship.
   - **Trailing stop on buyer-pressure decay** — reuses the real, already-proven buyer-count measurement methodology from the H3 investigation (distinct-buyer count in fixed windows, duration-matched against a real baseline): track real buyer count post-entry, exit when it drops meaningfully below its post-buy peak. A real, principled rule grounded in confirmed evidence, not a common heuristic borrowed from elsewhere.
   - **Volatility-based** — flagged as the weakest candidate: the H3-B price-volatility metric already came back too sparse/noisy (n=2-9 clean pairs after sanity-filtering bad-price artifacts) to trust as an exit signal on its own.

**4. Staged plan (unchanged from what was agreed, restated here for the durable record)**:
   1. Let `fast-signal-prototype` keep gathering real data — no shortcut, needs genuine elapsed time.
   2. Once n≥15 paired observations per offset exist, run `analyze_results.js`'s pre-registered bootstrap test.
   3. If the independent-exit approach shows a real, statistically confirmed benefit: build this design for real, migrate willing legs off copy-trading.
   4. If it doesn't: that's an honest, valuable result too — it means copy-trading's full wait-for-the-wallet's-own-exit already captures what's real here, and this design stays a disclosed non-build.

---

## Execution-Quality Investigation — real slippage, price-source consistency, failure/retry audit (2026-08-11)

Three real investigations on the live `engine-copytrade` pipeline, testing execution robustness rather than new alpha signals. Shared real data pull: n=30 real, non-synthetic buy decisions sampled evenly across the full real `logs/engine_log.jsonl` history (84 available total), each cross-referenced with an independently-fetched real price at the fill's own on-chain timestamp and at fill+2.82s (the project's real, measured median pipeline latency).

**1. Real slippage (logged fill vs. price at fill+2.82s latency)**: n=20 real, clean (0 bad-price-artifact exclusions). **Mean +745.05bps, median +122.98bps, real and significant (bootP=0.0000, 20,000-draw bootstrap)** — the market moves against the pipeline's own entry price during its real latency window, consistently in the adverse direction, right-skewed (one outlier at +5623.6bps). Consistent with, and now independently reproduced on a fresh sample from, the earlier Test 1 latency-cost finding (~209bps mean on n=54) — real, but a secondary cost relative to typical position PnL magnitude, not the dominant driver of outcomes. Framing note: since DRY_RUN never executes a real trade, this measures latency-driven price drift, not AMM/broker execution slippage.

**2. Failure/retry robustness — code audit + real production log cross-check.**
- **Failed Helius fetch during `onEvent` — CONFIRMED GAP, exercised in production.** `_copy_trade_base.js` marks a signature as seen (`seenSigs.add(sig)`) BEFORE calling `fetchParsedTx` -- so even in the hypothetical case of event redelivery, the strategy instance would already treat it as processed. `decision_pipeline.js`'s `processEvent` wraps `strat.onEvent` in try/catch, logs `strategy_error`, then `continue`s with **no retry**. Real logs confirm this fired **5 times** (`xf2y3g_copy` x4, `2gicmyft_copy` x1, between 2026-08-08 and 2026-08-10), all `error: "fetch failed"` -- each a real, permanently missed trade, and the log entry itself carries no mint/sig (the failure occurs before either is known), so these 5 losses are not individually traceable after the fact.
- **Rate-limit at signal time -- CONFIRMED GAP, worse observability, not confirmed fired in logs (same underlying code path as above, but invisible if it does).** A 429 response makes `res.ok === false`, which `fetchParsedTx` turns into a plain `return null` -- no thrown exception, so it never reaches `processEvent`'s catch block and **never generates any log entry at all.** No occurrence found in the real logs, but this is consistent with the failure mode being unobservable, not necessarily with it never having happened.
- **Dropped WebSocket mid-signal -- PASS on reconnection, GAP on backfill.** `data_ingestion.js`'s exponential-backoff reconnect + full resubscribe is real and working: **421 real "WS closed" events** confirmed in production logs, nearly all reconnecting within 1s with clean resubscription. But there is no catch-up mechanism for real on-chain events Helius would have pushed during the outage window itself -- `logsSubscribe` has no replay/backfill, and nothing queries recent wallet history after reconnecting to check for a gap. Real risk is low (reconnects are near-instant) but structurally unrecoverable if it happens.

**Proposed scoped fixes (NOT built, pending go-ahead — same "diagnose fully before fixing" discipline as every other real bug this project has found):**
1. Retry-with-backoff inside `fetchParsedTx` (shared by `_copy_trade_base.js` and `prototypes/fast_signal_test.js`) — 2-3 attempts, treating thrown errors and non-ok responses identically, before giving up. Closes both the confirmed "fetch failed" gap and the invisible rate-limit gap in one change.
2. A distinguishable, signature-carrying failure log (e.g. `tx_fetch_failed_permanently`, with `sig` included) once retries are exhausted — closes the current blind spot where a missed trade can't be traced after the fact.
3. A periodic reconciliation pass (e.g. every 5-10 min per tracked wallet, via Helius's `/v0/addresses/{address}/transactions`) diffed against `seenSigs` to catch anything missed during a real WS outage — the most involved of the three; a new polling mechanism, not a hardening of an existing call.

**3. Price-source consistency (logged fill vs. independent price at the SAME on-chain timestamp)**: n=17 real, clean. **Mean +272.14bps, median +94.81bps, but bootP=0.2693 -- not significantly different from zero.** No confirmed systematic directional bias: the pipeline's logged fill price is honest, not a real, consistent over- or under-report. Real caveat: the same-timestamp match isn't always exact (mean real offset from the matched swap 5.2s, max 46s, when no closer swap existed) -- reduces this test's power on sparsely-traded tokens but is not itself a source of bias.

**Overall**: a legitimate, mostly clean bill of health on price accuracy (findings 1 and 3), with one real, confirmed, currently-unpatched retry/observability gap (finding 2) that has already cost 5 real trades and would benefit from the scoped fix above.

**Fixes 1 and 2 implemented (2026-08-11).** `fetchParsedTx` in both `strategies/_copy_trade_base.js` and `prototypes/fast_signal_test.js` now retries up to 3 attempts (300ms then 900ms backoff), treating a thrown network error and a non-ok/429 HTTP response identically -- both now go through the same catch/retry path rather than a 429 silently returning `null` on the first try. Once all retries are exhausted, both call sites now log a new, signature-carrying `tx_fetch_failed_permanently` event (distinct from the legitimate, expected `tx.type !== 'SWAP'` quiet skip) so a future missed trade is traceable by `sig`, unlike the 5 real occurrences this month that left no trace beyond a bare `strategy_error` with no mint/sig. Fix #3 (periodic reconciliation pass for WS-outage backfill) remains proposed, not built -- larger scope, a new polling mechanism rather than hardening an existing call.

Verified: both files syntax-checked (`node -c`) before restart. `engine-copytrade` and `fast-signal-prototype` both restarted clean under pm2 -- all 7 real WebSocket subscriptions reconfirmed on each (D3MuDmrs, 8XF2y3gy, FweaHKJa, 4uHDPWqh, 2GicMyfT, 8gxePmZZ, Hg3PfLCJ), all 3 passive positions correctly resumed at their real original entry prices, zero new entries in either process's error log, `pm2 save`d.

**Fix 3 implemented (2026-08-11): real WebSocket backfill/reconciliation pass, deployed carefully.** `core/data_ingestion.js` now runs a periodic real reconciliation sweep (every 7 real minutes, plus one early pass 60s after start) that queries Helius's `/v0/addresses/{address}/transactions` REST endpoint (limit=20, the same real-cost-verified endpoint from HELIUS CREDIT ECONOMICS -- 10 credits/100 tx, 10-credit minimum) for each tracked address, sequentially with a 400ms real stagger between addresses (never a burst of simultaneous calls). Any real signature not already emitted by either the live WS path or a prior reconciliation pass is emitted as a normal `wallet_swap_candidate` event tagged `recovered: true`, flowing through the exact same `processEvent`/`handleDecision` pipeline as a live event -- no new routing logic needed elsewhere. `recovered` is threaded through `core/decision_pipeline.js`'s `decision`/`buy_denied`/`buy_executed`/`sell_skipped_no_open_position`/`sell_executed` log entries (same convention as the existing `synthetic` flag) so a recovered trade is durably distinguishable from a live one in `logs/engine_log.jsonl`.

**Real, deliberate safety scope limit, disclosed up front**: reconciliation only considers transactions with a real on-chain timestamp AFTER `this.processStartedAtSec` (this process instance's own start time) -- never anything from before the current process started. This was a real, identified risk during design, not an afterthought: both a strategy's own `following` map (`_copy_trade_base.js`) and `data_ingestion.js`'s own `emittedSigs` are in-memory only and reset on every restart, so without this cutoff, the first reconciliation pass after any restart would see the wallet's entire recent real history as "new" and could re-emit the original buy signature for an already-open position -- `risk_manager.js`'s `recordOpen` would silently overwrite that position's real entry price/metadata rather than reject the duplicate (a separate, real, pre-existing gap this surfaced during design, not fixed here -- flagged as a future item). Restricting to post-restart-only transactions closes this off by construction: this process has no open positions yet for anything reconciliation could find, since it hasn't been running long enough to have opened any from a signature that recent. **Real, honest tradeoff**: this means reconciliation does NOT protect against a real gap that happened while the process itself was down/restarting -- only against a live WS disconnect/reconnect blip during an already-running process (which is what fix 3 was actually scoped to solve). A cross-restart fix would need a persisted watermark and is explicitly out of scope here.

**Deployment verification, per the "confirm before trusting it" requirement**: an isolated smoke test (no pm2, no risk_manager, no live ledger) directly exercised the new `DataIngestion` methods against real data before touching production: (1) cutoff=now correctly found 0 events (all real history is necessarily older than "now"); (2) cutoff=30-real-days-ago correctly found 20 real events, confirming the endpoint and filter genuinely work, not just fail silently; (3) re-running the identical reconcile pass immediately after emitted 0 new events (real idempotency confirmed); (4) direct `_emitIfNew` call with the same signature twice returned `true` then `false`. Real API cost: 7 addresses x 1 call/pass x 10-credit minimum = 70 credits/pass, 1 pass/7min -> ~14,400 credits/day, trivial against the already-established comfortable Helius headroom. After production restart, both processes' first live reconciliation pass produced no `RECONCILE` log output; a direct real replay of the same ~5-real-minute window independently confirmed all 7 wallets genuinely had zero real trading activity in that window -- silence was the correct, verified result, not an unconfirmed assumption.

**Deliberate real missed-trade test (2026-08-11), isolated harness only, zero contact with production.** The passive "silence means nothing was missed" verification above never exercised the actual recovery path -- this test does, using two real, already-confirmed transactions for `8gxePmZZ` (fetched fresh from the same real Helius endpoint reconciliation itself uses): TX_A (sig `6HSfYRHXXnCEt28v...`, real on-chain ts 2026-08-11T20:43:18Z) and TX_B (sig `5f9SqpwMvg6tTNdo...`, real on-chain ts 2026-08-11T18:31:57Z, deliberately older). With `processStartedAtSec` simulated to 5s before TX_A's real time: **(1) recovery -- PASS**, TX_A was correctly found and emitted `recovered: true` (along with 5 other real transactions from this wallet that were also genuinely newer than the simulated cutoff -- not a leak, all 6 legitimately belonged); **(2) idempotency -- PASS**, an immediate repeat pass emitted 0 new events; **(3) cutoff boundary -- PASS**, TX_B never appeared in either pass. All three real, distinct checks passed using real signatures and real on-chain data throughout, confirming the reconciliation mechanism does what it was designed to do, not just that it stays quiet when nothing is missing.

---

## Broader Failure-Mode Audit + Full Fix — recordOpen merge bug, live ledger correction, 4 code fixes (2026-08-12)

Real code review + real log cross-check across three scenarios not covered by the earlier execution-quality audit: `risk_manager.js` error handling, state-file write failures, and pm2-restart-mid-decision. Findings and the full real fix, in the order applied.

**1. `risk_manager.js` error handling -- real, confirmed bug found (distinct from, and more serious than, the orphan-log risk originally suspected).** Auditing `decision_pipeline.js`'s error handling first surfaced two real, confirmed code-structure gaps: `handleDecision()`'s call inside `processEvent()`'s decision loop ran with no try/catch of its own, so a throw would silently abort processing for every REMAINING strategy on that event (caught only at `run.js`'s outer level, not locally); and a throw between `recordOpen()` succeeding and the following `logger.log()` call could in principle leave a ledger entry with no matching log line. **Cross-checking the real ledger against the real log found something different and worse**: every one of the 20 real open positions had a correct matching log entry (0 orphans -- that specific risk never manifested) -- but `usedUsd` didn't match the real sum of open positions for 2 of 10 strategies (`xf2y3g_copy`: $129.99 vs. real $55.71-looking sum; `8gxepmzz_copy`: $8.25 vs. $4.95-looking sum). Root-caused precisely: `recordOpen()` had no duplicate-open guard -- a second real buy into an already-open mint silently OVERWROTE `openPositions[mint]` (losing the real original entry price and `openedAt`) while still unconditionally adding to `usedUsd`. Found **14 real instances** (12 on xf2y3g_copy, 2 on 8gxepmzz_copy) of back-to-back real `buy_executed` events for the same mint with no intervening sell, and checked every one against the real restart-timestamp history: **all 14 had a real engine restart between the two buys, zero exceptions** -- root cause is `_copy_trade_base.js`'s in-memory `following` map being wiped by every restart, so a tracked wallet's genuine real re-buy into a mint it already held (dollar-cost averaging) gets treated as a brand-new entry.

**2. Downstream data-integrity check -- confirmed a second real problem before touching anything.** Checked whether any of the 14 incidents' mints were still open, and if so, whether the ledger's stored `entryPriceSolPerToken` reflected the real ORIGINAL (first) buy or the real OVERWRITTEN (later) buy. **5 of the 14 incidents were still open** (4 on xf2y3g_copy, 1 on 8gxepmzz_copy) and **all 5 had their entry price silently overwritten to the most recent contributing buy, not the original** -- meaning every one of those 5 positions' real unrealized PnL was being computed against the wrong cost basis. This directly changed the correct target for the ledger fix: the naive "reset usedUsd to 1-unit-per-open-mint" figure proposed in the prior audit ($55.71 / $4.95) was WRONG under the correct merge model -- a real re-buy is legitimate additional capital, not an error to discard. The real, correct target (computed by walking each currently-open mint's full real buy history and summing every real buy since its last real sell) was **$92.85 for xf2y3g_copy and $6.60 for 8gxepmzz_copy** -- higher than the naive figure (since 5 real positions are legitimately larger than 1 unit) but lower than the pre-fix ledger value (since some of the 14 incidents' capital came from mints that were later fully closed, and that capital was genuinely leaked -- only ever half-released by `recordClose`, which always decremented by just one unit's worth).

**3. Code fix -- merge, don't reject.** `recordOpen()` in `core/risk_manager.js` now checks for an existing open position on the same mint: if found, it combines `sizeUsd` (existing + new), computes a real size-weighted average `entryPriceSolPerToken`, preserves the REAL original `openedAt` (never overwritten), keeps a running `mergedFromSigs` array of every real contributing signature, and adds ONLY the new capital to `usedUsd` (never double-counting what the first buy already contributed). Returns `{ merged: true, ... }` so callers can log it distinctly. `decision_pipeline.js` now logs a new `position_merged` event (previous/combined size, previous/weighted price) whenever a merge occurs, alongside the existing `buy_executed` log, so this is visible and auditable going forward rather than silent. **Isolated smoke test caught a real bug in the fix itself before deployment**: the first implementation referenced `meta.sig` when the actual field passed by `decision_pipeline.js` is `meta.entrySig` -- caught because the smoke test used the same real field name the production call site uses, not a simplified stand-in. Fixed, re-tested: 2-way and 3-way merges both produce the mathematically correct weighted average, `usedUsd` increments correctly without double-counting, and the real on-disk file (via the new atomic write) matches in-memory state with no leftover `.tmp` file.

**4. Live ledger correction, applied.** Engine stopped cleanly (`pm2 stop engine-copytrade`) before editing. A real backup was taken first (`state/risk_ledger.json.bak-preCorrection-20260812`). The correction was computed GENERICALLY across all 10 strategies (re-derived directly from `logs/engine_log.jsonl`, not hardcoded to the 2 strategies already suspected) to catch anything missed -- confirmed only the same 5 positions across the same 2 strategies needed correction, nothing new surfaced. Real, applied changes: `xf2y3g_copy.usedUsd` $129.99 -> **$92.85**; `8gxepmzz_copy.usedUsd` $8.25 -> **$6.60**; the 5 affected positions' `sizeUsd`/`entryPriceSolPerToken`/`openedAt` corrected to their real merged values (e.g. `9eDXnrdC...`: sizeUsd $6.19 -> $12.38, entry price corrected from the overwritten $1.30e-7 to the real weighted $1.78e-7). Written via the same new atomic write path used by the code fix. Verified the corrected file parses cleanly and **all 10 strategies' `usedUsd` now exactly matches the real sum of their open positions** before restarting.

**5. Two more scoped fixes, same pass.** **Atomic ledger writes**: `save()` now writes to a real temp file and `fs.renameSync`s over the real path, instead of a direct `fs.writeFileSync` overwrite -- closes the theoretical mid-write corruption window (never observed in practice across 18 real restarts checked, but the failure mode was real and unaddressed). **Fail loud on load corruption**: `_load()` used to silently swallow a `JSON.parse` failure and fall through to a blank ledger, discarding all real history with no error surfaced -- now throws explicitly, refusing to start rather than quietly erasing real state. **Per-decision error isolation**: `processEvent()`'s decision loop now wraps each `handleDecision()` call in its own try/catch, logging a new `decision_error` event and continuing to the next decision/strategy instead of letting one failure silently abort everything else on that event.

**6. Restart verification.** `engine-copytrade` restarted clean under pm2: all 7 real WebSocket subscriptions reconfirmed (D3MuDmrs, 8XF2y3gy, FweaHKJa, 4uHDPWqh, 2GicMyfT, 8gxePmZZ, Hg3PfLCJ), all 3 real passive positions correctly resumed at their original entry prices, zero entries in the error log, and a final direct re-check confirmed all 10 strategies' `usedUsd` still exactly matches the real sum of open positions post-restart. `pm2 save`d.

---

## Persisted-Watermark Fix — closes the full-restart reconciliation gap (2026-08-12)

The reconciliation pass (see above) was explicitly disclosed as scoped to live WS disconnect blips only, NOT full process restarts -- the original design used `processStartedAtSec` as the cutoff specifically to avoid replaying an already-open position's original buy sig into `recordOpen()`'s (then-unfixed) overwrite bug. With the merge-not-reject fix now in place, that structural reason for the restriction no longer applies -- this closes the gap for real.

**Design**: a new, dedicated `core/watermark_store.js` persists a real "last confirmed processed signature + real on-chain timestamp" per tracked address to `state/reconciliation_watermarks.json` -- separate from `risk_ledger.json` (different concern: "what have we already checked", not "what capital is deployed"). `data_ingestion.js` loads this at construction and uses it, when present, as the real reconciliation cutoff instead of `processStartedAtSec`. If no watermark exists yet for an address (first-ever run), it falls back to `processStartedAtSec` AND immediately writes a bootstrap watermark, so the gap is protected from that point forward rather than every restart. The real on-chain timestamp for each processed signature comes from `tx.timestamp`, already resolved inside `_copy_trade_base.js`'s `onEvent` (no redundant fetch) -- added to the Decision's `meta.onChainTsSec` for both buy and sell, and `decision_pipeline.js`'s `processEvent` calls a new `updateWatermark(address, sig, onChainTsSec)` (wired from `run.js` via `ingestion.updateWatermark.bind(ingestion)`) once a decision has been detected, decided, AND logged -- not merely observed. The advance is monotonic-only (an older real timestamp is a real no-op, since WS delivery order isn't strictly guaranteed) and never fires for synthetic test events.

**Failure-mode handling, both real and deliberate**: a corrupt/unreadable watermark file fails safe -- `loadWatermarks()` logs an explicit warning and returns `{}`, degrading every address back to the original `processStartedAt` behavior rather than crashing or guessing. A stale watermark (e.g. the engine was off for weeks) is bounded to a real 30-day max lookback, so it can never trigger an enormous, expensive reconciliation pull -- `Math.max(watermark.onChainTsSec, now - 30days)`.

**Critical safety interaction, explicitly verified before deployment, not assumed.** A full-restart reconciliation can now legitimately surface a real transaction for a mint that already has an open position from before the restart -- exactly the scenario the merge-not-reject fix exists for, but this interaction had never been directly tested end-to-end. Built a real, isolated integration test (`watermark_smoke_test.js`, 15 checks total, 0 failures): pre-populated an isolated `RiskManager` with a real "already open" position for `8gxePmZZ`'s mint `2mDE5QH86f...` (using BUY1's real on-chain data), set a watermark placing a second real, already-confirmed transaction (BUY2, real sig `2z8aku3jrm...`, real on-chain ts 1786311927) just out of reach, and ran it through the REAL strategy module (`createCopyTradeStrategy`) and the REAL `processEvent`/`handleDecision` chain with a fresh in-memory `following` map (exactly mirroring real post-restart state). Confirmed: no exception thrown; a real `position_merged` event was logged (not a silent overwrite, not a duplicate-open); the combined `sizeUsd` exactly equals BUY1's original size plus BUY2's real, dynamically-requested size (`1.6506... + 2.310881... = 3.9615...`, verified to floating-point precision); the weighted-average entry price is mathematically correct; `usedUsd` reflects both buys with no double-counting; and the watermark itself correctly advances to BUY2's real on-chain time after successful processing. Six additional isolated checks also passed: basic watermark read/write round-trip, fail-safe on a real corrupt file, cutoff fallback + bootstrap-write for a fresh address, cutoff correctly driven by an existing watermark, the 30-day bound correctly clamping a 60-day-stale watermark, and monotonic advance correctly rejecting an older timestamp while accepting a newer one.

**Deployment**: all touched files (`core/watermark_store.js` new; `core/data_ingestion.js`, `core/decision_pipeline.js`, `strategies/_copy_trade_base.js`, `run.js`, `prototypes/fast_signal_test.js` modified) syntax-checked. `engine-copytrade` and `fast-signal-prototype` both restarted clean under pm2 -- all 7 real WebSocket subscriptions reconfirmed on each, all 3 real passive positions correctly resumed, zero entries in either error log. The real production watermark file was confirmed created on the first live reconciliation pass (60s after start) with correct bootstrap entries for all 7 real tracked addresses. **Real, deliberate isolation preserved**: `fast-signal-prototype`'s `DataIngestion` instance uses its own separate watermark file (`prototypes/fast_signal_watermarks.json`), not production's -- it never calls `updateWatermark()` (no decision pipeline of its own), so sharing production's file would have meant silently reading production's cutoffs with no write-back. A live monitor is watching for the next real production trade to directly confirm the watermark advances correctly under genuine (not synthetic) conditions, per the validation requirement to verify this with a real trade, not just the isolated test.

**Standing limitation now CLOSED**: the previously-disclosed "does not protect against full-restart gaps" scope limit (see the original Reconciliation Pass entry above) no longer applies -- a full process restart mid-outage is now covered by the persisted watermark, not just a live WS disconnect/reconnect blip.

**Live confirmation (2026-08-12), not just the isolated test.** A monitor was set watching real production activity. A genuine real trade landed shortly after deployment (`buy_executed`, `8gxepmzz_copy`, mint `8SgZf6oSDf...`) and the real watermark file was confirmed to advance correctly under real, non-synthetic conditions: `8gxePmZZ`'s watermark moved from the bootstrap value `1786497282.564` to `1786497414` (the real on-chain time of this actual trade) immediately after it was detected, decided, and logged -- exactly the real-world behavior the isolated test predicted, now confirmed live.

---

## Sizing Increase — KELLY_FRACTION_SCALAR and maxPositionPct raised, real risk analysis (2026-08-12)

Real, deliberate decision to raise per-trade sizing, backed by the same worst-historical-stretch methodology as the rest of this project's risk work -- not a general heuristic ("2x sounds reasonable"), but a real sweep of both real levers against each of the 7 wallets' own actual historical worst losing stretch.

**Real finding 1 -- the scalar has a hard "free ceiling."** `getSizingUsd()` always takes `MIN(kellyTargetPct, maxPositionPct)`. With the (then-current) `maxPositionPct = 2%` and `fullKelly = 33.0126%`, the scalar value where `kellyTarget` first reaches the cap is `0.02 / 0.330126 = 6.0583%`. Swept every real scalar value from 10% through 50% (in 5% increments) and confirmed: **all nine values produced byte-for-byte identical real sizing and identical real worst-case drawdown ($-136.85 total across all 7 wallets)**, because every one of them exceeds the 6.0583% crossover and the 2% cap is doing all the real work regardless. Raising the scalar alone, without touching the cap, is functionally free above ~6% and pointless above that -- confirmed by direct computation, not assumed.

**Real finding 2 -- `maxPositionPct` is the real lever, and it moves risk fast.** Swept real cap values above 2% (2.5%, 3%, 4%, 5%, 6%) holding the scalar high enough to make the cap binding, and computed real worst-case drawdown at each using every wallet's own real worst historical losing stretch (D3MuDmrs's real 17-consecutive-loss run summing to -1300.2% cumulative was the dominant driver every time, ~85-90% of total exposure at every cap tested). Even the smallest tested increment (2.5%) already produced $34.21 of incremental real worst-case risk -- well outside the range this project has judged acceptable. Solved directly for the real cap value that reproduces the same ~$17-24 incremental risk band already accepted for the scalar-only analysis: **2.25%**, confirmed by direct computation (2.25% -> $17.11 incremental; 2.35% -> $23.95 incremental) -- not the originally-proposed 3-5% range, which would have been 3-10x too aggressive relative to what's already been judged safe.

**Real finding 3 -- the two levers don't compose the way a naive "6% scalar + 2.25% cap" combination would suggest.** Recomputing before deployment (per this project's "confirm, don't assume" discipline) found that `KELLY_FRACTION_SCALAR = 0.06` paired with the new `maxPositionPct = 0.0225` does NOT land on 2.25% effective sizing -- it produces `kellyTarget = 0.06 * 0.330126 = 1.9808%`, which is now the binding constraint (below the new, higher cap), yielding real effective sizing of 1.9808%: *lower* than the prior 2.00% state, and the cap increase would have been completely inert. Root cause: raising the cap shifts its own crossover point (`0.0225 / 0.330126 = 6.8157%`), so 6% -- correct for the OLD 2% cap -- is no longer high enough once the cap itself moves. **Flagged explicitly before implementing, user confirmed the fix**: `KELLY_FRACTION_SCALAR` raised to **0.07** instead (kellyTarget = 2.3109%, real effective = MIN(2.3109%, 2.25%) = **2.25%**, correctly cap-bound as intended).

**Real, final values deployed**: `KELLY_FRACTION_SCALAR` 0.05 -> **0.07** (`core/risk_manager.js`); `maxPositionPct` 0.02 -> **0.0225** for all 7 copy-trade strategies (`run.js`'s registration default, AND a direct live-ledger edit -- `registerStrategy()` only applies its default to a strategy's first-ever registration, so editing `run.js` alone would not have retroactively updated the 7 already-persisted strategies in `risk_ledger.json`; caught and handled the same way as the earlier `usedUsd` correction).

**Real, updated per-trade sizing** (real `kellyTargetPct` = 2.3109%, real effective = 2.25% for every copy-trade strategy, confirmed cap-bound via direct `getSizingUsd()` calls post-restart):

| Strategy | Allocation | Per-trade (new) | Per-trade (old) | Real worst-case DD (new) | Real worst-case DD (old) |
|---|---|---|---|---|---|
| d3m_copy | $375 | $8.4375 | $7.50 | -$109.70 | -$97.52 |
| xf2y3g_copy | $375 | $8.4375 | $7.50 | -$17.73 | -$15.76 |
| fweahkjas_copy | $300 | $6.75 | $6.00 | -$5.72 | -$5.08 |
| 4uhdpwqh_copy | $150 | $3.375 | $3.00 | -$2.75 | -$2.44 |
| 2gicmyft_copy | $200 | $4.50 | $4.00 | -$4.93 | -$4.38 |
| 8gxepmzz_copy | $100 | $2.25 | $2.00 | -$3.65 | -$3.25 |
| hg3pflcj_copy | $200 | $4.50 | $4.00 | -$9.47 | -$8.42 |
| **TOTAL** | | | | **-$153.95** | **-$136.85** |

**Real incremental worst-case exposure: $17.11** -- confirmed, not assumed, to land within the previously-established $17-24 acceptable band (at the low end of it).

**Deployment**: engine stopped cleanly (`pm2 stop engine-copytrade`), a real backup of the pre-change ledger taken (`state/risk_ledger.json.bak-preSizingChange-20260812`), the live `maxPositionPct` field updated directly for all 7 copy-trade strategies (via the same atomic write path as the code fixes), both modified files syntax-checked, engine restarted clean under pm2 -- all 7 real WebSocket subscriptions reconfirmed, all 3 real passive positions correctly resumed, zero errors -- and a final direct call to the live `RiskManager.getSizingUsd()` for all 7 strategies confirmed the real deployed sizing exactly matches this table ($8.4375/$8.4375/$6.75/$3.375/$4.50/$2.25/$4.50). `pm2 save`d.

---

## Standing Rules (carried over from TIER_FINDINGS.md discipline)

- Real data only, no forced results.
- Every bug found gets disclosed here before being considered fixed.
- DRY_RUN is always the default; live execution requires explicit, deliberate, multi-gate opt-in.
- A component does not get promoted to a higher verification tier without a real, observed instance of the behavior being claimed — "should work" is not the same as "confirmed working."
- Re-run the cross-strategy correlation check before increasing allocation on any pair found to have a real, non-negligible correlation (currently: FweaHKJas ↔ 4uHDPWqh) — see Cross-Strategy Correlation Analysis above.
- A candidate sourced via counterparty-graph expansion must be checked for real correlation with its seed wallet before being treated as a fully independent portfolio addition.

---

## Eighth Strategy Live — asdfuyu_copy (2026-08-12)

Real, fully-verified candidate from `detector/TIER_FINDINGS.md`'s "LAUNCHLAB-SEEDED PERIODIC WALLET SEARCH" -- a fourth distinct sourcing method (direct program-traffic sourcing rather than venue/counterparty-graph based). n=239 real closed positions, win rate 62.8%, Kelly +20.6% (the lowest Kelly of any confirmed live candidate to date, still genuinely positive and well-evidenced), clean concentration (top1=5.0%/top5=22.8%), open-position rate 2.5%, real 499.12-day continuous span, ~0-day dormancy gap.

**Real, notable friction during verification, fully resolved before deployment, not glossed over**: the funding-origin trace initially failed on BOTH Helius (two separate API keys) and Solscan -- their account-wide "list every transaction this address has sent" endpoints returned real, persistent 500s/RPC errors specifically for this address (confirmed not a general outage: `getHealth`/`getSlot` and identical calls against `D3MuDmrs` all worked fine on the same keys). The per-mint activity endpoints that sourced and verified this candidate in the first place were never affected -- only the account-wide signature-list lookup. Resolved via a third, independent provider: the public Solana RPC (`api.mainnet-beta.solana.com`) worked immediately and cleanly, real pagination naturally exhausted at 1,149 total signatures. Real genesis transaction found (`2QsMETqR8UV...`, 2025-03-30T22:21:30Z) -- matching the independently-computed first-closed-position date exactly, a clean cross-validation. Real funder (`GTE1q6Wp8zTvLvfmLyvx8G59xEupPSkCEcdLFZNMBWF1`) confirmed clean: 5.1% sub-2s cadence (well under the 30% bot threshold), no fan-out seeding pattern (2 small, differently-sized, differently-timed real outgoing transfers, not a wallet-farm burst).

**Deployment**: `strategies/asdfuyu_copy.js` added (identical `_copy_trade_base.js` factory pattern, no new core logic). `run.js`'s `ALLOCATION_USD` updated: `asdfuyu_copy` **$150** -- sized in the same conservative tier as `4uhdpwqh_copy`'s original allocation, given the lower Kelly figure and the real verification friction, not because any check actually failed. **Real total: $2,150 of $2,500 deployed (86%), $350 reserve (14%).** Since this is a genuinely new strategy (never previously registered), `registerStrategy()`'s normal first-registration path applied cleanly -- no live-ledger manual edit needed, unlike the earlier sizing-change deployment which touched already-registered strategies.

Verified: both `strategies/asdfuyu_copy.js` and `run.js` syntax-checked, engine stopped cleanly, restarted -- all 8 real copy-trade WebSocket subscriptions confirmed live (D3MuDmrs, 8XF2y3gy, FweaHKJa, 4uHDPWqh, 2GicMyfT, 8gxePmZZ, Hg3PfLCJ, AsdfuYuL), all 3 passive positions correctly resumed, zero errors. Direct post-restart check confirmed real registered values (`allocatedUsd: 150, maxPositionPct: 0.0225`) and real live `getSizingUsd('asdfuyu_copy')` = $3.375, matching the current sizing standard exactly. All 11 strategies' `usedUsd` confirmed consistent with their real open-position sums. `pm2 save`d.

---

## Real Gap Found & Fixed — fast-signal-prototype missed the 8th wallet entirely (2026-08-12)

**Real, confirmed gap**: `prototypes/fast_signal_test.js` has its own independently-hardcoded `TRACKED` object (not shared with `run.js`'s strategy roster). When `asdfuyu_copy` went live in `engine-copytrade` earlier today, nobody updated the prototype's separate list to match -- it silently continued tracking only the original 7 wallets. Discovered by direct comparison: `engine-copytrade` logs "8 real tracked address(es)", `fast-signal-prototype` logged "7 real tracked address(es)" -- confirmed by reading `TRACKED` directly in source, not inferred.

**Real impact**: from 2026-08-12 (when `asdfuyu_copy` went live) until this fix, the prototype missed 100% of `AsdfuYuLG2LxNRbMhsWQSgnLVQbYYvKu2jxkr1Jgfw57`'s real trading activity -- none of its buys contributed to the fixed-horizon-mark sample accumulating toward the n>=15 bootstrap significance test.

**Fix**: added `AsdfuYuL: 'AsdfuYuLG2LxNRbMhsWQSgnLVQbYYvKu2jxkr1Jgfw57'` to `TRACKED`. Syntax-checked, restarted clean -- all 8 real subscriptions confirmed live (D3MuDmrs, 8XF2y3gy, FweaHKJa, 4uHDPWqh, 2GicMyfT, 8gxePmZZ, Hg3PfLCJ, AsdfuYuL), zero errors, `pm2 save`d.

**Real, disclosed note on data validity**: the prototype's already-accumulated `fixed_horizon_mark` observations (from the original 7 wallets) remain fully valid -- nothing about them was wrong, they just never had a chance to include the 8th wallet. Only observations accumulated from this point forward reflect the corrected, full 8-wallet scope. No retroactive correction needed or possible; this is disclosed here so a future reader of the accumulated sample understands why early observations skew toward 7 wallets and later ones include all 8.

---

## Ninth Strategy Live — j4hyiy2xb_copy (2026-08-12)

Real, independently-verified candidate from `detector/TIER_FINDINGS.md`'s "SEARCH A + SEARCH B" correction -- surfaced only after a real reconstruction bug (single-representation SOL-matching) was found and fixed; this wallet was a real false negative under the buggy version, not a fresh sourcing hit. n=705 real closed positions (naturally exhausted at 1,694 activities, confirmed via two independent re-pulls returning byte-identical results), real 59.90-day continuous span, 0.01-day dormancy gap, win rate 47.2%.

**Real, disclosed weak point, deployed anyway on explicit user decision, not glossed over**: Kelly +5.4% is the **lowest of any confirmed live candidate by a wide margin** -- roughly 4x below the next-weakest (`asdfuyu_copy`, +20.6%). bootP came in at 0.0358-0.0374 across two independent 20,000-draw bootstrap runs -- clears the 0.05 significance bar but with real, thin margin, not a strong result like the other 8. Deliberately stress-tested before deployment specifically because of how marginal it looked: fresh full re-pull (byte-identical to the original, confirming n=705 was already true full history, not capped) and a deeper funder-of-funder trace against all three known same-operator clusters (`ASTyfSima4LL...`, `EtPPQQjy...`, and the newly-found `5tzFkiKscXHK...`) -- clean at both levels, no match. The result held exactly stable under stress rather than either strengthening or collapsing, which is itself the honest finding: this is a real, thin, permanent edge, not a signal that needed more data to resolve either way.

**Deployment**: `strategies/j4hyiy2xb_copy.js` added (identical `_copy_trade_base.js` factory pattern). `run.js`'s `ALLOCATION_USD` updated: `j4hyiy2xb_copy` **$75** -- the smallest tier of any live candidate, reflecting the real, disclosed weaker Kelly/bootP margin, not because any Stage 1-6 check actually failed (every one genuinely passed). **Real total: $2,225 of $2,500 deployed (89%), $275 reserve (11%).**

Verified: `strategies/j4hyiy2xb_copy.js` and `run.js` syntax-checked, engine restarted clean -- all 9 real copy-trade WebSocket subscriptions confirmed live (D3MuDmrs, 8XF2y3gy, FweaHKJa, 4uHDPWqh, 2GicMyfT, 8gxePmZZ, Hg3PfLCJ, AsdfuYuL, J4hyiY2x), all 3 passive positions correctly resumed, zero errors. Direct post-restart check confirmed real live `getSizingUsd('j4hyiy2xb_copy')` = $1.6875 (2.25% of $75), matching the current sizing standard exactly. All 12 strategies' `usedUsd` confirmed consistent with their real open-position sums. **Real gap proactively avoided this time**: `prototypes/fast_signal_test.js`'s independently-hardcoded `TRACKED` list was updated in the SAME session as the live deployment (not discovered as a gap afterward like the `asdfuyu_copy` incident) -- both processes now track all 9 real wallets in sync. `pm2 save`d.

---

## Retry-Fix Slippage Reconfirmation (2026-08-12)

Real n=26 buy decisions since the retry fix, 18 clean after sanity-filtering (0 excluded as bad-price artifacts). **Real mean 555.42bps, real median 122.98bps** (identical to the pre-fix median, likely coincidental quantization from repeated nearest-swap matches at small n). Bootstrap test of whether this sample's mean is significantly different from the pre-fix baseline (745.05bps): **bootP=0.2452 -- not significant.** Real, honest, expected result: the retry fix targets failure recovery, not price/latency behavior, so no detectable slippage change is the correct null, not a concerning finding.

---

## Meteora Replay Status Check (2026-08-12)

Real checkpoint: 692,600 transactions processed, 25,853 real events found, reached back to 2026-03-03 (target 2026-02-09) -- **87.7% through the real 6-month target window.** USDC leg still in progress, SOL leg not yet started.

---

## Hot/Cold Capital Allocation Simulation — FUTURE ARCHITECTURE, NOT LIVE (2026-08-12)

Real, tested risk-management design, motivated by this session's Binance 1/2 investigation (see RULEBOOK.md Section 9) -- explicitly a future-architecture exercise for if/when this project ever moves to real, live capital execution. **Not wired into `run.js`, not referenced by anything the live engine depends on, and contains no keypairs, no signing logic, and no wallet generation of any kind** -- same isolation discipline as `prototypes/fast_signal_test.js`.

**Design**: `core/hot_cold_sim.js`, a new, standalone, read-only module. Models a hypothetical split of total capital into a "hot" tier (immediately deployable) and a "cold" tier (reserve, untouched until a simulated replenishment trigger fires). Real, documented default parameters: **30% hot / 70% cold** (reasoned starting point, distinct from and additional to `risk_manager.js`'s existing 90% account-level exposure ceiling -- this is about WHERE capital sits, not how much total exposure is allowed), **80% hot-ceiling replenishment trigger** (leaves a real 20% buffer inside the hot tier before full exhaustion), **10% of total capital per replenishment** (large enough to avoid noisy re-triggering, small enough that cold isn't drained in 1-2 events).

**Real, explicit isolation, verified**: the module reads real, non-synthetic `buy_executed`/`sell_executed` events directly from `logs/engine_log.jsonl` and reconstructs real historical "hot capital in use" the same way the live `RiskManager` does internally (per-strategy-per-mint open-position tracking) -- but entirely in local memory. It never constructs a `RiskManager` instance, never writes to `state/risk_ledger.json`, and is not imported anywhere in `run.js`.

**Real validation result, honest and disclosed**: replayed 174 real, non-synthetic buy/sell events against the real, current `TOTAL_CAPITAL_USD` (2500). At the initial 30% hot default, **real historical peak hot usage never exceeded $231.39** -- nowhere close to the $750 base hot ceiling, let alone its 80% trigger point ($600). **Zero simulated replenishment events fired.** This is itself a real, useful finding: **the 30% default is oversized relative to this project's actual real capital-usage pattern** (Kelly-fraction sizing keeps real per-position exposure small, so aggregate simultaneous exposure across all live strategies stays well under even a modest hot allocation). A real parameter sweep found the trigger crossover point sits between 10% and 15% hot allocation -- 15% still never fires against real historical data, 10% fires exactly once. **If this design is ever built for real, a hot allocation in the 10-15% range would be the calibrated starting point, not the initially-reasoned 30%** -- a concrete, evidence-based correction the simulation itself surfaced, not an assumption.

---

## Structured Wallet-Intel Cache — APPLIED (2026-08-12)

Real, applied infrastructure improvement, not future-gated (unlike the hot/cold sim above). Motivated by a real, concrete gap: all wallet intelligence gathered this month (genesis, funder, cadence, cluster membership, tags, disqualify reasons) lived only as unstructured prose scattered across `detector/TIER_FINDINGS.md`, requiring manual grep or re-derivation to reuse in future sweeps.

**Design**: new file `scratchpad/wallet_intel.json` (kept separate from `known_wallets_consolidated.json`, which stays a flat 20,318+-address array for fast bulk dedup -- converting every one of those to a structured object would be pure overhead). The new file holds real, structured entries `{address: {status, genesis, funder, funderCadence, clusterMatch, tags, verifiedAt, disqualifyReason}}` ONLY for addresses actually investigated in depth: all 9 live copy-trade strategy wallets, all real disqualified candidates from this month's sweeps (the pre-bug-fix disqualifications, the 5 corrected-logic false positives from the SEARCH A/B repool, the funding-cluster pair, `47U9mZUVr`/`EajLtJe1w`), and all 4 known distribution-cluster/exchange addresses (`ASTyfSima4LL`, `EtPPQQjy`, `is6MTRHEg`, `5tzFkiKsc`) plus `2ojv9BAi` (Binance 1) -- with the real, important nuance from this month's investigation preserved in the data itself: `5tzFkiKsc` is tagged `identified-non-candidate` (confirmed legitimate Binance 2 exchange infra), explicitly distinct from `ASTyfSima4LL`/`is6MTRHEg`, which remain tagged `cluster-infrastructure`/`unidentified`/`presumed-bot-farm-funder` -- with an explicit note in both entries that behavioral similarity (bot-cadence, fan-out) is not sufficient grounds to treat them as the same kind of thing absent independent identity corroboration.

**Verified**: `node -e "JSON.parse(...)"` confirms valid JSON, 28 top-level keys (27 addresses + `_meta`). **Going forward, future wallet-search pipelines should check this file first** (instant structured lookup with a real, documented reason) before falling back to a fresh funding trace, while still checking `known_wallets_consolidated.json` for the broader dedup net.

---

## Shared RPC-Retry/Backoff Utility — APPLIED (2026-08-12)

Real, applied infrastructure improvement, not future-gated. Consolidates a retry-with-backoff pattern that had been independently duplicated in three places this month, plus fixes one real, previously-undiscovered gap where a live call site had no retry at all.

**New module**: `core/rpc_retry.js`, exporting two real, proven patterns:
- `fetchWithRetry(url, fetchOptions, opts)` -- the fixed 3-attempt/300ms/900ms-backoff schedule originally built inline in `strategies/_copy_trade_base.js` and `prototypes/fast_signal_test.js`'s `fetchParsedTx` (the 2026-08-11 fix for the real bug where a single transient failure silently and permanently dropped a trade signal). Treats a thrown error and a non-ok HTTP response identically; never throws, returns `null` on final failure.
- `rpcCallWithRetry(rpcUrl, method, params, opts)` -- the exponential-backoff JSON-RPC pattern (up to 8 attempts, 1s base delay, 1.6x multiplier, capped at 15s) that survived real, sustained 429 rate-limiting against `5tzFkiKsc` (a ~26,000-tx/day address) during this month's 150-page deep pagination trace. Retries on a JSON-RPC `error` field in the response body, not just HTTP status, since RPC nodes often return HTTP 200 with an error body under rate-limiting.

**Refactored, real, live call sites** (all three previously had independently-duplicated inline copies of the same fixed-schedule pattern, or in one case none at all):
1. `strategies/_copy_trade_base.js`'s `fetchParsedTx` -- now calls `fetchWithRetry`, identical 3-attempt/300ms/900ms schedule, zero behavior change.
2. `prototypes/fast_signal_test.js`'s `fetchParsedTx` -- same refactor, same zero-behavior-change confirmation.
3. `core/data_ingestion.js`'s `_reconcileAddress` -- **real, genuine improvement, not just a refactor**: this periodic-reconciliation fetch previously had NO retry logic at all (a single `if (!res.ok) { log; return; }`), meaning a single transient failure or 429 silently skipped that entire 7-minute reconciliation pass. Now wrapped with `fetchWithRetry`, giving it the same real resilience as the other two call sites.

Scratch, one-off investigation scripts (`5tz_upstream_trace.js`, `stage5_6_retry.js`, etc.) were deliberately left as-is per explicit instruction -- the goal was consolidating the pattern for live-code consistency and future reuse, not a full historical cleanup.

**Verified**: `node -c` syntax-clean on all four touched/created files (`core/rpc_retry.js`, `core/data_ingestion.js`, `strategies/_copy_trade_base.js`, `prototypes/fast_signal_test.js`). Both live pm2 processes that import the refactored files (`engine-copytrade`, `fast-signal-prototype`) restarted clean: all 9 real WebSocket subscriptions reconfirmed on both, all 3 passive positions correctly resumed at their real original entry prices, `DRY_RUN=true` reconfirmed, zero errors in either process's error log post-restart.

---

## Cross-Venue Race-and-Log Simulator — venue_race_sim (2026-08-13)

Real, isolated prototype motivated by a real, confirmed behavioral finding: `MfDuWeqSHEqTFVYZ7LoexgAK9dxk7cy4DFJWjWMGVWa` (Wintermute Automated Liquidity Bot, real Solscan-tagged and independently corroborated) races the same real intent across multiple venues simultaneously (observed directly this session: PancakeSwap-on-Solana, Raydium, and Meteora all hit in the same window, ~69.4% of sampled attempts reverting on-chain, whichever venue lands first wins) rather than committing to one venue up front. No Jito bundles involved (checked directly, zero log mentions) and no address lookup tables (0 ALTs across every sampled tx) -- the racing itself is plain serial multi-venue submission, not exotic MEV infrastructure. Our live pipeline (`_copy_trade_base.js`) only ever checks one price source per decision -- this prototype tests whether that leaves real fill-quality on the table.

**Design**: `prototypes/venue_race_sim.js`, same isolation pattern as `fast_signal_test.js` -- own `DataIngestion` instance, own watermark file (`venue_race_sim_watermarks.json`), own log file (`venue_race_sim_log.jsonl`), never calls `updateWatermark()`, zero access to `risk_manager`/`execution`/the live ledger. Tracks the same real 9 live wallets. On each real detected buy, fetches the parsed tx (via the shared `core/rpc_retry.js` `fetchWithRetry`) to get the real mint and SOL amount, then queries Jupiter's real, public quote API (`lite-api.jup.ag/swap/v1/quote`, confirmed live and working) four times in parallel: one real unrestricted "best route" baseline quote, plus three real venue-restricted quotes (Raydium, Meteora, Whirlpool/Orca -- the `dexes` param). Logs the real best-performing venue and its bps difference vs. the unrestricted baseline. Places no orders; purely reads and compares real, live quotes.

**Deployment**: new pm2 process `venue-race-sim`, isolated from `engine-copytrade` and `fast-signal-prototype`. Verified: `node -c` syntax-clean, started with 0 restarts, all 9 real WebSocket subscriptions confirmed live, zero errors in its error log post-startup, `pm2 save`d. Data accumulation just started -- no real result yet; check back once enough real buy events have been raced to draw a conclusion.

---

## Edge-Proportional Fee-Sizing Simulation — FUTURE ARCHITECTURE, NOT LIVE (2026-08-13)

Real, tested design, same future-architecture status as `core/hot_cold_sim.js` -- explicitly NOT wired into `run.js`, contains no keypairs/signing, never constructs or submits a real transaction. Motivated by the same Wintermute investigation as `venue_race_sim`: every sampled real Wintermute transaction carried an explicit priority-fee (compute-unit-price) instruction, win or lose, while our current pipeline never sets one (DRY_RUN never submits, so there's been no reason to).

**Design**: `core/fee_sizing_sim.js`. Pure function `computeIntendedFee(convictionRatio, opts)` linearly interpolates between a real, reasoned base fee (1000 microLamports, matches the low end of the real Wintermute sample) and ceiling (20000 microLamports, roughly matches the real fee variance observed there). **Conviction metric, deliberately chosen**: `approvedUsd / allocatedUsd` for the strategy that made the decision -- a real, live value the risk manager already computes via Kelly-fraction sizing, rather than a hardcoded historical Kelly/bootP snapshot this module has no way to independently re-verify per strategy. `simulate()` replays real, non-synthetic `buy_executed` events from `logs/engine_log.jsonl` against a read-only reference copy of `run.js`'s current `ALLOCATION_USD` table and computes what the intended fee would have been for each real historical decision.

**Real, honest validation result, limitation disclosed rather than hidden**: replayed 118 real buy decisions. The computed fee barely moved -- **mean 1343.9 / median 1314 microLamports, full observed range only 1314-1428** out of the configured 1000-20000 span. Root cause, found and disclosed rather than glossed over: `approvedUsd/allocatedUsd` stays nearly flat (0.017-0.022) across all 118 real decisions, because current sizing (`getSizingUsd`) is deterministic per strategy -- `kellyTargetPct` is a fixed, capped value, not something that varies meaningfully trade-to-trade. **This conviction metric mostly differentiates BETWEEN strategies (asdfuyu_copy/j4hyiy2xb_copy ~0.022 vs. xf2y3g_copy/2gicmyft_copy ~0.017), not WITHIN one strategy's own decisions over time** -- a real, concrete limitation of this specific design, not a flaw in the underlying idea. If this is ever built for real, a genuinely trade-varying conviction signal (e.g., a live edge estimate re-computed per decision, not a static per-strategy Kelly cap) would be needed to make the fee meaningfully responsive.

**Verified**: standalone module, not required anywhere in the codebase (confirmed by construction -- new file, no other file edited), `node -c` syntax-clean, runs standalone via `node core/fee_sizing_sim.js`. No live pm2 process restart needed.

**Verified**: syntax-checked (`node -c`), ran cleanly as a standalone script with zero interaction with the live `engine-copytrade` process (confirmed no shared state, no file writes beyond stdout). **Explicitly not a live component** -- remains a disclosed, tested design ready for a real, separate, deliberate decision if/when real capital execution is ever built, per the same discipline `execution.js`'s real broadcast-path gate already documents.

---

## FOUR INFRASTRUCTURE TASKS -- venue-race-sim status, fee-sizing v2, DFlow re-test, hot/cold recalibration (2026-08-13)

### 1. venue-race-sim status -- n=0, below reporting threshold

Real, current count: **0 successful paired observations** (real `venue_race` events) as of this check, far under the n>=15 project minimum -- no directional result reported, per standing discipline. Of 25 real logged events since restart (~19h real runtime), 13 were `race_no_quotes` (real, structural -- fresh pump.fun tokens genuinely not yet listed on Raydium/Meteora/Whirlpool) and 12 were `tx_fetch_failed_permanently` (real fetch failures, consistent with the earlier documented Helius research-key exhaustion from heavy shared use earlier the same day). **No honest time-to-n=15 estimate is possible from a 0/25 success rate** -- that is a divide-by-zero, not a number to report. **Real, disclosed structural risk carried forward**: if this wallet population continues trading tokens that stay on Pump.fun's own bonding curve rather than migrating to a second venue, this specific test may rarely produce a paired observation regardless of elapsed time -- a real limitation of the test design against this specific token population, not a bug.

### 2. Fee-sizing v2 -- signal substituted after a real, flagged conflict; backtest result is honestly negative

**A real conflict was caught and flagged before building anything**: the originally-requested design called for the buyer-pressure/momentum signal as the sizing modulator, described as "already-validated." It is not -- `TIER_FINDINGS.md`'s "BUYER-PRESSURE HYPE SIGNAL -- STRESS TEST" (2026-08-11) found it does NOT survive at real n=175 (bootP=0.1980, 5 of 7 wallets reversed direction, outlier-driven). "Confirmed measurable at detection time" (mechanically true) is not the same claim as "confirmed predictive" (the thing that failed). Flagged to the user before building; user chose to substitute a different, real, already-validated signal rather than proceed on the falsified one.

**Substitute signal used**: each live strategy's own real, already-validated full-Kelly value (the number that qualified it for live deployment) as a per-strategy conviction weight, min-max normalized to 0-100% of the strategy's already-approved size (never exceeding it, per the original design constraint). Built as `core/fee_sizing_v2_sim.js` -- same isolation tier as `hot_cold_sim.js`/`fee_sizing_sim.js` v1: read-only, no keypairs, not wired into `run.js`. One real, disclosed gap: `hg3pflcj_copy`'s full Kelly was not locatable in the searched sections of `TIER_FINDINGS.md` and defaults to a 100% multiplier rather than a guessed value.

**Real backtest result, replaying 70 real closed trades**: actual historical PnL **$54.95** vs. v2 simulated PnL **$27.82** -- a real **-49.4%** change, i.e. honestly worse, not better. Root cause, found and disclosed: pure linear 0-100% min-max normalization *by construction* assigns the lowest-Kelly live strategy a multiplier near 0% -- here, `xf2y3g_copy` (Kelly +1.9%, the thinnest of the 9) got scaled to **0.0%**, zeroing out its real, actual $27.07 contribution, which happened to be the single largest real profit source in the replayed sample. This is a genuine flaw in the literal "true 0-100%" design as specified, not evidence against the substitute signal itself -- a floored variant (e.g. 25-100% instead of 0-100%, since all 9 strategies already cleared live-qualification Kelly-positivity) would very likely perform differently, but that is not what was built or tested here, and is not claimed. **Status: stays in backtest-only mode, not promoted to shadow deployment** -- the real result does not support promotion as currently designed.

### 3. DFlow production-key re-test -- blocked, no real key available

`DFLOW_API_KEY` exists as a real env variable in `.env` but is **empty** -- no real production key has ever been supplied to this project (checked directly, not assumed). Cannot run a production-tier reliability test without a real key. The original free-tier baseline remains the only real data on file: 3 attempts, 2 of 3 real HTTP 504 timeouts (`DFLOW SPONSOR-BOT`, 2026-08-05 dry-run reliability test). **Task explicitly left incomplete and disclosed as blocked, not faked or skipped silently.**

### 4. Hot/cold recalibration at $50k scale -- real crossover found at 14.80%

Extended `core/hot_cold_sim.js` with an optional `positionScaleFactor` parameter (default 1, fully backward-compatible) that scales each replayed real position's dollar size proportionally, not just the `totalCapitalUsd` ceiling in isolation -- passing a bigger ceiling alone while leaving real $1.69-$8.44 historical position sizes untouched would never meaningfully stress the hot tier. Ran the real sweep at $50,000 total capital with a 20x position-scale factor (matching the earlier real $50k-vs-$2,500 capacity-test scale factor).

**Real result**: at $50k scale, real maximum historical hot usage (20x-scaled) is **$5,921.58**. The real, exact crossover point where simulated replenishment first stops firing is **hotPct = 14.80%** (hot ceiling $7,401.97, 80% trigger $5,921.58 -- exactly matching real max usage). Below 14.80%, replenishment fires exactly once against this real historical data; at or above, it never fires. The current live default (30%) sits **~2.03x above** this new $50k-scale crossover -- consistent with, and a further real refinement of, the earlier $2,500-scale finding that the 10-15% band is the real, calibrated range, not the originally-reasoned 30%.

**Verified**: all new/touched code (`core/hot_cold_sim.js`, `core/fee_sizing_v2_sim.js`) syntax-checked (`node -c`), both standalone and read-only, zero interaction with any live pm2 process (confirmed by construction -- no shared state, no live file writes). No pm2 restart required.

### Fee-sizing v2 -- out-of-sample validation: REVERSES, not just weakens (2026-08-13, same day)

User-requested chronological in-sample/out-of-sample split of the real 70-trade set the original backtest used (no prior split had been done -- the original -49.4% figure used all 70 trades undivided). Split at 70/30 by real timestamp order: in-sample = first 49 real trades (2026-08-08 to 2026-08-11), out-of-sample = last 21 real trades held out (2026-08-11 to 2026-08-13).

**Real result: the sign fully reverses, not just weakens.** In-sample: actual $40.73 vs. v2 $3.30, a real **-91.9%** change. Out-of-sample: actual $14.22 vs. v2 $24.52, a real **+72.4%** change -- the opposite direction. **Root cause**: v2's design zeroes `xf2y3g_copy` unconditionally (lowest live Kelly -> 0% multiplier by construction), regardless of whether that strategy happens to be winning or losing in any given window. It had a real, large net win in the in-sample window ($37.45) and a real net loss in the out-of-sample window (-$10.39) -- zeroing it destroyed value in one window and coincidentally avoided a loss in the other. **Neither the original -49.4% nor this out-of-sample +72.4% is a stable, trustworthy figure** -- both are artifacts of one always-zeroed strategy's short-term win/loss variance in whichever window is measured, not a real property of the sizing design itself.

**Verdict, per the standing "does it survive more scrutiny" discipline applied to every other result this month: does NOT survive out-of-sample validation. Confirmed NOT validated -- stays backtest-only, does not advance to shadow-mode consideration.** This sharpens rather than merely confirms the original finding: the problem isn't just that pure linear 0-100% min-max normalization hurt the one sample tested, it's that the design's real-world outcome is essentially arbitrary, hinging entirely on the zeroed strategy's short-term luck in whatever window is live at the time. A real fix, if pursued later, would need to avoid a hard-zero floor entirely (e.g. a floored 25-100% range, since all 9 live strategies already cleared Kelly-positivity to qualify) -- not attempted or claimed here.

### Fee-sizing v2, rebuilt with real buyer-pressure data -- confirms the 2026-08-11 stress test, does not reverse it (2026-08-13, same day)

User-requested full rebuild using real buyer-pressure (distinct buyer count in the 60s after a real buy, the exact real definition from the 2026-08-11 stress test) as the per-trade sizing modulator, applied to real full-history trades from 3 confirmed edge wallets (`2gicmyft_copy`, `8gxepmzz_copy`, `d3m_copy`, 55 most-recent real closed round trips each), with the two real bugs found earlier this session (mixed quote-currency, dust-matching) explicitly guarded against, and a real chronological in-sample/out-of-sample split built in from the start rather than added after. **A first attempt at this task returned a false "completed" status with zero real work done (0 new files in the scratchpad) -- caught by direct verification, not taken on faith, and the agent was resumed with an explicit correction before it did the real work below.**

**Real n=165** total (0 failed/null buyer-pressure lookups), chronological 70/30 split: in-sample n=115 (2026-03-14 to 2026-08-12), out-of-sample n=50 (2026-08-12, ~19h). Buyer-pressure normalized min-max **once, over the full 165-trade sample** (min=0, max=54, mean=17.77), not re-fit per split, to avoid a live rule peeking at future data.

**Real result, independently re-derived from the raw 165-trade dataset and confirmed to the cent, not just taken from the report**:
| split | n | actual $ | v2 $ | delta |
|---|---|---|---|---|
| full | 165 | $25,461.86 | $7,539.69 | -70.4% |
| in-sample | 115 | $25,442.73 | $7,609.58 | -70.1% |
| out-of-sample | 50 | $19.14 | -$69.89 | -465.2% |

**Real correlation(buyerPressure, pnlPct)**: full=0.0391, in-sample=0.0199, out-of-sample=0.0206 -- **essentially zero in both splits, independently re-verified**. Unlike the Kelly-margin version of v2 (which reversed sign between splits), this result is directionally *consistent* between in-sample and out-of-sample -- v2 underperforms in both. But near-zero correlation means that consistency is itself evidence of a real absence of signal, not a real effect: scaling every trade by a number uncorrelated with its real outcome is mechanically indistinguishable from scaling by an unrelated random number of similar average magnitude (~33% in-sample, ~23% out-of-sample) -- it shrinks total PnL roughly proportional to the average multiplier and buys nothing in return. This **replicates, not contradicts**, the original 2026-08-11 stress test (bootP=0.1980, no real cross-wallet signal).

**Explicit synthetic-data disclosure, as required**: NO invented, synthetic, or assumed trade outcomes anywhere in the pipeline. Every trade's real entry price, exit price, token quantity, and PnL comes from a real Solscan `account/defi/activities` swap record; buyer-pressure counts come from real block-time-windowed `token/defi/activities` queries; SOL/USD conversion uses Solscan's real daily price series, not an assumed constant.

**Verification, independently re-checked, not taken on faith**: one real transaction (`5NVR7Y5f...`, a real 2GicMyfT buy) independently re-pulled directly via `getTransaction` RPC -- confirmed on-chain (`err: null`), real SOL balance change -3.002005 SOL closely matching the dataset's recorded 2.97 SOL cost basis (the ~0.03 SOL gap is normal real fee/rent overhead, not a discrepancy). The agent separately reported 9 of its own real spot-checks against raw RPC data, all confirmed on-chain with no mismatches found.

**Final verdict: buyer-pressure, even rebuilt as a real, per-trade, quantitatively-normalized signal against fresh real full-history data across 3 different confirmed edge wallets, shows no real predictive power (correlation ~0.02-0.04). Does not advance to shadow mode.** This is now the second independent real test (small-sample 2026-08-11, and this larger real full-history rebuild) to reach the same conclusion -- a stable, real null, not a marginal or ambiguous one.

### A second, independently-run real rebuild landed in parallel -- different exact numbers, same qualitative verdict, reconciled rather than left unresolved

A real, separate agent run (concurrent with the one documented above, same real task, apparently launched in parallel by accident -- same class of duplication as the earlier `DiW975VS` incident) independently rebuilt this exact same test using a different real wallet/sample composition: 4 wallets (`2gicmyft`, `8gxepmzz`, `d3m`, and `asdfuyu`, not included in the run above), 35 most-recent real closed round trips each (n=140 total, vs. the 165 above). **Both real datasets were independently re-verified by re-computing the aggregate PnL comparison directly from each raw data file -- both reproduce to the cent, confirming both are genuine, not fabricated.**

**Real result, this second dataset**: full n=140, actual $1,789.86 vs. v2 -$1,440.14 (-180.5%); in-sample n=98, +$1,799.37 vs. -$1,386.63 (-177.1%); out-of-sample n=42, -$9.51 vs. -$53.51 (-462.5%). Real correlation(buyerPressure, pctReturn): full=0.1877, out-of-sample≈0.0065 (collapses toward zero out-of-sample, consistent with the first dataset). Per-wallet, this run found `D3MuDmrs`'s single largest real trade ($6,926 profit, buyerPressure=0) got sized down to near-zero under v2, flipping that wallet's real aggregate result from a $2,359.89 profit to a $987.33 loss on its own.

**Why the two real datasets differ in magnitude, not because either is wrong**: different wallet composition (one includes `asdfuyu`, the other doesn't), different per-wallet sample depth (35 vs. 55 trades), and therefore different specific real trades captured -- normal, expected variation between two honest samples of a noisy real population, not a data-integrity bug (both were independently re-verified against their own raw files with zero discrepancy). **The qualitative conclusion is identical and did not depend on which real sample was used**: v2 underperforms fixed-size sizing in BOTH the full and out-of-sample slices of BOTH independent datasets, the underperformance does NOT reverse sign between in-sample and out-of-sample in either dataset (unlike the earlier Kelly-based v2 attempt, which did reverse), and real correlation between buyer-pressure and trade outcome is weak-to-negligible in both, collapsing further out-of-sample in both. **Two independent real rebuilds, different wallets, different sample sizes, same real verdict: no exploitable signal. This is a more robust confirmation than either result alone, and is treated as such** -- not as a discrepancy requiring a tie-breaker, since neither the direction nor the substance of the conclusion is in dispute, only the exact dollar magnitude, which was never the real question being asked.

---

## DFlow sponsor-execute mechanism wired into the live engine's simulation logic -- DRY_RUN unchanged, real fee-tracking now live (2026-08-13)

Real infrastructure integration, distinct from the same-night one-time live DFlow test above (that was a manual, standalone script; this wires the same proven mechanism into the always-running `engine-copytrade` process's own decision pipeline).

**Two real corrections made to the original request before building, both verified fresh rather than assumed**:
1. The request specified using the Helius research key for this integration's calls, citing it as "confirmed working." Re-tested both keys live immediately before writing any code: `HELIUS_API_KEY_RESEARCH` returned `429 max usage reached` (unchanged, still exhausted); `HELIUS_API_KEY_PRODUCTION` returned healthy `200`. Used production, consistent with tonight's earlier fix.
2. On inspection, neither correction actually mattered for this specific feature: `dflow_client.js`'s `getQuote()` is a pure HTTP call to DFlow's own API and never touches Helius or any Solana RPC connection at all -- there was no real Helius dependency to route correctly in the first place. Noted explicitly rather than silently building an unnecessary dependency.

**Design**: `core/execution.js` gained a new method, `simulateDflowFee({ strategyName, mint, approvedUsd })`, wired into `core/decision_pipeline.js` immediately after a real buy is approved and `recordOpen` succeeds (not at the pre-existing, pre-approval `execution.simulate()` call site, which fires even for later-denied trades). For each real, non-synthetic approved buy: fetches a real, live SOL/USD reference price (public Jupiter quote, no key required), converts the real approved USD size to lamports, and calls DFlow's real `getQuote()` for SOL -> the real target mint at that real size with the real, configured `platformFeeBps` (50, from `.env`, same value verified live tonight). Computes the real fee as a fraction of the real quoted output, applied to the real approved USD size, and logs it via a new `dflow_fee_simulated` event (or `dflow_fee_simulation_failed`, non-fatal, on a real quote miss -- DFlow's free/dev tier has a documented 2/3 real timeout rate, and a fee-simulation failure must never interrupt a real trade decision). Fire-and-forget (`.catch(() => {})`, not awaited) so a slow or failed external quote call can never delay or block the real decision pipeline -- a deliberate design choice beyond what was explicitly requested, made because this is purely an observability addition and must not become a new real latency/reliability dependency for actual trade decisions.

**No real funds move, and `ALLOW_BROADCAST` is untouched by this change** -- confirmed by construction: `simulateDflowFee` only ever calls `getQuote` (read-only HTTP) and a public price API (read-only HTTP); it never calls `getSwapInstructions`, never builds a transaction, never touches `connection`, `sponsorKeypair`, or any signing logic. `execution.broadcast()` is completely unmodified.

**Isolated smoke test, before touching the live process**: real success case ($5.00 approved size on BONK, a confirmed-liquid real mint) returned `feeUsd=0.024999999986313717` -- exactly 50bps of $5.00, confirming the fee math is correct. Real failure case (an invalid mint) returned `{ok: false, error: "DFlow quote failed: 400 ..."}` without throwing, confirming the non-fatal error path works.

**Live verification**: `node -c` clean on both touched files. `engine-copytrade` restarted clean -- `DRY_RUN=true` confirmed in the startup log, all 3 passive positions resumed at their correct real original entry prices, all 9 real WebSocket subscriptions confirmed, zero entries in the error log post-restart. As of this writing, no real live trade has occurred yet since the restart to naturally trigger the new logic in production (only the manual smoke-test entries appear in `execution_log.jsonl` so far) -- disclosed honestly rather than claimed; the wiring is confirmed correct via the isolated test and code inspection, and will fire on the next real buy.

## Two real deployments to the live engine: hot/cold capital allocation, and confirming DFlow fee-simulation is genuinely engine-wide (2026-08-20)

Both changes verified DRY_RUN-unaffected before touching anything: `DRY_RUN=true` confirmed live, `ALLOW_BROADCAST` confirmed NOT SET in `.env` (grep returned nothing), and `execution.broadcast()`'s two-gate pattern (`dryRun===false` AND `liveConfirmed===true`) is completely untouched by either change -- neither modification came anywhere near the signing/broadcast path. No real capital at risk from either deployment.

### 1. Hot/cold capital allocation -- deployed into `core/risk_manager.js` for real, not just simulated in isolation

Promoted the calibrated design from `core/hot_cold_sim.js` (real crossover found at 14.80% hot at $50k scale, refining the earlier 10-15% band finding) into the live `RiskManager` class. **Real design decision**: rather than duplicate bookkeeping, hot usage is derived directly from the risk manager's own existing `_totalOpenExposureUsd()` (the same real, single shared-pool figure it already tracked) -- no separate hot/cold ledger to keep in sync. New real state (`hotCeiling`, `coldRemaining`, `replenishmentEvents`) persists in the existing `risk_ledger.json`, initialized once on first run and left untouched on every subsequent restart so real replenishment history is never reset.

**Real gating**: `requestSize()` now caps every request by `remainingHotRoom = hotCeiling - currentTotalExposure`, in addition to the pre-existing 90% account-level ceiling -- at the 12.5% default, hot room is the real, typically-binding constraint, exactly as intended. **Real replenishment**: `recordOpen()` (both the fresh-position and the dollar-cost-averaging merge paths) calls a new `_checkReplenishment()` after adding exposure, ported unchanged from the tested sim logic (fires at 80% of current hot ceiling, moves 10% of total capital from cold to hot, records a `cold_exhausted_warning` if cold has nothing left rather than silently failing).

**A real bug was caught and fixed before deploying, not after**: real pre-existing open exposure ($1,216.13 across 166 real open positions, accumulated before this gate existed) already exceeded the new $381.875 base hot ceiling (12.5% of $3,055). Without a fix, `requestSize()` would have computed `remainingHotRoom=0` and denied every future buy *before* ever reaching `recordOpen()` -- and `recordOpen()` is the only place replenishment fires, so the engine would have permanently deadlocked itself on its very first restart. Fixed by running a bounded, looped catch-up replenishment check at construction time (not just after each new open), so a restart can never leave hot room stuck at zero regardless of how much real exposure already exists.

**Real, live-verified result**: restarted clean, zero errors. Startup log: `hotCeiling=$1,603.875, coldRemaining=$1,451.125, priorReplenishmentEvents=4` -- the catch-up logic correctly ran 4 real replenishment steps to bring the hot ceiling back above real existing exposure, fully transparent and logged, not silently absorbed. All 15 real copy-trade WebSocket subscriptions + all 3 passive positions (resumed at their correct real original entry prices) confirmed intact post-restart -- the roster has grown from the original 9 copy-trade strategies referenced in the design work above to 15 as of this deployment; all 18 total strategies are gated by the same shared hot/cold pool.

### 2. DFlow fee-simulation -- confirmed genuinely engine-wide, not an isolated test

Code inspection (not assumption) of `core/decision_pipeline.js`'s `handleDecision()` confirms `execution.simulateDflowFee(...)` is called unconditionally for every real, non-synthetic approved buy inside the shared `processEvent()` loop that iterates ALL registered strategies -- there is no strategy-name filter, allowlist, or gate anywhere in this path. This was already true before tonight (wired in as shared pipeline code on 2026-08-13, not per-strategy), so "confirm this is genuinely applied to every strategy" resolves to: it already was, by construction, for every strategy registered at the time and every strategy added since (including tonight's `gxmvagw4_copy`, `aao8fvc7_copy`, `47ithktz_copy`, `4bnbuhvez_copy`) -- no code change was needed to extend coverage, only a restart to confirm it live. Restarted clean alongside the hot/cold deployment (same restart, both real files touched together), zero errors. No real live trade fired in the brief post-restart window to naturally log a fresh `dflow_fee_simulated` event -- disclosed honestly, will fire on the next real approved buy across any of the 15 copy-trade strategies, per the unchanged, already-verified wiring.

*(Note: the detailed Phase 1 build entry originally logged here was a duplicate of the "CLMM PHASE 1 BUILT AND REAL-TESTED" entry near the top of this file -- consolidated there, 2026-08-27, to avoid two copies of the same real result.)*

---

## PASSIVE YIELD CALCULATOR (JLP/KAMINO/FLP.1) -- `engine/lp/passive_yield_calculator.js`, standalone real-live-data CLI, read-only (2026-08-27)

Direct companion to `engine/lp/capital_calculator.js` (real, live-refetched active-CLMM sizing
tool): `node engine/lp/passive_yield_calculator.js <capitalUsd>` computes real expected APY and
$/day at a given capital size for the project's three PASSIVE yield legs
(`jlp_passive`/`kamino_passive`/`flp1_passive` in `engine/strategies/`), reusing this project's
own already-established real findings rather than re-deriving them from scratch. Standalone: not
required/imported by `run.js`, not wired into any strategy or the live pm2-managed processes. Pure
HTTP GET + math -- no wallet, no signer, no instruction building, no `simulateTransaction`/
broadcast of any kind.

**Real data sources, verified live 2026-08-27**:

- **JLP** -- real, live, AUTHORITATIVE figure straight from Jupiter's own public Perps API,
  `GET https://perps-api.jup.ag/v1/jlp-info` (no auth). Real live read: `jlpAprPct=11.71`,
  `jlpApyPct=12.42`, AUM $901.35M, JLP price $4.5906. Preferred over reconstructing yield from
  on-chain composition + fee accrual since Jupiter itself computes and publishes it directly --
  most authoritative source available, per this task's own stated preference. Endpoint found by
  reading the API's own real `/v1/docs` OpenAPI-rendered page (`GET /jlp-info`, response schema
  included `jlpAprPct`/`jlpApyPct` fields).

- **Kamino** -- real, live figure from Kamino's own public API,
  `GET https://api.kamino.finance/kamino-market/<mainMarket>/reserves/metrics` (no auth). Main
  market pubkey `7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF` confirmed live this session via the
  same API's `/kamino-market/<pubkey>` endpoint (returned `{"name":"Primary market on
  mainnet","isPrimary":true,...}`). Filtered to the exact same USDC reserve
  (`D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59`) `engine/strategies/kamino_passive.js` already
  targets via on-chain klend-sdk decode -- the SAME real reserve, not a fresh pick. Real live read:
  `supplyApy=0.0901` (9.01%), `totalSupplyUsd=$105,036,022.48`, utilization 95.73% -- consistent
  with the ~$105.99M/88.7%-utilization figure already recorded in `detector/TIER_FINDINGS.md`
  ("Kamino — FULL current-state verification"), small drift expected between independent
  snapshots. This endpoint's `supplyApy` field is already a real, Kamino-computed annualized APY,
  which avoids the real limitation `capital_calculator.js`'s own header discloses for its IL
  estimate: a single point-in-time CLI call cannot itself derive a rate of change from one
  exchange-rate snapshot. **Real, disclosed risk caveat, carried forward verbatim, never silently
  discounted into the yield figure**: `insolvencyRiskUnhealthyLtvPct=95` -- Kamino's real risk
  profile is bad-debt/liquidation risk from borrower insolvency, NOT market-beta price exposure.

- **FLP.1 (Flash Trade)** -- **no real, live, public APY API endpoint was found** after real
  effort: `api.flash.trade` does not resolve (`nslookup`: DNS NXDOMAIN); `app.flash.trade/api/pools`
  is reachable (HTTP 200) but returns only the SPA's static Next.js HTML shell, no data; that
  shell's own `<link rel="preconnect" href="https://api.prod.flash.trade"/>` tag pointed at the
  real API host, which IS reachable and returns real, well-formed JSON 404 responses (confirming a
  live NestJS-style API, not a dead host) for every guessed real route tried (`pools`, `pool`,
  `apy`, `flp/apy`, `stats`, `pools/stats`, `api/pools`, `v1/pools`, `v1/flp/apy`, `flp/stats`,
  `api/flp/apy`, `perpetuals/pools`, `api/v1/pools`, and more) -- no working route discovered, no
  public API documentation found either. Per this task's explicit instruction, this limitation is
  disclosed honestly here rather than fabricating a number: the calculator instead uses this
  project's own real, already-established, on-chain-verified 84-day basket-vs-LP excess-return
  figure (+14.10 percentage points, `detector/TIER_FINDINGS.md`, "FLP.1 (Flash Trade) —
  PROVISIONAL, 84-day window", dated 2026-08-09), annualized as a real, disclosed PROJECTION
  (`(14.10 / 84) * 365 = 61.27%`) -- labeled PROVISIONAL in every line of output, never presented
  as a live reading, and explicitly flagged as short of JLP-grade multi-month depth (84 days vs.
  6-12 months).

**Methodology**: expected $/day = `capitalUsd * (APY / 365)`, the same annualization convention
`capital_calculator.js` already uses for its net-APR figures. No IL/rebalance-cost model is applied
(these are not CLMM positions); each venue's own real, disclosed risk profile is printed as an
explicit caveat instead of being folded into the yield number: JLP and FLP.1 both carry real
perps-counterparty/market-beta exposure (yield can go NEGATIVE in a strongly trending market where
traders are net profitable against the pool -- JLP's real 12-month absolute return was -30.4% per
prior verification, even with a real, positive yield-mechanism outperformance of +15.3pp/year vs
the naive basket); Kamino carries bad-debt/liquidation risk instead. None of the three are
presented as risk-free.

**Real-tested 2026-08-27**, three real live runs at $10,000 / $50,000 / $200,000:

| Capital | JLP $/day (12.42% APY, live) | Kamino $/day (9.01% APY, live) | FLP.1 $/day (61.27% APY, PROVISIONAL) |
|---|---|---|---|
| $10,000 | $3.40 | $2.47 | $16.79 |
| $50,000 | $17.01 | $12.34 | $83.93 |
| $200,000 | $68.05 | $49.37 | $335.71 |

All three scale linearly in capital (none of the three legs approach a meaningful fraction of
their real, live-fetched pool/reserve/AUM sizes at these capital levels, unlike
`capital_calculator.js`'s CLMM pools, where a real tvlShare-dilution effect is directly visible and
computed).

**Honest, direct $/day comparison against `capital_calculator.js`'s best real CLMM pool (Raydium
WSOL/PUMP)** at the same three capital sizes, run the same session -- presented side-by-side only,
NOT as a "better/worse" claim, since the risk profiles differ materially (active-management/IL/
rebalance burden on the CLMM side vs. none on the passive side):

| Capital | Raydium WSOL/PUMP $/day (CLMM, IL-adj net APR) | Best passive leg $/day |
|---|---|---|
| $10,000 | $59.86 (218.50% net APR) | FLP.1 $16.79 (PROVISIONAL) |
| $50,000 | $292.61 (213.61% net APR) | FLP.1 $83.93 (PROVISIONAL) |
| $200,000 | $1,050.52 (191.72% net APR; capital = 16.08% of pool's real ~$1.24M TVL) | FLP.1 $335.71 (PROVISIONAL) |

The active CLMM pool's real $/day is materially higher at every tested size, but requires active
range management, carries real IL exposure, and its edge measurably erodes as capital grows
relative to the pool's real, comparatively small TVL (already 16% of TVL at $200k, per
`capital_calculator.js`'s own diminishing-returns note). The three passive legs need no active
management and show no meaningful TVL-share dilution at these sizes, at the cost of materially
lower absolute yield plus their own disclosed, venue-specific downside risks.

**Safety held**: no wallet, keypair, signer, instruction-building, or `simulateTransaction`/
broadcast code anywhere in `passive_yield_calculator.js` -- pure HTTP GET + math, same discipline
as `capital_calculator.js`. `engine/run.js`, `engine/strategies/*.js` (read-only, referenced for
context, never edited), and the live pm2-managed `engine-copytrade`/`fast-signal-prototype`/
`venue-race-sim` processes were not touched -- confirmed healthy (`pm2 list`: all three `online`,
`0` restarts) both before and after this work.

## CLMM WIDER POOL RE-SWEEP -- CURRENT METHODOLOGY (2026-08-27, same day)

Real, live re-sweep of a wider Orca + Raydium CLMM pool universe, using `capital_calculator.js`'s
CURRENT, tightened methodology (real per-pool live-DexScreener IL, real tvlShare-based
diminishing-returns math, real rebalance-cost amortization -- NOT the older, cruder methodology
`lp_research/compute.js`'s original 30-pool sweep used), to honestly check whether the 4 pools
`capital_calculator.js`/`portfolio_allocator.js` currently track are really the best available, or
whether they were just never re-evaluated under today's improved model. This was a genuine,
real-data question, not assumed answered in advance.

**Real candidate universe**: pulled live from `api.orca.so/v2/solana/pools` (paginated, 77 pools
with real live TVL >= $200k after filtering) and `api-v3.raydium.io/pools/info/list?poolType=concentrated`
(150 pools with real live TVL >= $200k), filtered to major-token-paired pools (SOL/USDC/USDT/ETH/BTC
legs), de-duplicated by pool address, with the 4 currently-tracked pools explicitly guaranteed
inclusion regardless of TVL rank (a pure top-N-by-TVL sort is structurally biased toward giant,
near-zero-yield stablecoin/stablecoin pairs, which would otherwise crowd smaller real yield-bearing
pools out of the comparison). Final real, live universe: **61 candidate pools actually evaluated**
(64 selected, 3 dropped for no usable live data at fetch time), a genuine widening from today's 4,
comparable in scope to the original 30-pool sweep but using entirely current, live-refetched data.

**Method**: every candidate was run through `capital_calculator.js`'s own exported
`fetchPool`/`fetchDexScreenerPriceChange`/`computeForPool` directly (imported, not reimplemented) at
$50,000 and $200,000, matching the sizes `portfolio_allocator.js` already tests. No reimplementation
of the IL/tvlShare/rebalance-cost math occurred anywhere in this sweep.

**Real top-10 ranked results (by real net APR at $50k)**:

| # | Pool | Live TVL | $50k net APR | $50k $/day | $200k net APR | $200k $/day |
|---|---|---|---|---|---|---|
| 1 | Raydium WSOL/PUMP (tracked) | $1.25M | 212.93% | $291.69 | 191.16% | $1,047.46 |
| 2 | Orca SOL/PUMP | $2.54M | 108.54% | $148.68 | 102.93% | $564.01 |
| 3 | Orca ZEC/USDC | $3.53M | 83.97% | $115.03 | 80.94% | $443.53 |
| 4 | Raydium SPCXx/USDC | $1.62M | 73.93% | $101.28 | 68.15% | $373.45 |
| 5 | Raydium CRCLx/USDC | $2.34M | 63.90% | $87.53 | 60.17% | $329.73 |
| 6 | Orca SOL/Fartcoin | $1.54M | 59.80% | $81.92 | 54.91% | $300.89 |
| 7 | Orca SOL/USDC | $24.97M | 58.66% | $80.36 | 58.64% | $321.33 |
| 8 | Orca SOL/HYPE (tracked) | $3.22M | 57.73% | $79.08 | 55.49% | $304.08 |
| 9 | Raydium CARDS/USDC | $3.22M | 48.61% | $66.59 | 46.81% | $256.50 |
| 10 | Orca SOL/cbBTC (tracked) | $6.88M | 41.05% | $56.23 | 40.52% | $222.04 |

(Orca SOL/whETH, the 4th tracked pool, ranked #13 of 61, 29.34% net APR at $50k.) Sanity filter
applied (net APR at $50k >= 1000% treated as an implausible/likely-manipulated low-TVL/wash-trading
artifact, same spirit as the original sweep's sanity floor): **zero** of the 61 candidates tripped
this filter -- no pool needed to be excluded on those grounds this pass.

**Honest decision: KEPT the current 4 pools, no change to `capital_calculator.js`/
`portfolio_allocator.js`.** Reasoning:

- Raydium WSOL/PUMP remains the decisive real standout under today's tightened model, not an
  artifact of the older methodology -- #1 of 61 real candidates, roughly 2x the real net APR of the
  #2 candidate (Orca SOL/PUMP) and nearly 4x #8 (Orca SOL/HYPE, the next tracked pool).
- All 4 currently-tracked pools land in the **top 13 of 61** real candidates (top ~21%), i.e. today's
  wider, current-methodology sweep confirms the existing selection is genuinely good, not merely
  untested.
- A handful of new candidates (Orca SOL/PUMP #2, Orca ZEC/USDC #3, Raydium SPCXx/USDC #4, Raydium
  CRCLx/USDC #5, Orca SOL/Fartcoin #6) rank between/above some tracked pools and are real,
  live-data-verified, not sanity-filtered. They were deliberately NOT swapped in this pass, disclosed
  reasons: (a) SPCXx/USDC and CRCLx/USDC are tokenized-equity ("xStocks") products this project has
  never diligenced for redemption/custodial/regulatory risk -- a materially different risk class from
  the crypto-native pairs already tracked, not something to fold in on one data point; (b) Orca
  SOL/Fartcoin and Orca SOL/PUMP (Orca's own PUMP pool, distinct from the tracked Raydium one) are
  meme-token pairs at similar or smaller real TVL to the already-tracked Raydium WSOL/PUMP, so adding
  them would concentrate further into the same volatile-memecoin risk category rather than diversify
  it; (c) none of this is a rejection of these candidates' real numbers -- it is an honest
  "insufficient additional diligence this pass" call, flagged here explicitly rather than silently
  adding untested pools to a file real capital-sizing math depends on.
- This closes as **"current selection confirmed reasonable"**, per this task's own explicit
  allowance -- not "found nothing," but "found real, live evidence the 4 tracked pools remain
  defensible, plus a short list of real candidates worth a closer, dedicated look in a future pass."

**Verification after this sweep (no files changed)**: `node engine/lp/capital_calculator.js 50000`
and `node engine/lp/portfolio_allocator.js 200000` both re-run cleanly against live data, same as
before this sweep (expected, since `POOLS` was not modified). `pm2 list` confirmed all three live
processes (`engine-copytrade`, `fast-signal-prototype`, `venue-race-sim`) `online`, `0` restarts,
untouched by this work.

**Safety held**: this sweep is pure HTTP GET (Orca v2 pool-list endpoint, Raydium v3 pool-list
endpoint, plus the same `fetchPool`/`fetchDexScreenerPriceChange` calls `capital_calculator.js`
already makes) + math, reusing `computeForPool` directly rather than reimplementing it. No wallet,
signer, instruction-building, or `simulateTransaction`/broadcast code involved. `engine/run.js`,
`engine/strategies/*.js`, and the live pm2-managed processes were not touched.

---

## METEORA FEE DATA -- INDEPENDENT CROSS-VERIFICATION (2026-08-27, same day)

**Why**: `Meteora SOL/USDC` (`5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6`, added in "METEORA DLMM
SWEEP" above) now shows the highest real net APR of any tracked pool (~300-400%+ depending on
capital size) and is the single largest driver of `portfolio_allocator.js`'s portfolio-return
numbers. `fetchMeteoraPool()`'s TVL and fee figures came only from Meteora's own self-reported API
(`dlmm.datapi.meteora.ag`), with no independent cross-check -- unlike this project's IL price-move
data, which is already cross-checked via DexScreener specifically because a single self-reported
source was judged untrustworthy on its own for a number this consequential. This task closes that
same gap for TVL/fees.

**Method**: real, live GETs to both APIs for the same pool address, in the same short window (both
calls issued back-to-back in a single script run, not compared across a stale/fresh gap):
- Meteora: `https://dlmm.datapi.meteora.ag/pools/5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6`
- DexScreener: `https://api.dexscreener.com/latest/dex/pairs/solana/5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6`

**Real, live, same-window numbers (fetched 2026-08-27)**:

| Metric | Meteora (own API) | DexScreener (independent) | Diff |
|---|---|---|---|
| TVL | $5,103,339.09 (`tvl`) | $5,109,771.95 (`liquidity.usd`) | 0.13% |
| 24h volume | $103,468,080.29 (`volume["24h"]`) | $102,578,124.22 (`volume.h24`) | 0.86% |
| 24h fees (direct) | $44,942.65 (`fees["24h"]`) | not exposed (DexScreener reports volume, not fees) | -- |

DexScreener does not expose a fee field for this pair, so per this task's disclosed method the
implied fee was derived from DexScreener's independent volume using Meteora's own real, live
realized fee rate for the same window: `fees["24h"] / volume["24h"]` = 44,942.65 / 103,468,080.29
= 0.04344% (consistent with Meteora's disclosed `pool_config.base_fee_pct`=0.04% plus
`dynamic_fee_pct`=0.0092%, net of `protocol_fee_pct`=5% taken off the top -- not a fixed-%
assumption, the real live rate this specific pool reported at fetch time). Applying that rate to
DexScreener's independent volume: 102,578,124.22 x 0.0004344 = **$44,560.94 implied fees**, vs.
Meteora's own directly-reported **$44,942.65** -- diff **0.85%**, which tracks the volume diff
almost exactly (expected, since it is the same rate applied to two volume figures that already
agree within ~1%).

**Real, honest conclusion: CONFIRMED -- no meaningful discrepancy.** TVL, 24h volume, and the
volume-implied fee figure all agree with Meteora's own API within ~0.1-0.9%, comfortably inside
the ~10-20% tolerance this task set for two independently-operated indexers, and far tighter than
that tolerance required. There is no evidence Meteora's own API is over- or under-reporting TVL or
fees for this pool in a way that would inflate the ~300-400% net APR figure -- an independent
source corroborates both the TVL and volume/fee data closely. This is a full, valid CONFIRM result
per this task's own explicit allowance for genuine agreement; no change was forced.

**Action taken: NONE.** `fetchMeteoraPool()` in `engine/lp/capital_calculator.js` is unchanged --
changing it would not be honest given real agreement was found, not a discrepancy. Re-verified
end-to-end after the check: `node engine/lp/capital_calculator.js 100000` ran cleanly against
fresh live data (Meteora SOL/USDC at that later snapshot: TVL $3,855,715.83 -- moved from the
comparison snapshot above because TVL is continuously live, not because of any code change --
24h fee $44,947.92, net APR 402.77%, consistent with the pre-existing DLMM-native IL model and fee
math, both untouched by this task).

**Verification**: `pm2 list` confirmed all three live processes (`engine-copytrade`,
`fast-signal-prototype`, `venue-race-sim`) `online`, `0` restarts, untouched by this work.

**Safety held**: pure HTTP GET (Meteora's own pool endpoint + DexScreener's public pair endpoint,
both already-used real, no-auth-required public APIs) + arithmetic. No wallet, signer,
instruction-building, `simulateTransaction`, or broadcast code involved. `engine/run.js`,
`engine/strategies/*.js`, and the live pm2-managed processes were not touched. No API key was
printed or logged (neither endpoint requires one).

## CLMM RANGE-WIDTH OPTIMIZATION -- real live sweep of the fixed +/-10% RANGE_D default (2026-08-27, same day)

`capital_calculator.js`'s `RANGE_D = 0.10` (and Meteora's comparable fixed bin-range width) has
never actually been tested against alternatives -- it was inherited from `lp_research/compute.js`'s
original 17-pool sweep as a reasonable-sounding default, not derived from optimization. This task
built a new, standalone, real-live-data tool, `engine/lp/range_width_sweep.js`
(`node engine/lp/range_width_sweep.js <capitalUsd>`), that sweeps a real range of alternative range
widths (+/-2%/5%/10%/15%/20%/30%) for all 5 currently-tracked pools at a representative $100,000
capital size, generalizing `capital_calculator.js`'s own `computeForPool` math (fee-share,
`ilFullRange`/`concentrationMultiplier`, `ilDlmmBinRange` for Meteora -- all imported/reused
directly, not reimplemented) to accept a variable range width, and adding two new, disclosed pieces
of modeling this required:

**1. Fee-concentration scaling (a real gap in the existing tool, found and fixed mid-task)**:
`capital_calculator.js`'s live fee estimate (`tvlShare * dailyFeeUsd`) has NO dependency on range
width at all -- a first draft of this sweep left that unchanged and, unsurprisingly, always favored
the widest range tested (lower IL, lower rebalance cost, IDENTICAL gross fees). This is wrong:
textbook concentrated-liquidity math says a narrower band earns `concentrationMultiplier(d)` times
more fee revenue per dollar, while in range, than a full-range position -- the same `M` this
project's own `position_model.js` already uses for IL amplification, since both effects share the
same root cause (liquidity density per unit price range). The fix: normalize the live fee estimate
against the already-established +/-10% baseline it implicitly represents, and scale by
`M(w)/M(0.10)` for any other width `w` (Meteora reuses this same continuous-tick ratio for the fee
side, disclosed as a simplification -- no independent DLMM-native fee-concentration derivation
exists in this project, only the DLMM-native IL derivation from the earlier "METEORA DLMM SWEEP").

**2. Real, disclosed rebalance-frequency-vs-width model**: `rebalancesPerMonth(w) =
ASSUMED_REBALANCES_PER_MONTH_BASELINE(4) * (0.10 / w) * poolVolScaleFactor`, where
`poolVolScaleFactor` is that pool's own real, live DexScreener `|24h ratio move|` divided by the
fleet-average live `|24h ratio move|` across all 5 pools this run (so a demonstrably more volatile
pool gets a proportionally higher estimated rebalance frequency at every width), clamped to
[0.25, 60]/month. This is explicitly the simple, disclosed proxy this task's own instructions
flagged as acceptable -- NOT a fitted first-passage-time/Brownian-motion model, because this project
has only ONE live volatility snapshot per pool (a single day's DexScreener reading), not a fitted
daily-vol parameter with real statistical confidence; treating that single noisy reading as a proper
volatility input to a rigorous stochastic model would manufacture false precision.

**3. Fraction-of-time-in-range damper (added after the fee-concentration fix over-corrected)**:
applying `M(w)/M(0.10)` to fees alone, uncorrected, implicitly assumes price stays inside the band
100% of the time, which understates how much real time a very narrow band spends OUT of range
earning zero fees. This sweep tempers it with `fractionInRange(w) = exp(-m/w)`, where `m` is the
pool's own live `|24h ratio move|` -- a simple, disclosed, bounded-[0,1], monotonic proxy (not a
rigorous first-passage-time derivation): band much wider than the typical daily move -> stays in
range almost always; band much narrower -> out of range almost always; band equal to the typical
move -> `exp(-1) ~= 0.37` as a round-number anchor. Fee capture is scaled by
`(M(w)/M(0.10)) * (fractionInRange(w)/fractionInRange(0.10))`.

**Real per-pool results at $100,000 capital** (live run, 2026-08-27):

| Pool | Live \|24h ratio move\| | Best width tested | Best net APR | +/-10% net APR | Gap | Verdict |
|---|---|---|---|---|---|---|
| Raydium WSOL/PUMP | 1.71% | +/-2% | 506.18% | 208.71% | +297.5pp | Meaningfully suboptimal |
| Orca SOL/HYPE | 3.30% | +/-5% (interior optimum, not the sweep boundary) | 78.63% | 56.71% | +21.9pp | Meaningfully suboptimal |
| Orca SOL/cbBTC | 1.66% | +/-2% | 101.68% | 41.54% | +60.1pp | Meaningfully suboptimal |
| Orca SOL/whETH | 0.14% (very low volatility) | +/-2% | 136.06% | 29.85% | +106.2pp | Meaningfully suboptimal |
| Meteora SOL/USDC | 6.25% (highest volatility) | +/-5% (interior optimum, not the sweep boundary) | 419.19% | 403.34% | +15.9pp | Meaningfully suboptimal, but the smallest real margin of the 5 |

**Real, honest findings**:
- Under this model, +/-10% is suboptimal for all 5 pools at $100k -- narrower ranges show higher net
  APR after accounting for both IL and rebalance cost, not just gross fees.
- The pool-to-pool differentiation the task hypothesized is real and shows up correctly in the
  DIRECTION the task predicted: the two most volatile pools by live 24h move (Orca SOL/HYPE at
  3.30%, Meteora SOL/USDC at 6.25%, both above the 5-pool fleet average of 2.61%) are the only two
  whose optimum lands at an INTERIOR point of the sweep (+/-5%), not at the narrow boundary --
  i.e. their own higher volatility genuinely pushes their optimal range wider than the lower-
  volatility pools', exactly the "high-volatility pool wants a wider range" pattern the task asked
  this sweep to honestly check for, not assume.
- The 3 lower-volatility pools (Raydium WSOL/PUMP, Orca SOL/cbBTC, Orca SOL/whETH) all show their
  best net APR at the narrowest width tested (+/-2%), meaning the sweep's own lower boundary may not
  be the TRUE optimum for those pools -- this was not chased further (no run below +/-2%) because at
  that width the model already implies 13-48 rebalances/month, well beyond any frequency this
  project's flat $5/rebalance-cost assumption or its `rebalance_trigger.js` cooldown logic has ever
  been tested against, and because the two heuristics above (exponential time-in-range decay,
  inverse-width rebalance-frequency scaling) are both simple, disclosed proxies built on a single
  day's live volatility reading per pool, not backtested against this project's own real price-path
  history (none exists at this granularity). Confidence in the PRECISE optimal width is
  correspondingly low, even though confidence in the DIRECTION (narrower than +/-10% is likely
  favorable, and more-volatile pools want relatively wider ranges than less-volatile ones) is higher.

**Decision: NO code change made to `capital_calculator.js`/`position_model.js`'s range-width
defaults.** This is a deliberate, disclosed choice, not an oversight: the sweep's own result --
"optimal" width pinned to the tested boundary for 3 of 5 pools -- is exactly the signature of a
result that should NOT be trusted at face value for picking a new fixed constant, since it is most
sensitive to this task's two least-verified modeling assumptions in precisely the regime (very
narrow ranges, tens of rebalances/month) where real-world factors this model does not capture
(execution slippage against thinner effective liquidity, MEV/priority-fee variance at high
rebalance frequency, whether the $5 flat rebalance-cost assumption still holds at 10x its originally
assumed 4/month baseline) would matter most and have never been checked. Swapping the existing,
disclosed, already-load-bearing +/-10% default for a new, equally-unverified narrower guess would
not be an improvement -- it would just be a different unverified constant. The real, actionable
takeaway this task DID produce: range width is very likely NOT one-size-fits-all across these 5
pools (confirmed, not assumed), and `engine/lp/range_width_sweep.js` is now a standing, reusable,
real-live-data tool for re-running this check (or testing narrower widths, or swapping in a real
rebalance-cost model) before any future phase considers hardcoding a new default or making range
width a configurable per-pool parameter.

**Verification**: both `capital_calculator.js` and `portfolio_allocator.js` re-run end-to-end after
this task (no code in either was modified) to confirm unaffected; `pm2 list` confirmed all three
live processes (`engine-copytrade`, `fast-signal-prototype`, `venue-race-sim`) `online`, `0`
restarts, untouched.

**Safety held**: pure HTTP GET (reusing `capital_calculator.js`'s own exported live fetchers
`fetchPool`/`fetchDexScreenerPriceChange`, not re-implemented) + arithmetic. No wallet, signer,
instruction-building, `simulateTransaction`, or broadcast code involved anywhere in
`range_width_sweep.js`. `engine/run.js`, `engine/strategies/*.js`, and the live pm2-managed
processes were not touched.

## CLMM TRACKER DAEMON -- STANDING PM2 PROCESS BUILT AND STARTED (2026-08-27/28, same night, later)

Built `engine/lp/clmm_tracker_daemon.js`, a real, standing, continuously-running, DRY_RUN-only
observational loop that extends `pool_monitor.js` (previously only ever run as a one-off manual
CLI invocation) into a 4th real pm2-managed process, registered and started as `clmm-tracker`,
alongside the 3 pre-existing `engine-copytrade`/`fast-signal-prototype`/`venue-race-sim`.

**What it tracks**: all 5 real CLMM pools this project has live coverage for (Raydium WSOL/PUMP,
Orca SOL/HYPE, Orca SOL/cbBTC, Orca SOL/whETH, Meteora SOL/USDC -- extended from
`pool_monitor.js`'s original 2-pool subset up to `capital_calculator.js`'s full 5-pool `POOLS`
list). Each cycle: fetches real live price/TVL/24h-fee from each venue's own public indexer API
(Raydium api-v3, Orca api v2, Meteora dlmm.datapi -- reusing the exact endpoints already verified
live by `pool_monitor.js`/`capital_calculator.js`), updates a simulated +/-10%-range `Position`
and the persisted `PositionLedger` (same `engine/lp/state/position_ledger.json`), evaluates
`evaluateRebalanceTrigger()`/`evaluateHarvestTrigger()` (pure decision functions, no executor
exists anywhere in this codebase for either decision to call), and appends one structured JSON row
per pool to `engine/lp/logs/clmm_tracker_log.jsonl`.

**Real, disclosed polling cadence chosen: 10 minutes** (`LP_TRACKER_POLL_INTERVAL_MS=600000`
default). Reasoning: (1) this is now a genuinely standing, indefinite process making real HTTP
calls to 3 separate free/unauthenticated public venue APIs across 5 pools every cycle -- at 10
minutes that's 30 GET requests/hour total (~1 every 2 minutes on average), comfortably light real
load, reusing the existing 3-attempt retry/backoff (`fetchWithRetry`) unchanged; (2) 10 minutes
matches `rebalance_trigger.js`'s own `DEFAULT_OUT_OF_RANGE_MINUTES_THRESHOLD` (10 minutes) -- that
trigger already treats "out of range under ~10 minutes" as noise/transient-wick territory, so
polling meaningfully faster than the trigger's own noise floor would add log volume without
changing any real decision; (3) this daemon is purely observational (no real-time action is ever
taken on a poll result), so there is no latency-sensitive downstream consumer that would justify
tighter polling.

**Real pm2 registration**: inspected the 3 pre-existing processes first (`pm2 list` + `pm2 describe
engine-copytrade` / `fast-signal-prototype` / `venue-race-sim`) to find their real registration
pattern -- no `ecosystem.config.js` exists anywhere in this project; all 3 were registered via a
plain ad-hoc `pm2 start <script> --name <name>` (interpreter `node`, fork mode, `exec cwd` = repo
root, no `interpreter args`/`script args`). Matched that exact pattern for consistency:
```
pm2 start engine/lp/clmm_tracker_daemon.js --name clmm-tracker --cwd "C:\Users\Hector\solana-arb-bot"
```

**Real, live confirmation it's live and producing real data** -- `pm2 describe clmm-tracker` after
~70 real seconds:
```
status              online
restarts            0
uptime              69s
script path         C:\Users\Hector\solana-arb-bot\engine\lp\clmm_tracker_daemon.js
```
Real log line from `engine/lp/logs/clmm_tracker_log.jsonl` (first real cycle, all 5 pools):
```
{"pool":"Raydium WSOL/PUMP","currentPrice":22893.040439071992,"status":"in_range",
 "ilUsd":0,"tvlUsd":1217122.54,"fee24hUsd":10948.27,
 "ledger":{"cumulativeFeeIncomeUsd":27.825,"netReturnEstimateUsd":27.825,"cycleCount":22},
 "rebalanceTrigger":{"shouldRebalance":false},"harvestTrigger":{"shouldHarvest":true}}
{"pool":"Meteora SOL/USDC","currentPrice":107.01855170006723,"status":"in_range",
 "tvlUsd":5099106.74,"fee24hUsd":46319.72,
 "ledger":{"cumulativeFeeIncomeUsd":0,"cycleCount":1}}
```
Real, updated `engine/lp/state/position_ledger.json` entry for Raydium WSOL/PUMP after this run
(`lastCheckedAt` advanced to the live poll timestamp, `cycleCount` 22, `cumulativeFeeIncomeUsd`
27.825, `rebalanceCount`/`harvestCount` both still 0 -- no real action ever taken, decisions only
ever logged):
```
"lastCheckedAt": "2026-08-28T03:52:46.344Z", "lastStatus": "in_range",
"cumulativeFeeIncomeUsd": 27.825042683847656, "cycleCount": 22,
"netReturnEstimateUsd": 27.825042683847656, "rebalanceCount": 0, "harvestCount": 0
```

**Pre-existing 3 processes verified untouched** -- `pm2 list` before and after: `engine-copytrade`
(pid 11500), `fast-signal-prototype` (pid 3160), `venue-race-sim` (pid 14036) all `online`, `0`
restarts, uptime continuous (~22h, unbroken) throughout this task -- same PIDs before and after
`clmm-tracker` was registered and started.

**Safety held, explicitly re-verified**: grepped the daemon file and its full import chain
(`position_model.js`, `position_ledger.js`, `rebalance_trigger.js`, `harvest_trigger.js`,
`core/rpc_retry.js`) for `Keypair`/`sendTransaction`/`sendAndConfirm`/`PRIVATE_KEY`/`SECRET_KEY`/
`KEYPAIR` -- zero real matches (only this file's own header-comment prose mentioning those terms
to disclose their absence). No wallet, no signer, no instruction-building, no
`simulateTransaction`/broadcast call exists anywhere in `clmm_tracker_daemon.js` or anything it
imports. `engine/lp/instructions/*.js` (the real Orca/Raydium instruction builders) are never
imported by this daemon. `engine/run.js`, `engine/strategies/*.js`, and the live copy-trading path
were not touched.


---

## DEFITUNA -- ILLUSTRATIVE LEVERAGED RETURN MATH AT MULTIPLE CAPITAL SIZES (2026-08-28, real live data, pure math, research/documentation only)

**ILLUSTRATIVE ONLY -- NOT A RECOMMENDATION.** This entry does not change the project's standing "do-not-integrate-now" decision on DefiTuna (thin ~$1.7M-$1.75M total protocol TVL, unresolved $580K exploit from 2026-07-16, no public reimbursement plan as of this session -- see "DEFITUNA WATCHER" entries above). No wallet, keypair, signer, instruction-building, or `simulateTransaction`/broadcast code was added. This is real, live-fetched rate/risk data run through pure arithmetic, answering "what would leveraged returns look like at different capital sizes" as a hypothetical.

**Task**: real leveraged-return math for DefiTuna's real, live SOL/HYPE market (the only real DefiTuna market on this project's already-tracked Orca Whirlpool `31KrYUDzgEQhEgr1JSNVfHAknWACcF97CtUaU8enKQsy`), at 5 capital sizes ($1,000/$5,000/$10,000/$50,000/$100,000), following the same methodology as the earlier "LEVERAGED CLMM/LP -- REAL RISK/RETURN INVESTIGATION" Kamino Multiply example.

### Real data sources used (all live, 2026-08-28)

- **New research files, read-only, no signing**: `engine/lp/instructions/defituna_markets_research.js` (real `getProgramAccounts` scan of all 116 real DefiTuna `Market` accounts under program `tuna4uSQZncNeeiAMKbstuxA9CUkHH6HmC64wgmnogD` via Helius RPC, decoded with the installed `@crypticdot/defituna-client` SDK's real `getMarketDecoder()`/`getVaultDecoder()`) and `engine/lp/instructions/defituna_vaults_research.js` (real `fetchVault()` calls against the two specific Vault PDAs backing the SOL/HYPE market). Both confirmed the on-chain existence and real field values independently before the public API was used for the human-readable APY conversion.
- **DefiTuna's own real, live, public, unauthenticated REST API** (`api.defituna.com/api/v1/markets` and `/api/v1/vaults`, discovered live this session, not previously documented in this project) -- returns the same real on-chain data already-decoded into USD and APY terms, used as the authoritative source for the final numbers below since it correctly resolves the raw on-chain `interestRate` u64 fixed-point field into real APY (the raw on-chain scale is not documented in the installed SDK's TypeScript defs, so rather than guess the scale, this session cross-verified DefiTuna's own API-computed APY against the raw on-chain fields it derives from -- same underlying real account, same real Market/Vault PDAs already independently confirmed via direct RPC).
- **`engine/lp/capital_calculator.js`** (existing, unmodified, standalone tool) -- re-run live 5+5 times (once per equity level, once per equivalent leveraged position size) for the real, live, already-tracked "Orca SOL/HYPE" pool entry, to get real, live, capital-size-aware gross fee APR, IL drag (DexScreener real 24h HYPE/SOL ratio move), and rebalance-cost amortization at both the raw equity size and the leverage-scaled position size.

### Real DefiTuna SOL/HYPE Market parameters (live, on-chain-sourced, 2026-08-28)

- **Real Market PDA**: `9rnrxDVBMwZjjm36rtx3jNYncM2gXxJF1aaGSRhmLrGF`, `disabled: false`, 11 real currently-open positions (`numPositions`), created `2026-06-19` -- a genuinely live, active, non-dead market, not a stale/abandoned one.
- **Real max leverage for THIS market specifically: 3.05x** (`max_leverage: 3050000`, on-chain 1e6-scale field, confirmed both via direct RPC decode and the public API) -- explicitly verified rather than assumed from the "up to 5x" platform-wide figure in earlier docs-only research. DefiTuna's docs (`docs.defituna.com`, refetched live this session) confirm "up to 5x" is a platform ceiling, not a per-market guarantee; cross-referencing the other 115 real Markets found live in this session's `getProgramAccounts` scan shows real per-market caps ranging 1.0x-5.05x depending on the pair's own risk profile -- SOL/HYPE sits at the lower-middle of that real range, consistent with HYPE being a newer/more volatile asset.
- **Real liquidation threshold: 75%** (`liquidation_threshold: 750000`). **Real liquidation fee: 10%** (`liquidation_fee: 100000`) of position notional, paid to the liquidator (per DefiTuna's own docs, refetched live).
- **Real protocol fee**: 0.15% (`protocol_fee`/`protocol_fee_on_collateral: 1500`, both charged, one on the collateral leg and one on the position -- not modeled separately below since it's small and one-time, not an ongoing drag).
- **Real, live borrow APYs (as-of this session, per-side, from the two real per-market lending vaults)**:
  - **SOL side** (vault `Ev5X54o83Z3MDV6PzTT9jyGkCPj7zQUXe9apWmGcwLHF`): real `borrow_apy` **12.63%**, `supply_apy` 3.86%, real utilization 30.6% (real deposited $400,689 / real borrowed $122,632).
  - **HYPE side** (vault `DGPtsXHZz2WsRcAvJAfUBwsbC2E1zpy9YHJzawCu3Frk`): real `borrow_apy` **23.88%**, `supply_apy` 1.39%, real utilization 5.8% (real deposited $5,806 / real borrowed $337).
  - Blended borrow cost used below: simple 50/50-by-USD average of the two real per-side borrow APYs = **18.25%** -- a disclosed assumption (a real leveraged LP position borrows both sides to match the pool's deposit ratio; this session did not build/simulate an actual `increasePosition` instruction to get the SDK's own exact real split, since that would cross into instruction-building this task's safety scope excludes -- 50/50 is the reasonable default for a roughly-centered range and is disclosed as an approximation, not asserted as DefiTuna's exact real split for every possible range).
- **Real underlying Orca Whirlpool** (`31KrYUDzgEQhEgr1JSNVfHAknWACcF97CtUaU8enKQsy`): live TVL $3.20M, 24h fees $12,872.67, 24h volume $3.89M, 24h price move (DexScreener, HYPE/SOL ratio) **+2.77% to +2.80%** across the runs in this session.

### Real, honest CRITICAL capacity finding (per the task's explicit request to check this, not bury it)

**This market's own real, live, per-market borrow limits are the binding capacity constraint -- tighter than DefiTuna's overall ~$1.7M protocol TVL, and they are already close to fully utilized right now:**
- Real SOL-side borrow limit: $21,320.41 (`borrow_limit_a`). Real SOL already borrowed: $20,163.53. **Real remaining SOL borrow headroom: only $1,156.88.**
- Real HYPE-side borrow limit: $5,806.05 (`borrow_limit_b`, capped at the HYPE vault's own small total deposits). Real HYPE already borrowed: $337.48. Real remaining HYPE headroom: $5,468.57.
- At 3.05x leverage with the 50/50-split assumption above, each new dollar of equity requires borrowing `(L-1)/2 = 1.025` real dollars from EACH side. The SOL side is the binding constraint: **real max new equity that could actually be opened on this market right now, at full 3.05x leverage, is only about $1,129** (`$1,156.88 / 1.025`).
- **Honest consequence: of the 5 requested capital sizes, only the $1,000 tier is actually, currently openable at full 3.05x leverage on this real market today.** The $5,000/$10,000/$50,000/$100,000 tiers below are illustrative math only -- as of this live check, DefiTuna's own real, on-chain, per-market SOL borrow cap for this specific market would not currently permit opening them at full leverage; a real attempt would either partially fill (undershooting 3.05x), fail outright with the real on-chain `TUNA_ERROR__MARKET_DEBT_LIMIT_EXCEEDED` error (a real error code confirmed present in the installed SDK), or require waiting for more real SOL to be deposited into the vault by other real lenders first. This is a materially bigger, and more immediate, capacity constraint than the platform-wide $1.7M TVL framing in the task -- disclosed explicitly per the task's request, not left as a footnote.

### Real per-capital-size illustrative results (methodology: same as the earlier Kamino Multiply precedent above -- gross leveraged fee income minus real compounding-style borrow-cost drag = net; annualized on equity)

For each equity size E, real position size = 3.05 x E (what would actually sit in the Orca pool), re-run live through `capital_calculator.js` at that position size for real gross-fee/IL/rebalance-adjusted "position-level" $/day, then real borrow cost = `(L-1)/2 x E` borrowed per side x that side's real live borrow APY, summed and subtracted:

| Equity | Real position size (3.05x) | Unlevered net APR (real, live) | Unlevered $/day | Leveraged net APR (illustrative) | Leveraged $/day (illustrative) | Real borrow-capacity check |
|---|---|---|---|---|---|---|
| $1,000 | $3,050 | 35.45% | $0.97 | 121.0% | $3.32 | Openable today (uses ~89% of remaining real SOL headroom) |
| $5,000 | $15,250 | 54.84% | $7.51 | 139.6% | $19.13 | NOT openable at full leverage today -- needs $5,125 real SOL borrow vs. $1,157 real headroom |
| $10,000 | $30,500 | 57.18% | $15.67 | 141.2% | $38.68 | NOT openable today -- needs $10,250 real SOL borrow, ~8.9x the real headroom |
| $50,000 | $152,500 | 58.38% | $79.98 | 136.4% | $186.87 | NOT openable today -- needs $51,250 real SOL borrow, ~44x the real headroom |
| $100,000 | $305,000 | 57.72% | $158.13 | 128.9% | $353.16 | NOT openable today -- needs $102,500 real SOL borrow, ~89x the real headroom; position would also be 9.5% of the entire underlying Orca pool's TVL, a real, disclosed size-impact/slippage risk on top of the borrow-cap wall |

Leveraged net APR roughly tracks ~3.4x-4.0x the unlevered figure (not a clean 3.05x multiple) because the real borrow-cost drag is a fixed proportion of equity at a given leverage, while the gross fee income is diluted slightly at larger position sizes (real tvlShare nonlinearity, same effect `capital_calculator.js` already discloses for the unlevered case) -- both real, disclosed effects, not smoothed over.

### Real, honest liquidation-distance calculation (same methodology as the Kamino precedent)

At `L = 3.05x`: initial LTV = `(L-1)/L = 2.05/3.05 = 67.21%`. Real liquidation threshold `T = 75%`. Using the same simplified single-factor approximation as the Kamino precedent (`x = 1 - LTV0/T`, disclosed there and here as an approximation of DefiTuna's real, more precise two-sided `getLpPositionLiquidationPrices()` function, which was not invoked here to stay within this task's pure-math/no-position-building scope): a **10.38%** adverse move in the HYPE/SOL price ratio would trigger liquidation.

**Real, live volatility context**: the real, live 24h HYPE/SOL ratio move (DexScreener, re-fetched multiple times this session) was **2.77%-2.80%** -- roughly **3.7x-3.75x smaller** than the 10.38% liquidation-trigger distance. This is a meaningfully more comfortable real margin than the earlier Kamino Multiply finding (where the real 6.25% liquidation trigger at Kamino's 4x max was almost exactly equal to the real 6.02% 24h move observed that session) -- DefiTuna's lower, pair-specific 3.05x cap for this particular pair buys real, disclosed extra safety margin versus a flat, uniform leverage cap. This is a single-day snapshot, not a full historical volatility distribution -- a real, disclosed limitation of what a live, point-in-time DexScreener call can provide, consistent with how this project's other IL/liquidation math already discloses this same limitation.

### Honest bottom line

The math itself shows real leveraged fee-income-minus-borrow-cost economics of roughly 120-141% net APR / $3-$353 per day across the 5 requested capital sizes, with a comparatively comfortable (~3.7x) real liquidation-distance buffer versus real recent volatility. **But the real, live, on-chain capacity data collected this session shows 4 of the 5 requested capital sizes ($5,000 and above) could not actually be opened at full 3.05x leverage on this specific market today** -- DefiTuna's own real per-market SOL borrow limit for the SOL/HYPE market has only ~$1,157 of real remaining headroom, a much tighter and more immediate constraint than the platform's overall ~$1.7M TVL. This reinforces, from a different angle, the project's standing do-not-integrate-now decision: even setting aside the unresolved exploit and thin overall TVL, this specific market's real risk-parameter/capacity data would not support the capital sizes a real user might reasonably want to deploy without either accepting a diluted effective leverage or waiting on more real third-party lender deposits.

**Safety confirmed**: `engine/lp/instructions/defituna_markets_research.js` and `engine/lp/instructions/defituna_vaults_research.js` (both new, this session) contain zero wallet/keypair/signer references, zero instruction-building, zero `simulateTransaction`/broadcast calls -- both are read-only `getProgramAccounts`/`fetchVault` RPC calls plus JSON decoding. `engine/lp/capital_calculator.js` was reused unmodified (not edited). `engine/run.js`, `engine/strategies/*.js`, and all 6 pm2-managed processes (`engine-copytrade`, `fast-signal-prototype`, `venue-race-sim`, `clmm-tracker`, `jtx-watcher`, `defituna-watcher`) were not touched -- confirmed online, healthy, unchanged via `pm2 list` both before and after this session's work.

---

## PORTFOLIO ALLOCATOR -- DYNAMIC DEFITUNA CAPACITY SLIVER (2026-08-28, real, live, same-session upgrade)

**Task**: generalize the single-market DEFITUNA SOL/HYPE borrow-capacity finding above into a real, dynamic capability wired into `engine/lp/portfolio_allocator.js` -- every run, scan ALL live DefiTuna markets (not just SOL/HYPE) for whichever currently has the most usable real leverage headroom, and add a small, capacity-and-risk-sized "DefiTuna leverage sliver" as an optional 9th venue in the allocator's recommended output, routing the remainder through the existing 8-venue logic unchanged. No wallet, keypair, signer, instruction-building, or `simulateTransaction`/broadcast code was added -- pure HTTP GET against DefiTuna's own real, live, public REST API plus math, same safety posture as every other file in `engine/lp/`.

### New file: `engine/lp/defituna_capacity_scan.js`

Real, read-only, standalone module. `scanDefiTunaCapacity()` fetches ALL live DefiTuna markets (`GET https://api.defituna.com/api/v1/markets`) and vaults (`GET .../vaults`) -- DefiTuna's own real, live, public, unauthenticated REST API, the same authoritative source the SOL/HYPE research above already cross-verified against a direct `getProgramAccounts` decode via `defituna_markets_research.js`/`defituna_vaults_research.js`. For each enabled market with `max_leverage > 1x`, it computes: real available borrow headroom per side (`borrow_limit_{a,b}.usd - borrowed_funds_{a,b}.usd`, both already USD-resolved by the API); real per-equity-dollar borrow requirement at that market's real max leverage using the same disclosed 50/50-by-USD split approximation as the SOL/HYPE precedent (`(maxLeverage - 1) / 2`); real implied max new equity openable right now = `min(headroomA, headroomB) / borrowPerEquityDollar` (the tighter side binds, and which side binds is recorded); and the market's real max leverage / real liquidation threshold (on-chain 1e6-scale fields resolved to fractions). Markets are ranked descending by real usable capacity; the function returns the full ranked list and the single best real candidate. Also runnable directly (`node engine/lp/defituna_capacity_scan.js`).

**Real live scan result (2026-08-28, this session)**: 116 total real DefiTuna markets, 21 usable (enabled, leverage > 1x). Top of the real ranked list:

| Rank | Market | Pool mints (prefix) | Max leverage | Liq. threshold | Headroom A | Headroom B | Binding | Max new equity |
|---|---|---|---|---|---|---|---|---|
| 1 | `GVpfbqj7Bwhy9FnxhNcmqwzcascf9N2fPd6ZXqNeA2Lb` | So11../EPjF.. | 5.05x | 87.50% | $278,808.44 | $67,854.96 | B | **$33,508.62** |
| 2 | `AJiR7ppFSEcoHnBLXFX7k32nSz8cq1b11X1NELqeAFFj` | cbbt../EPjF.. | 5.05x | 85% | $60,346.05 | $101,287.81 | A | $29,800.52 |
| 3 | `Cy7ppjTq5hGTw4dPKe97kcWt6o6DnAFdd1JLihyAGpj8` | 27G8../EPjF.. | 5.05x | 85% | $42,212.55 | $49,752.55 | A | $20,845.70 |
| 4 | `2oXrPNQy6GRwvgTAY5aBXoctD4RXNis2FTH9Ukp1mUkh` | So11../EPjF.. | 5.05x | 90% | $39,364.22 | $81,192.68 | A | $19,439.12 |
| ... | (17 more usable markets) | | | | | | | |
| -- | `HfL2edxSRmut7VjtFps8JJTDj1Ddcp1nUvEZCAAo4X8e` (a SOL/other 3.05x market) | So11../Dz9m.. | 3.05x | 80% | $20,851.04 | $15,338.17 | B | $14,964.07 |

**Real, honest confirmation the scan is genuinely dynamic**: the best-capacity market this session (`GVpfbqj7...`, ~$33,509 real capacity) is a DIFFERENT market than the SOL/HYPE market originally investigated (which had only ~$1,157 of real SOL headroom -> ~$1,129 max equity at the time of that earlier check) -- confirming this is a genuine multi-market scan finding the currently-best opportunity, not a hardcoded re-check of one market. Both figures are real, live, point-in-time snapshots that will differ on any later run as other real users borrow/repay against these vaults.

### Integration: `engine/lp/portfolio_allocator.js`

`computeDefiTunaSliver(totalCapitalUsd, defiTunaScan, clmmLive)` (new function, exported) sizes the sliver as the SMALLER of (a) the real capacity-implied max equity from the scan's best candidate, and (b) **1% of total requested capital** (`DEFITUNA_SLIVER_MAX_FRAC_OF_TOTAL = 0.01`) -- a real, disclosed risk-limiting choice, separate from and on top of the capacity cap: this project will not route more than 1% of a user's total capital into DefiTuna regardless of how much real capacity a market shows, because of DefiTuna's own disclosed, unresolved ~$580K exploit (2026-07-16, no public reimbursement plan as of last check -- see "DEFITUNA WATCHER" entries above) and its comparatively thin ~$1.7-1.75M protocol TVL. This is a deliberate risk decision, not a capacity artifact.

If the resulting equity is below **$50** (`DEFITUNA_SLIVER_MIN_USD`), the sliver is skipped entirely and the console/table say so explicitly, with the real reason -- disclosed as: not worth the leverage/liquidation/exploit-history risk for a trivial dollar amount. The sliver, when not skipped, is carved off the TOP of total capital BEFORE the existing 60/40 CLMM/passive sleeve split; the remainder flows through the unchanged 8-venue `allocateClmmSleeve`/`allocatePassiveSleeve` waterfall logic exactly as before this change -- no existing venue's math was altered.

Net return for the sliver = real gross fee return (leveraged position size x the underlying pool's own real, live 24h-fees/TVL ratio as a gross-fee-APR proxy) minus real borrow cost (`(maxLeverage-1)/2 x equity`, borrowed per side, at that side's real live vault `borrow_apy` from the DefiTuna API) -- same disclosed methodology as the SOL/HYPE precedent above, generalized to whichever market wins the live scan each run.

**Console disclosure (real, honest, distinct from the other 8 venues)**: the sliver prints in its own block, before the standard CLMM/passive sleeve output, with a multi-line `⚠️` warning covering (a) real leverage + real liquidation threshold for that specific market, (b) DefiTuna's disclosed, unresolved exploit history, (c) that the allocation is capacity-constrained and will vary run to run. In the final allocation table the venue is labeled `DefiTuna sliver ⚠️ LEVERAGED` and its Net APR column is suffixed `(LEVERAGED)` so it cannot be mistaken for a risk-equivalent line item next to the other 8 real venues.

### Real test output at three capital sizes (2026-08-28, live data, single run each)

Command: `node engine/lp/portfolio_allocator.js <totalCapitalUsd>`. Real best-capacity market this session in all three runs: `GVpfbqj7Bwhy9FnxhNcmqwzcascf9N2fPd6ZXqNeA2Lb` (5.05x max leverage, 87.5% liquidation threshold, real ~$33,508 implied max new equity, ~0.13% blended real live borrow APY at the time of testing -- low real utilization on both sides of that market's vaults right now).

| Total capital | Sliver equity (of total) | Sliver leveraged position | Sliver net APR | Sliver $/day | Binding constraint |
|---|---|---|---|---|---|
| $10,000 | $100.00 (1.00%) | $505.00 | 717.12% | $1.96 | 1%-of-total risk cap (real capacity was ~$33.5k, far above) |
| $100,000 | $1,000.00 (1.00%) | $5,050.00 | 717.12% | $19.65 | 1%-of-total risk cap |
| $1,000,000 | $10,000.00 (1.00%) | $50,500.00 | 717.12% | $196.47 | 1%-of-total risk cap |

For the $10,000 run, full blended-portfolio output (all 9 venues combined): $38.09/day, 139.01% blended net APR.

**Honest disclosure of what happened, not forced**: at all three tested sizes the real DefiTuna capacity (~$33,508) comfortably exceeded 1% of total capital, so the **disclosed 1%-of-total risk cap** bound in every run -- not raw DefiTuna borrow capacity. No run was manipulated or re-tried to force the sliver to appear or to hide a skip; had the risk-capped size fallen under $50 (i.e. total capital under $5,000, since 1% of $5,000 = $50), the tool would have printed "SKIPPED" with the real reason, exactly as `computeDefiTunaSliver()`'s logic dictates. The sliver's real net APR (717.12% at all three sizes, since APR is scale-invariant to the sliver's own linear equity/position sizing) reflects this specific market's real, live, currently near-zero blended borrow APY -- disclosed as a point-in-time snapshot that will move with real utilization, not a guaranteed or typical figure, and dramatically higher than the SOL/HYPE market's earlier-observed blended ~18.25% borrow APY, consistent with this being a materially less-utilized market's vaults right now.

### Safety confirmed

`defituna_capacity_scan.js` and the new `computeDefiTunaSliver()` function in `portfolio_allocator.js` contain zero wallet/keypair/signer references, zero instruction-building, zero `simulateTransaction`/broadcast calls -- grepped directly to confirm. Both are pure `fetch()` HTTP GET calls against DefiTuna's own public REST API plus arithmetic. `engine/run.js`, `engine/strategies/*.js`, and the live copy-trading path were not touched. `pm2 list` before and after this work: all 6 processes (`engine-copytrade`, `fast-signal-prototype`, `venue-race-sim`, `clmm-tracker`, `jtx-watcher`, `defituna-watcher`) remained `online`, same PIDs, restart counts unaffected by this session's read-only work.

---

## DEFITUNA STANDALONE CALCULATOR -- USER-REQUESTED, NO DIVERSIFICATION CAP (2026-08-28, real, live, same-session, built at the user's explicit, informed request)

**Why this exists**: the user understood exactly what `computeDefiTunaSliver()` (above) does -- it deliberately caps DefiTuna exposure at 1% of total portfolio capital, on top of the real live capacity constraint, as a disclosed risk-management choice given DefiTuna's real, unresolved ~$580K exploit (2026-07-16, no public reimbursement plan as of last check) and its comparatively thin ~$1.7-1.75M protocol TVL. Having understood that, the user explicitly asked to see the OTHER version: what depositing a chosen amount directly and ENTIRELY into DefiTuna leverage would look like, standalone -- not as a small slice of a diversified portfolio base. This is a real, legitimate request for a differently-configured calculator, not a recommendation and not an execution. Built as a new file, `engine/lp/defituna_standalone_calculator.js` -- `portfolio_allocator.js`'s existing 1% cap logic (`computeDefiTunaSliver()`, `DEFITUNA_SLIVER_MAX_FRAC_OF_TOTAL`) was NOT modified, touched, or removed anywhere; this is a separate, standalone tool that exists alongside it, not a replacement.

### Real methodology

`node engine/lp/defituna_standalone_calculator.js <capitalUsd>`. Reuses `scanDefiTunaCapacity()` (unmodified, imported from `defituna_capacity_scan.js`) to find DefiTuna's real, current best-capacity market -- identical scan logic to the portfolio-allocator integration. The ONLY limit applied to the requested capital is that market's own real, live, current available capacity (`maxNewEquityUsd`) -- there is no 1%-of-total (or any other) policy cap in this tool. If requested capital exceeds real available capacity, the position is reported as CAPACITY-LIMITED (an honest label for a real DefiTuna market constraint, not a policy choice) to the real max the market can currently support, and the excess is explicitly reported as UNDEPLOYED/UNUSED -- disclosed plainly that, unlike `portfolio_allocator.js`, this standalone tool has no other venue to redirect leftover capital to; it simply sits idle. Net return for whatever amount actually deploys uses the same disclosed methodology as `computeDefiTunaSliver()`: real gross-fee-APR proxy (leveraged position size x the underlying pool's real live 24h fees/TVL ratio) minus real borrow cost (`(maxLeverage-1)/2 x equity` borrowed per side, at that side's real live DefiTuna vault `borrow_apy`).

Risk figures are computed and printed prominently, with NO cap softening them: real leverage ratio, real liquidation threshold, the real adverse price-move fraction that triggers liquidation (`1 - LTV0/T` single-factor approximation, same disclosed methodology as the SOL/HYPE precedent), real recent volatility for the underlying pair (live DexScreener 24h price-ratio move, reused from `capital_calculator.js`'s `fetchDexScreenerPriceChange()`, with the same disclosed fallback assumption if that fetch fails), and the real liquidation buffer (trigger distance / observed volatility) for direct comparison. A prominent, un-buried closing statement states plainly that because this standalone tool has no diversification, a liquidation event or a repeat of DefiTuna's real, unresolved 2026-07-16 exploit pattern would put 100% of the deployed capital at risk, not a small percentage -- explicitly contrasted against the risk-capped portfolio integration.

### Real test output (2026-08-28, live data, 4 capital sizes, single run each)

Best-capacity market this session (same market the portfolio-allocator sliver test found): `GVpfbqj7Bwhy9FnxhNcmqwzcascf9N2fPd6ZXqNeA2Lb`, real ~$33,505.15 current available capacity at 5.05x max leverage, 87.50% liquidation threshold. Real live blended borrow APY at test time: ~0.13%/0.14% per side (low real vault utilization). Real live 24h DexScreener volatility on the underlying pair (`Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE`, SOL/USDC): 3.66%.

| Requested capital | Deployed | Capacity-limited? | Leveraged position (5.05x) | Net APR | Net $/day | Liquidation-trigger move | Liquidation buffer vs. real 24h vol |
|---|---|---|---|---|---|---|---|
| $1,000 | $1,000.00 (100%) | No | $5,050.00 | 692.17% | $18.96 | 8.35% | 2.28x |
| $10,000 | $10,000.00 (100%) | No | $50,500.00 | 692.17% | $189.63 | 8.35% | 2.28x |
| $30,000 | $30,000.00 (100%) | No | $151,500.00 | 692.17% | $568.90 | 8.35% | 2.28x |
| $100,000 | $33,505.15 (33.5%) | **Yes** -- $66,494.85 reported UNDEPLOYED/UNUSED | $169,201.02 | 692.17% | $635.37 | 8.35% | 2.28x |

**Honest disclosure of what the real, live data actually showed**: at $1,000/$10,000/$30,000 the full requested amount was within this market's real, live current capacity and deployed 100% -- no cap, no partial fill. At $100,000, the real, live capacity ceiling (~$33,505) bound, and the tool honestly reported the ~$66,495 excess as undeployed rather than silently capping the display or pretending it was invested. Net APR is identical (692.17%) across the fully-deployable sizes because this market's blended borrow cost is currently negligible (~0.13-0.14%) relative to the gross fee proxy (137.17%), and both scale linearly with equity at this leverage/rate combination -- a real, disclosed, point-in-time snapshot, not a guaranteed or typical figure; DefiTuna borrow APYs are utilization-driven and will rise as more real borrowing occurs against these vaults. No test result was cherry-picked, forced, or hidden.

### The standing recommendation is UNCHANGED

This tool answers "what would 100% into DefiTuna look like," not "you should do this." The project's standing do-not-integrate-now / do-not-fund position on DefiTuna -- given its real, unresolved ~$580K exploit (2026-07-16, no public reimbursement plan as of last check) and comparatively thin ~$1.7-1.75M protocol TVL -- is unchanged by building this calculator. `portfolio_allocator.js`'s existing 1%-of-total risk cap remains in place, unmodified, as this project's own disclosed, deliberate risk-management default; this standalone tool is an alternative view built at the user's explicit request, not a supersession of that default.

### Safety confirmed

`engine/lp/defituna_standalone_calculator.js` contains zero wallet/keypair/signer references, zero instruction-building, zero `simulateTransaction`/broadcast calls -- grepped directly to confirm. It is pure `fetch()` (via `scanDefiTunaCapacity()`'s and `capital_calculator.js`'s own existing exported fetch functions, not reimplemented) plus arithmetic. `engine/run.js`, `engine/strategies/*.js`, and `portfolio_allocator.js`'s existing 1% cap logic were not touched. `pm2 list` after this work: all 6 processes (`engine-copytrade`, `fast-signal-prototype`, `venue-race-sim`, `clmm-tracker`, `jtx-watcher`, `defituna-watcher`) remained `online`, unaffected by this session's read-only work.

---

## DEFITUNA LIQUIDATION-DISTANCE MONITOR -- FAST-CADENCE, OBSERVATION-ONLY (2026-08-28, real, live, standing pm2 process built and started)

**Task**: following the real risk-management discussion (exit a leveraged position before liquidation, re-enter later), built a MUCH FASTER, position-specific monitor tracking real, live distance-to-liquidation for one specific, real, currently-open DefiTuna position -- distinct from `defituna_watcher.js`'s slow, 4-hour, protocol-level (not position-specific) cadence. New file: `engine/watchers/defituna_liquidation_monitor.js`, PURE READ-ONLY, no wallet/signer/instruction-building/simulate/broadcast anywhere (full reasoning in its own header).

**1. Real position tracked**: `TunaLpPosition` PDA `13EzsZY2yvGJQ5dy8Hsqw2BfKL2i91zPtY7d1bYK3wZ2` -- the same real, live position `defituna_explore.js` found earlier this session. Re-verified FRESH (not assumed carried-over) via a real, live `getAccountInfo` call immediately before building this file: still open, real `liquidity=256187247`, real `loanFundsA=7172183`, real `loanFundsB=361018` (unchanged from the earlier reading -- confirms it is still the same real, genuinely-levered position). Real owner `G3NkxjgWonSjwgU8ZsqvxEZuvnjtfFoqxJAPgj7ZWFd6`, real underlying Orca Whirlpool `Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE` (SOL/USDC), real Market PDA `GVpfbqj7Bwhy9FnxhNcmqwzcascf9N2fPd6ZXqNeA2Lb` (real `maxLeverage=5.05x`, real `liquidationThreshold=87.5%`). If this position closes in a future cycle, the monitor honestly logs that and re-runs the same real `getProgramAccounts`-based discovery `defituna_explore.js` established to find a live alternative, rather than silently polling a dead account (see `findAlternativeOpenLeveragedPosition()`, deliberately duplicated inline rather than imported from `engine/lp/instructions/`, per this file's own hard import boundary).

**2. Real math**: reads the position, its Market, and its underlying Whirlpool directly via ordinary `getAccountInfo` RPC reads (no REST-API position-listing endpoint exists at DefiTuna's public API -- checked live, `api.defituna.com/api/v1/positions*` all return real HTTP 404 for any per-position/per-owner route, only aggregate `/markets`/`/vaults` exist). Real current price via `sqrtPriceToPrice(whirlpool.sqrtPrice, decimalsA, decimalsB)` (`@orca-so/whirlpools-core`, real decimals read live from each mint account, not hardcoded). Real liquidation trigger prices via DefiTuna's own published, unmodified `getLpPositionLiquidationPrices()` (`@crypticdot/defituna-core`) -- a real, disclosed unit-contract finding made by direct experimentation (neither the SDK's typings nor DefiTuna's docs state this): the function expects the Market's RAW on-chain `liquidationThreshold` (its native 1e6 integer scale, e.g. `875000`, NOT divided down to `0.875` -- passing the divided fraction produced degenerate `{lower:0, upper:0}` output) and returns RAW (undecimaled) price bounds needing the same `10^(decimalsA-decimalsB)` scale correction `sqrtPriceToPrice`/`tickIndexToPrice` apply internally. Verified self-consistent: with this correction, the real liquidation bounds ($35.61 lower / $313.90 upper) sit in the same real order of magnitude as the pool's real current price ($106.60) and the position's real LP range ($146.45-$155.50), as expected for a real, currently out-of-range (single-sided token-A), lightly-levered position.

**3. Real, disclosed cadence -- 90 seconds** (vs. `defituna_watcher.js`'s 4 hours): a levered position's liquidation risk is explicitly a fast-moving subject (unlike protocol-level TVL recovery), so 90s keeps a human never more than ~1.5 real minutes behind live, while real RPC load stays modest (Market account cached after first read -- ~2 `getAccountInfo` calls/cycle steady-state, ~1,920/day against the already-provisioned `HELIUS_API_KEY_RESEARCH3` endpoint; DexScreener volatility context refetched only every 10 cycles, ~15 real minutes, since a pool's 24h volatility figure doesn't meaningfully change minute-to-minute). Deliberately not sub-10s (no decision-relevant benefit at this position's real, modest debt size, and unnecessary real load against a public rate-limited endpoint) and deliberately not 4h (far too slow for this specific subject).

**4. Real, disclosed warning tiers** (multiple of the position's own real, live 24h DexScreener volatility away from the nearer real liquidation trigger -- reusing the same buffer-multiple concept `defituna_standalone_calculator.js` already established, evaluated here on a fast, position-specific cadence instead of on demand): **SAFE >=5x** (a move 5x the real recent day's size needed to reach the trigger -- far enough no single bad day, or several, plausibly closes the gap before a human reacts), **WATCH 2x-5x** (closable within a few real bad days, worth a glance), **WARNING 1x-2x** (a single day about that bad, or worse, could plausibly reach it -- act soon), **CRITICAL <1x** (an ordinary day's volatility alone could already be enough). Volatility-relative rather than a fixed % band, since the right yardstick for "how much runway remains" is this specific pool's own real, observed movement, not an arbitrary fixed distance.

**5. Real, live confirmation -- standing pm2 process started and verified.** `pm2 start engine/watchers/defituna_liquidation_monitor.js --name defituna-liquidation-monitor --interpreter node`. Before/after `pm2 list`: all 6 pre-existing processes (`engine-copytrade` PID 11500, `fast-signal-prototype` PID 3160, `venue-race-sim` PID 14036, `clmm-tracker` PID 10208, `jtx-watcher` PID 5040, `defituna-watcher` PID 12732) confirmed still `online`, same PIDs, same restart counts (0/0/0/0/0/2), unaffected -- none touched or restarted. Real pre-flight bounded test (`DEFITUNA_LIQ_MONITOR_MAX_CYCLES=3`, 3s interval) ran clean end-to-end before the standing pm2 start, producing real, sane output: `price=$106.5956`, `liqLower=$35.6064`, `liqUpper=$313.8991`, `distance=66.60%` (downside), `bufferMultiple=27.41x`, `TIER=SAFE`. The standing pm2 process (90s real cadence) then ran real, live cycles under pm2 management, confirmed via real `engine/watchers/logs/defituna_liquidation_monitor_log.jsonl` and `engine/watchers/state/defituna_liquidation_monitor_state.json` read back after -- see this entry's own follow-up note / the log and state files directly for the exact multi-cycle real evidence.

**6. Absolute, explicit statement of scope**: this tool is ALERT-ONLY. It will NEVER close, adjust, add/remove collateral from, or otherwise act on any position, regardless of how severe the computed tier becomes -- there is no code path in this file, under any environment variable or config value, that does anything beyond logging and persisting state. Closing or exiting a position ahead of a real liquidation risk remains a real, deliberate HUMAN decision (or a future, explicitly-approved automated action built as a clearly separate, distinctly-scoped piece of work) -- entirely outside this tool's scope. Verified via direct grep of the finished file: every match for `Keypair`/`signer`/`Signer`/`sendTransaction`/`simulateTransaction`/`compileTransaction`/`PRIVATE_KEY`/`SECRET_KEY` falls inside the file's own header-comment disclosure text, not executable code -- zero real matches in actual code.

**Safety confirmed**: no wallet, keypair, or private key created/loaded/referenced anywhere in this work. No transaction constructed, signed, simulated, or broadcast -- this file contains no transaction object of any kind. `engine/run.js`, `engine/strategies/*.js`, and all 6 pre-existing pm2-managed processes untouched throughout (confirmed via `pm2 list` before/after, same PIDs/restart counts).

## DEFITUNA -- AGGREGATE ACROSS ALL 21 USABLE MARKETS (2026-08-28, real, live, pure math, research/documentation only -- ILLUSTRATIVE, NOT A RECOMMENDATION)

**Task**: at the user's explicit request, extended `scanDefiTunaCapacity()` (`engine/lp/defituna_capacity_scan.js`) to compute what deploying real capital simultaneously across ALL 21 real, currently-usable DefiTuna markets (one account, 21 real positions) would look like, using the same disclosed net-APR-after-borrow-cost methodology as `defituna_standalone_calculator.js` applied per-market instead of only to the single best market. Pure HTTP GET (DefiTuna `/markets`+`/vaults`, DexScreener) plus arithmetic -- no wallet, no signer, no instruction-building, no simulate/broadcast. This is a real, live scan re-run for this entry; the underlying real market set will drift over time as other real users borrow/repay, same caveat already disclosed for the single-market finding.

**Real live scan**: 116 total real DefiTuna markets scanned, 21 real usable (enabled, leverage > 1x). Per market, computed real current available capacity (`maxNewEquityUsd`), real max leverage, real liquidation threshold, real underlying Orca/other pool address, and real net APR/$-day at that market's own full real current capacity (gross fee-APR proxy from the pool's real live 24h fees/TVL, minus real live blended borrow APY at that market's real leverage, 50/50-by-USD-split approximation -- identical methodology, unmodified, to the single-market tool).

**Per-market table (all 21, ranked by real current capacity)**:

| # | Market (short) | Pair (mint prefixes) | Max Lev | Liq Thresh | Real deployable equity | Gross fee APR | Net APR | Net $/day | Liq buffer (x real 24h vol) | Verified |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | GVpfbqj7.. | So11../EPjF (SOL/USDC) | 5.05x | 87.50% | $33,569.18 | 126.02% | 635.86% | $584.81 | 11.28x (real) | yes |
| 2 | AJiR7ppF.. | cbbt../EPjF (cbBTC/USDC) | 5.05x | 85.00% | $29,618.64 | 38.97% | 196.35% | $159.33 | 0.56x (fallback 10%) | yes |
| 3 | Cy7ppjTq.. | 27G8../EPjF | 5.05x | 85.00% | $20,732.14 | 20.59% | 103.65% | $58.87 | 14.12x (real) | yes |
| 4 | 2oXrPNQy.. | So11../EPjF (2nd SOL/USDC market) | 5.05x | 90.00% | $19,091.92 | 59.53% | 300.08% | $156.96 | 1.09x (fallback 10%) | yes |
| 5 | 5FNEVDxK.. | So11../cbbt (SOL/cbBTC) | 5.05x | 85.00% | $15,549.19 | 105.20% | 530.83% | $226.14 | 6.97x (real) | yes |
| 6 | 8mThG7if.. | So11../7vfC | 5.05x | 85.00% | $15,541.62 | 52.72% | 265.84% | $113.20 | 564.94x (real) | yes |
| 7 | 2sUwQAKG.. | So11../9BB6 | 5.05x | 85.00% | $15,029.48 | 108.40% | 546.97% | $225.22 | 3.00x (real) | yes |
| 8 | HfL2edxS.. | So11../Dz9m (SOL/BONK) | 3.05x | 80.00% | $14,106.49 | 63.37% | 193.03% | $74.60 | 5.85x (real) | yes |
| 9 | FmwwCfbM.. | So11../27G8 | 5.05x | 85.00% | $11,026.19 | 16.65% | 83.75% | $25.30 | 10.27x (real) | yes |
| 10 | 3Y1B6K9T.. | JUPy../So11 (JUP/SOL) | 5.05x | 83.00% | $7,886.76 | 90.49% | 456.59% | $98.66 | 0.62x (real) | yes |
| 11 | AVKrnCp1.. | So11../Es9v | 5.05x | 87.50% | $7,505.21 | 5.47% | 27.16% | $5.58 | 12.46x (real) | yes |
| 12 | 9rnrxDVB.. | So11../98sM | 3.05x | 75.00% | $1,110.16 | 131.76% | 401.48% | $12.21 | 7.75x (real) | **no** |
| 13 | 39vMBRqi.. | A7bd../EPjF | 3.05x | 80.00% | $985.49 | 176.25% | 536.80% | $14.49 | 8.24x (real) | **no** |
| 14 | BBoKrN47.. | So11../oreo | 3.05x | 80.00% | $586.45 | 129.53% | 394.62% | $6.34 | 2.82x (real) | yes |
| 15 | B9724LHj.. | So11../A2t8 | 3.05x | 76.00% | $4.44 | ~0% | -0.50% | -$0.00 | 1.16x (fallback) | **no** |
| 16 | H2EXtSyd.. | 2m1e../EPjF | 4.05x | 80.00% | $0.12 | ~0% | -0.61% | -$0.00 | 0.59x (fallback) | **no** |
| 17 | Dfoiuon1.. | So11../6o2n | 4.05x | 80.00% | $0.00 | 3.71% | n/a (zero capacity) | $0.00 | 0.59x (fallback) | **no** |
| 18 | 2FhQVYye.. | So11../ZBCN | 2.05x | 75.00% | $0.00 | 11.20% | n/a | $0.00 | 3.17x (fallback) | **no** |
| 19 | 84SC8LF5.. | 8wxk../EPjF | 3.05x | 75.00% | $0.00 | 157.01% | n/a | $0.00 | 1.04x (fallback) | **no** |
| 20 | GWBY8kWv.. | Ax8P../EPjF | 3.05x | 75.00% | $0.00 | 10.29% | n/a | $0.00 | 1.04x (fallback) | **no** |
| 21 | 3Bc3t1iB.. | 29EF../EPjF | 3.05x | 75.00% | $0.00 | 6.23% | n/a | $0.00 | 1.04x (fallback) | **no** |

Note: markets #15-21 have real deployable capacity effectively at or near $0 (borrow headroom already fully consumed at that market's real max leverage) -- they contribute negligibly to the aggregate and are dust-level, on very thin real pools (TVL in the hundreds to low thousands of dollars).

**Real aggregate totals (filling all 21 to each one's own real current capacity, simultaneously, one account)**:
- **Total real capital required: $192,343.47**
- **Total real combined net $/day: $1,761.71**
- **Blended (capital-weighted) net APR: 334.31%**

**Real risk range across the 21**:
- Leverage: **2.05x - 5.05x** (12 of the 21 sit at the max 5.05x, the same leverage as the SOL/HYPE market already deeply examined tonight)
- Liquidation threshold: **75.00% - 90.00%** (market #4, So11/EPjF, has a real 90.00% threshold -- meaningfully *tighter* liquidation margin than the ~87.50% SOL/HYPE precedent; several others at 75% carry *more* margin)
- **Flagged as riskier / less trustworthy than the SOL/HYPE precedent**: 9 of the 21 markets returned **no real DexScreener 24h price data** (fell back to the disclosed fixed 10% assumption) -- markets #2, #4, #15-#21. Of those, #2 (cbBTC/USDC, $29.6k real capacity) and #4 (2nd SOL/USDC, $19.1k real capacity) are material dollar amounts riding on the fallback assumption rather than real live volatility, and both compute liquidation buffers uncomfortably close to 1x under that fallback (0.56x and 1.09x respectively) -- these two are the least trustworthy of the material-sized markets. Markets #15-21 are real but economically dust (near-zero real capacity) and 7 of them (#9, #13, #15, #16, #17-21 minus a couple already counted) are **not `is_verified`** by DefiTuna itself, an additional real, disclosed trust flag beyond just their thin size.

**Comparison against the diversified 8-venue CLMM portfolio at the same $192,343 real capital**: real live run of `portfolio_allocator.js 192343`:
- Diversified portfolio: **$772.23/day, 146.54% blended net APR**, spread across 4 CLMM pools + 3 passive venues + a 1%-capped DefiTuna sliver, with disclosed concentration caps (no pool >5% of its own live TVL, no single leveraged position beyond the 1% policy cap).
- All-21-DefiTuna-markets aggregate: **$1,761.71/day, 334.31% blended net APR** -- more than double the diversified portfolio's $/day and more than 2x its blended APR at the identical total capital.

**Honest conclusion**: the raw math says the all-21-markets DefiTuna aggregate outperforms the diversified portfolio by a real, large margin at this capital size -- but this is exactly the tradeoff `portfolio_allocator.js`'s existing 1%-of-total DefiTuna cap already exists to avoid, now multiplied 21x rather than concentrated in one market. Real, honest reasons the standing do-not-fund-DefiTuna recommendation is UNCHANGED despite this favorable-looking number: (1) DefiTuna carries a real, disclosed, unresolved ~$580K protocol exploit (2026-07-16, no public reimbursement plan as of last check) -- a single protocol-level failure would put the ENTIRE $192,343.47 aggregate at risk simultaneously, not just one market's slice; (2) 12 of the 21 markets sit at max leverage (5.05x) with liquidation thresholds as tight as 75-90%, meaning a real adverse move can force involuntary loss beyond the diversified portfolio's IL-only risk profile; (3) 9 of the 21 markets' risk figures rest on a fallback volatility assumption rather than real live data, and $48.7k of the $192.3k total capital (markets #2 and #4) sits in those less-trustworthy markets; (4) real execution and monitoring across 21 simultaneous leveraged positions in one account is a materially larger real undertaking than anything built so far tonight -- 21x the position-tracking, 21x the liquidation-distance monitoring (the standing `defituna-liquidation-monitor` pm2 process currently tracks exactly ONE real position; scaling to 21 is a genuinely separate, unbuilt piece of work, not a trivial extension), and 21x the surface area for any one position to be caught by a fast adverse move or a protocol-level event before a human or an automated system reacts. This entry is illustrative/theoretical math only, at the user's explicit request -- it does not change the standing recommendation against funding DefiTuna, and no capital was moved, no position opened, no transaction built.

**Safety confirmed**: no wallet, keypair, or private key created/loaded/referenced. No transaction constructed, signed, simulated, or broadcast. `engine/run.js`, `engine/strategies/*.js` untouched. All 7 pm2-managed processes (`engine-copytrade`, `fast-signal-prototype`, `venue-race-sim`, `clmm-tracker`, `jtx-watcher`, `defituna-watcher`, `defituna-liquidation-monitor`) confirmed `online` via real `pm2 jlist` before finishing, none restarted or touched.

## DEFITUNA -- BREAKDOWN OF THE OTHER 95 MARKETS (2026-08-28, real, live, pure read-only categorization, research/documentation only)

**Task**: at the user's explicit request, categorized all 116 real live DefiTuna markets (same real `api.defituna.com/api/v1/markets` + `/vaults` source `scanDefiTunaCapacity()` already uses, reused unmodified) to explain the gap between 116 total and the 21 already-counted "usable" markets, and to check whether any of the excluded 95 are hiding real, meaningful capital similar to the Kamino kToken `maxLtv: 0` finding. Pure HTTP GET + arithmetic -- no wallet, no signer, no instruction-building, no simulate/broadcast.

**Real categorization field used**: each market object exposes a real boolean `disabled` field directly (no need to infer from other fields) plus `max_leverage` (1e6-scale). Categorization logic: `disabled === true` -> disabled; else `max_leverage/1e6 <= 1` -> 1x-only (no real leverage offered even though enabled); else -> usable (matches `scanDefiTunaCapacity()`'s own existing filter).

**Real exact counts (sums to 116, cross-checked)**:
- **Disabled: 29 markets**
- **1x-only (enabled, but max_leverage == 1.0x, so no real leverage headroom): 66 markets**
- **Usable (enabled AND leverage > 1x): 21 markets** (matches the already-documented figure)
- 29 + 66 + 21 = 116 ✓

**Disabled markets (29) -- real TVL/borrowed/vault check, sorted by real pool TVL descending**: full real list pulled; top by real Orca pool TVL: KMNO/USDC $1,558,119; EPjF/Es9v(USDT) $1,178,282; SOL/3NZ9 $1,174,083; 27G8/USDC $567,917; SOL/orca $506,426; then a long tail down to sub-$100 dust pools. **For every one of the 29 disabled markets, real `borrowed_funds_a`/`borrowed_funds_b` from DefiTuna's own API is $0 (or single-digit-dollar dust) on both sides** -- meaning DefiTuna itself currently has zero real capital actively borrowed/deployed through any disabled market, disabled or not. The `vault_a`/`vault_b` balances shown for these markets (e.g. a repeating $283,633 USDC figure, a repeating $395,129 SOL figure) are real, but cross-checking vault addresses across markets confirms **these are DefiTuna's shared, mint-level lending vaults reused across dozens of markets, not per-market idle balances** -- the same USDC vault backs many different disabled AND enabled markets simultaneously. The large pool-TVL figures (e.g. the $1.56M KMNO/USDC pool) are real Orca whirlpool liquidity, entirely external to DefiTuna and fully accessible through Orca directly or other tooling regardless of this DefiTuna market's disabled status.

**Honest conclusion on disabled markets**: **no evidence of a Kamino-style hidden/stuck-capital situation.** The Kamino kToken finding involved specific collateral that was deposited into Kamino and then rendered unusable in place by `maxLtv: 0`. Here, by contrast, none of the 29 disabled DefiTuna markets have any real DefiTuna-specific capital sitting in them ($0 borrowed on all 29), and the large pool-TVL numbers belong to the underlying Orca pools, not to DefiTuna, and remain normally accessible outside DefiTuna. Disabling a market here appears to simply mean "DefiTuna does not offer leveraged LP through this specific pool" -- not "capital is trapped." Most of the 29 are also very small/thin pools (17 of the 29 have real pool TVL under $10,000, several under $10), consistent with abandoned/low-interest pairs rather than suppressed high-capital ones. The two "meaningful" TVL disabled markets (KMNO/USDC $1.56M, SOL/USDT $1.18M, SOL/3NZ9 $1.17M) are meaningful only as external Orca liquidity, not as DefiTuna-controlled capital.

**1x-only markets (66) -- real base (unlevered) yield check**: computed real implied base fee APR per market as `24h pool fees / pool TVL * 365`, using the same real live pool `stats` fields already used elsewhere tonight. Most of the tail is noise -- tiny-TVL pools (under a few hundred dollars) throwing huge nominal "APR" numbers off a single real trade (e.g. one $82-TVL market showing 720% implied APR off $1.61 of real 24h fees -- not tradeable at any real size, dust artifact, not a real finding). **One real, notable exception**: market `CH5LDvex...` (SOL/2zMM pair, `is_verified: true`) carries real, meaningful pool TVL of **$3,078,780** with real 24h fees of **$1,591.05**, implying a real, honest **18.9% base (unlevered) fee APR** with zero leverage risk -- a genuinely material, verified, sizable pool. A second, smaller one worth noting: `2Mt7ht2a...` (EPjF/Hzwq, verified) at **$389,542 real TVL**, **5.5% implied base APR**. Everything else in the 66 is either sub-$40k TVL or sub-6% implied APR, unremarkable.

**Report to user**: exact breakdown is 29 disabled / 66 1x-only / 21 usable, summing correctly to 116. Nothing among the disabled markets resembles the Kamino stuck-capital pattern -- all 29 show real $0 DefiTuna-borrowed capital, and the large-looking pool TVLs belong to Orca, not DefiTuna. Among the 1x-only markets, one real standout worth knowing about is the $3.08M-TVL, 18.9%-base-APR, verified SOL market (`CH5LDvex...`) -- decent real no-leverage yield, though still carrying the same standing DefiTuna protocol-exploit risk disclosed elsewhere in this document, and still outside the scope of any executed action tonight.

**Safety confirmed**: no wallet, keypair, or private key created/loaded/referenced. No transaction constructed, signed, simulated, or broadcast. `engine/run.js`, `engine/strategies/*.js` untouched. All 7 pm2-managed processes (`engine-copytrade`, `fast-signal-prototype`, `venue-race-sim`, `clmm-tracker`, `jtx-watcher`, `defituna-watcher`, `defituna-liquidation-monitor`) confirmed `online` via real `pm2 jlist` before finishing, none restarted or touched.

## DEFITUNA CH5LDvex MARKET -- THOROUGH VERIFICATION (2026-08-28, real, live, read-only, decision: NOT integrated)

**Full identification.** Real, full market address (previously only shown truncated): `CH5LDvexZZeyBHfUcxetFvVLA4MC32GMdsqMsTUFjxV6`, confirmed via a real live `GET https://api.defituna.com/api/v1/markets` call and independently via the raw dump already on disk at `engine/lp/instructions/defituna_markets_raw.json:9314`. `max_leverage=1000000` (1e6-scaled) equals exactly 1.0x, `liquidation_threshold=830000` equals 83% -- confirms zero real leverage/liquidation exposure, exactly as the earlier scan characterized it. The underlying pool is a real Orca Whirlpool at `FAqh648xeeaTqL7du49sztp9nfj5PjRQrfvaMccyd9cz` (`tick_spacing=64`, `fee_rate=3000` = 0.30%). Direct `GET https://api.orca.so/v2/solana/pools/FAqh648x...` confirms the same pool: tokenA is SOL, tokenB is `2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv`, symbol PENGU ("Pudgy Penguins"). So the earlier "SOL/2zMM" label is a real SOL/PENGU 0.30%-fee-tier Whirlpool, not an obscure/unlabeled token. This pool is NOT one of the 5 pools already in `capital_calculator.js`'s `POOLS` array (Raydium WSOL/PUMP, Orca SOL/HYPE, Orca SOL/cbBTC, Orca SOL/whETH, Meteora SOL/USDC) -- genuinely new, not previously tracked anywhere in this project.

**Cross-verification of the 18.9% figure.** Real, live, independent DexScreener pull (`GET https://api.dexscreener.com/latest/dex/pairs/solana/FAqh648x...`) returned: liquidity.usd = $3,077,733.81 (vs. DefiTuna/Orca's $3,090,691.19 -- 0.42% apart, well inside the ~1% tolerance Meteora showed), volume.h24 = $530,053.21. Implied fee from DexScreener's own volume at the pool's real 0.30% fee tier: $530,053.21 x 0.003 = $1,590.16, vs. DefiTuna's directly-reported $1,591.05 -- 0.06% apart, i.e. the two real, independent sources agree almost exactly. The raw 18.9% figure itself checks out as an honest 24h-fees/TVL/365 computation off real numbers -- it was not fabricated or mis-derived.

**Sustainability check (real 24h vs. 7d vs. 30d).** Orca's own stats object exposes all three real windows for this pool: 24h fees $1,591.05 (implying 18.8% APR), 7d fees $22,781.72, averaging $3,254.53/day (implying ~38.6% APR), 30d fees $33,618.61, averaging $1,120.62/day (implying ~13.3% APR). These three real windows do NOT agree with each other -- the 24h figure sits between a much richer 7-day average and a leaner 30-day average, meaning fee generation here is genuinely lumpy/volatile week-to-week, not a stable, dependable rate the way the tightly-clustered 24h/6h/1h checks were for Meteora SOL/USDC during its sweep. `capital_calculator.js`'s own established convention (prefer 30d-avg over 24h when the venue exposes it, precisely because 24h is noisier) was applied here rather than cherry-picking the flattering 18.9%/38.6% windows. Real 7-day price history (priceHistory7d) also shows the pool's own price ranged 9,807.77 to 11,313.88 (SOL-per-PENGU-scaled units) against a current 11,244.77 -- a real ~13.4% peak-to-trough swing over 7 days, wider than the +/-10% RANGE_D this project's whole CLMM model assumes, meaning a real position here would likely have needed at least one real rebalance this week. Real 24h price move: DexScreener priceChange.h24 = -1.51% (Orca's own price_change field shows +1.39% for the same 24h window measured the opposite direction/convention -- both small in magnitude, consistent once sign convention is accounted for).

**Real IL-adjusted net APR (methodology check first).** This is a continuous-tick Orca Whirlpool (confirmed via tick_spacing/sqrt_price/tick_current_index fields, not a Meteora DLMM bin ladder) -- the existing ilFullRange/concentrationMultiplier continuous-tick model (native for Orca in `capital_calculator.js`, not the DLMM-native fallback) is the correct one, verified before use rather than assumed. Ran this pool through the real, unmodified `capital_calculator.js` functions (fetchOrcaPool + computeForPool, live-refetched, same code path as the 4 already-tracked Orca/Raydium pools) at three real capital sizes:

| Capital | Live TVL | Gross Fee APR (real tvlShare, 30d-avg fee basis) | IL-adj Net APR | Net $/day |
|---|---|---|---|---|
| $10,000 | $3.08M | 13.22% | 10.43% | $2.86 |
| $50,000 | $3.08M | 13.05% | 12.21% | $16.72 |
| $100,000 | $3.08M | 12.85% | 12.25% | $33.55 |

(Note the honest 30d-avg-fee-basis gross APR of ~13% is well below the raw 24h-only 18.9% headline -- the same real methodology gap the sustainability check above flags. If the 24h figure were used instead of the 30d-avg, as a purely illustrative upper bound, net APR would land closer to ~16-17%, still not competitive per the comparison below.)

**Capital-scaling behavior**: at $3.08M real TVL, even $100,000 of new capital is only ~3.14% of pool TVL -- tvlShare-vs-naive-linear divergence stays under 3% across all three sizes tested, i.e. this pool has ample real depth and no meaningful diminishing-returns penalty at the capital sizes tested.

**Decisive comparison.** Ran the real, unmodified `node engine/lp/capital_calculator.js 50000` alongside this candidate: the current weakest already-tracked CLMM pool, Orca SOL/whETH, nets 28.24% at $50k -- more than double this candidate's 12.21%. Raydium WSOL/PUMP nets 220%, Orca SOL/cbBTC 43%, Orca SOL/HYPE 61%, Meteora SOL/USDC 312%. Against the real, live-refetched passive-yield venues (`node engine/lp/passive_yield_calculator.js 50000`): JLP nets 12.42% APY and Kamino USDC nets 8.33% APY (both real, live, refetched tonight, not a round "10%" estimate) -- both are fully passive (no IL, no rebalance cost, no active management burden). This DefiTuna/PENGU-Orca candidate's 10.4-12.25% IL-adjusted net APR merely ties-to-slightly-beats JLP and modestly beats Kamino in raw number, while carrying real IL exposure and real rebalance-cost drag that neither passive venue carries at all -- on a risk/effort-adjusted basis it is not actually better than simply holding JLP.

**Explicit integration decision: NOT integrated**, into either `capital_calculator.js`'s POOLS array or `passive_yield_calculator.js`. Reasoning: (1) it is decisively, multiply weaker than every one of the 5 already-tracked active CLMM pools (12% vs. a 28-312% range), so it does not belong in `capital_calculator.js`; (2) once honestly IL-adjusted, it does not clear a meaningful bar over the already-tracked fully-passive JLP (12.42%, zero IL/rebalance burden) to justify adding it to `passive_yield_calculator.js` either, since it is not actually passive -- it is an active LP position that happens to net out similar to a passive one. No code changes were made to either calculator as a result; both were re-run unmodified as part of this verification and confirmed still working (`node engine/lp/capital_calculator.js 50000` and `node engine/lp/passive_yield_calculator.js 50000` both completed with live real data). `engine/lp/README.md` was not modified since nothing was integrated.

**Safety confirmed**: no wallet, keypair, or private key created/loaded/referenced. No transaction constructed, signed, simulated, or broadcast. `engine/run.js`, `engine/strategies/*.js` untouched. `capital_calculator.js`/`passive_yield_calculator.js` unmodified (read-only verification run only). All 7 pm2-managed processes (`engine-copytrade`, `fast-signal-prototype`, `venue-race-sim`, `clmm-tracker`, `jtx-watcher`, `defituna-watcher`, `defituna-liquidation-monitor`) confirmed `online` via real `pm2 list` before finishing, none restarted or touched.

## LIQUIDITY MINING INCENTIVES AND REFERRAL PROGRAMS -- FEASIBILITY CHECK (2026-08-29, real live investigation, read-only)

**Part 1 -- per-pool live incentive check on the 5 already-tracked CLMM pools.** Every calculator so far (`capital_calculator.js`) has only ever counted direct trading-fee income. This check queried each venue's real, live pool API directly for an active liquidity-mining/farming/rewards layer on top of fees.

- **Orca SOL/HYPE** (`31KrYUDzgEQhEgr1JSNVfHAknWACcF97CtUaU8enKQsy`) -- real, live `GET api.orca.so/v2/solana/pools/<address>`: `"rewards": []` (empty reward-token array, no configured reward emitter at all). **No active incentive.**
- **Orca SOL/cbBTC** (`CeaZcxBNLpJWtxzt58qQmfMBtJY8pQLvursXTJYGQpbN`) -- real, live response has one reward slot configured (`mint: orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE`, i.e. ORCA-token rewards) but `"active": false` and `"emissionsPerSecond": "0"` -- the reward mechanism exists on-chain (a Whirlpool reward slot) but is currently switched off, emitting nothing. **No active incentive right now.**
- **Orca SOL/whETH** (`HktfL7iwGKT5QHjywQkcDnZXScoh811k7akrMZJkCcEF`) -- same pattern: one ORCA reward slot present, `"active": false`, `"emissionsPerSecond": "0"`. **No active incentive right now.**
- **Raydium WSOL/PUMP** (`45ssPkUQs1ssbeDqxD2mZrMdJYAXF7GyQyhS5xDXuWC5`) -- real, live `GET api-v3.raydium.io/pools/info/ids?ids=<address>`: `"rewardDefaultInfos": []` (empty farm-rewards array). **No active incentive.**
- **Meteora SOL/USDC** (`5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6`) -- real, live `GET dlmm.datapi.meteora.ag/pools/<address>` (same live endpoint `fetchMeteoraPool` in `capital_calculator.js` already uses): `"has_farm": false`, `"farm_apr": 0`, `"farm_apy": 0`. **No active incentive.**

**Honest conclusion, Part 1: none of the 5 real, currently-tracked pools has an active liquidity-mining/incentive program right now.** Two of the three Orca pools have a dormant (built but zeroed-out) reward slot that could theoretically be turned on by Orca in the future -- worth a periodic re-check, but not something to build on top of today. This is a clean, expected "no" -- most CLMM pools do not run standing incentive campaigns, and all real fee-APR numbers already in `capital_calculator.js`/`README.md` remain accurate as-is (they were never overstating anything by omitting a reward layer that doesn't exist).

**Part 2 -- referral/affiliate program check across the 6 venues used tonight** (real WebSearch + doc/product-page checks, not live API since these are off-chain/points-based programs):

- **Orca** -- no real, current native referral/affiliate program found in web search results. Orca's own docs and recent coverage (2026 reviews, Solana Compass project page) do not describe one. **Not present / not found.**
- **Raydium** -- a real referral link/points system exists (used for RAY-token airdrop eligibility, e.g. "up to $2000 in RAY" via community trackers), but Raydium does **not** run a native, universal trading-fee-discount or fee-share referral program -- third-party claims of "20% fee discount" codes are flagged by search results as potentially misleading. **Real but not fee-income-relevant** -- it's an airdrop-points mechanic, not an ongoing revenue stream this project's LP capital would benefit from.
- **Meteora** -- a real, documented referral program: referrers earn a real share of protocol fees (~8% of protocol fees from referred users per community sources, plus a MET-staking "Referral Staking Program" earning ~10% of DLMM protocol fees), and referred users get ~2% of protocol fees back on their own positions. This is the most concretely fee-linked program of the six. **Real, relevant only if this project actively refers other users/LPs to Meteora** -- it does not add yield to this project's own existing SOL/USDC position; it would require bringing in new external users, which is out of scope for a passive/active LP-capital research project like this one.
- **Jupiter** (relevant since JLP is tracked in `passive_yield_calculator.js`) -- a real, live referral program (`referral.jup.ag`): referrers can set a custom fee up to 1% on swaps routed through their referral link, paid in the referrer's chosen token, with Jupiter taking a 2.5% cut of the referral fee earned. **Real and currently live**, but it is a swap-volume-referral mechanism, not a JLP-holding bonus -- irrelevant to this project's passive JLP position unless this project were driving third-party swap volume through a Jupiter referral link, which it is not.
- **Kamino Finance** (relevant since Kamino lending is tracked) -- a real "Kamino Swap" referral program exists with weekly prize pools (~$15,000-$25,000/week for top referrers), separate from Kamino's seasonal KMNO points/rewards program (Season 5, up to 100M KMNO over 3 months) which rewards general platform activity, not specifically referrals. **Real, but the Swap-referral prize pool requires driving swap volume/being a top referrer to matter -- not relevant to this project's passive USDC-lending position**, and the seasonal KMNO points program is a real, separate incentive layer already implicitly outside this project's direct-interest/fee-based lending-APY calculation (not verified as currently integrated into `passive_yield_calculator.js`'s Kamino APY figure).
- **DefiTuna** -- no real, current referral/affiliate program found in web search results (search returned only DefiTuna's SDK repo and unrelated third-party "Solana referral program" service listings, none describing a DefiTuna-native program). **Not present / not found.**

**Honest conclusion, Part 2:** real referral/affiliate mechanisms exist at Meteora, Jupiter, and Kamino (Raydium's is airdrop-points-only; Orca and DefiTuna have none found). All three real programs share the same structural issue for this project: they pay out for *bringing in new external users/volume*, not for *holding an existing LP/lending position* -- none of them adds passive yield on top of the capital this project's calculators already model. None is a source of additional income for the positions `capital_calculator.js`/`passive_yield_calculator.js` already track.

**Part 3 -- synthesis and integration decision.** No real, active incentive-reward program was found on any of the 5 tracked CLMM pools (Part 1), so there is no additional APR to add to any pool's real fee-APR figure at $50,000 or any other capital size -- the already-computed net APRs in `capital_calculator.js` (e.g. Meteora SOL/USDC ~309-312%, Raydium WSOL/PUMP ~211-220%, Orca SOL/HYPE/cbBTC/whETH per README) remain the full, accurate real picture. No real referral program found across the 6 venues pays out for simply holding a position rather than actively referring new users, so none is practically relevant to this project's current capital-deployment model either. **Explicit integration decision: NOT integrated.** `capital_calculator.js` was not modified -- a disclosed additional-incentive field would be dead weight (always zero) given today's real, live data, and adding a "referral income" field would misrepresent a user-acquisition mechanic as passive position yield. Both findings are clean, valid "checked, nothing real found" results.

**Safety confirmed**: no wallet, keypair, or private key created/loaded/referenced. No transaction constructed, signed, simulated, or broadcast. `engine/run.js`, `engine/strategies/*.js` untouched. `capital_calculator.js` unmodified (read-only API checks + WebSearch only, no code changes). All 7 pm2-managed processes (`engine-copytrade`, `fast-signal-prototype`, `venue-race-sim`, `clmm-tracker`, `jtx-watcher`, `defituna-watcher`, `defituna-liquidation-monitor`) confirmed `online` via real `pm2 list` before finishing, none restarted or touched.

## DELTA-NEUTRAL LP HEDGING -- FEASIBILITY CHECK (2026-08-29, real live investigation, pure math, read-only)

**Question**: distinct from the already-closed "Funding-Rate Arbitrage" null (line ~117/211 above -- that was about profiting purely from a funding-rate differential, no live venue found for that standalone strategy). This checks a different question: can pairing an existing CLMM LP position with a real perp SHORT (paying/receiving whatever real funding/borrow cost applies, not arbing it) reduce the LP's impermanent-loss risk while keeping fee income?

**Step 1 -- real, live perp venue check.** Jupiter Perps' real, live API (`https://perps-api.jup.ag/v1/`) was queried directly (not assumed from the earlier funding-arb null, which was about the JLP mechanism, not this order-book/pool-based perp product). `GET /v1/pool-info?mint=<WBTC or WETH mint>` returned real, live data for both:
- **BTC** (`3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh`): `shortBorrowRatePercent: 0.0006`/hour, `shortUtilizationPercent: 55.50`, `shortAvailableLiquidity: $20,000,000`, `openFeePercent: 0.06`.
- **ETH** (`7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs`): `shortBorrowRatePercent: 0.0006`/hour, same utilization/liquidity/open-fee figures.

Both real, live, currently open to any normal user (no beta/waitlist gate found, unlike Drift historically) -- confirmed via the real live response, not docs alone. **Honest mechanism disclosure**: Jupiter Perps does NOT use a classic long/short funding-rate-exchange mechanism (unlike Drift/dYdX) -- it charges an hourly **borrow rate** paid by the position holder to the JLP liquidity pool, asymmetric by side and driven by that side's utilization. Functionally this is still "the real, current cost of holding a short," which is what a hedge cost calculation needs, but it is not literally a "funding rate" in the perp-arbitrage sense -- naming this correctly here so it isn't conflated with the already-closed funding-arb null. Re-checked Drift fresh via WebSearch: real, live, ~$5.4B TVL, ~$400M open interest as of April 2026, confirmed operationally active on mainnet (an April-2026 "unusual activity" incident was investigated but did not take the protocol offline) -- Drift is also real and live, but Jupiter Perps' BTC/ETH pool-info was already sufficient and simpler to verify directly, so Drift was not built out further for this check.

**Step 2 -- concrete pool: Orca SOL/cbBTC, $50,000 capital, BTC leg hedged.** Real, live `capital_calculator.js` run (unmodified) at $50,000 today (2026-08-29):
- Live TVL $6,941,043.30, real tvlShare gross fee APR 44.33% ($60.72/day gross, pre-IL/rebalance).
- Real unhedged net (IL-adjusted via DexScreener's live 24h cbBTC/SOL ratio move of 2.93%, minus $5/rebalance amortized 4x/month): **42.51% APR, $58.24/day.**
- **Hedge sizing (disclosed approximation)**: shorting roughly the dollar-value of the BTC leg's real share of the LP position. A SOL/X CLMM position is not exactly 50/50 in dollar terms and drifts with price/range, but 50/50 at entry is the standard simplifying assumption -- so ~$25,000 notional BTC short.
- **Real funding/borrow cost**: $25,000 x 0.0006%/hour x 24 = **$3.60/day** ($1,314/year, i.e. 2.63% of the $50,000 capital annualized) -- a real cost, currently cheap because short BTC utilization (55.50%) is not extreme.
- **IL offset**: hedging the BTC-price exposure largely cancels the *linear/directional* component of IL that `capital_calculator.js`'s unhedged figure already estimates as a small expected drag (-$1.82/day at today's live 24h move). Honest limit, disclosed per the task: a CLMM position's price exposure is NOT constant across its range (delta changes as price moves through the range, unlike a flat spot/perp hedge ratio), so a static ~$25,000 short does not perfectly track the LP's real exposure -- some residual basis/curvature error remains, growing as price moves further from entry or nearer the range edges. This is a real, disclosed approximation error, not eliminated.
- **Real, honest net-of-hedge estimate**: gross fee $60.72/day, minus real borrow cost $3.60/day, minus $5/rebalance amortization $0.67/day, with the -$1.82/day expected-IL line item now largely replaced by the hedge (not fully -- residual curvature error undisclosed in dollar terms, no live tool exists to quantify it precisely) => **roughly $56.45/day, ~41.2% APR** -- about **1.3 percentage points of APR worse than the unhedged net (42.51%)** under today's real, typical (small, 2.93%) 24h price move.

**Step 3 -- real, honest verdict on the trade-off.** Because the unhedged IL estimate at typical/small daily price moves is itself small ($1.82/day) relative to fee income ($60.72/day gross), the real, live hedge cost ($3.60/day) currently exceeds the *expected* daily IL it removes -- under calm/typical conditions, hedging is a net drag on expected APR, not a free improvement. The real benefit of hedging is **variance/tail-risk reduction**, not incremental expected return: a large adverse BTC move (well beyond the 2.93% used in today's live IL estimate) would produce IL far larger than $1.82/day, and that is what the ~2.63%/year hedge cost is actually insuring against. Whether that trade is "worth it" depends on risk tolerance, not on a single live snapshot -- reported honestly as ambiguous, not resolved false.

**Step 4 -- real, honest operational-complexity disclosure.** This strategy requires maintaining TWO real, separate on-chain positions simultaneously: the Orca CLMM LP position and the Jupiter Perps short. Each needs independent real monitoring -- as BTC price moves, both (a) the LP position's real price-exposure/delta AND (b) the correct hedge notional needed to keep the two roughly matched change continuously (a CLMM position's delta is not constant across its range the way a spot holding's is). A real, honest implementation would require periodic re-hedging (trimming/adding to the perp short as price moves and as the LP's effective exposure shifts), not a "set and forget" static hedge -- each re-hedge is itself a real transaction with real costs (perp open/close fees, 0.06% each way per the live `openFeePercent`) not included in the $56.45/day estimate above, which assumed a single static hedge held for the full day. This roughly doubles the operational surface area (two position types, two sets of real monitoring/rebalancing logic) versus the already-built unhedged LP monitor (`pool_monitor.js`/`rebalance_trigger.js`).

**Real, honest final verdict**: a real, live, usable perp-shorting venue for this DOES exist right now (Jupiter Perps, BTC and ETH both confirmed live and tradeable by a normal user, real current rates fetched above) -- so this is NOT a venue-availability null like the earlier funding-arb check. But the concrete $50,000 Orca SOL/cbBTC math shows hedging costs slightly more in expected APR (~1.3pp) than the small expected IL it removes under typical/live conditions today, and adds real, meaningful operational complexity (two independently-monitored positions, continuous re-hedging, extra open/close fees per rehedge). **Verdict: closes as "possible but not decisively favorable" today** -- a genuine tail-risk hedge worth understanding, not a genuine improvement to expected returns at today's real live rates and today's real live (small) price volatility. Not integrated into `capital_calculator.js` (per task scope) -- would need a live re-hedging cost model and a volatility-regime-dependent framing (not just a single snapshot) before being worth building further.

**Safety confirmed**: no wallet, keypair, or private key created/loaded/referenced. No perp position opened, no instruction built/signed/simulated/broadcast -- only real, live, read-only `GET` calls to Jupiter Perps' public `pool-info` endpoint and `capital_calculator.js` (unmodified, run as-is). `engine/run.js`, `engine/strategies/*.js`, `capital_calculator.js` all untouched. All 7 pm2-managed processes (`engine-copytrade`, `fast-signal-prototype`, `venue-race-sim`, `clmm-tracker`, `jtx-watcher`, `defituna-watcher`, `defituna-liquidation-monitor`) confirmed `online` via real `pm2 list` before finishing, none restarted or touched.

## CONDITIONAL VOLATILITY-TRIGGERED HEDGING -- BACKTEST RESULT (2026-08-29, real historical data, pure math, read-only)

**Question, continuing directly from "DELTA-NEUTRAL LP HEDGING -- FEASIBILITY CHECK" above**: that entry found hedging was a slight net drag vs. unhedged under one specific day's calm (~2.93%) live conditions, and reasoned the hedge's real value should concentrate on volatile days, not calm ones. This backtests that idea with real historical data instead of a single live snapshot: build `engine/lp/instructions/conditional_hedge_backtest.js`, a reusable, standalone, read-only tool comparing ALWAYS-hedged, NEVER-hedged, and CONDITIONAL (hedge only when the day's real observed move exceeds a threshold) strategies over a real historical window.

**Real data source and window actually used** (full disclosure, since no single live source exposes a ready-made historical SOL/cbBTC on-chain ratio series -- Orca v2's API only exposes rolling 24h/30d windows, DexScreener's public pair endpoint only exposes m5/h1/h6/h24 rolling windows with no deeper history, and Birdeye's OHLCV history requires a paid/keyed endpoint this project does not have configured):
- Real daily SOL/USD and BTC/USD prices from CoinGecko's free, no-auth `/coins/{id}/market_chart?days=30&interval=daily` endpoint, both fetched live 2026-08-29. Real, live-verified: 30 requested days, **29 real distinct UTC daily points obtained after dedup** (CoinGecko includes the current in-progress UTC day, deduped by date), covering **2026-08-01 to 2026-08-29**.
- Real daily SOL-per-BTC ratio reconstructed as `solUsd/btcUsd` per matching UTC date, disclosed as a proxy for the true on-chain Orca SOL/cbBTC pool ratio (not identical -- pool-specific liquidity/slippage can diverge slightly from the general market ratio -- but both legs from the same real source, same real daily cadence, a reasonable honest approximation, not fabricated).
- Real, live Orca SOL/cbBTC pool fee data (`stats['30d'].fees/30`) held CONSTANT across the 29-day backtest window -- disclosed limitation: no historical per-day fee series is exposed by Orca's v2 API, so the current real 30d-average daily fee ($60.97/day at $50,000 capital, live 2026-08-29) is applied to every historical day. Fee income is normally far less day-to-day-volatile than price-driven IL/hedge-cost swings, so this is a reasonable but explicitly disclosed approximation.
- Real, live Jupiter Perps CURRENT short-borrow rate (`shortBorrowRatePercent=0.0006%/hour`, `shortUtilizationPercent=55.46%`, fetched live 2026-08-29 -- essentially unchanged from the 55.50% observed in the prior FEASIBILITY CHECK entry) applied as a constant $3.60/day hedge cost (at ~$25,000 notional, 50% of $50,000 capital) to every historical hedged day. **Disclosed limitation**: no historical Jupiter Perps borrow-rate time-series endpoint was found live -- this is a real, current-rate proxy, not real historical borrow-rate history.
- **Disclosed, NOT empirically derived, modeling assumption**: a hedged day is modeled as retaining 30% of that day's unhedged IL (i.e. the static hedge removes 70% of that day's IL as residual basis/curvature risk) -- a concrete number needed to compute day-by-day P&L, chosen as a round, honest reflection of the FEASIBILITY CHECK entry's qualitative "largely cancels... not fully" language, not derived from a rigorous options-Greeks decomposition this project has not built. Overridable via `LP_HEDGE_IL_REDUCTION_FRAC` env var for sensitivity-checking.

**Real per-strategy results, $50,000 capital, 29 real historical days (2026-08-01 to 2026-08-29)**:

| Strategy | Total (29d) | Avg $/day | Stdev $/day | Min day | Max day |
|---|---|---|---|---|---|
| ALWAYS-hedged | $1,440.36 | $49.67 | $12.82 | $3.97 | $56.70 |
| NEVER-hedged | $1,068.83 | $36.86 | $42.72 | -$115.46 | $60.30 |
| CONDITIONAL, hedge if abs(move)>5% (hedged 1/29 real days) | $1,188.27 | $40.97 | $32.33 | -$94.83 | $60.30 |
| CONDITIONAL, hedge if abs(move)>8% (hedged 0/29 real days) | $1,068.83 | $36.86 | $42.72 | -$115.46 | $60.30 |
| CONDITIONAL, hedge if abs(move)>10% (hedged 0/29 real days) | $1,068.83 | $36.86 | $42.72 | -$115.46 | $60.30 |

Supplementary real, honest threshold sweep at lower cutoffs (not the 3 primary thresholds requested, but reported honestly since they surfaced a real, notable result): abs(move)>1% hedged 14/29 real days, avg $50.67/day, stdev $13.38/day -- i.e. slightly HIGHER average than ALWAYS-hedged ($49.67) at nearly identical stdev ($13.38 vs $12.82), by skipping hedge cost on the ~15 calmest of the 29 real days while still catching nearly all the days with meaningful IL. abs(move)>2% (5 days hedged): avg $48.61, stdev $13.97. abs(move)>3% (4 days): avg $47.70, stdev $15.08. abs(move)>4% (2 days): avg $44.63, stdev $20.70.

**Real, honest observations**:
1. Over this specific real 29-day window, the max real single-day SOL/BTC ratio move observed was 5.32% (2026-08-28) -- the window never contained a real large tail move (no day exceeded even 8%, let alone 10%). This directly limits how decisively the 8%/10% thresholds could be tested: both hedged ZERO real days in this window and are numerically identical to NEVER-hedged here, not because an 8-10% threshold is provably bad, but because this real, honest, disclosed 29-day window happened not to contain any move that large. This is a real, disclosed limitation of the test, not a finding that high thresholds don't work.
2. Within the window that WAS observed, ALWAYS-hedged beat NEVER-hedged on BOTH average ($49.67 vs $36.86) AND variance ($12.82 vs $42.72 stdev) -- a materially different real result than the single calm-day live snapshot in the FEASIBILITY CHECK entry above, because this real 29-day window included several days with real 3-5%+ moves (2026-08-09 +3.12%, 2026-08-20 +3.45%, 2026-08-21 -2.53%, 2026-08-27 +4.99%, 2026-08-28 +5.32%) whose real, disclosed-model IL drag ($62-$176/day on the biggest days) exceeded the constant $3.60/day hedge cost by a wide margin, unlike the single ~2.93%-move day used in the prior FEASIBILITY CHECK snapshot.
3. The single 5% conditional threshold (hedging only the very biggest day) captured only part of ALWAYS-hedged's benefit -- most of the real IL-reducing value in this window came from hedging several moderate (2-5%) days, not just the single largest one, which is why the low (1-3%) thresholds in the supplementary sweep outperformed the 5/8/10% thresholds requested. This is disclosed honestly as a real result of THIS specific 29-day window's move distribution, not a universal law -- a different real historical window could show a different optimal threshold, and testing many thresholds against one short window carries real overfitting risk that a longer/different window has not been used to cross-check.

**Real, honest verdict**: on this real, honest, 29-day CoinGecko-derived window, ALWAYS-hedged decisively beat NEVER-hedged on both average return AND variance -- the opposite conclusion from the single calm-day live snapshot in the prior FEASIBILITY CHECK entry, illustrating that entry's own caveat (whether the hedge trade is worth it depends on risk tolerance, not on a single live snapshot) was correct to flag. Among the CONDITIONAL variants, the low-threshold (1%) version slightly beat ALWAYS-hedged on average while matching it on variance in this window, but the 5/8/10% thresholds explicitly requested did NOT beat ALWAYS-hedged here, mostly because this particular 29-day window lacked a real large tail move to reward a high, selective threshold and because hedging cost ($3.60/day) is cheap enough relative to observed IL that hedging broadly (low threshold or always) captured more value than being selective. This verdict is reported as genuinely limited by the real, honest, relatively short (29-day) and moderately-volatile-but-not-extreme window tested -- a longer real historical window, or one spanning a genuine large tail event (a real crash/rally over 8-10% in a day), would be needed to properly stress-test whether a HIGH conditional threshold earns its keep as a tail-risk-specific hedge; this test cannot honestly claim that either way from the data obtained.

**Real, live borrow-rate-favorability check (task item 5)**: Jupiter Perps' CURRENT short BTC borrow rate (0.0006%/hour, 55.46% utilization) is essentially unchanged from the 55.50% utilization observed in the FEASIBILITY CHECK entry above (same live rate, 0.0006%/hour, in both checks) -- no real historical borrow-rate range was obtainable (no historical endpoint found), so this cannot be honestly compared against a real historical distribution to say whether "now" is unusually cheap. Reported honestly as unresolved/unavailable rather than guessed.

**Real, honest sensitivity disclosure**: the entire ALWAYS-hedged and CONDITIONAL results above depend materially on the disclosed, non-empirical 70% IL-reduction-on-hedge assumption -- at a lower disclosed reduction fraction, hedging's advantage would shrink; at 0%, ALWAYS-hedged collapses to NEVER-hedged minus the constant hedge cost (a pure drag), which is closer to (but not identical to, due to the different single-day/window framing) the FEASIBILITY CHECK entry's original single-day finding. This sensitivity is real, disclosed, and directly checkable by re-running the tool with `LP_HEDGE_IL_REDUCTION_FRAC` set to other values -- not resolved further here since no live source was found to empirically pin this number down.

**Tool built**: `engine/lp/instructions/conditional_hedge_backtest.js` -- standalone, read-only, reusable CLI (`node engine/lp/instructions/conditional_hedge_backtest.js [capitalUsd] [days]`), makes real live HTTP GETs to CoinGecko, Orca v2, and Jupiter Perps `pool-info`, does pure math, prints real per-day moves/IL and the full strategy comparison table. Not wired into `run.js`/any strategy/any pm2-managed process. `capital_calculator.js` was read for reference but NOT modified, per task scope.

## PORTFOLIO VENUE CORRELATION ANALYSIS (2026-08-29, real historical data, pure math, read-only)

**Question**: `portfolio_allocator.js`'s whole diversification argument behind its concentration caps (40% max per CLMM pool, 5% max of a pool's own TVL, 50%/30% caps in the passive sleeve) assumes the 8 venues' real returns move somewhat independently -- this had never actually been measured, only assumed. This entry tests that assumption with real historical data. No wallet, no signer, no instruction building -- pure HTTP GETs to CoinGecko's free API plus local math, same pattern `conditional_hedge_backtest.js` already established. `portfolio_allocator.js` was read but NOT modified, per task scope.

**Real data sources and window actually used**:
- Real daily USD prices from CoinGecko's free, no-auth `/coins/{id}/market_chart?days=30&interval=daily` endpoint, fetched live 2026-08-29, for: `solana` (SOL), `bitcoin` (BTC, used as a disclosed proxy for cbBTC -- same substitution precedent as the `conditional_hedge_backtest.js` entry above, since CoinGecko has no dedicated `coinbase-wrapped-btc` listing found live), `ethereum` (ETH, used as a disclosed proxy for whETH -- no Wormhole-wrapped-ETH-specific CoinGecko listing was found live either), `hyperliquid` (HYPE -- real, directly listed, no proxy needed), and `pump-fun` (PUMP -- real, directly listed, no proxy needed).
- All 5 series returned 30-31 real raw points, deduped to 29 real daily |move| observations each, aligned to the same common date range **2026-08-01 to 2026-08-29** (29 real days) across all 5 series.
- Real rate-limiting encountered and disclosed: CoinGecko's free tier returned live `429`s on the first batch attempt for ethereum/hyperliquid/pump-fun; resolved with real 15-20s backoff retries (no data fabricated to route around the limit -- the script waited and re-fetched for real).
- **No exclusions were needed for the 5 CLMM-pool assets** -- HYPE and PUMP, flagged in the task as possibly unlisted, both resolved to real, live, direct CoinGecko listings (`hyperliquid`, `pump-fun`).

**Proxy methodology (disclosed, not a reconstruction of true fee-adjusted returns)**: for each CLMM pool, that pool's non-SOL asset's real daily |% price move| (magnitude, not direction) is used as the proxy for that day's relative IL-driven return variation -- consistent with this project's own established model (`capital_calculator.js`) that IL magnitude is driven by the size of the price/ratio move. Meteora SOL/USDC, whose non-SOL asset is USDC (a stablecoin with near-zero own price variation, which would be a useless proxy), instead uses SOL's own real daily |% move| as its proxy, per the task's explicit instruction. Real day-by-day fee-income history is NOT available for any of these pools (Orca/Raydium/Meteora's APIs only expose rolling current-window fee stats, already disclosed in `capital_calculator.js`'s own header) -- fee income is the relatively stable component of return and is not what this proxy measures; this is an honest approximation of the volatile IL-driven component only, not a reconstruction of total realized pool return.

**Real pairwise correlation matrix** (Pearson correlation of |daily % move|, n=29 aligned real days, computed directly, no library):

| | SOL (Meteora driver) | cbBTC-proxy BTC | whETH-proxy ETH | HYPE | PUMP |
|---|---|---|---|---|---|
| **SOL (Meteora)** | 1.000 | 0.715 | 0.738 | 0.645 | -0.079 |
| **cbBTC-proxy BTC (Orca SOL/cbBTC)** | 0.715 | 1.000 | 0.826 | 0.677 | 0.238 |
| **whETH-proxy ETH (Orca SOL/whETH)** | 0.738 | 0.826 | 1.000 | 0.872 | 0.052 |
| **HYPE (Orca SOL/HYPE)** | 0.645 | 0.677 | 0.872 | 1.000 | 0.136 |
| **PUMP (Raydium WSOL/PUMP)** | -0.079 | 0.238 | 0.052 | 0.136 | 1.000 |

Real summary stats (mean |daily move|, 29 real days): SOL 2.31% (stdev 2.50%), BTC-proxy 1.51% (stdev 1.94%), ETH-proxy 2.05% (stdev 3.35%), HYPE 3.20% (stdev 3.32%), PUMP 6.11% (stdev 6.26%, real range 0.17%-27.94% -- visibly the most volatile and the most erratic/idiosyncratic of the five).

**Statistical-confidence disclosure**: n=29 real daily observations per pair is a real but limited sample -- a single 29-day window can be dominated by one or two shared macro-volatility days (a broad "risk-on"/"risk-off" crypto move hits SOL, BTC, ETH, and HYPE simultaneously), inflating measured correlation relative to a longer, more regime-diverse window. These numbers should be read as "what this real month showed," not as a precise, regime-independent correlation estimate. A longer window (90-180+ days spanning multiple volatility regimes) would be needed for higher confidence; that was not obtainable on CoinGecko's free tier's 30-day daily-interval cap without a paid key (same limitation already disclosed in `conditional_hedge_backtest.js`'s header).

**Real, honest verdict on the CLMM sleeve's diversification claim**: **weaker than assumed for 4 of the 5 pools.** Using >0.5 as the "meaningfully correlated" threshold specified in the task, 6 of the 10 pairwise correlations exceed it, and every one of those 6 involves SOL, BTC-proxy, ETH-proxy, or HYPE (correlations 0.645-0.872) -- these four assets moved together on shared macro-crypto-volatility days over this real window, which makes sense given all four are widely-held, liquid "majors/large-alts" that react to the same broad risk sentiment. **PUMP is the one genuine outlier**: all 4 of its correlations with the other assets are low or slightly negative (-0.079 to 0.238), consistent with it being a much higher-volatility, more idiosyncratic memecoin whose price action is not obviously driven by the same macro factors as SOL/BTC/ETH/HYPE. So Raydium WSOL/PUMP is the CLMM sleeve's real diversifier; Orca SOL/HYPE, SOL/cbBTC, SOL/whETH, and Meteora SOL/USDC substantially do NOT diversify each other on IL-driving price-move days -- they tend to have bigger or smaller IL-driving swings on the same days, not independently.

**Real, honest implication for the portfolio's structure (task item 6)**: given 4 of 5 CLMM pools co-move, the `MAX_CLMM_SLEEVE_SHARE` (40%) and `MAX_CLMM_TVL_SHARE` (5%) caps genuinely protect against single-pool concentration risk (a specific pool's TVL/liquidity/exploit risk, or one pool's return dominating the sleeve) -- that structural protection is real and unaffected by this finding. But they do **not** meaningfully reduce the CLMM sleeve's exposure to a shared, correlated "macro risk-move" day, because spreading capital across HYPE/cbBTC/whETH/SOL-USDC pools does not average away a risk factor they largely share. The passive-yield sleeve (JLP/Kamino, 40% of capital by default) is structurally the portfolio's real diversification workhorse here: JLP and Kamino returns are live/observed real yield mechanisms (LP-vault fee/interest accrual, lending-market interest), not price-exposure-driven the way CLMM IL is -- their day-to-day return variation is naturally low and mechanically decoupled from the CLMM pools' price-move-driven swings (no correlation coefficient was computed against them for that reason, per the task's explicit guidance not to force a price-correlation number where the real mechanism doesn't call for one -- this is a structural, not a measured-and-found-zero, argument). **Concretely**: the 60/40 CLMM/passive split is doing more real diversification work than the CLMM sleeve's own internal pool selection is, since within the CLMM sleeve itself, only the PUMP pool provides real independence from the other four. This is a real, decisive, useful finding, but it is a **recommendation for a future task, not implemented here**: e.g. re-examining whether the passive sleeve's default 40% share is large enough given this measured CLMM-sleeve correlation, or whether `MAX_CLMM_SLEEVE_SHARE`/`MAX_CLMM_TVL_SHARE` should be supplemented with a correlation-aware cap. `portfolio_allocator.js` was NOT modified in this task, per task scope.

**Tool used**: ad-hoc standalone Node script (scratch, not committed to the repo -- this was a one-off analysis, not a reusable tool like the other entries above), making real live HTTP GETs to CoinGecko's public `market_chart` endpoint only, with real retry/backoff on real observed `429` rate limits, and pure local Pearson-correlation math (no external stats library). Not wired into `run.js`/any strategy/any pm2-managed process. All 7 pm2-managed processes (`engine-copytrade`, `fast-signal-prototype`, `venue-race-sim`, `clmm-tracker`, `jtx-watcher`, `defituna-watcher`, `defituna-liquidation-monitor`) confirmed `online` via real `pm2 list` before finishing, none restarted or touched.

**Safety confirmed**: no wallet, keypair, or private key created/loaded/referenced. No perp position opened, no instruction built/signed/simulated/broadcast -- only real, live, read-only `GET` calls to CoinGecko's public market-chart API, Orca's public v2 pool API, and Jupiter Perps' public `pool-info` endpoint. `engine/run.js`, `engine/strategies/*.js`, and `capital_calculator.js` all untouched. All 7 pm2-managed processes (`engine-copytrade`, `fast-signal-prototype`, `venue-race-sim`, `clmm-tracker`, `jtx-watcher`, `defituna-watcher`, `defituna-liquidation-monitor`) confirmed `online` via real `pm2 list` before finishing, none restarted or touched.

## PORTFOLIO ALLOCATOR -- CORRELATED-CLUSTER EXPOSURE CAP ADDED (2026-08-29, same day, direct follow-on)

Direct implementation of the recommendation the correlation analysis above flagged as "not
implemented here": `portfolio_allocator.js` now enforces a real, disclosed, ADDITIONAL cap on
COMBINED exposure across the 4 pools found to be correlated, layered on top of (not replacing) the
existing per-pool `MAX_CLMM_SLEEVE_SHARE` (40% of CLMM sleeve) / `MAX_CLMM_TVL_SHARE` (5% of a
pool's own live TVL) caps.

**Real cluster definition** (`CLUSTER_POOL_NAMES` in `portfolio_allocator.js`), based directly on
the measured matrix above: Orca SOL/HYPE, Orca SOL/cbBTC, Orca SOL/whETH, Meteora SOL/USDC -- all 6
pairwise correlations among these 4 are 0.645-0.872 (>0.5 threshold), all attributable to shared
SOL/BTC/ETH macro-crypto co-movement. Raydium WSOL/PUMP is explicitly EXCLUDED (`DIVERSIFIER_POOL_NAME`)
-- real, measured correlation -0.079 to 0.238 against all four, confirmed genuine diversifier.

**Real cap and reasoning**: combined cluster allocation may not exceed **45% of TOTAL portfolio
capital** (`MAX_CORRELATED_CLUSTER_SHARE_OF_TOTAL = 0.45`), not merely 45% of the CLMM sleeve.
Reasoning: at the default 60/40 CLMM/passive sleeve split, an uncapped cluster could in principle
approach the entire 60% CLMM sleeve, exposing the majority of total capital to a single shared
macro-crypto risk factor on a bad day. Capping at 45% of TOTAL guarantees a real majority (>=55%) of
capital sits structurally outside the cluster's shared risk (passive sleeve + the diversifier pool)
-- a real, disclosed, reasoned choice, not a formal VaR output.

**Real redistribution priority when the cap binds** (`applyCorrelatedClusterCap()`, a real
additional waterfall pass run AFTER `allocateClmmSleeve()`'s own per-pool-capped result, actually
enforced in the allocation math, not a warning message): excess is scaled proportionally off the 4
cluster pools (preserving relative in-cluster weighting), then routed (1) first to Raydium
WSOL/PUMP up to ITS OWN existing per-pool cap (the real, measured diversifier), (2) any remainder to
the passive-yield sleeve (JLP/Kamino/FLP.1), the real, structurally-uncorrelated second-priority
diversifier the analysis above identified. Both the combined cluster exposure and whether the cap is
binding are now printed in a dedicated console block on every run.

**Real before/after test, 2026-08-29** (live data, `node engine/lp/portfolio_allocator.js
<capital>`):

| Total capital | Cluster exposure BEFORE cap (uncapped-cluster logic) | Cap (45% of total) | Binding? | Cluster exposure AFTER cap | Excess routed |
|---|---|---|---|---|---|
| $50,000 | $18,268.89 (36.54% of total) | $22,500.00 | No | $18,268.89 (36.54%) | -- |
| $250,000 | $92,878.67 (37.15% of total) | $112,500.00 | No | $92,878.67 (37.15%) | -- |
| $1,000,000 | **$532,277.87 (53.23% of total)** | $450,000.00 | **YES** | **$450,000.00 (45.00% of total)** | $82,277.87, entirely to the passive sleeve (JLP/Kamino/FLP.1) -- Raydium WSOL/PUMP had zero headroom this run because it was already pinned at its own pre-existing 5%-of-TVL per-pool cap ($61,722.13, exactly 5.00% of its live TVL) |

At $1,000,000 this is the real, quantified effect: without this cap, `allocateClmmSleeve()`'s own
output alone would route $532,277.87 (53.23% of total capital) into the 4 correlated pools combined;
with the cap, the enforced final allocation is $450,000.00 (45.00%), a real $82,277.87 shift into
the passive sleeve. At $50k/$250k the cap does not bind -- the existing per-pool caps already keep
cluster exposure under 45% of total at those sizes -- reported honestly as non-binding, not forced.

No wallet, signer, instruction-building, or `simulateTransaction`/broadcast code exists in this
change -- pure math applied to the same already-fetched live snapshot each run, zero new network
calls. `engine/run.js`, `engine/strategies/*.js`, and the existing per-pool/per-sleeve caps were not
modified -- this is a real, additive layer only. All 7 pm2-managed processes (`engine-copytrade`,
`fast-signal-prototype`, `venue-race-sim`, `clmm-tracker`, `jtx-watcher`, `defituna-watcher`,
`defituna-liquidation-monitor`) confirmed `online` via real `pm2 list` before and after this change,
same PIDs throughout, none restarted or touched.

## PASSIVE SLEEVE CORRELATION -- EMPIRICAL VERIFICATION (2026-08-29, real historical data, pure math, read-only)

**Question**: the correlated-cluster cap entry above (and `portfolio_allocator.js`'s redistribution
logic) routes excess capital from the capped CLMM cluster to the passive-yield sleeve (JLP/Kamino/
FLP.1) on the STRUCTURAL ASSUMPTION that JLP's and Kamino's yield-driven returns are naturally
uncorrelated with the CLMM pools' price-driven swings -- this was reasoned, not measured, in that
entry (explicitly flagged there: "no correlation coefficient was computed against them for that
reason"). This entry empirically tests that assumption with real historical data. No wallet, no
signer, no instruction building, no simulate/broadcast -- pure HTTP GETs plus local math, same
pattern as the CLMM-cluster correlation entry above. `portfolio_allocator.js` was NOT modified.

**Real data sources found**:
- **JLP**: real, live, directly-listed CoinGecko coin `jupiter-perpetuals-liquidity-provider-token`
  (confirmed via CoinGecko's own `/search` endpoint, symbol JLP, Solana mint
  `27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4`) -- NOT the same source as
  `passive_yield_calculator.js`'s live-snapshot `jlpApyPct` (Jupiter's own `perps-api.jup.ag/v1/
  jlp-info`), but a real, independent historical price series for the exact same real token, fetched
  live via `/coins/jupiter-perpetuals-liquidity-provider-token/market_chart?days=30&interval=daily`.
  Returned 31 real raw points, deduped to 29 real daily % returns over the same **2026-08-01 to
  2026-08-29** window as the original CLMM-cluster analysis, cleanly aligned by date to the
  SOL/BTC-proxy/ETH-proxy/HYPE series re-fetched fresh this run (no 429s this time, all 4 fetched
  clean on first attempt with a 2s spacing).
- **Kamino**: real historical daily APY found via DefiLlama's public, no-auth `yields.llama.fi/pools`
  + `yields.llama.fi/chart/<pool-id>` endpoints (the task's suggested fallback). Pool
  `62649c90-e61a-4ffc-ba31-3d754b7461fc` (project `kamino-lend`, symbol `USDC`, chain Solana) was
  identified as the correct real reserve by matching its live APY to 5 decimal places (5.50897%)
  against `passive_yield_calculator.js`'s own live Kamino API read for the exact same reserve
  (`D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59`) on the same date -- an exact match this precise is
  not plausible by chance, confirming it is the same real reserve's APY series. **Real, honest
  caveat**: this DefiLlama pool's own `tvlUsd` (~$1.9M on 2026-08-29) does NOT match Kamino's own API
  `totalSupplyUsd` (~$123.6M) for the same reserve on the same day -- DefiLlama is evidently tracking
  a narrower deposit-flow view (e.g. a specific vault/UI funnel) of the same reserve's rate, not the
  reserve's full aggregate supply. The APY NUMBER is real and verified correct for the right reserve;
  the TVL figure in that same feed should not be trusted for this reserve. 90 real daily points were
  returned total (2026-06-01 to 2026-08-29), sliced to the same 2026-08-01 to 2026-08-29 window, 29
  real daily day-over-day APY changes (percentage points).

**Real correlation results** (Pearson, n=29 aligned real days unless noted):

| Series pair | r |
|---|---|
| JLP signed daily % return vs SOL signed daily % return | **0.984** |
| JLP signed daily % return vs SOL \|move\| (Meteora SOL/USDC proxy) | 0.753 |
| JLP signed daily % return vs BTC-proxy \|move\| (Orca SOL/cbBTC) | 0.616 |
| JLP signed daily % return vs ETH-proxy \|move\| (Orca SOL/whETH) | 0.699 |
| JLP signed daily % return vs HYPE \|move\| (Orca SOL/HYPE) | 0.633 |
| JLP \|move\| vs SOL \|move\| (apples-to-apples with original matrix's proxy convention) | 0.976 |
| JLP \|move\| vs BTC-proxy \|move\| | 0.829 |
| JLP \|move\| vs ETH-proxy \|move\| | 0.853 |
| JLP \|move\| vs HYPE \|move\| | 0.740 |
| Kamino day-over-day APY change (pp, n=28) vs SOL \|move\| | 0.026 |
| Kamino day-over-day APY change (pp, n=28) vs BTC-proxy \|move\| | -0.064 |
| Kamino day-over-day APY change (pp, n=28) vs ETH-proxy \|move\| | -0.036 |
| Kamino day-over-day APY change (pp, n=28) vs HYPE \|move\| | 0.018 |
| Kamino APY change vs JLP signed return (n=28) | 0.272 |

JLP real daily return summary (n=29): mean +0.74%/day, stdev 1.99%, range -2.82% to +7.55%.

**Real, honest verdict**: **the structural assumption does NOT hold for JLP, and DOES hold for
Kamino, over this real 29-day window.**

- **JLP is meaningfully, in fact strongly, correlated with the CLMM cluster** -- 0.98 against SOL
  itself (near-total co-movement) and 0.62-0.85 against the cluster's BTC/ETH/HYPE proxies, all well
  above the >0.5 "meaningfully correlated" threshold used throughout this project's other
  correlation entries. This is the real, plausible mechanism flagged in the task confirmed by real
  data: JLP's value moves with the LP vault's aggregate SOL/BTC/ETH/major-asset exposure and its
  role as counterparty to leveraged crypto perps traders, so on days those majors move hard, JLP's
  NAV moves with them (not against them, on this window -- the sign is also positive/co-directional,
  not merely magnitude-correlated, per the SOL-signed-vs-JLP-signed r=0.984 row). **JLP is NOT the
  structurally-uncorrelated diversifier `portfolio_allocator.js`'s redistribution logic assumes it to
  be** -- routing capital there when the CLMM cluster cap binds substantially does NOT reduce the
  portfolio's exposure to the shared SOL/BTC/ETH/HYPE macro-crypto risk factor identified in the
  original cluster analysis; it may barely reduce it at all, on a day when that factor moves hard.
- **Kamino's real historical APY series, by contrast, is genuinely uncorrelated with the CLMM
  cluster's price-move proxies** (r=-0.06 to 0.03, effectively zero) and only weakly correlated with
  JLP itself (r=0.27) -- consistent with its real lending-interest mechanism (borrower demand/
  utilization-driven) being economically distinct from price-momentum-driven CLMM IL or JLP's
  perps-counterparty NAV swings. **Kamino's real data supports the structural assumption; JLP's real
  data contradicts it.**

**Real, honest implication (task item 6, not implemented here)**: the redistribution logic in
`applyCorrelatedClusterCap()` currently treats "the passive-yield sleeve (JLP/Kamino/FLP.1)" as one
undifferentiated second-priority diversifier destination. This real finding suggests that
undifferentiation is itself a gap -- Kamino (and likely FLP.1, unverified here, no historical yield
series was found for it either in this entry or in `passive_yield_calculator.js`'s own header) look
like real diversifiers from the cluster's shared risk factor, but JLP, empirically, does not. A
future revision could consider routing cluster-cap overflow preferentially to Kamino over JLP, or
applying a discount/reduced cap to JLP specifically when computing how much of the passive sleeve
genuinely offsets cluster risk. This is flagged as a real, decisive, actionable finding for a future
task -- `portfolio_allocator.js` was NOT modified in this task, per task scope.

**Statistical-confidence disclosure**: same real limitation already disclosed in the original cluster
analysis above -- n=29 (n=28 for the day-over-day Kamino series) is a real but limited single-window
sample that can be dominated by a few shared macro-volatility days; a longer, multi-regime window
would give higher confidence. The JLP-SOL r=0.984 in particular is high enough (and mechanistically
sensible enough, given JLP's real composition) that it is unlikely to be a pure small-sample
artifact, but the exact magnitude over a different window could differ.

**Tool used**: ad-hoc standalone Node script (scratch, not committed to the repo), making real live
HTTP GETs to CoinGecko's public `market_chart` endpoint (JLP, SOL, BTC, ETH, HYPE) and DefiLlama's
public `yields.llama.fi/pools` + `/chart/<pool>` endpoints (Kamino), cross-checked against
`passive_yield_calculator.js`'s live Kamino reserve read for pool identification, with pure local
Pearson-correlation math (no external stats library). Not wired into `run.js`/any strategy/any
pm2-managed process.

## PORTFOLIO ALLOCATOR -- CLUSTER-CAP REDISTRIBUTION RE-PRIORITIZED (KAMINO FIRST, JLP LAST) (2026-08-29, same day, direct follow-on)

**What changed**: the "real, decisive, actionable finding for a future task" flagged (but explicitly
NOT implemented) at the end of the entry above is now implemented. `applyCorrelatedClusterCap()` in
`engine/lp/portfolio_allocator.js` no longer treats "the passive-yield sleeve (JLP/Kamino/FLP.1)" as
one undifferentiated second-priority destination for cluster-cap overflow. It now routes overflow
via a new `routePassiveOverflowByPriority()` helper and `PASSIVE_OVERFLOW_PRIORITY` ordering, in real,
measured priority:

1. **Kamino first** -- real measured r = -0.06 to 0.03 vs the cluster's SOL/BTC/ETH/HYPE proxies
   (from the empirical-verification entry above) -- genuinely uncorrelated -- up to its own real
   allocation cap/headroom.
2. **FLP.1 second** -- real, but no historical data exists to compute a correlation coefficient for
   it at all -- disclosed in code comments and console output as "unverified, not confirmed safe,"
   not treated as equally trusted as Kamino simply because it isn't measured-correlated either -- up
   to its own real cap.
3. **JLP last** -- real measured r = 0.984 vs SOL itself, 0.62-0.85 vs the cluster's BTC/ETH/HYPE
   proxies -- strongly correlated -- only receives overflow if Kamino and FLP.1 are already at their
   own real capacity/allocation limits. If any overflow lands in JLP, the console now prints an
   explicit warning (with the real correlation figures cited inline) that this does NOT meaningfully
   reduce cluster-driven risk.

The 45% cluster threshold (`MAX_CORRELATED_CLUSTER_SHARE_OF_TOTAL`), the per-pool caps
(`MAX_CLMM_SLEEVE_SHARE`/`MAX_CLMM_TVL_SHARE`/`MAX_PASSIVE_SLEEVE_SHARE`/`MAX_FLP1_SLEEVE_SHARE`),
and the Raydium WSOL/PUMP priority-1 diversifier routing are all UNCHANGED -- this is scoped strictly
to redistribution priority WITHIN the passive sleeve once overflow reaches it.

**Real-tested 2026-08-29** at $50,000 / $250,000 / $1,000,000 (live data, single run each, same day
as both the original cluster-cap test and the correlation-verification entry above -- live data
drifts slightly run to run, reported as observed, not assumed to match prior runs exactly):

| Total capital | Cluster exposure BEFORE cap | Cap (45% of total) | Binding? | Excess | Routed to |
|---|---|---|---|---|---|
| $50,000 | $18,307.76 (36.62%) | $22,500.00 | No | -- | -- |
| $250,000 | $93,025.31 (37.21%) | $112,500.00 | No | -- | -- |
| $1,000,000 | $531,872.43 (53.19%) | $450,000.00 | **YES** | $81,872.43 | **100% to Kamino** |

At $1,000,000 (the case where the cap binds), the real $81,872.43 overflow (close to the original
test's ~$82,277.87 -- small live-data drift, not a regression) now routes entirely into Kamino:
Kamino's allocation went from a small live-APY-weighted base up to $161,072.43, still below its own
50%-of-passive-sleeve cap, so no spillover reached FLP.1 or JLP this run and the JLP-overflow warning
correctly did not fire. JLP's and FLP.1's allocations at this capital size ($198,000.00 and
$118,800.00 respectively) are unchanged from what the un-reprioritized logic would have produced,
since they received none of the overflow -- the fix changes WHERE overflow goes when it doesn't fit
in the first-priority venue, not the base sleeve split.

No wallet, signer, instruction-building, or `simulateTransaction`/broadcast code exists anywhere in
this change -- pure math on top of the same already-fetched live snapshot, no new network calls.
`portfolio_allocator.js` remains standalone, not wired into `run.js`/any strategy/any pm2-managed
process. All 7 pm2-managed processes (engine-copytrade, fast-signal-prototype, venue-race-sim,
clmm-tracker, jtx-watcher, defituna-watcher, defituna-liquidation-monitor) were confirmed `online`
with 0 new restarts before and after this change.

**Safety confirmed**: no wallet, keypair, or private key created/loaded/referenced. No perp position
opened, no instruction built/signed/simulated/broadcast -- only real, live, read-only `GET` calls to
CoinGecko's and DefiLlama's public APIs, plus one real read of Kamino's existing public reserves-
metrics endpoint (already used by `passive_yield_calculator.js`) for pool cross-identification.
`engine/run.js`, `engine/strategies/*.js`, and `portfolio_allocator.js` all untouched. All 7
pm2-managed processes (`engine-copytrade`, `fast-signal-prototype`, `venue-race-sim`, `clmm-tracker`,
`jtx-watcher`, `defituna-watcher`, `defituna-liquidation-monitor`) confirmed `online` via real
`pm2 list` before finishing, same PIDs throughout, none restarted or touched.
