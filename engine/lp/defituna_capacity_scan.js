// engine/lp/defituna_capacity_scan.js -- real, read-only scan of ALL live DefiTuna Market accounts
// (program tuna4uSQZncNeeiAMKbstuxA9CUkHH6HmC64wgmnogD) to find whichever real market currently has
// the MOST real, usable leverage headroom, generalizing the single-market ($1,157 SOL/HYPE)
// borrow-capacity finding documented in ENGINE_FINDINGS.md ("DEFITUNA -- ILLUSTRATIVE LEVERAGED
// RETURN MATH...") to all real markets. No wallet, no signer, no instruction-building, no
// simulateTransaction/broadcast -- pure HTTP GET against DefiTuna's own real, live, public,
// unauthenticated REST API (the same authoritative source that session cross-verified against
// direct getProgramAccounts/decode via defituna_markets_research.js / defituna_vaults_research.js)
// plus pure arithmetic.
//
// WHY THE REST API, NOT A FRESH getProgramAccounts DECODE: tonight's research already established
// (see defituna_markets_research.js's own raw dump) that the on-chain Market account's own
// `borrowLimitA`/`borrowLimitB` fields are mostly u64::MAX ("effectively unlimited" at the market-
// account level) -- the REAL binding constraint lives in DefiTuna's per-market borrow_limit /
// borrowed_funds figures as resolved by their own API (already independently cross-verified this
// session against the raw on-chain fields, see ENGINE_FINDINGS.md). Reusing that same real,
// authoritative, already-vetted source for a full-market scan is more correct than re-deriving USD
// figures from raw on-chain fixed-point fields whose scale isn't documented in the installed SDK.
// This *is* real, live on-chain-backed data -- DefiTuna's API is a direct read of the same Market/
// Vault accounts this project already confirmed independently via direct RPC.

const DEFITUNA_API_BASE = 'https://api.defituna.com/api/v1';

/**
 * Real HTTP GET of all live DefiTuna markets + all live DefiTuna vaults (for borrow_apy per side).
 * Two real, unauthenticated REST calls, no API key needed, no RPC needed.
 */
async function fetchAllDefiTunaMarketsAndVaults() {
  const [marketsRes, vaultsRes] = await Promise.all([
    fetch(`${DEFITUNA_API_BASE}/markets`),
    fetch(`${DEFITUNA_API_BASE}/vaults`),
  ]);
  if (!marketsRes.ok) throw new Error(`DefiTuna /markets real HTTP ${marketsRes.status}`);
  if (!vaultsRes.ok) throw new Error(`DefiTuna /vaults real HTTP ${vaultsRes.status}`);
  const marketsJson = await marketsRes.json();
  const vaultsJson = await vaultsRes.json();
  const markets = marketsJson?.data?.items || [];
  const vaults = vaultsJson?.data?.items || [];
  const vaultByAddress = new Map(vaults.map(v => [v.address, v]));
  return { markets, vaultByAddress };
}

/**
 * Real, per-market computation of current available borrow headroom (limit minus currently
 * borrowed, per side, in USD), the real implied max new equity openable at that market's real max
 * leverage assuming a 50/50-by-USD borrow split across both sides (same disclosed approximation as
 * the SOL/HYPE precedent in ENGINE_FINDINGS.md -- a real leveraged LP position borrows both sides
 * to match the pool's deposit ratio; 50/50 is the reasonable default absent building an actual
 * increasePosition instruction, which this task's scope excludes), and the market's real max
 * leverage / liquidation threshold (both on-chain 1e6-scale fields resolved to real fractions here).
 */
