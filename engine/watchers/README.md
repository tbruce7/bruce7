# engine/watchers/ — standalone, non-LP, non-copytrade "watch a real external signal over time" processes

New top-level directory, distinct from `engine/lp/` (CLMM position-lifecycle/LP-management
machinery -- `Position`/`PositionLedger`/rebalance+harvest triggers/Orca+Raydium instruction
builders) and `engine/` root (the live copy-trade engine, `run.js`/`strategies/`). This directory
is for standing pm2-managed processes that periodically re-check a real, live, external signal
this project cares about but that isn't a CLMM pool or a copy-trade wallet -- `jtx_watcher.js` was
the first; `defituna_watcher.js` (below) is the second.

## `jtx_watcher.js` (2026-08-28) -- JTX WATCHER, standing pm2 process, DRY_RUN-only

Direct follow-on to `detector/TIER_FINDINGS.md`'s "FRESH MARKET STRUCTURE" finding (2026-08-28),
which closed negative for a fast-selling-edge test but flagged JTX (Jito Labs' self-custody CLOB
for spot + RWA, real public launch July 14, 2026) as the one candidate structurally the right
shape for that hypothesis -- real conditional/resting exit orders, not a bonding-curve AMM -- but
too thin at the time to test (~$63K 24h volume, ~$3.24K liquidity, still waitlist-gated). The user
agreed to watch it over time rather than search for other fresh venues; this watcher is that real,
standing "watch" mechanism.

### Real data source situation (disclosed honestly, verified live before building)

**No real, live, public API for the JTX exchange itself was found.** Checked live this session:
- `jtx.com` (the real marketing/waitlist page `jtx.trade` redirects to) resolves and returns a
  real 200, but its own `Content-Security-Policy` header restricts `connect-src` to `'self'` plus
  a small set of ad/analytics domains -- i.e. the page itself doesn't call out to any exposed data
  API, confirming there's nothing there for even the site's own frontend to hit.
- DefiLlama's `GET https://api.llama.fi/protocols` (real, live, no auth) has zero entries matching
  "jtx"/"jito trading exchange" as of 2026-08-28 -- not indexed as a curated protocol yet.
