// RANDOM/UNSELECTIVE broad-universe paper simulation -- forward-looking dry run.
// DRY RUN -- no wallet, no signing, no real execution, no funds moved.
// Universe: mature_ledger.js's own qualifying watchlist (breakout_ratio>2.0 sustained + prior-activity check + $8k-$3.9M mcap band) --
// the identical population Tier 3's real backtest used. Entry rule: every NEW mint admitted to that watchlist gets a simulated
// position, no further filtering, no signal, no cherry-picking. This tests whether unselective capital into D3MuDmrs's general
// market -- not his specific picks -- can plausibly reproduce his statistical edge, run alongside d3m_papertrade.js (real copy-trade).
process.loadEnvFile('C:/Users/Hector/solana-arb-bot/.env');
const fs = require('fs');
const path = require('path');
const SOLSCAN_KEY = process.env.SOLSCAN_API_KEY;
const SOL = 'So11111111111111111111111111111111111111112';
const ROUND_TRIP_FEE = 0.0266;
const START_CAPITAL_USD = 1500;
const SOL_USD_AT_START = 74;
const SIZING_PCTS = [0.01, 0.02];
const EXIT_HORIZON_SEC = 48 * 3600;
const SCAN_INTERVAL_MS = 5 * 60 * 1000; // 5 min -- fine-grained enough to catch new watchlist admissions promptly

const LEDGER_STATE_FILE = path.join(__dirname, 'mature_ledger_state.json');
const STATE_FILE = path.join(__dirname, 'd3m_random_papertrade_state.json');
const LOG_FILE = path.join(__dirname, 'd3m_random_papertrade_trades.jsonl');

function loadState() {
  if (fs.existsSync(STATE_FILE)) {
    try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch (e) {}
  }
  const books = {};
  for (const pct of SIZING_PCTS) books[pct] = { capitalSol: START_CAPITAL_USD / SOL_USD_AT_START, openPositions: {}, closedCount: 0, totalPnlSol: 0 };
  return { startedAt: new Date().toISOString(), books, knownMints: [] };
}
function saveState(s) { fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 1)); }
function logTrade(entry) { fs.appendFileSync(LOG_FILE, JSON.stringify(entry) + '\n'); }

let state = loadState();
const knownMints = new Set(state.knownMints || []);

function priceFromActivity(a) {
  const r = a.routers;
  if (!r || !r.amount1 || !r.amount2) return null;
  let solAmt, tokAmt;
  if (r.token1 === SOL) { solAmt = Number(r.amount1) / 1e9; tokAmt = Number(r.amount2) / (10 ** r.token2_decimals); }
  else if (r.token2 === SOL) { solAmt = Number(r.amount2) / 1e9; tokAmt = Number(r.amount1) / (10 ** r.token1_decimals); }
  else return null;
  if (tokAmt === 0) return null;
  return solAmt / tokAmt;
}

// forward-only, at-or-after enforced -- same fix applied to the copy-trade bug this month.
async function findForwardPrice(mint, targetTs, windowSec) {
  const url = `https://pro-api.solscan.io/v2.0/token/defi/activities?address=${mint}&page=1&page_size=100&block_time[]=${targetTs}&block_time[]=${targetTs + windowSec}`;
  const res = await fetch(url, { headers: { token: SOLSCAN_KEY } });
  if (!res.ok) return null;
  const j = await res.json();
  if (!j.success || !j.data || j.data.length === 0) return null;
  const candidates = j.data.map(a => ({ ...a, price: priceFromActivity(a) })).filter(a => a.price !== null && a.block_time >= targetTs);
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.block_time - b.block_time);
  return { price: candidates[0].price, blockTime: candidates[0].block_time };
}
async function priceAt(mint, targetTs) {
  let r = await findForwardPrice(mint, targetTs, 1800);
  if (!r) r = await findForwardPrice(mint, targetTs, 7200);
  if (!r) r = await findForwardPrice(mint, targetTs, 21600);
  return r;
}

