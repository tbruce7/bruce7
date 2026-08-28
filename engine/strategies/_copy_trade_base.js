// Shared real logic for copy-trade strategies (d3m_copy.js, xf2y3g_copy.js). Not a core/
// module -- strategies are allowed to share code with each other, just not with core/, so
// adding a third copy-trade strategy later never requires touching core/.
//
// This is the same real, fixed matching logic migrated from detector/d3m_papertrade.js:
// per-leg SOL-amount resolution (matched to that leg's own real counterparty, never reused
// across legs -- the fix for the original token-to-token corruption bug), and an explicit
// skip-and-log for genuine token-to-token legs rather than fabricating a price.
const { createDecision } = require('../core/strategy_interface.js');
const { fetchWithRetry } = require('../core/rpc_retry.js');
const { checkCreatorSoldEarly } = require('../core/creator_sell_filter.js');

// Real, deployed 2026-08-26 -- see core/creator_sell_filter.js for the full real finding and
// caveats. Defaults to 'shadow' (log what WOULD be skipped, skip nothing) until this project
// deliberately re-verifies the effect prospectively -- same standing rule as everywhere else in
// this project: a real, modest, small-sample backtest result gets shadow-validated before it's
// trusted to change what trades are actually taken. Set CREATOR_SELL_FILTER_MODE=live to enable
// real skipping, or =off to disable the check entirely.
const FILTER_MODE = process.env.CREATOR_SELL_FILTER_MODE || 'shadow';

const SOL = 'So11111111111111111111111111111111111111112';
const ROUND_TRIP_FEE = 0.0266; // real, venue-checked figure established this month

function getSolAmountForLeg(tx, addr, tokenLeg) {
  const counterparty = tokenLeg.fromUserAccount === addr ? tokenLeg.toUserAccount : tokenLeg.fromUserAccount;
  const solTokenLeg = (tx.tokenTransfers || []).find(t =>
    t.mint === SOL &&
    ((t.fromUserAccount === addr && t.toUserAccount === counterparty) ||
     (t.toUserAccount === addr && t.fromUserAccount === counterparty))
  );
  if (solTokenLeg) return solTokenLeg.tokenAmount;
  // Real bug fix (2026-08-26): a multi-hop swap route can split the real SOL leg across SEVERAL
  // separate nativeTransfers to the SAME counterparty (e.g. a routed trade touching multiple
  // pool/fee accounts along the way, with more than one transfer landing on the counterparty
  // itself) -- the old .find() grabbed only the FIRST matching transfer and silently discarded
  // the rest, undercounting the real SOL amount by up to ~1000x in a real confirmed case
  // (aao8fvc7_copy, mint daieFzGn8..., real entry price off by a factor of 1061x: computed
  // 4.30e-11 SOL/token vs. the real, independently-verified 4.57e-8 SOL/token from the raw
  // transaction). Sum ALL matching legs, signed by direction, instead of taking the first.
  const nativeLegs = (tx.nativeTransfers || []).filter(n =>
    (n.fromUserAccount === addr && n.toUserAccount === counterparty) ||
    (n.toUserAccount === addr && n.fromUserAccount === counterparty)
  );
  if (nativeLegs.length > 0) {
    const netLamports = nativeLegs.reduce((sum, n) => sum + (n.fromUserAccount === addr ? n.amount : -n.amount), 0);
    return netLamports / 1e9;
  }
  return null; // genuine token-to-token leg -- caller must skip, never fabricate a price
}

// Real bug fix (2026-08-11): a single transient failure (network blip, 429 rate-limit) used to
// silently and permanently drop the trade -- seenSigs is marked before this is even called, so
// there is no natural redelivery to fall back on. Retries a bounded number of times, treating a
// thrown error and a non-ok/429 response identically, before giving up. Now uses the shared
// core/rpc_retry.js utility (2026-08-12 consolidation) -- same 3-attempt/300ms/900ms schedule,
// zero behavior change.
async function fetchParsedTx(heliusApiKey, sig) {
  const j = await fetchWithRetry('https://api.helius.xyz/v0/transactions/?api-key=' + heliusApiKey, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ transactions: [sig] }),
  });
  return (j && j[0]) || null;
}

/**
 * Builds a real copy-trade strategy module for a given tracked wallet address.
 * `openPositionsRef` is intentionally owned by the strategy instance (not risk_manager) --
 * it tracks "am I already following this mint" per strategy, distinct from risk_manager's
 * capital-ledger openPositions, which only exists once size is actually approved.
 */
