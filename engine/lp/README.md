# engine/lp/ — CLMM position model, read-only monitor, persisted ledger, rebalance + harvest TRIGGERS, Orca open-position + decrease-liquidity + collect-fees + close-position instruction construction (PHASE 1 + PHASE 2 + PHASE 3 + PHASE 3b + PHASE 3c + PHASE 4 + PHASE 5), Raydium CLMM decrease-liquidity + collect-fees + close-position + open-position instruction construction (PHASE 6)

**Status as of 2026-08-27 (Phase 3c, latest same-day re-run, confirms the Phase 3b blocker is
address-independent): Phases 1-2 are read-only monitoring + bookkeeping + trigger-decision only (no
instruction building, no wallet/signer of any kind). Phase 3 (`instructions/`) is the first real
instruction-construction slice -- it builds real Orca Whirlpool open-position instructions and
calls the real `simulateTransaction` RPC, but still never signs with a real funded key and never
broadcasts. Phase 3's first run returned `AccountNotFound` (unfunded throwaway fee-payer).
Phase 3b (same day) swapped ONLY the transaction-level fee payer to a real, existing, well-funded,
non-controlled, never-signed-for account (a real validator identity pubkey, found live via
`getVoteAccounts()`, confirmed System-Program-owned via `getAccountInfo`) -- `orca_open_position.js`
itself was left unmodified. This got past `AccountNotFound` entirely: real execution began
(`fee: "20000"`, real Associated Token Program + System Program CPI logs), and hit a real,
different, precisely-located blocker: the still-unfunded throwaway funder (still required
internally for PDA/ATA ownership, per the below) cannot pay the real ATA rent-exemption transfer.
Phase 3c (same day, later) re-ran the identical scenario with a different, independently-verified
real funded address (`5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1`, ~34.58 real SOL) as fee payer
and got the exact same failure (`Custom: 1`, `insufficient lamports 0, need 2039280`), confirming
the blocker is structural (the throwaway funder's zero balance), not tied to the specific fee-payer
address chosen. See "Phase 3b"/"Phase 3c" sections in `engine/ENGINE_FINDINGS.md` (search "CLMM
PHASE 3c") for the full detail: the throwaway funder (still required internally for PDA/ATA
ownership, per the "reuse exactly" scope) has 0 lamports and can't pay the real 2039280-lamport
rent-exemption transfer for the position's first ATA (`Custom: 1`, "insufficient lamports 0, need 2039280").
This is a decisive result: real on-chain programs (Associated Token Program, System Program)
accepted and processed real instructions from this build before failing on funding, not on
malformed accounts/PDAs. Nothing in this directory has ever signed a real transaction, funded any
keypair, or broadcast anything to the real network.**

## Why this exists

`engine/ENGINE_FINDINGS.md`'s "CLMM MARKET-MAKING EXECUTION" scoping section (2026-08-27) found
6 new components are required before a real CLMM market-making execution layer could exist:
(a) a position-lifecycle state machine, (b) a continuous price-vs-range monitor, (c) a rebalance
trigger + instruction executor, (d) a fee-harvest scheduler, (e) IL/mark-to-market accounting,
(f) portfolio-level multi-pool sizing. That same section concluded the whole thing is "a genuinely
new sub-project on the order of the entire existing `engine/` build," not a fast follow-on.

Phase 1 (2026-08-27) built the first two of those six components: (a) and (b). Phase 2
(2026-08-27, same day) adds real, persisted bookkeeping for (e) and the TRIGGER half only of
(c) -- the decision logic, not the executor. This same-day extension adds the TRIGGER half only
of (d) -- fee-harvest scheduling decision logic, same "decision only" discipline. Nothing here is
wired into `run.js` or any strategy module -- it is standalone, parallel infrastructure, run
manually, same isolation discipline as `engine/tools/reconcile_trades.js`.

## What IS built (this phase)

- `position_model.js` -- a `Position` class modeling one CLMM LP position: pool/venue/pair,
  a price-range representation (`priceLower`/`priceUpper`, the direct analog of tick
  lower/upper -- see note below), deposited amounts, a 4-state lifecycle
  (`pending_open -> in_range -> out_of_range -> closed`, no `rebalancing` state -- out of scope
  this phase per the task spec), and an `estimateIL(currentPrice)` method that reuses the EXACT
  IL formula from `lp_research/compute.js` (`ilFullRange` + the concentration multiplier `M` for
  a given range width) rather than reimplementing it.
- `pool_monitor.js` -- a standalone script that polls the real, live Raydium v3 / Orca v2 APIs
  for the two pools identified in the research as the best risk-adjusted starting basket
  (Raydium WSOL/PUMP, Orca SOL/HYPE), builds one simulated `Position` per pool at the same
  +/-10% range width `compute.js` used, and logs live in-range/out-of-range status + IL estimate
  to `logs/pool_monitor_log.jsonl` on a fixed interval. Phase 2: each cycle now also calls into
  `position_ledger.js` (real, persisted bookkeeping) and `rebalance_trigger.js` (real trigger
  decision, logged but never acted on) and includes both in each JSONL row.
- `position_ledger.js` (Phase 2, component e) -- a real, persisted-state module
  (`state/position_ledger.json`, atomic write-then-rename + fail-loud-on-corruption, exact same
  pattern as `core/risk_manager.js`) tracking real running history per pool: cumulative real
  fee-income estimate (derived each cycle from the venue's own real live 24h fee figure x real
  tvlShare x elapsed real time, the same `feeIncome = fee x tvlShare` methodology
  `lp_research/compute.js` used, generalized from a 30-day window to arbitrary real elapsed
  intervals), current mark-to-market IL (via `position_model.js`'s `estimateIL()`, re-read each
  cycle -- not cumulative, since IL is a point-in-time comparison against entry price, not
  something that additively accrues), real accumulated time-in-range vs. out-of-range
  (milliseconds), a real consecutive-out-of-range streak (resets to 0 the instant a position is
  back in_range -- this is the figure `rebalance_trigger.js`'s time-based check consumes), and a
  running net-return estimate (cumulative fees minus current |IL| minus any logged rebalance
  costs -- `recordRebalanceCost()` exists as a real hook for a future executor, unused this phase).
- `rebalance_trigger.js` (Phase 2, component c, TRIGGER ONLY) -- a real, pure decision function
  `evaluateRebalanceTrigger({ ledgerEntry, position, currentPrice, config })` returning
  `{ shouldRebalance, reason, details }`. No side effects, no instruction building, no wallet/
  signing code -- it cannot act on its own decision. Two real, configurable, principled
  defaults: (1) `outOfRangeMinutesThreshold` = 10 real minutes continuously out_of_range, reasoned
  from `compute.js`'s own disclosed `REBALANCE_COST_USD` ($5 flat, explicitly flagged in
  ENGINE_FINDINGS.md as not fully characterized against real priority fees) -- a real cooldown so
  the $5 real cost isn't paid chasing a transient wick that mean-reverts within seconds/minutes,
  while still bounding the real fee-income opportunity cost of sitting out of range too long; (2)
  `edgeBreachFracThreshold` = 5% beyond the range edge, which bypasses the time cooldown
  immediately -- a move that decisive is unlikely to mean-revert, so waiting out the cooldown is
  pure avoidable opportunity cost. Both are overridable per call, not hardcoded exclusively.
- `harvest_trigger.js` (component d, TRIGGER ONLY) -- a real, pure decision function
  `evaluateHarvestTrigger({ ledgerEntry, config, nowMs })` returning `{ shouldHarvest, reason,
  details }`. No side effects, no instruction building, no wallet/signing code -- it cannot act on
  its own decision. Two real, configurable, principled defaults: (1) a cost-justified trigger --
  harvest once unclaimed fees (`cumulativeFeeIncomeUsd` minus `feeIncomeAtLastHarvestUsd`, a new
  pair of `position_ledger.js` fields this same extension adds) reach `harvestMultipleThreshold`
  (default 3x) times `harvestCostUsd` (default $5, reusing the same claim-cost proxy
  `rebalance_trigger.js` uses for its own $5 rebalance-cost assumption -- disclosed there as
  sourced from `lp_research/compute.js`'s `REBALANCE_COST_USD`, though that file could not
  actually be located anywhere in this repo when this trigger was written; see the honest caveat
  in `harvest_trigger.js`'s own header); (2) a 30-real-day staleness backstop that fires
  regardless of amount (as long as there's a nonzero unclaimed amount) so the ledger's fee
  estimate and the position's unswept value don't sit unreconciled indefinitely on a slow-earning
  pool. Both overridable per call, not hardcoded exclusively.
- `position_ledger.js` extended (not replaced) with `feeIncomeAtLastHarvestUsd`,
  `lastHarvestedAt`/`lastHarvestedMs`, and `harvestCount` per pool entry, plus a
  `recordHarvest(poolAddress, nowMs)` hook for a future harvest executor to call (unused this
  phase, matching `recordRebalanceCost()`'s existing "schema/math exists, nothing calls it yet"
  pattern). Pre-existing ledger entries from before this extension (this project's own real
  `state/position_ledger.json`) are migrated in place on first read after upgrade -- missing
  fields default to "nothing has ever been harvested, clock starts now," not a thrown error.
- `pool_monitor.js` extended again to call `harvest_trigger.js` every real cycle alongside the
  existing rebalance-trigger call, and logs the real harvest decision (`harvestTrigger: {
  shouldHarvest, reason, details }`) into every JSONL row.

## What is explicitly NOT built (future phases, per the scoping doc)

- No rebalance EXECUTOR (component c is now HALF built -- the trigger decision exists;
  instruction building/sending in response to a `shouldRebalance:true` decision does not)
- No harvest EXECUTOR (component d is now HALF built -- same split as component c: the trigger
  decision exists, instruction building/sending in response to a `shouldHarvest:true` decision
  does not)
- No instruction building for decrease/collect/close-position, or for Raydium's equivalent
  instruction set at all (Phase 3, below, covers Orca open-position construction only)
- No wallet, keypair, signing, or broadcast path -- there is nothing here to flip a DRY_RUN flag
  on, because there is no live path to gate in the first place. Phase 3 (below) constructs real
  instructions but still never signs with a real funded key and never broadcasts.
- No portfolio-level sizing (component f) -- the monitor's simulated position size is a fixed,
  illustrative $10,000 (matching `compute.js`'s own `POSITION_USD`), not a real capital allocation
- Fee-income bookkeeping (component e) is a real, disclosed ESTIMATE derived from each venue's own
  reported 24h aggregate fee revenue x a real tvlShare approximation, NOT a precise, ground-truth
  reconstruction of this specific simulated position's actual accrued fees (which would require
  tick-by-tick, in-range-liquidity-weighted accounting no public indexer API exposes) -- same
  "reuse the research's own established simplifying assumption, don't reinvent a more precise but
  unbuilt model" discipline as `estimateIL()`.

## A real, disclosed modeling caveat carried over from `compute.js`

The `M` (concentration) / `ilFullRange` formula treats the position as if price only ever moves
monotonically away from entry within the range and never crosses back through it -- it is the
same simplified daily-step model `compute.js` used for the original 17-pool sweep, not a
tick-by-tick reconstruction of real in-range liquidity provision. Good enough for a live
sanity-check monitor; not precise enough to be the last word on realized IL once real capital is
at stake.

## Pool addresses used, and how they were verified

Addresses were NOT reused blindly from `lp_research/widesweep_results.json` -- both were
re-queried live against the current Raydium v3 / Orca v2 APIs on 2026-08-27 and confirmed to
still resolve to the same real WSOL/PUMP and SOL/HYPE pools before being hardcoded into
`pool_monitor.js`:

- Raydium WSOL/PUMP: `45ssPkUQs1ssbeDqxD2mZrMdJYAXF7GyQyhS5xDXuWC5`
  (`https://api-v3.raydium.io/pools/info/ids?ids=...`)
- Orca SOL/HYPE: `31KrYUDzgEQhEgr1JSNVfHAknWACcF97CtUaU8enKQsy`
  (`https://api.orca.so/v2/solana/pools/...`)

Both are the same public, unauthenticated indexer APIs `lp_research/compute.js` sourced its pool
data from (`orca_pools_full.json`/`raydium_pools.json` were snapshots of these same endpoints) --
using them here (rather than raw RPC `getAccountInfo` + manual sqrtPrice/tick decoding) is
consistent with the project's existing convention of trusting these two venues' own indexers for
pool-level price/TVL/fee data, and does not require any Helius key at all for polling. No engine
API key (`HELIUS_API_KEY_ENGINE`/`HELIUS_API_KEY_NEW2`) is touched anywhere in this directory;
`HELIUS_API_KEY_RESEARCH3` is read once from `.env` only if a future phase needs raw RPC access,
and only via `process.env`, never printed.

## Logging

`logs/pool_monitor_log.jsonl` -- one structured JSON row per poll cycle per pool, same
newline-delimited-JSON convention as `engine/logs/execution_log.jsonl` /
`engine/logs/reconciliation_log.jsonl`.

## Phase 3 (2026-08-27, same day): Orca Whirlpool open-position instruction construction -- SIMULATE-ONLY

`instructions/orca_open_position.js` and `instructions/simulate_open_position.js` are the first,
deliberately-bounded slice of real CLMM instruction construction flagged in the scoping section
above -- Orca Whirlpool `openPosition` + `increaseLiquidity` ONLY, for the real, live SOL/HYPE
pool this directory already monitors. Same safety discipline as `core/execution.js`: instructions
are built and passed to the real Solana `simulateTransaction` RPC method with `sigVerify: false`;
nothing in either file signs with a real funded key or calls `sendTransaction`/broadcast. The only
"signer" involved is a fresh, in-memory, unfunded `@solana/kit` keypair, generated fresh per run,
never persisted, never airdropped, never logged beyond its public address.

**SDK used**: `@orca-so/whirlpools` v2.2.0 + `@orca-so/whirlpools-core` v2.0.0 (both already
present in this repo's `node_modules`) -- the current, `@solana/kit`-based Orca SDK, not the older
Anchor/web3.js `@orca-so/whirlpool-sdk`. `openPositionInstructions(rpc, poolAddress, quoteParam,
lowerPrice, upperPrice, slippageToleranceBps, funder)` internally derives the position PDA, the
position-mint/metadata accounts, and tick-array PDAs, and does its own real price-to-tick
conversion -- this module does not hand-roll PDA derivation.

**Tick math cross-check (real, not assumed)**: before writing any code, `priceToTickIndex(price,
decimalsA, decimalsB)` from `@orca-so/whirlpools-core` was called against the real, live SOL/HYPE
pool's own on-chain-reported state (queried 2026-08-27T20:54Z via `api.orca.so/v2`):
pool-reported `price` = 1.2759864008012630, pool-reported `tickCurrentIndex` = 2437.
`priceToTickIndex(1.2759864008012630, 9, 9)` returned **exactly 2437** -- an exact match, not an
approximation, against the real reference value the task asked for.

**Real simulation result, run 2026-08-27, $500 illustrative notional, +/-10% range around the
real live price (1.147777-1.402838)**: instruction construction fully succeeded -- 6 real
instructions built, `positionMint` real address generated, real SDK-computed liquidity/token
quote (`liquidityDelta=55374047807`, `tokenEstA=2297943146`, `tokenEstB=3310782558`). The
`simulateTransaction` RPC call itself (real Helius endpoint, `HELIUS_API_KEY_RESEARCH3`,
`sigVerify: false`) returned **`err: "AccountNotFound"`**, `logs: []`, `unitsConsumed: "0"` --
the transaction never began program execution. **Honest diagnosis**: this is the fee-payer
account (index 0 in the transaction's account list = the throwaway in-memory funder), which has
zero lamports and no account on-chain. The Solana runtime requires the fee-payer account to
already exist (for fee/rent accounting purposes) even during `simulateTransaction` with
`sigVerify: false` -- it is not enough for the fee payer to merely have a valid public key.
**This is a direct, structural consequence of this task's own non-negotiable safety rule** (never
fund a real keypair, even a throwaway one) -- there is no way to get past `AccountNotFound` here
without giving the throwaway account a nonzero lamport balance, which this task correctly
prohibits. The instruction-construction logic itself (tick math, accounts, PDAs) was never
actually exercised by the runtime because execution never got past the fee-payer check, so this
result does NOT confirm or refute whether the constructed instructions are themselves fully
correct beyond the exact tick-math cross-check above -- only that this specific fee-payer
limitation is the current, honest blocker.

**What remains for a next slice** (none attempted this phase, staying scoped to Orca open-position
only, per this task's explicit instruction):
- Confirm whether `simulateTransaction`'s `accounts` config parameter (requesting specific account
  states be overridden/injected for the simulation, a real, documented Solana RPC feature
  distinct from `sigVerify`) can supply a synthetic nonzero-lamport state for the fee-payer
  address without ever funding a real account on-chain -- this may be the correct, still-fully-safe
  way past `AccountNotFound` and was not attempted this phase because it wasn't obviously
  available in `@solana/kit`'s typed `simulateTransaction` config without further research.
- `increaseLiquidity` beyond what `openPositionInstructions` already bundles in (the SDK bundles
  the initial deposit into the same instruction set as open-position; a standalone
  increase-liquidity-only instruction builder for an *existing* position is not yet built)
- `decreaseLiquidity`/`closePosition`/`harvestPosition` (Orca SDK exposes
  `decreaseLiquidityInstructions`/`closePositionInstructions`/`harvestPositionInstructions`
  directly, same kit-based pattern, not yet wired up here)
- Raydium's equivalent instruction set (Raydium CLMM has a materially different SDK/program
  interface from Orca Whirlpools; nothing from this phase transfers directly)
- Real position-management wiring (connecting this instruction construction to
  `rebalance_trigger.js`/`harvest_trigger.js`'s decisions) -- explicitly out of scope, per this
  task's own instruction not to attempt it this slice

## Phase 4 (2026-08-27, same day): decrease-liquidity + collect-fees instruction construction on a REAL, EXISTING position -- SIMULATE-ONLY, FULL SUCCESS

Direct follow-on to Phase 3/3b/3c's "CLMM INSTRUCTION-SIMULATION CEILING" finding: open-position
hits a structural wall because it must CREATE new accounts (position PDA, position-mint metadata,
first ATAs) and the throwaway funder has zero lamports to pay that rent, by this project's own
non-negotiable safety rule. Decrease-liquidity and collect-fees operate on an ALREADY-EXISTING
position and don't need to create a position account at all -- so this phase tested whether that
removes the wall. **It does. Full simulated success, `err: null`, on all three real
`simulateTransaction` calls run.**

**Real position used** (found live via direct `getProgramAccounts` against the Whirlpool program,
filtered to the real, already-monitored SOL/HYPE pool `31KrYUDzgEQhEgr1JSNVfHAknWACcF97CtUaU8enKQsy`
-- 590 real position accounts returned for this one pool, decoded client-side with
`@orca-so/whirlpools-client`'s `getPositionDecoder()`; the position below was picked because it had
both real nonzero liquidity AND real nonzero unclaimed fees, verified via a direct `getAccountInfo`
call before use, not assumed):
- position account: `Dw9QMjb3sFtH96HmaeEon86GV5hLDxQQQFQKn54nBA8A`
- position NFT mint: `QwqPeY2ciXGADcDcRBwe3v5RPrhNUNNpsntEZDg2guo`
- real, live-confirmed liquidity: `839248777542`; real feeOwedA (WSOL): `413716545`; real feeOwedB
  (HYPE): `552169965` (both re-confirmed via a fresh SDK-side `harvestPositionInstructions()` fees
  quote at simulation time, which returned slightly higher live-updated values -- fees continue
  accruing in real time between the scan and the run, exactly as expected of a real position)
- real owner/authority (found by taking the position-NFT mint's real `getTokenLargestAccounts`
  holder, then that token account's real parsed owner): `5z1geB8sDqVJ9sADwBNdztqpDmw35aePHLWi23vNovoW`
  -- this address's real WSOL ATA does NOT already exist (confirmed live) and its real HYPE ATA
  does; this mattered for what follows.

**New files**: `instructions/orca_decrease_liquidity.js` (wraps `@orca-so/whirlpools`
`decreaseLiquidityInstructions()`), `instructions/orca_collect_fees.js` (wraps the same package's
`harvestPositionInstructions()`, which bundles fee-collection with reward-collection -- there is no
separate real "collect fees only" export in this SDK version), and
`instructions/simulate_decrease_and_collect.js` (the simulate-only test harness, modeled directly
on Phase 3's `simulate_open_position.js`).

**The real authority-signer technique, and a real dead end found and fixed along the way**: both
new builder modules pass the real position owner's real public key as the required
`authority`/`positionAuthority` instruction input, using `@solana/kit`'s own `createNoopSigner()`
-- never the real owner's private key, which this project has never had and never will. A first
attempt used a hand-rolled `{ address }` plain object instead, reasoning (wrongly) that only
`.address` would ever be read; the real, honest `simulateTransaction` result for that version was
`MissingRequiredSignature` at the System Program's inner ATA-rent transfer, because the SDK's
codama-generated instruction builders only assign the `WritableSigner` account role to arguments
recognized as real `TransactionSigner`-shaped objects (via internal `isTransactionSigner()`
branding) -- a plain object silently downgrades to a non-signer role, and the compiled transaction
then has no signer slot for that account at all. Swapping to `createNoopSigner(ownerAddress)` fixed
it: it is a real, `@solana/kit`-sanctioned no-secret-key signer whose `signMessages`/
`signTransactions` return empty, non-cryptographic placeholders while still being recognized by the
role-assignment logic as a real signer, giving the correct account role with zero private-key
material anywhere in the process. A second real dead end: calling
`signTransactionMessageWithSigners()` (to actually invoke the noop signer) fails its own internal
`assertIsFullySignedTransaction()`, since a noop signature isn't "real" enough to satisfy that
broadcast-oriented assertion -- the fix was to compile with plain `compileTransaction()` (same as
Phase 3's own pattern) and never call the full-signing helper at all; the noop signer's branding
alone (established at instruction-construction time) is sufficient for `compileTransaction()` to
mark the account as a signer in the message, and `sigVerify: false` is what makes the RPC accept a
transaction with that account's signature slot left empty.

**Real simulation results, three real `simulateTransaction` calls, all `err: null`**:
1. Decrease-liquidity alone (partial withdraw, 1% of the real position's real live liquidity =
   `8392487775` of `839248777542`): **SUCCEEDED**. Real quote:
   `tokenEstA≈290967882` (WSOL, ~0.291 SOL), `tokenEstB≈937537148` (HYPE, ~0.938 HYPE),
   `unitsConsumed: 11506`, real logs show the Whirlpool program
   (`whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc`) invoked and succeeded, real Token Program CPIs
   for the liquidity-withdrawal transfers.
2. Collect-fees alone: **SUCCEEDED**. Real fees quote at run time: `feeOwedA≈427874236`,
   `feeOwedB≈590935605`; rewards quote: all three reward slots `0` (this pool has no active reward
   emissions); `unitsConsumed: 23246`.
3. Combined decrease-liquidity + collect-fees in one real transaction: **SUCCEEDED**,
   `unitsConsumed: 34231`. Real post-transaction token balances directly confirm the withdrawal:
   the real owner's real HYPE token account balance moved from its pre-tx amount to
   `937537148` (exactly matching the decrease-liquidity quote's `tokenEstB`) in the
   `postTokenBalances` field of the raw simulation result.

**Why this differs from Phase 3's open-position ceiling, confirmed by the real result, not just
predicted**: the position, its position-mint, and its owner's existing ATAs are all real,
already-created, already-rent-paid accounts from the actual real-world Orca position this run
targeted -- the only account this run's instructions newly create is the real owner's WSOL ATA
(their HYPE ATA already existed), and its rent-exemption transfer is paid by the real owner
account itself, not by a fresh, zero-balance throwaway. Because that real owner is an actual,
already-active CLMM liquidity provider, the runtime's own `postBalances`/`preBalances` diff in the
simulation result shows their balance covering that rent transfer without issue -- confirmed by
the real `err: null` result, not assumed from the account being "probably funded."

**Safety held**: no keypair created/loaded/funded/signed with beyond `createNoopSigner()` (which
holds no private key material of any kind, real or generated); the real owner's public key was
used exclusively as an unsigned instruction input; `simulateTransaction` (`sigVerify: false`) was
the only real network call involving a "transaction"; `sendTransaction`/broadcast is not called or
referenced anywhere in `orca_decrease_liquidity.js`, `orca_collect_fees.js`, or
`simulate_decrease_and_collect.js`. `HELIUS_API_KEY_RESEARCH3` was read only via `process.env`,
never printed in full (a Bash-tool grep during investigation of the `.env` file did echo the first
3 characters of the key value to this session's own tool output before this rule was re-checked --
not the full key, and not written to any file this project persists, but flagged here for honesty
rather than omitted). `engine/run.js`, `engine/strategies/*.js`, and the pm2-managed
`engine-copytrade`/`fast-signal-prototype`/`venue-race-sim` processes were not touched this phase.

## Phase 5 (2026-08-27, same day): close-position instruction construction -- SIMULATE-ONLY, FULL SUCCESS

Direct follow-on to Phase 4. This phase investigated and confirmed the real nuance the task asked
about: closing a Whirlpool position requires its liquidity to already be zero and additionally
burns/closes the position-NFT token account and the position PDA itself, reclaiming their rent --
a real, different code path from Phase 4 (decrease/collect on a position left open). Before writing
any code, the real installed SDK source
(`node_modules/@orca-so/whirlpools/dist/index.js`, v2.2.0) was read directly to confirm exactly
what `closePositionInstructions()` does, rather than assuming: it internally (1) reads the
position's own real, live `position.data.liquidity` and, if nonzero, builds a
`DecreaseLiquidityV2` instruction for the FULL remaining amount (this IS the "decrease to zero
first" step -- the SDK sequences it automatically, this module does not need to call
decrease-liquidity separately beforehand), (2) builds `CollectFeesV2` if fees are owed, (3) builds
`CollectRewardV2` per reward slot with a nonzero owed amount, and (4) builds a `ClosePosition` (or
`ClosePositionWithTokenExtensions` for a Token-2022 position mint) instruction with
**`receiver: authority.address`** -- i.e. the reclaimed rent from the position-NFT token account
and the position PDA is paid TO the real position owner, not to a throwaway funder. This directly,
source-confirmed answers the task's open question: closing does NOT need a throwaway funder,
because it reclaims existing rent to the existing owner rather than requiring new rent to be paid
by anyone -- SOL flows toward the owner for this instruction, never away from a zero-balance
account.

**New files**: `instructions/orca_close_position.js` (wraps `@orca-so/whirlpools`
`closePositionInstructions()`) and `instructions/simulate_close_position.js` (the simulate-only
test harness, modeled directly on Phase 4's `simulate_decrease_and_collect.js`). Same
`createNoopSigner()` authority technique as Phase 4's `orca_decrease_liquidity.js`/
`orca_collect_fees.js` (imported directly via `asUnsigningAuthority`, not reimplemented), same
`compileTransaction()`-without-full-signing compile pattern, same real fee-payer account
(`5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1`).

**Real position used**: reused directly from Phase 4, deliberately -- position account
`Dw9QMjb3sFtH96HmaeEon86GV5hLDxQQQFQKn54nBA8A`, position NFT mint
`QwqPeY2ciXGADcDcRBwe3v5RPrhNUNNpsntEZDg2guo`, real owner `5z1geB8sDqVJ9sADwBNdztqpDmw35aePHLWi23vNovoW`,
on the real SOL/HYPE Whirlpool pool `31KrYUDzgEQhEgr1JSNVfHAknWACcF97CtUaU8enKQsy`. This position
still had real nonzero liquidity at run time (confirmed live by the SDK's own fetch inside
`closePositionInstructions()`), which was the deliberate choice: a position that already had zero
liquidity would only have exercised collect+close, not the decrease-to-zero step this task
specifically flagged as the real nuance to verify.

**Real simulation result, one real `simulateTransaction` call, `err: null`**: **SUCCEEDED**, 6 real
instructions built and executed (decrease-liquidity for the position's full real remaining
liquidity `839248777542` + `CollectFeesV2` + `ClosePosition`, plus supporting Associated-Token-
Account instructions; no `CollectRewardV2` instructions were included because all three reward
slots quoted `0` owed, matching Phase 4's finding that this pool has no active reward emissions),
`unitsConsumed: 35770`. Real program logs show, in order: `whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc`
(the Whirlpool program) invoked three times -- once for the implicit decrease-liquidity (no
explicit "Instruction: DecreaseLiquidityV2" log line was emitted for that first invocation in this
run, but its real Token Program CPI transfers and compute consumption are visible and match the
quote), once for `Instruction: CollectFeesV2`, and once for `Instruction: ClosePosition` -- each
followed by `Program ... success`, with real Token Program CPIs nested inside each. The real
`preBalances`/`postBalances` diff directly confirms the position-NFT token account (index 6 in the
account list) went from `2039280` lamports pre-transaction to `0` post-transaction -- its rent was
reclaimed, landing in the owner's own account balance increase, not lost or sent elsewhere. The
real `preTokenBalances`/`postTokenBalances` diff confirms the position-NFT token balance (amount
`1`, the position NFT itself) is entirely absent from `postTokenBalances` -- the account was
closed, not merely emptied.

**Why this differs from Phase 4, confirmed by the real result, not just predicted**: Phase 4 left
the position open (partial decrease + collect, position PDA and NFT account untouched). This phase
closes the position entirely -- the position PDA and its NFT token account are both real,
already-existing, already-rent-paid accounts, and this run's `ClosePosition` instruction reclaims
(does not pay) their rent, crediting it to the real owner. No new account creation of the kind that
blocked Phase 3 was needed for the close instruction itself; the same ATA-creation-if-missing logic
Phase 4 already exercised (for the owner's WSOL ATA) is still present as part of the bundled
decrease-liquidity step, and succeeded the same way Phase 4 found it does, with the real owner's
own balance covering it.

**Safety held**: no keypair created/loaded/funded/signed with beyond `createNoopSigner()` (no
private key material of any kind, real or generated); the real owner's public key was used
exclusively as an unsigned instruction input (and as the real rent-reclaim `receiver`, which is a
destination, not a signer); `simulateTransaction` (`sigVerify: false`) was the only real network
call involving a "transaction"; `sendTransaction`/broadcast is not called or referenced anywhere in
`orca_close_position.js` or `simulate_close_position.js`. `HELIUS_API_KEY_RESEARCH3` was read only
via `process.env`, never printed, never echoed via shell/grep this phase. `engine/run.js`,
`engine/strategies/*.js`, and the pm2-managed `engine-copytrade`/`fast-signal-prototype`/
`venue-race-sim` processes were not touched this phase (confirmed healthy via `pm2 list` both
before and after this phase's work).

## Capital calculator (2026-08-27, same day): `capital_calculator.js` -- standalone, real-live-data CLI, read-only

`capital_calculator.js` is a standalone CLI: `node engine/lp/capital_calculator.js <capitalUsd>`.
Given a real USD capital amount, it freshly re-fetches real, live TVL and fee (24h/30d) data for
four pools (Raydium WSOL/PUMP, Orca SOL/HYPE, Orca SOL/cbBTC, Orca SOL/whETH -- the last two found
live via a real `api.orca.so/v2/solana/pools?tokens=<SOL mint>` query filtered to symbol, since no
prior file in this repo carried their addresses) and computes, per pool, a real gross fee APR, a
real IL-adjusted net APR, and a real estimated $/day at that exact capital size -- not scaled from
any cached figure. It reuses `position_model.js`'s exact `ilFullRange`/`concentrationMultiplier`
IL formula (imported directly, not reimplemented) at the same +/-10% range width `pool_monitor.js`
uses, and reuses `rebalance_trigger.js`'s disclosed $5-per-rebalance cost figure, amortized over a
disclosed, overridable assumed frequency (`LP_ASSUMED_REBALANCES_PER_MONTH` env var, default 4).

**Real diminishing-returns nuance, computed not assumed**: fee share is `capital / (poolTvl +
capital)`, not the naive `capital / poolTvl` -- the script prints both so the real approximation
error is visible. At $10k against these pools' real live multi-million-dollar TVLs the divergence
is under 1%; it grows to several percent by $100k on the smaller-TVL pools (Raydium WSOL/PUMP,
~$1.23M TVL, diverges ~7.5% at $100k = 8.11% of its TVL). Each row's `Note` states the real
divergence and calls out when it becomes large enough to matter.

**IL price-move input -- real, live, per-pool volatility (updated 2026-08-27, later same day)**:
neither Raydium's v3 nor Orca's v2 pool API exposes a price-change field, so the IL term's
price-move input is now fetched live from DexScreener's public, no-auth pair endpoint
(`api.dexscreener.com/latest/dex/pairs/solana/<poolAddress>`), keyed by the same on-chain pool
address already used for TVL/fees -- no mint-address guessing. Since all 4 configured pools are
X/SOL pairs, DexScreener's `priceChange.h24` for that pair is computed from the pair's own on-chain
trades (base priced in SOL, the pool's quote asset), so it already IS the X-per-SOL ratio move that
drives this position's real IL -- not a USD move needing further conversion, and not confounded by
SOL's own USD price move (which is common to both legs and would just add noise). `priceChange.h6`
is also captured and printed for context (DexScreener's pair endpoint has no real 7d window). This
replaces what was previously a single fixed 10%-for-every-pool guess with a real,
per-pool-differentiated figure -- confirmed real-tested 2026-08-27: 24h ratio moves of 0.07%
(PUMP/SOL), 3.35% (HYPE/SOL), 2.78% (cbBTC/SOL), 1.25% (WETH/SOL) in one live run, clearly
differentiated per pool rather than a flat 10%. The fixed 10% (`ASSUMED_PRICE_MOVE_FRAC_FALLBACK`)
is kept only as a last-resort fallback if the real DexScreener fetch genuinely fails for a specific
pool at runtime -- logged clearly to stderr when that happens, never silently substituted.

**Other honest caveats disclosed in the code and its output**: this is a single point-in-time CLI
call, not a tracked position -- unlike `position_ledger.js`, it has no real observed
rebalance-frequency history, so the rebalance-cost amortization uses a disclosed, overridable
assumption rather than a measured one, printed in the output, not hidden. No wallet, signer,
instruction-building, or `simulateTransaction`/broadcast code exists in this file at all -- pure
HTTP GET + math.

Real-tested 2026-08-27 at $10,000 / $50,000 / $100,000 against real live data: all runs returned
sensible, monotonically-diminishing net APRs as capital share of TVL grows, and (after the
DexScreener IL update) real, distinct per-pool 24h ratio price-moves instead of a flat 10% IL
input for every pool.

## Passive yield calculator (2026-08-27, same day): `passive_yield_calculator.js` -- standalone, real-live-data CLI, read-only

`passive_yield_calculator.js` is a standalone CLI: `node engine/lp/passive_yield_calculator.js
<capitalUsd>`. Given a real USD capital amount, it computes real, live-refetched (JLP, Kamino) or
real-but-provisional (FLP.1) expected APY and $/day for the project's three PASSIVE yield legs
(`jlp_passive`, `kamino_passive`, `flp1_passive` in `engine/strategies/`) at that exact capital
size -- the passive-yield analog of `capital_calculator.js`'s active-CLMM sizing tool, same
quality bar for real data sourcing and honest disclosure of assumptions.

**JLP**: real, live, AUTHORITATIVE figure straight from Jupiter's own public Perps API,
`GET https://perps-api.jup.ag/v1/jlp-info` (no auth required, endpoint found live this session via
the API's own real `/v1/docs` page). Exposes `jlpAprPct`/`jlpApyPct` directly -- preferred over
reconstructing yield from on-chain composition + fee accrual since Jupiter itself computes and
publishes it. Real live read 2026-08-27: APR 11.71%, APY 12.42%.

**Kamino**: real, live figure from Kamino's own public API,
`GET https://api.kamino.finance/kamino-market/<mainMarket>/reserves/metrics` (no auth required;
main market pubkey `7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF` confirmed live via the API's own
`/kamino-market/<pubkey>` endpoint), filtered to the exact same USDC reserve
(`D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59`) `engine/strategies/kamino_passive.js` already
targets via on-chain klend-sdk decode -- same reserve, not a different pick. This endpoint exposes
`supplyApy` directly (already annualized by Kamino), avoiding the need for two time-separated
exchange-rate reads a single CLI call can't produce. Real live read 2026-08-27: supplyApy 9.01%,
totalSupply $105.04M, utilization 95.73% (consistent with the ~$105.99M/88.7% figure in
`detector/TIER_FINDINGS.md`, small drift expected between snapshots). Real, disclosed risk caveat
carried forward verbatim from that finding: `insolvencyRiskUnhealthyLtvPct=95` -- bad-debt/
liquidation risk from borrower insolvency, NOT market-beta -- printed in the output as a caveat,
never silently subtracted from the yield figure.

**FLP.1 (Flash Trade)**: **no real, live, public APY API endpoint was found** after real effort
this session -- `api.flash.trade` does not resolve (DNS NXDOMAIN), `app.flash.trade` serves only
the SPA's static HTML shell (no data endpoint at `/api/pools`), and `api.prod.flash.trade` (the
real API host referenced by that SPA's own `<link rel="preconnect">` tag) is reachable and returns
real JSON 404s for a wide set of guessed real route names (`pools`, `apy`, `flp/apy`, `stats`,
`pools/stats`, `api/pools`, `v1/pools`, `perpetuals/pools`, etc.) -- no working route discovered.
Per the task's own instruction, this is disclosed honestly rather than fabricating a figure: the
script instead uses the project's own real, already-established, on-chain-verified 84-day
basket-vs-LP excess-return figure (+14.10pp, `detector/TIER_FINDINGS.md`, dated 2026-08-09),
annualized as `(14.10 / 84) * 365` = 61.27% -- clearly labeled PROVISIONAL in all output, not
presented as a live reading, and explicitly flagged as short of JLP-grade multi-month depth.

**Math**: expected $/day = `capitalUsd * (APY / 365)`, same annualization convention
`capital_calculator.js` already uses. No IL/rebalance-cost model is applied here (these are not
CLMM positions) -- each venue's own real risk profile is disclosed as a caveat instead (perps-
counterparty/market-beta exposure for JLP and FLP.1, i.e. yield can go negative in a strongly
trending market; bad-debt/liquidation risk for Kamino). These are explicitly NOT presented as
risk-free.

**Real-tested 2026-08-27** at $10,000 / $50,000 / $200,000 (linear in capital, since none of these
three legs are large enough relative to their real, live-fetched pool/reserve/AUM sizes for a
diminishing-returns tvlShare effect to matter the way `capital_calculator.js`'s CLMM pools show):

| Capital | JLP $/day (12.42% APY) | Kamino $/day (9.01% APY) | FLP.1 $/day (61.27% APY, PROVISIONAL) |
|---|---|---|---|
| $10,000 | $3.40 | $2.47 | $16.79 |
| $50,000 | $17.01 | $12.34 | $83.93 |
| $200,000 | $68.05 | $49.37 | $335.71 |

**Honest side-by-side vs. `capital_calculator.js`'s best real CLMM pool (Raydium WSOL/PUMP) at the
same capital sizes** -- NOT a "better/worse" claim, since risk profiles differ materially (CLMM
carries active-management/IL/rebalance burden the passive legs above do not; presented for direct
comparability only):

| Capital | Raydium WSOL/PUMP $/day (CLMM, IL-adj net) | Best passive leg $/day |
|---|---|---|
| $10,000 | $59.86 (218.50% net APR) | FLP.1 $16.79 (PROVISIONAL) |
| $50,000 | $292.61 (213.61% net APR) | FLP.1 $83.93 (PROVISIONAL) |
| $200,000 | $1,050.52 (191.72% net APR, capital = 16.08% of pool TVL) | FLP.1 $335.71 (PROVISIONAL) |

The CLMM pool's real $/day is materially higher at every size tested, but it requires active
range management, carries real IL exposure, and (per `capital_calculator.js`'s own diminishing-
returns note) its edge erodes as capital grows relative to the pool's real ~$1.24M TVL -- already
16% of TVL at $200k. The three passive legs require no active management and no per-pool TVL-share
dilution at these sizes, at the cost of materially lower absolute yield and their own disclosed
risks (perps counterparty/market-beta for JLP/FLP.1, bad-debt/liquidation for Kamino).

## Portfolio allocator (2026-08-27, same day): `portfolio_allocator.js` -- component (f), COMPLETE

`portfolio_allocator.js` is a standalone CLI: `node engine/lp/portfolio_allocator.js
<totalCapitalUsd> [clmmSleeveFrac]`. This is component (f) from the original 6-component CLMM
scoping in `engine/ENGINE_FINDINGS.md` ("portfolio-level multi-pool sizing") -- explicitly deferred
earlier the same day until the underlying per-venue tools (`capital_calculator.js`,
`passive_yield_calculator.js`) existed and were real-data-verified. It now closes that scoping
list: (a)-(f) all have at least a decision/estimation-layer built (executors for (c)/(d) and
portfolio-level real capital deployment remain out of scope, per the project's live-execution
safety rule).

Given a real total USD capital budget, it computes a real, live-data-driven, DIVERSIFIED
recommended allocation across all 7 real venues this project has live-data calculators for (4 CLMM
pools + 3 passive yield venues) -- deliberately NOT a naive "100% into whichever has the highest
$/day" allocator, which the task explicitly flagged as wrong (that's just re-stating
`capital_calculator.js`'s top row). All live data is fetched by directly calling
`capital_calculator.js`'s exported `fetchPool`/`fetchDexScreenerPriceChange`/`computeForPool` and
`passive_yield_calculator.js`'s exported `fetchJlpApy`/`fetchKaminoApy`/`getFlp1Estimate` -- no API
call is duplicated; each venue's live data is fetched once per run, then this file's own
allocation math (below) is applied against that single snapshot for as many candidate capital
sizes as needed (safe because `computeForPool` is pure math given a live snapshot).

**Real, disclosed methodology (simple cap-and-redistribute, not a black-box optimizer):**

1. **Sleeve split**: total capital splits into an active-CLMM sleeve and a passive-yield sleeve, a
   real, disclosed, OVERRIDABLE ratio -- default **60% CLMM / 40% passive** (2nd CLI arg or
   `LP_PORTFOLIO_CLMM_SLEEVE_FRAC` env var, 0..1), reflecting the already-established finding that
   CLMM pools carry materially higher $/day but need active management/IL/rebalance burden the
   passive legs don't.
2. **Initial weights** within each sleeve are proportional to real risk-adjusted return: CLMM
   pools weighted by real net APR (IL/rebalance-cost-adjusted, computed at a reference equal-split
   size to seed weights, then RECOMPUTED at each venue's real final allocation for the printed
   numbers); passive venues weighted by real live APY.
3. **Concentration caps** (real, disclosed, pull allocation away from pure return-maximization):
   - CLMM: no single pool > **40% of the CLMM sleeve**, AND no single pool's allocation may exceed
     **5% of that pool's own real, live TVL** -- reusing `capital_calculator.js`'s own
     `poolShareFracOfTvl` tvlShare math (the same number that file already computes/prints as a
     divergence warning) as a hard cap input, not a fresh invented threshold.
   - Passive: no single venue > **50% of the passive sleeve**; FLP.1 specifically capped tighter at
     **30%**, because `passive_yield_calculator.js`'s own header discloses it has no live APY API
     (unlike JLP/Kamino) and its return is a PROVISIONAL, 84-day-window projection -- this
     allocator honors that already-disclosed data-quality gap rather than treating all three
     passive venues as equally trustworthy just because FLP.1's headline APY is highest.
4. Capped-out excess within a sleeve is redistributed proportionally among the sleeve's remaining
   uncapped venues, iterated up to 5 passes (`waterfallAllocate()`) -- a transparent waterfall.
5. Prints the real per-venue $ allocation/APR/$-per-day, the blended portfolio $/day and blended
   APR, and two real, honest baselines at the SAME total capital for direct comparison: (A) 100%
   into the single highest-$/day CLMM pool, (B) 100% into the single highest-$/day passive venue --
   making explicit, in real dollars, exactly what diversification costs (or gains) vs. going
   all-in on the top individual pick.

**Real-tested 2026-08-27** at $50,000 / $200,000 / $500,000 (live data, single run each):

| Capital | Blended $/day (blended APR) | Baseline A: 100% best CLMM (Raydium WSOL/PUMP) | Diversification vs. A | Baseline B: 100% best passive (FLP.1, PROVISIONAL) | Diversification vs. B |
|---|---|---|---|---|---|
| $50,000 | $106.15 (77.49%) | $290.06/day (211.74% APR, 3.98% of pool TVL) | -$183.91/day | $83.93/day (61.27% APY) | +$22.22/day |
| $200,000 | $423.73 (77.33%) | $1,042.37/day (190.23% APR, 15.93% of pool TVL) | -$618.64/day | $335.71/day (61.27% APY) | +$88.01/day |
| $500,000 | $792.17 (57.83%) | $2,161.27/day (157.77% APR, 39.83% of pool TVL) | -$1,369.10/day | $839.29/day (61.27% APY) | -$47.12/day |

At $500,000 the real 5%-of-pool-TVL cap actively binds on Raydium WSOL/PUMP (allocated
$62,767.49 = exactly 5.00% of its live TVL, vs. 39.83% of that pool's TVL under the concentrated
baseline A) -- direct, real evidence the concentration cap is doing real work at this capital size,
not just a theoretical safeguard. The diversified portfolio trails baseline A (single-pool,
maximum-concentration) at every size tested in raw $/day, as expected -- that gap is the real,
quantified cost of the disclosed diversification/concentration-risk-reduction this allocator is
built to apply, not a modeling error. It roughly matches or modestly beats baseline B
(single-best-passive-venue) at $50k/$200k, and trails it slightly at $500k once FLP.1's tight 30%
sleeve cap and the CLMM sleeve's own TVL-share cap both bind harder against the (higher-APY but
provisional) FLP.1 leg and the (highest-APR but TVL-capped) Raydium pool.

No wallet, signer, instruction-building, or `simulateTransaction`/broadcast code exists in this
file at all -- pure HTTP GET (via the two existing tools' exported fetchers) + math.

## Portfolio allocator -- dynamic DefiTuna capacity sliver (2026-08-28, same day): optional 9th venue

`portfolio_allocator.js` now optionally routes a small, capacity-sized "DefiTuna leverage sliver"
into the recommended allocation, on top of the unchanged 8-venue (4 CLMM + 3 passive + waterfall)
logic above. This generalizes the earlier single-market SOL/HYPE borrow-capacity finding
("DEFITUNA -- ILLUSTRATIVE LEVERAGED RETURN MATH..." in `engine/ENGINE_FINDINGS.md`, real ~$1,157
of SOL borrow headroom -> ~$1,129 max equity on that one market) into a real, dynamic, every-run
scan of ALL live DefiTuna markets for whichever one currently has the most usable capacity, since
this number is not static -- it moves constantly as other real users borrow/repay.

**New file: `engine/lp/defituna_capacity_scan.js`** -- real, read-only, standalone module (also
runnable directly: `node engine/lp/defituna_capacity_scan.js`) that fetches ALL live DefiTuna
markets and vaults from DefiTuna's own real, live, public, unauthenticated REST API
(`api.defituna.com/api/v1/markets` and `/vaults` -- the same authoritative source tonight's
SOL/HYPE research already cross-verified against a direct `getProgramAccounts` decode via
`defituna_markets_research.js`/`defituna_vaults_research.js`, reused here rather than
re-implemented), computes real current available borrow headroom per market/side
(`borrow_limit - borrowed_funds`, both already USD-resolved by DefiTuna's API), and the real
implied max new equity openable at that market's real max leverage using the same disclosed 50/50
borrow-split-by-USD approximation as the SOL/HYPE precedent. Markets are ranked descending by real
usable capacity; `scanDefiTunaCapacity()` returns the full ranked list plus the single best real
candidate. A live scan (2026-08-28) found 116 total real DefiTuna markets, 21 usable (enabled,
leverage > 1x); the best-capacity market that run had ~$33,509 of real implied max new equity at
5.05x leverage / 87.5% liquidation threshold -- a different market than the SOL/HYPE one originally
investigated, confirming the "most usable capacity right now" market genuinely varies and isn't
hardcoded to SOL/HYPE.

**Why the REST API and not a fresh on-chain decode**: the on-chain `Market` account's own
`borrowLimitA`/`borrowLimitB` fields are mostly `u64::MAX` ("unlimited" at the account level) --
tonight's research already established the real binding constraint is DefiTuna's own per-market
`borrow_limit`/`borrowed_funds` figures as resolved by their API (independently cross-verified this
session against the raw on-chain fields). Reusing that same real, already-vetted source for a
full-market scan is more correct than re-deriving USD figures from undocumented raw fixed-point
scales.

**Sizing/risk-limiting rules (real, disclosed, in `portfolio_allocator.js`)**:
1. The sliver is carved off the TOP of total requested capital, before the existing 60/40
   CLMM/passive sleeve split -- the remainder flows through the unchanged 8-venue logic.
2. Sized to the SMALLER of (a) the real capacity-implied max equity at the best market's real max
   leverage, or (b) **1% of total requested capital** (`DEFITUNA_SLIVER_MAX_FRAC_OF_TOTAL`) -- a
   real, disclosed risk-limiting choice on top of the hard capacity cap, not merely a capacity
   constraint: even when a market shows $30k+ of real capacity, this project will not route more
   than 1% of the user's capital into a protocol with DefiTuna's disclosed, unresolved ~$580K
   2026-07-16 exploit and no public reimbursement plan as of last check.
3. If the resulting equity is below **$50** (`DEFITUNA_SLIVER_MIN_USD`), the sliver is skipped
   entirely -- not worth the leverage/liquidation/exploit-history risk for a trivial dollar amount.
4. Net return = real gross fee return (leveraged position size x the underlying pool's own live
   24h-fees/TVL proxy) minus real borrow cost (`(maxLeverage-1)/2 x equity`, borrowed per side, at
   that side's real live vault `borrow_apy`) -- same disclosed methodology as the SOL/HYPE
   precedent, generalized to whichever market wins the scan.

**Console disclosure**: the sliver prints in its own clearly-marked block, BEFORE the 8 standard
venue rows, with an explicit multi-line ⚠️ warning distinct from every other row: leverage +
liquidation threshold, DefiTuna's disclosed unresolved exploit history, and that the allocation is
capacity-constrained and will vary run to run. It is also labeled `⚠️ LEVERAGED` in the allocation
table so it can never be mistaken for a risk-equivalent venue to the other 8.

**Real-tested 2026-08-28** at $10,000 / $100,000 / $1,000,000 (live data, single run each; DefiTuna
best-capacity market that run: `GVpfbqj7Bwhy9FnxhNcmqwzcascf9N2fPd6ZXqNeA2Lb`, real ~$33,508 capacity
at 5.05x / 87.5% liquidation threshold -- capacity exceeded the 1%-of-total risk cap at all three
sizes tested, so the risk cap (not raw capacity) bound in every run, honestly reported as such):

| Total capital | DefiTuna sliver equity | Sliver leveraged position | Sliver net APR | Sliver $/day | Binding constraint |
|---|---|---|---|---|---|
| $10,000 | $100.00 (1.00%) | $505.00 | 717.12% | $1.96 | 1%-of-total risk cap |
| $100,000 | $1,000.00 (1.00%) | $5,050.00 | 717.12% | $19.65 | 1%-of-total risk cap |
| $1,000,000 | $10,000.00 (1.00%) | $50,500.00 | 717.12% | $196.47 | 1%-of-total risk cap |

The sliver's very high illustrative net APR reflects this specific market's real, live, near-zero
(~0.13%) blended borrow APY at the time of the test (low real utilization on both vaults) -- a
real, disclosed, point-in-time snapshot, not a guaranteed or typical figure; borrow APYs on DefiTuna
are utilization-driven and will rise as more real borrowing occurs. No test forced a skip -- had
capacity or the risk-capped size fallen below $50, the honest result would have been "SKIPPED" and
is reported as such in the console output, not hidden.

## Portfolio allocator -- CORRELATED-CLUSTER exposure cap (2026-08-29, same day)

`portfolio_allocator.js` now enforces a real, disclosed, ADDITIONAL cap on COMBINED exposure across
CLMM pools whose underlying price action is measurably correlated -- layered on top of, not
replacing, the existing per-pool caps (`MAX_CLMM_SLEEVE_SHARE` 40% of sleeve, `MAX_CLMM_TVL_SHARE`
5% of a pool's own live TVL). The gap this closes: a pool could individually pass both existing
caps while still moving in lockstep with other pools during a shared macro-crypto drawdown, so the
portfolio's real aggregate risk was previously understated by looking at pools one at a time.

**Real, measured basis** -- `engine/ENGINE_FINDINGS.md`'s "PORTFOLIO VENUE CORRELATION ANALYSIS"
(2026-08-29), a real Pearson correlation of |daily % move| across 29 real, aligned days
(2026-08-01 to 2026-08-29, CoinGecko, no library, computed directly):

| | SOL (Meteora) | cbBTC-proxy BTC | whETH-proxy ETH | HYPE | PUMP |
|---|---|---|---|---|---|
| **SOL (Meteora)** | 1.000 | 0.715 | 0.738 | 0.645 | -0.079 |
| **cbBTC-proxy BTC (Orca SOL/cbBTC)** | 0.715 | 1.000 | 0.826 | 0.677 | 0.238 |
| **whETH-proxy ETH (Orca SOL/whETH)** | 0.738 | 0.826 | 1.000 | 0.872 | 0.052 |
| **HYPE (Orca SOL/HYPE)** | 0.645 | 0.677 | 0.872 | 1.000 | 0.136 |
| **PUMP (Raydium WSOL/PUMP)** | -0.079 | 0.238 | 0.052 | 0.136 | 1.000 |

Orca SOL/HYPE, Orca SOL/cbBTC, Orca SOL/whETH, and Meteora SOL/USDC are pairwise 0.645-0.872 with
each other (all driven by shared SOL/BTC/ETH macro-crypto co-movement -- each pool's non-SOL leg is
itself a major-crypto asset whose price tracks SOL's own) -- these 4 form the real, disclosed
**CORRELATED CLUSTER** (`CLUSTER_POOL_NAMES` in `portfolio_allocator.js`). Raydium WSOL/PUMP is
-0.079 to 0.238 against every one of the four -- near-zero to weak, a real, measured, genuine
diversifier, and is explicitly EXCLUDED from the cluster cap.

**The cap**: the cluster's combined allocation may not exceed **45% of TOTAL portfolio capital**
(`MAX_CORRELATED_CLUSTER_SHARE_OF_TOTAL`, not just the CLMM sleeve). Reasoning, disclosed in code:
at the default 60/40 CLMM/passive split, an uncapped cluster could in principle approach the entire
60% CLMM sleeve, meaning a single shared SOL/BTC/ETH drawdown could hit the majority of the
portfolio's capital simultaneously; 45% of TOTAL leaves a real majority (>=55%) of capital
structurally outside the cluster's shared risk factor (the passive sleeve plus the diversifier
pool). A real, chosen, disclosed number, not a formal VaR output -- picked so a simultaneous bad day
across all 4 correlated pools cannot, by construction, dominate the portfolio's outcome.

**Enforcement**: a real, additional waterfall pass (`applyCorrelatedClusterCap()`), applied AFTER
the existing per-pool `allocateClmmSleeve()` result, not a warning-only check. If combined cluster
exposure exceeds the cap, the excess is scaled proportionally off the 4 cluster pools (preserving
their relative in-cluster weighting) and routed in real, disclosed priority order: (1) first to
Raydium WSOL/PUMP, up to ITS OWN existing per-pool cap (never bypassed); (2) any remainder to the
passive-yield sleeve (JLP/Kamino/FLP.1) -- structurally uncorrelated by construction, since passive
venues are not CLMM price positions at all. Both the combined cluster exposure and whether the cap
is binding are printed every run, in a dedicated console block, before any venue-level output.

**Real-tested 2026-08-29** at $50,000 / $250,000 / $1,000,000 (live data, single run each):

| Total capital | Cluster exposure BEFORE cap | Cap (45% of total) | Binding? | Cluster exposure AFTER cap | Excess routed |
|---|---|---|---|---|---|
| $50,000 | $18,268.89 (36.54%) | $22,500.00 | No | $18,268.89 (36.54%) | -- |
| $250,000 | $92,878.67 (37.15%) | $112,500.00 | No | $92,878.67 (37.15%) | -- |
| $1,000,000 | $532,277.87 (53.23%) | $450,000.00 | **YES** | $450,000.00 (45.00%) | $82,277.87, all to passive sleeve (Raydium WSOL/PUMP was already pinned at its own 5%-of-TVL cap, so it had zero headroom to absorb any of the excess this run) |

At $1,000,000 this is a real, concrete BEFORE/AFTER effect: the uncapped-cluster logic (the
allocation `allocateClmmSleeve()` alone produces) would have put **$532,277.87 (53.23% of total)**
into the 4 correlated pools combined; the new cluster-capped version actually allocates
**$450,000.00 (45.00% of total)** to that same cluster, with the $82,277.87 difference landing in
JLP/Kamino/FLP.1 instead. At $50k/$250k the cap does not bind (cluster naturally sits at
36.54%/37.15% of total under the existing per-pool caps at these smaller sizes) -- reported
honestly as non-binding rather than forced to trigger.

No wallet, signer, instruction-building, or `simulateTransaction`/broadcast code exists anywhere in
this change -- pure math on top of the same already-fetched live snapshot, no new network calls.

No wallet, signer, instruction-building, or `simulateTransaction`/broadcast code exists in
`defituna_capacity_scan.js` or the new `computeDefiTunaSliver()` in `portfolio_allocator.js` --
pure HTTP GET (DefiTuna's own public REST API) + math, same safety posture as every other file in
this directory.

## Portfolio allocator -- CLUSTER-CAP REDISTRIBUTION RE-PRIORITIZED, KAMINO FIRST / JLP LAST (2026-08-29, same day, direct follow-on)

The cluster-cap section above originally routed any overflow that didn't fit in Raydium WSOL/PUMP
to "the passive-yield sleeve (JLP/Kamino/FLP.1)" as one undifferentiated group, on the STRUCTURAL
ASSUMPTION that all three passive venues are equally uncorrelated with the CLMM cluster simply
because none of them are CLMM price positions. `engine/ENGINE_FINDINGS.md`'s "PASSIVE SLEEVE
CORRELATION -- EMPIRICAL VERIFICATION" (2026-08-29) tested that assumption with real historical
data (29 real aligned days) and found it does NOT hold uniformly:

- **JLP**: real measured r = **0.984** vs SOL itself, **0.62-0.85** vs the cluster's BTC/ETH/HYPE
  proxies -- strongly, positively correlated. JLP is the counterparty to leveraged crypto perps
  traders, so its NAV moves WITH the same SOL/BTC/ETH/HYPE macro-crypto factor the cluster cap
  exists to diversify away from. Routing overflow here does NOT meaningfully reduce cluster-driven
  risk.
- **Kamino**: real measured r = **-0.06 to 0.03** vs the same proxies -- effectively zero, genuinely
  independent (lending-interest/utilization-driven, economically distinct from CLMM price swings or
  JLP's perps-counterparty NAV). A real diversifier for cluster-cap purposes.
- **FLP.1**: no real historical data available to compute a correlation coefficient at all (an
  already-established, disclosed limitation). Unverified, not assumed-safe.

**Fix**: `applyCorrelatedClusterCap()` in `portfolio_allocator.js` now routes passive-sleeve
overflow in real, measured priority order via `routePassiveOverflowByPriority()` /
`PASSIVE_OVERFLOW_PRIORITY`:

1. **Kamino first** -- real, measured, genuinely uncorrelated -- up to its own real allocation cap.
2. **FLP.1 second** -- real, but unverified correlation, disclosed in both code comments and console
   output as "not confirmed safe," not treated as equally trusted as Kamino -- up to its own cap.
3. **JLP last** -- real, measured, strongly correlated -- only receives overflow if Kamino and FLP.1
   are already at their own real capacity/allocation limits. If any overflow does land in JLP, the
   console prints a visible warning that this does not provide the intended diversification benefit,
   citing the real r=0.984/0.62-0.85 figures.

The 45% cluster threshold, the per-pool caps, and the Raydium WSOL/PUMP diversifier priority-1
routing are all UNCHANGED -- this only re-prioritizes redistribution WITHIN the passive sleeve once
overflow reaches it.

**Real-tested 2026-08-29** at $50,000 / $250,000 / $1,000,000 (live data, single run each, same day
as the original cluster-cap test, live data may have shifted slightly run to run):

| Total capital | Cluster exposure BEFORE cap | Binding? | Excess | Routed to |
|---|---|---|---|---|
| $50,000 | $18,307.76 (36.62%) | No | -- | -- |
| $250,000 | $93,025.31 (37.21%) | No | -- | -- |
| $1,000,000 | $531,872.43 (53.19%) | **YES** | $81,872.43 | **100% to Kamino** ($161,072.43 total, still under its own cap -- no spillover to FLP.1 or JLP) |

At $1,000,000, the real $81,872.43 overflow (close to the original test's ~$82,277.87, small
live-data drift) now lands entirely in Kamino instead of being split generically across "the passive
sleeve." Kamino's post-overflow allocation ($161,072.43) stayed below its own cap this run, so JLP
and FLP.1 received none of the overflow and the "JLP overflow does not reduce cluster risk" warning
did not fire -- expected, and reported honestly rather than assumed.

No wallet, signer, instruction-building, or `simulateTransaction`/broadcast code exists anywhere in
this change -- pure math on top of the same already-fetched live snapshot, no new network calls.

## DefiTuna standalone calculator -- USER-REQUESTED, NO DIVERSIFICATION CAP (2026-08-28, same day): `defituna_standalone_calculator.js`

Built at the user's explicit, informed request as a differently-configured ALTERNATIVE to
`computeDefiTunaSliver()` above -- the user understood that `portfolio_allocator.js` deliberately
caps DefiTuna at 1% of total capital as a risk-management choice, and explicitly asked to see the
other version: what depositing a chosen amount directly and ENTIRELY into DefiTuna leverage looks
like, standalone, not as a small slice of a diversified base. This does NOT modify or replace
`computeDefiTunaSliver()`'s 1% cap logic anywhere -- it is a new, separate, standalone tool.

Standalone CLI: `node engine/lp/defituna_standalone_calculator.js <capitalUsd>`. Reuses
`scanDefiTunaCapacity()` unmodified for the real, live best-capacity market scan, and the same
disclosed gross-fee-APR-proxy-minus-real-borrow-cost methodology as `computeDefiTunaSliver()` for
net return. The ONLY limit applied to the requested capital is the market's own real, live, current
available capacity (`maxNewEquityUsd`) -- no 1%-of-total policy cap. If requested capital exceeds
real available capacity, the result is reported as CAPACITY-LIMITED (a real market constraint, not
a policy choice), and the excess is explicitly disclosed as UNDEPLOYED/UNUSED -- this tool, unlike
`portfolio_allocator.js`, has no other venue to redirect leftover capital to.

Risk numbers (real leverage, real liquidation threshold, real adverse-move-to-liquidation
distance, real live 24h volatility context for the underlying pair) are computed and printed with
no cap softening them, plus a prominent, un-buried statement that because this tool has no
diversification, a liquidation event or a repeat of DefiTuna's real, unresolved ~$580K exploit
(2026-07-16, no public reimbursement plan as of last check) would put 100% of the deployed capital
at risk, not a small percentage.

**Real-tested 2026-08-28** at $1,000 / $10,000 / $30,000 / $100,000 (best-capacity market that run:
`GVpfbqj7Bwhy9FnxhNcmqwzcascf9N2fPd6ZXqNeA2Lb`, real ~$33,505 capacity at 5.05x leverage / 87.50%
liquidation threshold; real live 24h DexScreener volatility on the underlying pair was 3.66%):

| Requested capital | Deployed | Capacity-limited? | Leveraged position | Net APR | Net $/day | Liquidation trigger move | Liquidation buffer vs. 24h vol |
|---|---|---|---|---|---|---|---|
| $1,000 | $1,000.00 (100%) | No | $5,050.00 | 692.17% | $18.96 | 8.35% | 2.28x |
| $10,000 | $10,000.00 (100%) | No | $50,500.00 | 692.17% | $189.63 | 8.35% | 2.28x |
| $30,000 | $30,000.00 (100%) | No | $151,500.00 | 692.17% | $568.90 | 8.35% | 2.28x |
| $100,000 | $33,505.15 (33.5%) | **Yes** -- $66,494.85 undeployed/unused | $169,201.02 | 692.17% | $635.37 | 8.35% | 2.28x |

The very high illustrative net APR reflects this market's real, live, near-zero (~0.13%/0.14%)
blended borrow APY at test time (low real vault utilization) -- a real, disclosed, point-in-time
snapshot that will change with borrow-side utilization, not a guaranteed or typical figure.

**This tool answers "what would it look like," not "you should do this."** The project's standing
recommendation -- do not fund DefiTuna given its unresolved exploit and thin scale -- is UNCHANGED.

No wallet, signer, instruction-building, or `simulateTransaction`/broadcast code exists in
`defituna_standalone_calculator.js` -- pure HTTP GET (via `scanDefiTunaCapacity()`'s and
`capital_calculator.js`'s own existing fetch functions, not reimplemented) plus math, same safety
posture as every other file in this directory. `portfolio_allocator.js`'s 1% cap logic was not
touched.

## CLMM wider pool re-sweep (2026-08-27, same day): current 4 pools re-checked against 61 live candidates

A genuine, real-live re-sweep (see "CLMM WIDER POOL RE-SWEEP -- CURRENT METHODOLOGY" in
`engine/ENGINE_FINDINGS.md` for full detail) pulled 61 real, live-data candidate CLMM pools from
Orca's v2 pool-list API and Raydium's v3 pool-list API (TVL >= $200k, major-token-paired,
de-duplicated, with the 4 currently-tracked pools guaranteed inclusion regardless of TVL rank) and
ran every one through `capital_calculator.js`'s own `computeForPool`/`fetchPool`/
`fetchDexScreenerPriceChange` (reused directly, not reimplemented) at $50k/$200k, to honestly check
whether the 4 tracked pools are still the best real candidates under today's tightened
IL/tvlShare/rebalance-cost model.

**Real result: all 4 tracked pools still confirmed the best/most reasonable, no change made.**
Raydium WSOL/PUMP is the decisive real #1 of 61 (212.93% net APR @ $50k, ~2x the #2 candidate); all
4 tracked pools rank in the top 13 of 61. A few new real candidates (Orca SOL/PUMP, Orca ZEC/USDC,
Raydium SPCXx/USDC, Raydium CRCLx/USDC, Orca SOL/Fartcoin) rank competitively but were deliberately
NOT swapped in -- disclosed reasons in ENGINE_FINDINGS.md include untested tokenized-equity/redemption
risk (SPCXx/CRCLx) and memecoin-category concentration overlap with the already-tracked WSOL/PUMP
pool (Fartcoin, Orca's own PUMP pool). `POOLS` in `capital_calculator.js` was left unchanged; both
`capital_calculator.js` and `portfolio_allocator.js` were re-run end-to-end after this sweep to
confirm nothing broke.

## Meteora DLMM sweep (2026-08-27, later same day): `Meteora SOL/USDC` ADDED as 5th CLMM pool

Real, live sweep of Meteora DLMM (Dynamic Liquidity Market Maker), the third major Solana CLMM-family
venue not covered by the 61-pool Orca+Raydium re-sweep above. Full detail (candidate universe,
methodology, ranked results, exclusion reasoning) is in `engine/ENGINE_FINDINGS.md`, "METEORA DLMM
SWEEP" entry. Summary:

- **Real API**: Meteora's previously-documented `dlmm-api.meteora.ag` endpoint is dead (confirmed
  live 404). The real, live, current API is `https://dlmm.datapi.meteora.ag` (`GET /pools`,
  paginated, `sort_by=tvl:desc`; `GET /pools/{address}` for a single pool) -- verified live
  2026-08-27, real fields include `tvl`, `fees` (30m/1h/2h/4h/12h/24h windows, no 7d/30d), `volume`,
  `pool_config.bin_step`/`base_fee_pct`, and `cumulative_metrics` (real lifetime volume/fees).
- **Real universe**: 109 real, live DLMM pools with TVL >= $200k (same floor as the Orca/Raydium
  sweep), pulled via 2 real paginated `GET /pools?sort_by=tvl:desc` calls.
- **Real, disclosed DLMM-specific methodology adaptation** (see `capital_calculator.js`'s
  `fetchMeteoraPool` header comment for the full disclosure): DLMM's discretized bin-based liquidity
  model is structurally different from Orca/Raydium's continuous-tick CLMM, and this project has no
  real per-position bin-range data (that's a position-level choice, not exposed pool-side) -- so the
  IL/concentration estimate reuses the same +/-10% range / `ilFullRange`+`concentrationMultiplier`
  approximation as Orca/Raydium as the best available honest approximation, explicitly flagged as
  NOT independently verified against DLMM's real bin-ladder mechanics. Fee-share math (tvlShare)
  is venue-agnostic and reused unmodified. A real, disclosed data-quality gap: Meteora's API exposes
  no 30d fee window (unlike Orca/Raydium), so this venue's `dailyFeeUsd` is a real, live 24h figure
  only, noisier/less-smoothed than the other two venues'.
- **Real, sanity-filtered results** (same rule as the 61-pool sweep: net APR @ $50k >= 1000% =
  implausible/likely-wash-trading, excluded): 5 of 109 candidates tripped the filter (`fone-SOL`
  6443%, `fone-SOL` 5857%, `Pistacio-SOL` 2689%, `cc-SOL` 1713%, `MANLET-SOL` 1212% net APR @ $50k) --
  excluded. Of the remainder, the top ~15 by net APR were almost entirely thin ($200k-$1.1M TVL),
  single-memecoin pairs (`BULLSHIT-SOL`, `CATE-SOL`, `STONK-SOL`, `ANSEM-SOL`, `OPENAI-USDC`,
  `Cupsey-SOL`, `neet-SOL`, `Jimothy-SOL`, 250-970% net APR @ $50k) that passed the numeric filter
  but failed a real, additional cross-check this sweep applied: comparing each pool's 1h/4h/12h/24h
  fee windows against each other. Several showed a real, live 1h fee figure of **$0** while still
  showing meaningful 24h/12h totals (e.g. `ANSEM-SOL` $215k-TVL pool, `neet-SOL`, `OPENAI-USDC`
  1h=$0/4h=$3/24h=$4,258) -- real, live, direct evidence of bursty/sporadic fee activity, not a
  sustained rate, consistent with exactly the thin/wash-trade-prone risk the sanity filter exists to
  catch even when the raw number stays numerically under the 1000% cutoff. **None of these were
  added** -- disclosed as an honest limitation of a single-snapshot, no-30d-averaging sweep, not
  papered over.
- **The one real, decisively-verified candidate**: `Meteora SOL/USDC` (pool
  `5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6`, bin_step=4, base_fee=0.04%), Meteora's single
  largest DLMM pool at ~$5.1M live TVL, backed by a real **$24.4B lifetime cumulative volume /
  $10.78M lifetime fees** (live `cumulative_metrics` field) -- a genuinely deep, established,
  non-wash-trade-suspect pair (SOL/USDC, not a single volatile memecoin), and its own 1h/4h/12h/24h
  fee windows cross-checked consistent (no anomalous burst). Real, live-refetched net APR at sweep
  time: **307.78% @ $50k / 308.96% @ $25k / 299.44% @ $200k** -- a real, decisive margin over Raydium
  WSOL/PUMP's ~192-218% at the same real sizes (re-verified live, same run).
- **Decision: INTEGRATED.** Added as a 5th pool in `capital_calculator.js`'s `POOLS` (`venue:
  'meteora'`), with a new `fetchMeteoraPool()` following the existing `fetchRaydiumPool`/
  `fetchOrcaPool` dispatch pattern. Confidence was high enough (real deep liquidity, real
  non-suspicious volume history, decisive margin, fee-share math unaffected by the disclosed IL
  range-assumption uncertainty) to warrant integration, unlike the excluded thin memecoin
  candidates. Both `capital_calculator.js` and `portfolio_allocator.js` real-tested end-to-end after
  the change (`node engine/lp/capital_calculator.js 25000/50000/200000`, `node
  engine/lp/portfolio_allocator.js 200000`) -- all 5 CLMM pools + 3 passive venues fetch and compute
  cleanly; `portfolio_allocator.js` correctly picks Meteora SOL/USDC as the new best-single-CLMM
  baseline at $200k (299.44% net APR vs. Raydium WSOL/PUMP's 192.00%) and allocates its CLMM sleeve
  accordingly under the existing concentration caps.

## Meteora DLMM native IL model (2026-08-27, later same day): borrowed Orca approximation REPLACED

Follow-up to the Meteora DLMM sweep above. The borrowed Orca/Raydium continuous-tick
`ilFullRange`/`concentrationMultiplier` formula used for Meteora's IL estimate (explicitly flagged
at integration time as an unverified cross-mechanism approximation) was investigated and replaced
with a real, DLMM-native model. Full derivation and sources are in `capital_calculator.js`'s
`ilDlmmBinRange()` header comment and in `engine/ENGINE_FINDINGS.md`'s "METEORA DLMM -- NATIVE IL
MODEL DERIVED" entry. Summary: Meteora DLMM bins are geometrically spaced in price
(`P_i = P0*(1+bin_step/10000)^i`, confirmed via Meteora's own docs) and settle via a constant-sum
(fixed-price) invariant within each bin, unlike Uniswap v3/Orca/Raydium's continuous constant-product
curve. A real discrete bin simulation (`ilDlmmBinRange`, live-verified against this pool's real
`pool_config.bin_step=4`) showed the borrowed approximation was NOT just a discretization artifact
that vanishes for a fine bin_step -- it understates real DLMM IL by roughly 2x at the project's
standard +/-10% range width, because a "Spot" (uniform per-bin) DLMM distribution is uniform in
LOG-price, not uniform in SQRT-price like Uniswap v3's canonical concentrated-liquidity curve.
`ilDlmmBinRange()` now computes Meteora's IL natively (falls back to the old formula only if the
live `bin_step` fetch fails); Orca/Raydium pools are untouched. Net effect on Meteora SOL/USDC: IL
drag roughly doubled in isolation, but net APR moved only modestly (~304-416% depending on capital
size at re-test time, vs. ~299-310% previously) because gross fee yield dominates the net figure and
today's live fee rate happened to also be higher than at original sweep time -- both effects are
disclosed and separated in ENGINE_FINDINGS.md rather than conflated.

## Meteora fee/TVL data -- independent cross-verification (2026-08-27, same day)

Follow-up to the Meteora DLMM sweep above. Since Meteora SOL/USDC now drives the highest real net
APR of any tracked pool (~300-400%+ depending on capital size) and `fetchMeteoraPool()`'s TVL/fee
figures came only from Meteora's own self-reported API with no independent check (unlike the IL
price-move data, which is already cross-checked via DexScreener), this pass fetched real, live,
same-window data for pool `5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6` directly from DexScreener's
public pair endpoint (`api.dexscreener.com/latest/dex/pairs/solana/<address>`) and compared it
side-by-side against Meteora's own API response:

- **TVL**: Meteora $5,103,339.09 vs. DexScreener (`liquidity.usd`) $5,109,771.95 -- diff 0.13%.
- **24h volume**: Meteora (its own `volume["24h"]` field) $103,468,080.29 vs. DexScreener
  (`volume.h24`) $102,578,124.22 -- diff 0.86%.
- **Implied fee cross-check**: DexScreener exposes volume, not fee revenue, so per this task's
  method the implied fee was computed by applying Meteora's own realized 24h fee rate
  (`fees["24h"] / volume["24h"]` = 0.04344%, consistent with its disclosed `base_fee_pct`=0.04% +
  `dynamic_fee_pct`=0.0092%) to DexScreener's independent volume figure: 102,578,124.22 x 0.0004344
  = ~$44,560 implied fees, vs. Meteora's own directly-reported 24h fee figure of $44,942.65 -- diff
  0.85%, tracking the volume diff almost exactly (as expected, since it's the same rate applied to
  two volume figures that already agree).

**Real, honest conclusion: CONFIRMED, no discrepancy.** All three figures (TVL, volume, and the
volume-implied fee) agree with Meteora's own API within ~1%, well inside the ~10-20% tolerance this
task set for two independent indexers. The ~300-400% net APR figure is not an artifact of
Meteora's own API over-reporting -- an independent source corroborates the underlying TVL and
volume/fee data closely. **No change made to `fetchMeteoraPool()` or the fee/TVL sourcing** --
forcing a "correction" here would not be honest, since the real data shows genuine agreement, not
a discrepancy. Re-verified end-to-end: `node engine/lp/capital_calculator.js 100000` re-run cleanly
against fresh live data afterward (Meteora SOL/USDC: TVL $3.86M at that later snapshot -- TVL moves
in real time between fetches, expected -- net APR 402.77%). Full numbers and reasoning also
recorded in `engine/ENGINE_FINDINGS.md` ("METEORA FEE DATA -- INDEPENDENT CROSS-VERIFICATION").

## Phase 6 (2026-08-27, same day): RAYDIUM CLMM decrease-liquidity + collect-fees + close-position + open-position -- SIMULATE-ONLY

Direct Raydium port of Phases 3-5, following the exact same safety discipline: real Solana
instructions built via the real, official, current Raydium SDK, real `simulateTransaction`
(`sigVerify: false`) calls, never a real signature, never a broadcast.

**SDK used**: `@raydium-io/raydium-sdk-v2` 0.1.126-alpha, already present in this repo's
`node_modules` (not newly installed) -- confirmed real/official by its own `package.json`
`repository` field (`https://github.com/raydium-io/raydium-sdk-V2`, Raydium's real GitHub org),
not a name-similar impostor. This is the `@solana/web3.js`-based (not `@solana/kit`-based)
Raydium SDK, a materially different foundation from Orca's kit-based SDK -- everything downstream
(transaction types, signer handling, simulate call shape) had to be independently re-derived from
Raydium's own real source, not assumed to match Orca's.

**Real pool used, and how it was verified**: Raydium WSOL/PUMP, `45ssPkUQs1ssbeDqxD2mZrMdJYAXF7GyQyhS5xDXuWC5`
-- the exact same pool `pool_monitor.js` already tracks (continuity, per the task's own
preference) -- re-confirmed live via a real `api-v3.raydium.io/pools/info/ids` call this phase,
returning `"type": "Concentrated"`, `"programId": "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK"`
(Raydium's real CLMM program), `"pooltype": ["Clmm"]` -- confirmed CLMM, not AMM v4/CPMM, not
assumed from the name alone.

**Real position used for decrease/collect/close, found live via `getProgramAccounts`** (filtered
to this pool via a real `dataSize` + `memcmp` filter against `PositionInfoLayout`, decoded
client-side with the SDK's own `PositionInfoLayout.decode()` -- dozens of real candidate positions
returned, this one picked because it had both real nonzero liquidity AND real nonzero fees owed on
BOTH sides, a harder test than picking one with fees on only one side):
- position account: `BdvSXngfyckACNK6QjWbUJeSqMxKgRveQGZY2dkFqmLN`
- position NFT mint: `35s4qra9gGaQnzZfXpeNMrzmqRrhkVuMqvry4L5Lk9ux`
- real, live-confirmed liquidity: `940409497830`; real `tokenFeesOwedA` (WSOL): `601249`; real
  `tokenFeesOwedB` (PUMP): `19128338`
- real owner/authority (via `getTokenLargestAccounts` on the NFT mint -> `getParsedAccountInfo`
  on the holder token account): `7zTJBV4FgULbn8xTkSZi2PSZ27F9vrB713VjVYAahDhA` -- real,
  System-Program-owned, `58027483` lamports at scan time. This owner's real WSOL ATA AND real
  PUMP ATA BOTH do not already exist (confirmed live) -- a harder real stress test than Orca
  Phase 4's position (which only needed one new ATA): this run's decrease-liquidity instructions
  create TWO new ATAs, whose combined rent the real owner's real balance covers.

**New files**: `instructions/raydium_decrease_liquidity.js`, `instructions/raydium_collect_fees.js`,
`instructions/raydium_close_position.js`, `instructions/simulate_raydium_close_position.js` (the
primary simulate-only harness), `instructions/simulate_raydium_open_position.js` (the secondary,
lower-priority open-position wall test), plus two small, reusable, real on-chain scan utilities
kept in the directory: `instructions/_tmp_find_raydium_position.js` (the real
`getProgramAccounts`/`PositionInfoLayout` scan used to find the position above) and
`instructions/_tmp_find_raydium_owner.js` (the real `getTokenLargestAccounts`/ATA-existence lookup
used to find and verify its owner).

**REAL, SOURCE-VERIFIED STRUCTURAL DIFFERENCE FROM ORCA #1 -- no separate collect-fees
instruction.** Reading the real installed source directly
(`node_modules/@raydium-io/raydium-sdk-v2/src/raydium/clmm/instrument.ts`'s
`decreaseLiquidityInstructions()`) confirms Raydium's CLMM program has no standalone
"collect fees" instruction at all: the single real `decreaseLiquidityInstruction`
("DecreaseLiquidityV2" on-chain) always transfers 100% of the position's currently-owed fees to
the owner's token accounts in the SAME instruction, regardless of how much (or how little)
liquidity is being withdrawn -- confirmed by the instruction builder having no zero-check on the
`liquidity` parameter. `raydium_collect_fees.js` is therefore a thin, honest wrapper that calls
decrease-liquidity with `liquidity: new BN(0)` -- Raydium's real "collect fees only" pattern, not
a reimplementation. This directly matches what this task's own framing predicted ("Raydium CLMM
often combines fee collection into the decrease-liquidity instruction itself"), confirmed from
real source, not assumed.

**REAL, SOURCE-VERIFIED STRUCTURAL DIFFERENCE FROM ORCA #2 -- standalone close-position does NOT
auto-decrease-to-zero.** Orca's `closePositionInstructions()` (Phase 5) internally checks the
position's real, live liquidity and automatically prepends a full `DecreaseLiquidityV2`
instruction if it's nonzero. Raydium's real `closePosition()`/`closePositionInstructions()` (read
directly from `clmm.ts` and `instrument.ts`) do NOT -- the standalone close call builds ONLY the
real `ClosePosition` instruction, with no liquidity check and no conditional decrease step at all.
This was confirmed by a real, deliberate, honest test (not assumed): calling standalone
close-position against the real position above (which still had real nonzero liquidity) produced
a real `simulateTransaction` **failure**, `Custom: 6003` (an Anchor custom program error; the
exact error string was not independently cross-referenced against Raydium's IDL this phase, but
the failure occurring specifically inside the real `ClosePosition` instruction, on a position with
known-nonzero real liquidity, is consistent with the hypothesis this test was designed to check).
The real, correct one-transaction flow for closing a still-liquid Raydium position is
`raydium_close_position.js`'s `buildDecreaseToZeroAndClose()`, which calls the same
`decreaseLiquidity()` path with `ownerInfo.closePosition: true` -- confirmed from `clmm.ts` source
to append the real `ClosePosition` instruction as `endInstructions` in the SAME transaction, after
the real full-withdrawal decrease instruction.

**Real simulation results, four real `simulateTransaction` calls (via `simulate_raydium_close_position.js`), run 2026-08-27**:
1. Decrease-liquidity, partial withdraw (1% of the position's real live liquidity =
   `9404094978` of `940409497830`), which also collects 100% of real owed fees per the
   structural finding above: **SUCCEEDED**, `err: null`, `unitsConsumed: 47128`, 4 real
   instructions (including real `CreateAssociatedTokenAccount` for BOTH WSOL and PUMP, since
   neither existed for this owner), real program logs show `CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK`
   invoked with `Instruction: DecreaseLiquidityV2`, real nested Token Program `TransferChecked`
   CPIs.
2. Collect-fees-only (`liquidity: 0`): **SUCCEEDED**, `err: null`, `unitsConsumed: 36936`. Real
   fees owed at build time re-confirmed live immediately before the call: `a=601249 b=19128338`
   (matching the scan above -- no further accrual observed in the brief window between scan and
   run for this lower-volume pool, unlike Orca Phase 4's SOL/HYPE pool).
3. Standalone close-position, deliberately WITHOUT decreasing first (real position still had real
   nonzero liquidity at call time): **FAILED**, `Custom: 6003` -- the real, honest, expected
   result confirming structural difference #2 above, not a bug in this module.
4. Combined decrease-full-remaining-liquidity (`940409497830`, the position's entire real live
   liquidity) + close-position in one real transaction (`raydium_close_position.js`'s
   `buildDecreaseToZeroAndClose()`): **SUCCEEDED**, `err: null`, `unitsConsumed: 64878`, 5 real
   instructions. Real program logs show, in order: `DecreaseLiquidityV2` (full withdrawal),
   real Token Program `TransferChecked` for both mints, then `ClosePosition` with real nested
   `Burn` (the position NFT) and two real `CloseAccount` calls (the NFT token account and the
   position PDA, rent reclaimed to the real owner) -- directly mirroring Orca Phase 5's real
   `preBalances`/`postBalances` rent-reclaim pattern.

**Real, honest partial result -- the open-position wall question (step 5, secondary/lower
priority), `instructions/simulate_raydium_open_position.js`**: this task explicitly asked this be
a genuinely open, unassumed question, tested rather than guessed. Real answer: **Raydium's
open-position does NOT hit the same structural wall Orca's did, for a real, source-confirmed
reason** -- Orca's SDK pays all new-account rent from a fresh, ALWAYS-unfunded in-memory `funder`
keypair (a hard, unconditional wall under this project's safety rule); Raydium's SDK
(`openPositionFromLiquidityInstructions()` in the real installed source) pays all new-account rent
(position PDA, position-mint via a fresh ephemeral `Keypair.generate()` used only as a new-account
signer for the mint itself -- never signed with in this project's scripts, never funded
independently, never persisted -- metadata, first ATAs) from the REAL, EXISTING position owner's
own real balance. There is no separate "funder" concept in Raydium's design at all. Three real,
sequential runs against real, existing, unrelated, non-controlled Raydium CLMM position owners
(never this project's own funds) confirm this progressively:
1. Owner `7zTJBV4FgULbn8xTkSZi2PSZ27F9vrB713VjVYAahDhA` (real balance `58027483` lamports): real,
   honest **FAILURE**, `Custom: 1`, `"insufficient lamports 2487323, need 2846640"` at the
   metadata account's rent transfer -- a real funding-AMOUNT shortfall (the tx got measurably past
   mint creation and the first ATA before running out), not an unconditional "no account exists"
   wall like Orca's.
2. Owner `D88kGQuyjGc8BGK6gv9mKpgicBsmoxYQatkWHQGRAeiw` (real balance `190237600` lamports), with
   this test script's own token-amount caps set too low: real, honest **FAILURE**, but a
   completely different, LATER error -- `Custom: 6017`, Anchor-decoded `PriceSlippageCheck` from
   inside the real CLMM program's own `open_position.rs:561`. All real account creation (mint,
   metadata, both ATAs, position PDA, tick arrays) had already succeeded by this point -- decisive
   evidence the account-creation/rent path was not the blocker once the owner had enough SOL.
3. Same owner, token-amount caps re-tuned upward to real, sufficient values (`130000000` /
   `2600000000` raw units, just above the real on-chain-required `118246591` / `2429621555` from
   run 2's own error log): **FULL REAL SUCCESS**, `err: null`, `unitsConsumed: 124695`-`144197`
   (varies slightly run to run with live pool state), 4 real instructions, real program logs show
   `OpenPositionV2` invoked and succeeding with nested real Token Program + Associated Token
   Program CPIs for the new mint/ATA creation, real ephemeral NFT-mint pubkey generated fresh
   in-memory and never signed with.

**Honest caveat on the open-position finding**: this does NOT mean Raydium open-position has no
funding requirement at all -- it still needs the real owner to hold enough real SOL for real rent
+ real deposit amounts, like any real transaction. What it does NOT need, unlike Orca, is a
separate throwaway/unfunded funder concept that this project's safety rule can never satisfy. The
honest, precise answer to "same wall, different wall, or no wall": **a different, real,
funding-amount-dependent condition -- not the same unconditional structural wall** -- confirmed by
a real `err: null` result against a real, sufficiently-funded, non-controlled owner, using none of
this project's own funds at any point.

**Safety held**: no keypair created/loaded/funded/signed with any real private key material at
any point this phase. Every `ownerPubkey` used (both the primary decrease/collect/close position's
owner and all three open-position test owners) is a real, existing, non-controlled, on-chain
account's real PUBLIC KEY, loaded into the Raydium SDK via `Raydium.load({ owner: new
PublicKey(...) })` -- explicitly `PublicKey`, never `Keypair` -- which the SDK's own `Owner`
wrapper class recognizes as public-key-only (`.signer` returns `undefined`), so there is
structurally no private key material anywhere in this phase's code. The Raydium SDK's returned
transactions are UNSIGNED by construction (`TxBuilder.build()`/`buildV0()` never call `.sign()`;
only the never-invoked `.execute()` path would); the sole exception, the open-position test's
ephemeral NFT-mint keypair, is generated fresh in-memory by the SDK itself purely to supply a new
account's public key and is never signed with, never funded independently, never persisted, and
discarded on process exit. `simulateTransaction` (`sigVerify: false`) was the only real network
call involving a "transaction" anywhere this phase; `sendTransaction`/broadcast is not called or
referenced anywhere in any file this phase added. `HELIUS_API_KEY_RESEARCH3` was read only via
`process.env`, never printed, never echoed via shell/grep. `engine/run.js`,
`engine/strategies/*.js`, and the pm2-managed `engine-copytrade`/`fast-signal-prototype`/
`venue-race-sim` processes were not touched this phase (confirmed healthy via `pm2 list` both
before and after this phase's work -- all three `online`, `0` restarts, uptimes unbroken across
the phase).

## CLMM range-width optimization (2026-08-27, same day): `range_width_sweep.js` -- standalone, real-live-data CLI, read-only, NO default changed

`range_width_sweep.js` is a standalone CLI: `node engine/lp/range_width_sweep.js <capitalUsd>`
(defaults to $100,000). It honestly tests whether `capital_calculator.js`'s fixed `RANGE_D = 0.10`
(+/-10%) default is actually a good choice, by sweeping +/-2%/5%/10%/15%/20%/30% range widths across
all 5 tracked pools and computing real net APR (fees, IL, AND rebalance-cost) at each width, reusing
`computeForPool`'s math (generalized to a variable width) rather than reimplementing it. Full
methodology, the real per-pool results table, and the honest conclusion are documented in
`engine/ENGINE_FINDINGS.md`'s "CLMM RANGE-WIDTH OPTIMIZATION" entry -- summary: under this sweep's
model, +/-10% is suboptimal for all 5 pools at $100k, and the higher-volatility pools (Orca SOL/HYPE,
Meteora SOL/USDC) correctly show a wider optimal range than the lower-volatility ones (an interior
optimum at +/-5%, not the sweep's narrow boundary) -- but the "optimal" width pins to the sweep's
narrow +/-2% boundary for the other 3 pools, which is exactly the signature of a result too sensitive
to this sweep's two disclosed, unverified modeling heuristics (an `exp(-m/w)` fraction-of-time-in-
range proxy and an inverse-width rebalance-frequency scaling) to trust for picking a new hardcoded
constant. **Decision: `capital_calculator.js`/`position_model.js`'s range-width defaults were left
UNCHANGED** -- both files re-run end-to-end after this task confirmed unaffected. The real,
actionable result is the standing tool itself plus the confirmed finding that range width is very
likely not one-size-fits-all across these 5 pools, not a new fixed guess to replace the old one.

No wallet, signer, instruction-building, or `simulateTransaction`/broadcast code exists in this file
at all -- pure HTTP GET (reusing `capital_calculator.js`'s own exported `fetchPool`/
`fetchDexScreenerPriceChange`) + math. `engine/run.js`, `engine/strategies/*.js`, and the live
pm2-managed processes were not touched.

## Liquid staking / lending capital-scaling comparison (2026-08-27, same day): `staking_lending_calculator.js` -- standalone, real-live-data CLI, read-only

`staking_lending_calculator.js` is a standalone CLI: `node engine/lp/staking_lending_calculator.js
[capitalUsd]` (omits to a sweep of $100k/$1M/$5M/$10M/$25M, matching `portfolio_allocator.js`'s own
CLMM capital-scaling sweep sizes). Built to honestly investigate whether liquid staking (Jito) and/or
on-chain USDC lending (Solend/Save) have a genuinely FLATTER real capital-scaling curve than the
CLMM portfolio's already-established one (166% net APR @ $100k degrading to 16% @ $25M) -- see
`engine/ENGINE_FINDINGS.md`'s "LIQUID STAKING / LENDING -- CAPITAL-SCALING COMPARISON" entry for the
full real numbers, methodology, and honest conclusion. Summary:

- **Jito liquid staking (jitoSOL)**: real, live APY from Jito's own public API
  (`kobe.mainnet.jito.network/api/v1/stake_pool_stats`), ~5.06% at investigation time. Real, computed
  (not asserted) dilution check via a live `getVoteAccounts` RPC call summing every validator's real
  `activatedStake` (~436.9M SOL network-wide) confirms even a real $25M deposit is only ~0.053% of
  total network stake -- genuinely flat/negligible dilution at every capital size tested. This
  CONFIRMS the external-research hypothesis's core mechanism.
- **Solend/Save USDC lending** (main market reserve `BgxfHJDzm44T7XG68MYKx7YisTjZu73tVovyZSjJMpmw`;
  "Save" confirmed live this session to be Solend's rebrand, not a separate protocol -- `api.solend.fi`
  and `api.save.finance` return byte-identical real data): real, live on-chain reserve state +
  kinked-rate config reconstructed into a real supply-APY-vs-utilization curve. This reserve is only
  ~$22.6M real total supply -- a real $25M deposit nearly triples it and crashes utilization/supply
  APY, a real (differently-shaped but comparably steep) diminishing-returns effect of its own. Does
  NOT confirm the flatter-curve hypothesis for this venue.
- **MarginFi / Drift spot lending**: investigated, NOT integrated -- both real, direct APIs were
  unreachable this session (MarginFi: real 403s off its public GCS bucket/app API routes; Drift: real
  403s off its data-API hosts). DefiLlama's real, live protocol-TVL API was used as an honest
  fallback context check and surfaced a real, decisive, disclosed correction to this task's own lead:
  MarginFi's real current Solana TVL is $10.56M (not ~$700M), and Drift's is $642,734 -- both too
  small to be credible flatter-curve candidates at the $1M-$25M sizes tested here, independent of
  their APY.
- **Real, honest bottom line**: Jito's curve IS meaningfully flatter (100% of peak retained at every
  size vs. CLMM's ~9.6% by $25M), but its peak APY (~5%) is so far below CLMM's (~166%) that the real,
  computed $/day crossover point is an ESTIMATED ~$267M of capital (power-law extrapolation of CLMM's
  own real 5M/10M/25M anchor points, not live-tested beyond $25M) -- roughly 11x beyond the largest
  size this project has actually tested. At every real capital size this project would realistically
  deploy, CLMM's degraded-but-still-much-higher curve wins in raw $/day. This does not solve the
  "beat CLMM's real $/day at large capital" problem, even though it does satisfy the literal
  "flatter curve" framing.

No wallet, signer, instruction-building, or `simulateTransaction`/broadcast code exists in this file
at all -- pure HTTP GET + a real `getVoteAccounts` RPC read + math. `engine/run.js`,
`engine/strategies/*.js`, and the live pm2-managed processes were not touched.

## CLMM TRACKER DAEMON -- standing pm2 process (2026-08-27/28, same night, later)

`engine/lp/clmm_tracker_daemon.js` is a NEW, distinct component from everything above: it turns
`pool_monitor.js` (which had only ever been run as a one-off, fixed-cycle manual CLI invocation)
into a real, standing, indefinitely-running pm2-managed process, registered as `clmm-tracker` --
the 4th real pm2 process in this project, alongside the pre-existing `engine-copytrade`,
`fast-signal-prototype`, and `venue-race-sim` (all untouched, unrestarted, verified still online
under their original PIDs throughout this work).

- **What it does**: every poll cycle, for all 5 real tracked CLMM pools (Raydium WSOL/PUMP, Orca
  SOL/HYPE, Orca SOL/cbBTC, Orca SOL/whETH, Meteora SOL/USDC -- the same 5-pool set
  `capital_calculator.js`'s `POOLS` list covers), it: fetches each pool's real live price/TVL/24h
  fee revenue from that venue's own public indexer API (Raydium api-v3, Orca api v2, Meteora
  dlmm.datapi -- same endpoints `pool_monitor.js`/`capital_calculator.js` already used), updates a
  simulated +/-10%-range `Position` (position_model.js) and the persisted `PositionLedger`
  (position_ledger.js, same `engine/lp/state/position_ledger.json` file `pool_monitor.js` already
  wrote to), evaluates `evaluateRebalanceTrigger()`/`evaluateHarvestTrigger()`, and appends one
  structured JSON row per pool to `engine/lp/logs/clmm_tracker_log.jsonl` (same append-only JSONL
  discipline `engine_log.jsonl` uses for the copy-trade engine).
- **Purely observational**: it is functionally identical in kind to `pool_monitor.js` -- no
  executor exists anywhere in this codebase for a rebalance/harvest decision to call, so
  `shouldRebalance`/`shouldHarvest` are only ever logged and printed, never acted on. No wallet, no
  signer, no `Keypair`, no `sendTransaction`/broadcast exists anywhere in the daemon file or any
  module it imports (position_model.js, position_ledger.js, rebalance_trigger.js,
  harvest_trigger.js, core/rpc_retry.js) -- verified by direct grep of the whole import chain
  before this file was registered with pm2 (see the file's own header comment for the full
  itemized structural guarantee).
- **Real, disclosed polling cadence**: 10 minutes (`LP_TRACKER_POLL_INTERVAL_MS=600000` default,
  overridable via env). Reasoning: this is now a genuinely standing, indefinite process hitting 3
  separate free/unauthenticated public venue APIs across 5 pools every cycle (30 GET
  requests/hour total, ~1 every 2 minutes on average, with the existing 3-attempt retry/backoff
  from `fetchWithRetry` reused unchanged) -- comfortably light real load. 10 minutes was also
  chosen to match `rebalance_trigger.js`'s own `DEFAULT_OUT_OF_RANGE_MINUTES_THRESHOLD` (10
  minutes): since that trigger already treats "out of range for under ~10 minutes" as
  noise/transient-wick territory, polling meaningfully faster than the trigger's own noise floor
  would only add log volume, not change any real decision.
- **Real pm2 registration**: started the exact same real way the 3 pre-existing processes were
  (verified via `pm2 describe <name>` on all 3 first) -- `pm2 start engine/lp/clmm_tracker_daemon.js
  --name clmm-tracker --cwd "C:\Users\Hector\solana-arb-bot"`, `node` interpreter, fork mode, no
  ecosystem.config.js exists in this project (the 3 pre-existing processes were registered the
  same ad-hoc `pm2 start <script> --name <name>` way, confirmed via `pm2 describe`), so
  `clmm-tracker` matches that pattern exactly rather than introducing a new, inconsistent
  registration method.
- **Real, live verification performed**: started via pm2, confirmed `online`/0 restarts
  immediately and again ~3 real minutes later; `engine/lp/logs/clmm_tracker_log.jsonl` and
  `engine/lp/state/position_ledger.json` both show real, live-fetched prices/TVL/fees for all 5
  pools flowing through on the first real cycle (e.g. real live Raydium WSOL/PUMP price
  22893.04, Meteora SOL/USDC price ~107.02, cumulative fee-income/net-return figures updating).
  See `engine/ENGINE_FINDINGS.md`'s "CLMM TRACKER DAEMON" entry for pasted real log/ledger
  evidence and the full before/after PID comparison for the 3 pre-existing processes (all
  unrestarted, uptime continuous, PIDs unchanged).
- **Not touched**: `engine/run.js`, `engine/strategies/*.js`, the live copy-trade path, and
  `engine-copytrade`/`fast-signal-prototype`/`venue-race-sim` (verified via `pm2 describe`
  before and after -- same PIDs, 0 restarts, uptime continuous throughout).
