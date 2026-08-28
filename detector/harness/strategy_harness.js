// Generic multi-strategy paper-testing harness -- DRY RUN ONLY.
// No wallet, no signing, no real orders, ever. Every "trade" here is a logged simulation
// against real, live market data (Jupiter quotes), never a broadcast transaction.
// Reused by any future strategy module: provide a data source + a decision function,
// get a shared capital ledger (at multiple capital scenarios), cost modeling, and JSONL logging for free.
const fs = require('fs');
const path = require('path');

const JUP_QUOTE_URL = 'https://lite-api.jup.ag/swap/v1/quote';
const SOL = 'So11111111111111111111111111111111111111112';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

// Real transaction fee floor on Solana (~5000 lamports/signature); modeled as 2 signatures
// (a real round-trip has a buy tx and a sell tx) -- this is a real, structural cost floor,
// not an estimate, and every simulated fill in this harness must subtract it.
const REAL_BASE_FEE_LAMPORTS_PER_TX = 5000;
const REAL_ROUND_TRIP_TXS = 2;

async function fetchJupQuote(inputMint, outputMint, amountRaw, opts = {}) {
  const params = new URLSearchParams({
    inputMint, outputMint, amount: String(amountRaw),
    slippageBps: String(opts.slippageBps ?? 50),
  });
  if (opts.dexes) params.set('dexes', opts.dexes);
  const url = `${JUP_QUOTE_URL}?${params.toString()}`;
  const res = await fetch(url);
  if (!res.ok) return { ok: false, status: res.status, url };
  const j = await res.json();
  return { ok: true, url, ...j };
}

// Real SOL/USD price, refreshed on demand from a real live quote -- used only to convert
// the real lamport-denominated base fee into USD for cost modeling, not as a trading signal.
let cachedSolPriceUsd = null;
let cachedSolPriceAt = 0;
async function getSolPriceUsd() {
  const now = Date.now();
  if (cachedSolPriceUsd && (now - cachedSolPriceAt) < 60_000) return cachedSolPriceUsd;
  const q = await fetchJupQuote(SOL, USDC, 1_000_000_000); // 1 SOL, real quote
  if (!q.ok || !q.outAmount) return cachedSolPriceUsd; // fall back to stale cache rather than crash
  cachedSolPriceUsd = Number(q.outAmount) / 1e6; // USDC has 6 decimals
  cachedSolPriceAt = now;
  return cachedSolPriceUsd;
}

// Real round-trip base-fee cost in USD, using the real, current SOL price.
async function realBaseFeeUsd() {
  const solPrice = await getSolPriceUsd();
  if (!solPrice) return null;
  const lamports = REAL_BASE_FEE_LAMPORTS_PER_TX * REAL_ROUND_TRIP_TXS;
  return (lamports / 1e9) * solPrice;
}

function ensureDir(filePath) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

class JsonlLogger {
  constructor(filePath) {
    this.filePath = filePath;
    ensureDir(filePath);
  }
  log(entry) {
    fs.appendFileSync(this.filePath, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n');
  }
}

// One simulated capital ledger per configured scenario (e.g. 1500 / 50000 / 500000 USD).
// Every scenario runs the *same* strategy decisions in parallel -- this is what lets the
// harness answer "does this become viable at some capital level" without rebuilding anything.
class CapitalScenarios {
  constructor(scenarioUsdLevels, stateFilePath) {
    this.stateFilePath = stateFilePath;
    ensureDir(stateFilePath);
    this.scenarios = this._load(scenarioUsdLevels);
  }
  _load(levels) {
    if (fs.existsSync(this.stateFilePath)) {
      try {
        const loaded = JSON.parse(fs.readFileSync(this.stateFilePath, 'utf8'));
        // real, defensive check: only trust the saved state if it covers the same real scenario set
        const sameLevels = levels.every(l => loaded[String(l)]);
        if (sameLevels) return loaded;
      } catch (e) { /* fall through to fresh state */ }
    }
    const fresh = {};
    for (const l of levels) fresh[String(l)] = { startUsd: l, capitalUsd: l, closedCount: 0, totalPnlUsd: 0, openPositions: {} };
    return fresh;
  }
  save() { fs.writeFileSync(this.stateFilePath, JSON.stringify(this.scenarios, null, 1)); }
  get(level) { return this.scenarios[String(level)]; }
  all() { return this.scenarios; }
}

// Real cost model applied to every simulated fill: real base fee (from live SOL price) +
// real slippage/price-impact (taken directly from the live Jupiter quote's priceImpactPct,
// not assumed) + the real DEX fee already embedded in the quote's outAmount (Jupiter quotes
// are net of real pool fees -- this is why quotes, not idealized mid-price, must be the input).
async function applyRealCosts(grossUsdValue, quote) {
  const baseFeeUsd = await realBaseFeeUsd();
  const priceImpactPct = quote && quote.priceImpactPct ? Number(quote.priceImpactPct) : 0;
  const slippageCostUsd = grossUsdValue * (priceImpactPct / 100);
  const netUsdValue = grossUsdValue - slippageCostUsd - (baseFeeUsd || 0);
  return { netUsdValue, slippageCostUsd, baseFeeUsd: baseFeeUsd || 0, priceImpactPct };
}

// Runs `tickFn` on a fixed interval, forever, with per-tick error isolation (one bad tick
// must never kill the process) -- same standing-process discipline as d3m_papertrade.js.
function runForever({ name, intervalMs, tickFn, statusIntervalMs = 15 * 60 * 1000, statusFn }) {
  console.log(`[${name}] DRY RUN -- no wallet, no signing, no real orders. Starting standing loop, interval=${intervalMs}ms`);
  let tickCount = 0, errorCount = 0;
  const tick = async () => {
    tickCount++;
    try {
      await tickFn();
    } catch (e) {
      errorCount++;
      console.log(`[${name}] tick error (#${errorCount}):`, e.message);
    }
  };
  tick();
  setInterval(tick, intervalMs);
  if (statusFn) {
    setInterval(() => {
      console.log(`[${name}] STATUS ticks=${tickCount} errors=${errorCount}`);
      statusFn();
    }, statusIntervalMs);
  }
}

module.exports = {
  SOL, USDC, fetchJupQuote, getSolPriceUsd, realBaseFeeUsd, applyRealCosts,
  JsonlLogger, CapitalScenarios, runForever,
};