function createCopyTradeStrategy(name, trackedAddress) {
  const seenSigs = new Set();
  const following = {}; // mint -> { entryPriceSolPerToken, entrySig }

  return {
    name,
    trackedAddress,

    init(ctx) {
      ctx.logger.log({ strategy: name, event: 'init', trackedAddress });
    },

    async onEvent(event, ctx) {
      if (event.source !== 'wallet_swap_candidate' || event.address !== trackedAddress) return null;
      const sig = event.signature;
      if (seenSigs.has(sig)) return null;
      seenSigs.add(sig);
      if (seenSigs.size > 2000) { // real, bounded memory -- same cap convention as d3m_papertrade.js
        const first = seenSigs.values().next().value;
        seenSigs.delete(first);
      }

      const tx = await fetchParsedTx(ctx.heliusApiKey, sig);
      if (!tx) {
        // Real, signature-carrying record of a permanently failed fetch (all retries exhausted)
        // -- distinct from `tx.type !== 'SWAP'`, which is a legitimate, expected quiet skip.
        ctx.logger.log({ strategy: name, event: 'tx_fetch_failed_permanently', sig });
        return null;
      }
      if (tx.type !== 'SWAP') return null;

      const tokenLegs = (tx.tokenTransfers || []).filter(t => t.mint !== SOL && (t.fromUserAccount === trackedAddress || t.toUserAccount === trackedAddress));
      if (tokenLegs.length === 0) return null;

      const decisions = [];
      for (const tl of tokenLegs) {
        const mint = tl.mint;
        const solAmount = getSolAmountForLeg(tx, trackedAddress, tl);
        if (solAmount === null) {
          ctx.logger.log({ strategy: name, event: 'token_to_token_skip', mint, sig });
          continue;
        }
        const isBuy = tl.toUserAccount === trackedAddress;
        const priceSolPerToken = solAmount / tl.tokenAmount;

        if (isBuy) {
          if (following[mint]) continue; // already following this mint

          // Real, deployed 2026-08-26 creator-sell pre-entry filter -- see
          // core/creator_sell_filter.js for the full real finding, method, and caveats.
          let filterResult = { creatorSoldEarly: false, checked: false, reason: 'filter_off' };
          if (FILTER_MODE !== 'off') {
            try {
              filterResult = await checkCreatorSoldEarly(mint);
            } catch (e) {
              // Real, deliberate fail-open: a filter-check error must never block a real trade.
              filterResult = { creatorSoldEarly: false, checked: false, reason: 'filter_error' };
            }
          }
          if (filterResult.creatorSoldEarly) {
            ctx.logger.log({
              strategy: name, event: FILTER_MODE === 'live' ? 'creator_sell_filter_skip' : 'creator_sell_filter_would_skip',
              mint, sig, filterMode: FILTER_MODE, filterReason: filterResult.reason,
            });
            if (FILTER_MODE === 'live') continue; // real skip -- do not take this trade
          }

          following[mint] = { entryPriceSolPerToken: priceSolPerToken, entrySig: sig };
          // onChainTsSec (2026-08-12): real on-chain block time, already resolved above via
          // fetchParsedTx -- carried on the decision so the pipeline can advance data_ingestion's
          // real reconciliation watermark once this decision is actually logged, without a second
          // redundant fetch.
          decisions.push(createDecision({ action: 'buy', mint, sizeUsd: ctx.requestedSizeUsd, urgency: 'normal', meta: { sig, priceSolPerToken, onChainTsSec: tx.timestamp } }));
        } else {
          const pos = following[mint];
          if (!pos) continue; // never saw the real entry -- honestly skip, don't fabricate
          const grossPct = 100 * (priceSolPerToken - pos.entryPriceSolPerToken) / pos.entryPriceSolPerToken;
          const netPct = grossPct - 100 * ROUND_TRIP_FEE;
          delete following[mint];
          decisions.push(createDecision({ action: 'sell', mint, sizeUsd: ctx.requestedSizeUsd, urgency: 'normal', meta: { sig, netPct, entrySig: pos.entrySig, onChainTsSec: tx.timestamp } }));
        }
      }
      return decisions.length ? decisions : null;
    },

    getState() {
      return { followingCount: Object.keys(following).length, seenSigsCount: seenSigs.size };
    },
  };
}

module.exports = { createCopyTradeStrategy, getSolAmountForLeg, SOL, ROUND_TRIP_FEE };