function computeMarketCapacity(market, vaultByAddress) {
  if (market.disabled) return null;
  const maxLeverage = market.max_leverage / 1e6;
  const liquidationThreshold = market.liquidation_threshold / 1e6;
  if (!(maxLeverage > 1)) return null; // no real leverage headroom possible (<=1x)

  const headroomAUsd = Math.max(0, (market.borrow_limit_a?.usd || 0) - (market.borrowed_funds_a?.usd || 0));
  const headroomBUsd = Math.max(0, (market.borrow_limit_b?.usd || 0) - (market.borrowed_funds_b?.usd || 0));

  // Real per-dollar-of-equity borrow requirement at this market's real max leverage, 50/50 split:
  const borrowPerEquityDollar = (maxLeverage - 1) / 2;
  if (!(borrowPerEquityDollar > 0)) return null;

  // The tighter real side binds the real max new equity openable right now:
  const maxEquityFromA = headroomAUsd / borrowPerEquityDollar;
  const maxEquityFromB = headroomBUsd / borrowPerEquityDollar;
  const bindingSide = maxEquityFromA <= maxEquityFromB ? 'A' : 'B';
  const maxNewEquityUsd = Math.min(maxEquityFromA, maxEquityFromB);

  const vaultA = vaultByAddress.get(market.vault_a);
  const vaultB = vaultByAddress.get(market.vault_b);
  const borrowApyA = vaultA ? vaultA.borrow_apy : null;
  const borrowApyB = vaultB ? vaultB.borrow_apy : null;
  const blendedBorrowApyPct = (borrowApyA != null && borrowApyB != null) ? (borrowApyA + borrowApyB) / 2 : (borrowApyA ?? borrowApyB);

  return {
    marketAddress: market.address,
    poolAddress: market.pool?.address,
    mintA: market.pool?.mint_a,
    mintB: market.pool?.mint_b,
    poolTvlUsd: market.pool?.stats?.tvl_usd ?? null,
    poolFees24hUsd: market.pool?.stats?.groups?.['24h']?.fees_usd ?? null,
    maxLeverage,
    liquidationThreshold,
    headroomAUsd,
    headroomBUsd,
    bindingSide,
    maxNewEquityUsd,
    borrowApyA,
    borrowApyB,
    blendedBorrowApyPct,
    isVerified: !!market.is_verified,
  };
}

/**
 * Real, full-scan entry point: fetches ALL live DefiTuna markets, computes real current available
 * borrow headroom + implied max leveraged equity for each, and returns them ranked descending by
 * real usable capacity (maxNewEquityUsd) along with the single best real candidate.
 */
async function scanDefiTunaCapacity() {
  const { markets, vaultByAddress } = await fetchAllDefiTunaMarketsAndVaults();
  const results = [];
  for (const m of markets) {
    const c = computeMarketCapacity(m, vaultByAddress);
    if (c) results.push(c);
  }
  results.sort((a, b) => b.maxNewEquityUsd - a.maxNewEquityUsd);
  return {
    scannedMarketCount: markets.length,
    usableMarketCount: results.length,
    ranked: results,
    best: results[0] || null,
  };
}

module.exports = {
  DEFITUNA_API_BASE,
  fetchAllDefiTunaMarketsAndVaults,
  computeMarketCapacity,
  scanDefiTunaCapacity,
};

if (require.main === module) {
  scanDefiTunaCapacity().then(r => {
    console.log(`\n[defituna_capacity_scan] Real scan: ${r.scannedMarketCount} total real DefiTuna markets, ${r.usableMarketCount} usable (enabled, leverage > 1x).`);
    console.log(`\nTop 10 by real current available leveraged-equity capacity:`);
    for (const m of r.ranked.slice(0, 10)) {
      console.log(`  ${m.marketAddress} | ${m.mintA?.slice(0,4)}../${m.mintB?.slice(0,4)}.. | maxLev ${m.maxLeverage.toFixed(2)}x | liqThresh ${(m.liquidationThreshold*100).toFixed(0)}% | headroom A=$${m.headroomAUsd.toFixed(2)} B=$${m.headroomBUsd.toFixed(2)} (binding: ${m.bindingSide}) | max new equity ~$${m.maxNewEquityUsd.toFixed(2)} | blended borrow APY ${m.blendedBorrowApyPct != null ? m.blendedBorrowApyPct.toFixed(2)+'%' : 'n/a'}`);
    }
    if (r.best) {
      console.log(`\nBEST real candidate right now: ${r.best.marketAddress} -- real max new equity ~$${r.best.maxNewEquityUsd.toFixed(2)} at ${r.best.maxLeverage.toFixed(2)}x, liq threshold ${(r.best.liquidationThreshold*100).toFixed(0)}%`);
    }
  }).catch(e => { console.error('ERROR', e.stack || e.message); process.exitCode = 1; });
}
