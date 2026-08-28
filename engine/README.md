# Layer 4 Execution Engine

General-purpose, strategy-agnostic execution infrastructure. Genuinely new, isolated from
`detector/` (the wallet-hunting/research project) — this will eventually run on a dedicated
VPS, but everything here runs locally for now, DRY RUN only.

## Architecture — 5 layers

```
data_ingestion.js  →  strategy modules  →  risk_manager.js  →  execution.js  →  logs/
   (raw events)        (Decisions)          (approved size)    (simulate/broadcast)
```

1. **Ingestion** (`core/data_ingestion.js`) — WebSocket subscription manager. Wallets/programs
   can be added or removed at runtime (`addWallet`/`removeWallet`); every raw event is
   normalized into one consistent shape (`{ source, ts, ... }`) before anything downstream sees it.
2. **Strategy** (`strategies/*.js`, contract in `core/strategy_interface.js`) — receives
   normalized events, returns a `Decision` (`{ action, mint, sizeUsd, urgency, meta }`) or
   `null`. A strategy never touches capital directly — it only *requests*.
3. **Risk** (`core/risk_manager.js`) — the single shared capital ledger across every active
   strategy at once (not per-strategy books). Enforces per-strategy position caps, an overall
   account-level exposure ceiling, and exposes real Kelly figures computed directly from
   D3MuDmrs's actual closed-position data (`state/d3m_jan_may_positions_reference.json`) —
   not a remembered number. `KELLY_FRACTION_SCALAR` in that file explains why the engine
   defaults far below full Kelly.
4. **Execution** (`core/execution.js`) — `DRY_RUN` is a permanent, code-enforced flag
   (constructor arg, not just an env var), same convention as `detector/d3m_papertrade.js`
   and `detector/dflow_sponsor_bot.js`. A second explicit gate (`liveConfirmed`) must also be
   true before `broadcast()` does anything beyond logging — and the real broadcast path isn't
   implemented yet anyway (deliberate hard stop, not a TODO).
5. **Logging** — `logs/engine_log.jsonl` is the single centralized structured log for
   everything (decisions, fills, denials, status snapshots), not scattered per-strategy files.

`core/price_feed.js` is a separate, parallel utility (multi-DEX quote fetching with a real,
concurrent fetch — fixing a ~208ms sequential-call gap found in `detector/harness`'s original
version — and a corrected two-leg round-trip cost model) available to any future strategy that
needs live pricing, not currently wired into `run.js`'s copy-trade strategies (they don't need
it — they mirror real fills 1:1, not compute their own entry price).

## Strategies

- `strategies/d3m_copy.js` — copy-trades D3MuDmrs. Migrated from `detector/d3m_papertrade.js`'s
  real, already-fixed WebSocket + trade-matching + token-to-token-skip logic.
- `strategies/xf2y3g_copy.js` — same logic, different tracked address (8XF2y3g, the second
  verified candidate from this month's wallet-hunting work). Both share real matching logic
  via `strategies/_copy_trade_base.js` (a strategies-to-strategies shared helper, deliberately
  NOT in `core/` — adding a new copy-trade strategy never requires touching `core/`).

Adding a new strategy: drop a new file in `strategies/`, implement the contract in
`core/strategy_interface.js` (`name`, `onEvent`, optionally `init`/`getState`), require it in
`run.js`. No core module needs to change.

## Running locally

```
node run.js
```

Reads `engine/.env` (separate from `detector/.env` — currently reuses
`HELIUS_API_KEY_RESEARCH` under the name `HELIUS_API_KEY_ENGINE`; get a dedicated key before
any real VPS deployment so `engine/`'s and `detector/`'s API budgets don't collide).

State: `state/risk_ledger.json` (the shared capital ledger — capital, positions, realized PnL
per strategy). Logs: `logs/engine_log.jsonl`.

## Status as of 2026-08-07

Built and smoke-tested locally in DRY_RUN mode. Not yet deployed under pm2 (per the build
order, VPS/standing-deployment work comes after local confirmation). `execution.js`'s live
broadcast path is scaffolded but throws if ever reached — no keypair exists anywhere in this
engine, intentionally.