async function scanForNewMints() {
  if (!fs.existsSync(LEDGER_STATE_FILE)) { console.log('[random-pt] mature_ledger_state.json not found, skipping this scan'); return; }
  const ledgerState = JSON.parse(fs.readFileSync(LEDGER_STATE_FILE, 'utf8'));
  const watchlist = ledgerState.watchlist || [];
  const newMints = watchlist.filter(([mint]) => !knownMints.has(mint));
  for (const [mint] of watchlist) knownMints.add(mint);
  state.knownMints = [...knownMints].slice(-5000);

  if (newMints.length === 0) { console.log('[random-pt] scan: no new qualifying mints this cycle'); saveState(state); return; }
  console.log(`[random-pt] scan: ${newMints.length} NEW qualifying mint(s) admitted -- entering unselectively on all`);

  for (const [mint, meta] of newMints) {
    const entryTs = Math.floor(Date.now() / 1000);
    const priceR = await findForwardPrice(mint, entryTs - 300, 600); // most recent real price, tight window
    if (!priceR) { console.log(`[random-pt] SKIP ${mint.slice(0,8)} -- no real recent price found`); continue; }

    for (const pct of SIZING_PCTS) {
      const book = state.books[pct];
      const sizeSol = book.capitalSol * pct;
      book.openPositions[mint] = { entryPriceSolPerToken: priceR.price, sizeSol, entryTs, exitDueTs: entryTs + EXIT_HORIZON_SEC };
      console.log(`[random-pt] SIM RANDOM-ENTRY (${pct*100}% book) mint=${mint.slice(0,8)} sizeSol=${sizeSol.toFixed(4)} price=${priceR.price.toExponential(3)} exitDue=${new Date((entryTs+EXIT_HORIZON_SEC)*1000).toISOString()}`);
      logTrade({ book: pct, action: 'ENTRY', mint, sizeSol, priceSolPerToken: priceR.price, entryTs: new Date(entryTs*1000).toISOString() });
    }
  }
  saveState(state);
}

async function scanForDueExits() {
  const nowTs = Math.floor(Date.now() / 1000);
  for (const pct of SIZING_PCTS) {
    const book = state.books[pct];
    for (const [mint, pos] of Object.entries(book.openPositions)) {
      if (nowTs < pos.exitDueTs) continue;
      const priceR = await priceAt(mint, pos.exitDueTs);
      if (!priceR) { console.log(`[random-pt] exit due for ${mint.slice(0,8)} (${pct*100}% book) but no real price found yet, will retry`); continue; }
      const grossPct = 100 * (priceR.price - pos.entryPriceSolPerToken) / pos.entryPriceSolPerToken;
      const netPct = grossPct - 100 * ROUND_TRIP_FEE;
      const pnlSol = pos.sizeSol * (netPct / 100);
      book.capitalSol += pnlSol;
      book.totalPnlSol += pnlSol;
      book.closedCount++;
      delete book.openPositions[mint];
      console.log(`[random-pt] SIM EXIT (${pct*100}% book) mint=${mint.slice(0,8)} netPct=${netPct.toFixed(1)}% pnlSol=${pnlSol.toFixed(4)} newCapitalSol=${book.capitalSol.toFixed(4)} closedCount=${book.closedCount}`);
      logTrade({ book: pct, action: 'EXIT', mint, netPct, pnlSol, capitalSolAfter: book.capitalSol, closedCount: book.closedCount });
    }
  }
  saveState(state);
}

console.log('[random-pt] DRY RUN -- no wallet, no signing, no real execution. Unselective random entry into D3MuDmrs\'s broad qualifying universe.');
console.log('[random-pt] universe = mature_ledger qualifying watchlist | sizing:', SIZING_PCTS.map(p=>`${p*100}%`).join(', '), '| exit horizon: 48h | fee: 2.66%');
for (const pct of SIZING_PCTS) console.log(`[random-pt] book ${pct*100}%: capitalSol=${state.books[pct].capitalSol.toFixed(4)} openPositions=${Object.keys(state.books[pct].openPositions).length} closedCount=${state.books[pct].closedCount}`);

(async () => {
  await scanForNewMints();
  setInterval(scanForNewMints, SCAN_INTERVAL_MS);
  setInterval(scanForDueExits, SCAN_INTERVAL_MS);
})();

setInterval(() => {
  console.log('[random-pt] STATUS');
  for (const pct of SIZING_PCTS) {
    const b = state.books[pct];
    const wins = 0; // computed from log file on demand, not tracked live here to keep this loop cheap
    console.log(`  book ${pct*100}%: capitalSol=${b.capitalSol.toFixed(4)} openPositions=${Object.keys(b.openPositions).length} closedCount=${b.closedCount} totalPnlSol=${b.totalPnlSol.toFixed(4)}`);
  }
}, 15 * 60 * 1000);