- DexScreener's `GET https://api.dexscreener.com/latest/dex/search?q=JTX` and Solana Tracker's
  `GET https://data.solanatracker.io/search?query=JTX` (real, live, the latter using this
  project's real `SOLANA_TRACKER_API_KEY`) both return real live results -- but JTX-the-exchange
  has no token/mint of its own (it's an order-book venue, not an AMM pool or a token), so any
  ticker-symbol "JTX" hit on these permissionless-token-indexing APIs is structurally a naming
  collision, never the real venue. **Two real collisions were found and confirmed distinct from
  the real exchange**: (1) the pump.fun "Jito Trading Exchange" memecoin already documented in
  `detector/TIER_FINDINGS.md` ($53.65 24h volume / $5,398 liquidity at that check), and (2) a
  second, independent collision found live during this watcher's own pre-deployment test run -- a
  Jupiter-Studio-launched token, also ticker "JTX", 1 holder, real $0 24h volume, unrelated to
  Jito Labs entirely. Both are hardcoded-excluded / explicitly downgraded in the watcher's code
  rather than silently trusted.

Given this, the watcher's real, honest job right now is mostly to **re-check for the appearance of
a real, authoritative data source**, not to track a live number that doesn't exist yet -- exactly
the fallback behavior the task anticipated as an acceptable, honest outcome for a still-early,
waitlist-gated venue.

### Real authority split (important, discovered mid-build)

- **DefiLlama** is treated as the sole **authoritative** "has JTX been indexed as a real venue"
  signal, because a DefiLlama protocol entry requires manual submission/curation, not an
  auto-generated permissionless token deploy -- a "jtx" hit there can't be a random ticker
  collision the way a token-search hit can.
- **DexScreener** and **Solana Tracker** ticker-symbol search results are logged every cycle as
  **low-confidence candidates only** (`lowConfidence: true`), for visibility, but never drive
  `readyForRetest` or feed the volume/liquidity threshold checks -- the two real collisions found
  above are the reason, confirmed by this watcher's own real testing, not a hypothetical caveat.

### Real, disclosed polling cadence: 45 minutes (`JTX_WATCHER_POLL_INTERVAL_MS`, default 2,700,000ms)

Slower than `clmm_tracker_daemon.js`'s 10-minute cadence, deliberately: JTX is early-stage/thin
(when it has any real activity at all) and doesn't move on a 10-minute timescale the way an active
multi-million-dollar CLMM pool does, and there is currently no confirmed API for it at all -- most
cycles just re-confirm "still not indexed anywhere real." 45 minutes sits in the geometric middle
of the task's own suggested 30-60 minute range: frequent enough to catch a real new listing
same-day, low enough load to be a non-issue for any of the 3 free/low-volume aggregator APIs
checked (3 GET requests every 45 minutes = 4 requests/hour combined).

### Real, disclosed "worth re-testing" thresholds

Derived directly from the real baseline in `detector/TIER_FINDINGS.md`'s "FRESH MARKET STRUCTURE"
entry (24h volume ~$63,000, liquidity ~$3,240, 2026-08-28):
- **Volume**: 10x baseline = **$630,000** 24h volume.
- **Liquidity**: 10x baseline = **$32,400**.
- Either crossing is sufficient (different real signals: usage vs. depth).
- **Becoming an authoritative DefiLlama listing is itself also sufficient** to flag
  `readyForRetest: true`, independent of whether a volume/liquidity figure can be pulled from that
  listing -- per the task's own framing, a fresh venue maturing enough to be curated on DefiLlama
  is itself a meaningful "this venue matured enough to be indexed" signal worth flagging, not just
  a precursor to a numeric threshold.
- `readyForRetest` is **sticky** once true in `state/jtx_watcher_state.json` -- a real threshold
  crossing is a durable finding, not something that un-flags itself if a later reading dips.

### Logging and state

- `logs/jtx_watcher_log.jsonl` -- one structured JSON row per cycle: per-source raw results
  (DexScreener/DefiLlama/Solana Tracker), `authoritativeFound`, `lowConfidenceCandidateCount`,
  volume/liquidity readings (only ever populated from the authoritative source), both threshold
  values, and `readyForRetest`. Same newline-delimited-JSON convention as
  `engine/lp/logs/clmm_tracker_log.jsonl` / `engine/logs/execution_log.jsonl`.
- `state/jtx_watcher_state.json` -- atomic write-then-rename (same discipline as
  `engine/lp/state/position_ledger.json` / `core/risk_manager.js`), holds a real historical
  `readings[]` array (bounded to the most recent 2000 entries so the file can't grow unbounded on
  an indefinite process), `readyForRetest`, `firstSeenIndexedAt`, `cycleCount`, `lastCheckedAt`.

### Real safety guarantee

No `Keypair`/`Wallet`/signer/signing primitive of any kind is imported or referenced anywhere in
`jtx_watcher.js`. No `sendTransaction`/`sendAndConfirmTransaction`/`simulateTransaction`/broadcast
call exists in this file -- the only network calls are unauthenticated or read-only-API-key public
GET requests to DexScreener/DefiLlama/Solana Tracker. No private-key-shaped env var is read
anywhere in this file; `SOLANA_TRACKER_API_KEY` is read once via `process.loadEnvFile('.env')` +
`process.env.SOLANA_TRACKER_API_KEY`, never printed in full. `readyForRetest` is a decision boolean
only ever logged/persisted -- nothing in this file or anything it imports acts on it; no executor
of any kind exists in this directory. Full detail in the file's own header comment.

### Real pm2 registration

Registered exactly like `clmm-tracker` (fork mode, `node` interpreter, cwd = project root, no
special args):

```
pm2 start engine/watchers/jtx_watcher.js --name jtx-watcher --interpreter node
```

Started and real-verified 2026-08-28: `pm2 list` shows `jtx-watcher` online alongside the 4
pre-existing processes (`engine-copytrade`, `fast-signal-prototype`, `venue-race-sim`,
`clmm-tracker`), all 4 confirmed still online with 0 restarts and unchanged PIDs before/after this
process was added -- none were touched or restarted. One real cycle completed live under pm2
management; `engine/watchers/logs/jtx_watcher_log.jsonl` and
`engine/watchers/state/jtx_watcher_state.json` both confirmed written with real data (an honest
"no authoritative listing yet, 1 low-confidence candidate" result). `pm2 save` was run afterward so
the process list, including `jtx-watcher`, persists across a future `pm2 resurrect`.

## `defituna_watcher.js` (2026-08-28) -- DEFITUNA WATCHER, standing pm2 process, DRY_RUN-only

Direct follow-on to `engine/ENGINE_FINDINGS.md`'s "DEFITUNA -- SIMULATE-ONLY TECHNICAL
EXPLORATION" entry (same day) and this project's agreed "do-not-integrate-now" decision on
DefiTuna (program `tuna4uSQZncNeeiAMKbstuxA9CUkHH6HmC64wgmnogD`, real leveraged-CLMM product on
Orca Whirlpools) -- real but small TVL (~$1.1-1.7M) and a real, unresolved $580K exploit
(2026-07-16, no committed reimbursement plan). Two real, concrete, independently-checkable
triggers were agreed to justify revisiting that decision: (a) DefiTuna maturing post-incident
(real TVL growth, real time clean since the exploit, ideally a disclosed resolution), or (b)
Kamino re-enabling nonzero `maxLtv` on its kToken CLMM-collateral reserves. This watcher checks
both, every cycle, and flags the moment either is worth a fresh look.

### Real data sources

- **DefiLlama** `GET https://api.llama.fi/protocol/defituna` -- real, live, verified-correct slug
  (returns `name: "DefiTuna"`, real Solana-chain TVL, and a real full historical `tvl[]` series).
  Used for real, current TVL and to build this watcher's own live TVL-growth history over time.
- **Kamino** `GET https://api.kamino.finance/kamino-market/7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF/reserves/metrics`
  -- the exact same real, live, unauthenticated endpoint `engine/lp/passive_yield_calculator.js`
  already calls, filtered here to the 5 real kToken (CLMM/DLMM vault-share) reserves already
  identified in `engine/ENGINE_FINDINGS.md`'s "kToken collateral" finding
  (`kSOLBSOLOrca`, `kSOLJITOSOLRaydium`, `kUXDUSDCOrca`, `kSOLMSOLRaydium`, `kSOLJITOSOLOrca`,
  all `maxLtv: 0` at that check), plus a defensive scan for any newly-appeared kToken-shaped
  reserve name not already on that list.
- **Exploit resolution status**: no real, live API exists for this (it's a public-relations/
  governance fact, not a metric an API publishes). A real, live `WebSearch` run during this
  watcher's build (2026-08-28) found: DefiTuna stated it is "working on trying to recover the
  funds" with the attack vector closed, but **no formal reimbursement plan has been publicly
  announced** -- honestly reported as "still no public resolution found," not fabricated. This
  status is recorded as a static, human-verified note in every log row (`exploitResolutionNote`)
  rather than a per-cycle live check, since this project's pm2-managed processes have no web-
  search tool available to them at runtime -- disclosed explicitly in the code and in the log
  itself so a stale reading is never mistaken for a fresh one.

### Real, disclosed polling cadence: 4 hours (`DEFITUNA_WATCHER_POLL_INTERVAL_MS`, default 14,400,000ms)

Deliberately slower than both `clmm_tracker_daemon.js` (10 minutes, live pool prices) and
`jtx_watcher.js` (45 minutes, an early-stage venue that could get indexed same-day) -- DefiTuna's
own TVL recovering, Kamino's risk team re-enabling a disabled parameter, or a reimbursement
announcement are all real, human-timescale events that do not plausibly change hourly, let alone
in 10-45 minutes. 4 hours (6x/day) still catches a real move same-day, at negligible real load (2
GET requests every 4 hours against two free, public, already-used-elsewhere APIs).

### Real, disclosed "worth reconsidering" thresholds

- **TVL_MULTIPLIER**: real current DefiLlama Solana-chain TVL >= **5x** this watcher's own first
  real recorded baseline (not the task's ~$1.1-1.7M range directly -- this watcher's own first
  live reading becomes its baseline, so growth is measured first-hand). 5x is a simple,
  order-of-magnitude bar for "real recovered trust," large enough not to be one or two deposits
  away from baseline.
- **CLEAN_DAYS**: >= **90 real days** elapsed since the known 2026-07-16 exploit with no further
  incident found in this project's own records -- the task's own explicit example threshold.
- **KTOKEN_LTV**: any known-or-newly-observed kToken reserve reporting `maxLtv > 0` -- a binary,
  protocol-governance-controlled gate; any nonzero value is itself the complete signal, no
  multiplier needed.
- Any ONE of the three is sufficient to flag `readyForRetest: true` (sticky once true, same
  discipline as `jtx_watcher.js`).

### Logging and state

- `logs/defituna_watcher_log.jsonl` -- one structured JSON row per cycle: raw DefiLlama/Kamino
  results, baseline TVL, current TVL multiple, days since exploit, per-trigger crossed booleans,
  `readyForRetest`, and the disclosed static exploit-resolution note.
- `state/defituna_watcher_state.json` -- atomic write-then-rename, holds real `tvlHistory[]` and
  `ktokenLtvHistory[]` (each bounded to the most recent 3000 entries), `readyForRetest` +
  accumulated `readyForRetestReasons[]`, `baselineTvlUsd`, `cycleCount`, `lastCheckedAt`.

### Real safety guarantee

No `Keypair`/`Wallet`/signer/signing primitive of any kind is imported or referenced anywhere in
`defituna_watcher.js`. No DefiTuna SDK (`@crypticdot/defituna-*`) is imported -- this watcher does
not touch Solana RPC at all, only two public HTTP JSON APIs describing DefiTuna/Kamino from the
outside. No `sendTransaction`/`simulateTransaction`/broadcast call exists in this file. No
private-key-shaped env var is read anywhere in this file; both real APIs used require no
authentication at all. `readyForRetest` is a decision boolean only ever logged/persisted --
nothing in this file or anything it imports acts on it; no executor of any kind exists in this
directory. Full detail in the file's own header comment.

### Real pm2 registration

Registered exactly like `clmm-tracker`/`jtx-watcher` (fork mode, `node` interpreter, cwd = project
root, no special args):

```
pm2 start engine/watchers/defituna_watcher.js --name defituna-watcher --interpreter node
```

Started and real-verified 2026-08-28: `pm2 list` shows `defituna-watcher` online alongside the 5
pre-existing processes, all 5 confirmed still online with 0 restarts and unchanged PIDs
before/after this process was added -- none were touched or restarted. One real cycle completed
live under pm2 management; `engine/watchers/logs/defituna_watcher_log.jsonl` and
`engine/watchers/state/defituna_watcher_state.json` both confirmed written with real data: real
Solana-chain TVL $1,748,252 (1.00x baseline, baseline just set), 43 real days since the known
exploit, all 5 kToken reserves still `maxLtv: 0`, `readyForRetest: false` (an honest, correct
"nothing crossed yet" result). `pm2 save` was run afterward so the process list, including
`defituna-watcher`, persists across a future `pm2 resurrect`.

---

## defituna_liquidation_monitor.js -- DEFITUNA LIQUIDATION-DISTANCE MONITOR (fast-cadence, position-specific, observation-only)

Standing, continuously-running, PURE READ-ONLY monitor for a single, specific, real, currently-open
DefiTuna `TunaLpPosition` (currently `13EzsZY2yvGJQ5dy8Hsqw2BfKL2i91zPtY7d1bYK3wZ2`, real owner
`G3NkxjgWonSjwgU8ZsqvxEZuvnjtfFoqxJAPgj7ZWFd6`, real underlying Orca pool
`Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE`, SOL/USDC). Distinct from, and a FAST complement to,
`defituna_watcher.js` above: that watcher tracks DefiTuna's slow, protocol-level post-incident
recovery on a 4-hour cadence and is not position-specific; this monitor tracks ONE real, live
position's real, live distance-to-liquidation on a 90-second cadence, fast enough to be a genuine
early-warning system for an imminent liquidation event.

**Real mechanism**: reads the tracked `TunaLpPosition` account, its `Market` account (real
`liquidationThreshold`/`maxLeverage`), and its underlying Orca Whirlpool account (real live
`sqrtPrice`) directly via ordinary, unauthenticated `getAccountInfo` RPC reads (same
`HELIUS_API_KEY_RESEARCH3` endpoint `defituna_explore.js` already uses). Computes the real current
pool price and the real liquidation trigger price(s) via DefiTuna's own published
`getLpPositionLiquidationPrices()` math (from `@crypticdot/defituna-core`, unmodified), then the
real % distance from current price to the nearer real trigger.

**Real, disclosed cadence -- 90 seconds** (`DEFITUNA_LIQ_MONITOR_POLL_INTERVAL_MS`, default
90000ms): fast enough that a human checking this monitor's state is never more than ~90 seconds of
real price movement behind live (unlike the 4-hour watcher, a levered position's liquidation risk
is a fast-moving subject), while staying to ~2-3 real `getAccountInfo` calls/cycle (Market account
cached after first read; ~1,920 calls/day) against an already-provisioned Helius endpoint -- fast
enough to matter, far from anything that risks rate-limiting. Real 24h-volatility context
(DexScreener) is refetched only every 10 cycles (~15 real minutes), not every cycle.

**Real, disclosed warning tiers** (multiple of the position's own real recent 24h volatility away
from the nearer real liquidation trigger, same buffer-multiple concept as
`engine/lp/defituna_standalone_calculator.js`): SAFE >=5x, WATCH 2x-5x, WARNING 1x-2x, CRITICAL
<1x. Volatility-relative rather than a fixed % band, since "how much runway remains" depends on how
fast this specific pool actually moves, not an arbitrary fixed distance.

**Hard safety boundary**: this file imports ONLY account decoders and pure-math helpers -- no
`Keypair`, no signer, no instruction builder (`collectFeesOrcaInstructions` etc. are never
imported), no `compileTransaction`/`simulateTransaction`/`sendTransaction`/broadcast anywhere in
this file or anything it imports. `tier`/`distanceFrac` are logged/persisted values only -- nothing
branches on them to act. Verified via a direct grep of the finished file: every match for
`Keypair`/`signer`/`sendTransaction`/`simulateTransaction`/`compileTransaction`/`PRIVATE_KEY`/
`SECRET_KEY` is inside the file's own header-comment disclosure text, not executable code. This
tool will NEVER close, adjust, or exit a position -- that remains a real, deliberate human decision
outside this tool's scope.

### Real pm2 registration

```
pm2 start engine/watchers/defituna_liquidation_monitor.js --name defituna-liquidation-monitor --interpreter node
```

Started and real-verified 2026-08-28: `pm2 list` shows `defituna-liquidation-monitor` online
alongside the 6 pre-existing processes (`engine-copytrade`, `fast-signal-prototype`,
`venue-race-sim`, `clmm-tracker`, `jtx-watcher`, `defituna-watcher`), all 6 confirmed still online
with unchanged PIDs and unchanged restart counts before/after -- none touched or restarted. Real
pre-flight bounded test (3 cycles at a 3s interval before the standing pm2 start): `price=$106.60`,
`liqLower=$35.61`, `liqUpper=$313.90`, `distance=66.60%` (downside), `bufferMultiple=27.41x`,
`TIER=SAFE` -- a real, sane, correctly-classified result. See `engine/ENGINE_FINDINGS.md`'s own
entry for real log/state evidence from the standing pm2 run.
