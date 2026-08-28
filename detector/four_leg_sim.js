// Four-leg simulation: D3MuDmrs copy-trade, 8XF2y3g copy-trade, JLP mark-to-market,
// Kamino USDC reserve mark-to-market -- all four tracked against a shared, hypothetical
// $1,500 account split $375/leg. DRY RUN -- no wallet, no signing, no real orders, ever.
// Reuses: d3m_papertrade.js's real SOL-leg matching/token-to-token-skip fix (both copy-trade
// legs), the real JLP mint identified this month, and the real Kamino Reserve SDK-decode
// method built earlier this month (same USDC reserve, same official SDK, not a dashboard number).
process.loadEnvFile('C:/Users/Hector/solana-arb-bot/.env');
const fs = require('fs');
const path = require('path');
const KAMINO_SDK = require('@kamino-finance/klend-sdk');
const { PublicKey } = require('@solana/web3.js');

const HELIUS_KEY = process.env.HELIUS_API_KEY_PRODUCTION;
if (!HELIUS_KEY) {
  console.error('[four-leg-sim] HELIUS_API_KEY_PRODUCTION missing from .env -- refusing to start.');
  process.exit(1);
}
const { acquireSlot } = require('./helius_rate_limiter.js');

const D3M = 'D3MuDmrs2dm6U9CiZur651CnPjLwUWjs9p1a3PoDs76H';
const XF2Y3G = '8XF2y3gyBaVVPXpqs3hpoEPVz69rMzF1UZ8xtmr9d9Ld';
const SOL = 'So11111111111111111111111111111111111111112';
const JLP_MINT = '27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4'; // real, confirmed 2026-08-07 via Jupiter's own token search API
const KAMINO_RESERVE = 'D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59'; // real, decoded and cross-checked twice this month
const ROUND_TRIP_FEE = 0.0266; // established this month, real venue-checked figure
const LEG_START_USD = 375; // $1500 / 4, even split for now -- weighting configurable after review
const REAL_ONE_TIME_GAS_USD = 0.0007; // one signature's real base fee at ~$73/SOL, applied ONCE at entry for JLP/Kamino, not per-tick

const STATE_FILE = path.join(__dirname, 'four_leg_sim_state.json');
const LOG_FILE = path.join(__dirname, 'four_leg_sim_trades.jsonl');

function loadState() {
  if (fs.existsSync(STATE_FILE)) {
    try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch (e) {}
  }
  return {
    startedAt: new Date().toISOString(),
    legs: {
      d3m: { capitalUsd: LEG_START_USD, openPositions: {}, closedCount: 0, realizedPnlUsd: 0 },
      xf2y3g: { capitalUsd: LEG_START_USD, openPositions: {}, closedCount: 0, realizedPnlUsd: 0 },
      jlp: { initialized: false, units: 0, entryPriceUsd: null, lastPriceUsd: null, capitalUsd: LEG_START_USD },
      kamino: { initialized: false, kTokens: 0, entryExchangeRate: null, lastExchangeRate: null, capitalUsd: LEG_START_USD },
    },
    seenSigsD3M: [], seenSigsXf2y3g: [],
  };
}
function saveState() { fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 1)); }
function logEvent(entry) { fs.appendFileSync(LOG_FILE, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n'); }

let state = loadState();
const seenSigsD3M = new Set(state.seenSigsD3M || []);
const seenSigsXf2y3g = new Set(state.seenSigsXf2y3g || []);

// ---------- shared copy-trade logic (D3M leg + 8XF2y3g leg) ----------
// Identical to d3m_papertrade.js's real, fixed per-leg SOL matching -- generalized to take
// the tracked address as a parameter so it serves either leg without duplicated logic drift.
function getSolAmountForLeg(tx, addr, tokenLeg) {
  const counterparty = tokenLeg.fromUserAccount === addr ? tokenLeg.toUserAccount : tokenLeg.fromUserAccount;
  const solTokenLeg = (tx.tokenTransfers || []).find(t =>
    t.mint === SOL &&
    ((t.fromUserAccount === addr && t.toUserAccount === counterparty) ||
     (t.toUserAccount === addr && t.fromUserAccount === counterparty))
  );
  if (solTokenLeg) return solTokenLeg.tokenAmount;
  const nativeLeg = (tx.nativeTransfers || []).find(n =>
    (n.fromUserAccount === addr && n.toUserAccount === counterparty) ||
    (n.toUserAccount === addr && n.fromUserAccount === counterparty)
  );
  if (nativeLeg) return nativeLeg.amount / 1e9;
  return null;
}

async function fetchParsedTx(sig) {
  await acquireSlot('production');
  const res = await fetch('https://api.helius.xyz/v0/transactions/?api-key=' + HELIUS_KEY, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ transactions: [sig] })
  });
  if (!res.ok) return null;
  const j = await res.json();
  return j[0] || null;
}

// Real, live SOL/USD price -- reused for converting each copy-trade leg's SOL-denominated
// size into the shared USD ledger, and refreshed on demand rather than hardcoded.
let cachedSolUsd = 74, cachedSolUsdAt = 0;
async function getSolUsd() {
  if (Date.now() - cachedSolUsdAt < 60_000) return cachedSolUsd;
  try {
    const r = await fetch('https://lite-api.jup.ag/swap/v1/quote?inputMint=' + SOL + '&outputMint=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&amount=1000000000&slippageBps=50');
    const j = await r.json();
    if (j.outAmount) { cachedSolUsd = Number(j.outAmount) / 1e6; cachedSolUsdAt = Date.now(); }
  } catch (e) {}
  return cachedSolUsd;
}

async function handleCopyTradeSignature(legName, trackedAddr, sig, seenSigs) {
  if (seenSigs.has(sig)) return;
  seenSigs.add(sig);
  state['seenSigs' + (legName === 'd3m' ? 'D3M' : 'Xf2y3g')] = [...seenSigs].slice(-2000);

  const tx = await fetchParsedTx(sig);
  if (!tx || tx.type !== 'SWAP') return;

  const tokenLegs = (tx.tokenTransfers || []).filter(t => t.mint !== SOL && (t.fromUserAccount === trackedAddr || t.toUserAccount === trackedAddr));
  if (tokenLegs.length === 0) return;

  const leg = state.legs[legName];
  const solUsd = await getSolUsd();

  for (const tl of tokenLegs) {
    const mint = tl.mint;
    const solAmount = getSolAmountForLeg(tx, trackedAddr, tl);
    if (solAmount === null) {
      console.log(`[four-leg-sim] [${legName}] TOKEN-TO-TOKEN SWAP, no direct SOL leg -- skipping (not fabricating a price) mint=${mint.slice(0, 8)} sig=${sig}`);
      continue;
    }
    const isBuy = tl.toUserAccount === trackedAddr;
    const priceSolPerToken = solAmount / tl.tokenAmount;
    const nowIso = new Date().toISOString();

    if (isBuy) {
      if (leg.openPositions[mint]) continue; // already tracking this mint for this leg
      // Real, proven D3M sizing behavior (1-2% of book) reused as the per-position sizing rule
      // for both copy-trade legs -- consistent with the rest of this project's established sizing basis.
      const sizeUsd = leg.capitalUsd * 0.015; // 1.5%, midpoint of the established 1-2% band
      leg.openPositions[mint] = { entryPriceSolPerToken: priceSolPerToken, sizeUsd, entryTs: nowIso, entrySig: sig };
      console.log(`[four-leg-sim] [${legName}] SIM BUY mint=${mint.slice(0, 8)} sizeUsd=${sizeUsd.toFixed(2)}`);
      logEvent({ leg: legName, action: 'BUY', mint, sizeUsd, priceSolPerToken, sig });
    } else {
      const pos = leg.openPositions[mint];
      if (!pos) continue;
      const grossPct = 100 * (priceSolPerToken - pos.entryPriceSolPerToken) / pos.entryPriceSolPerToken;
      const netPct = grossPct - 100 * ROUND_TRIP_FEE;
      const pnlUsd = pos.sizeUsd * (netPct / 100);
      leg.capitalUsd += pnlUsd;
      leg.realizedPnlUsd += pnlUsd;
      leg.closedCount++;
      delete leg.openPositions[mint];
      console.log(`[four-leg-sim] [${legName}] SIM SELL mint=${mint.slice(0, 8)} netPct=${netPct.toFixed(1)}% pnlUsd=${pnlUsd.toFixed(2)} newCapitalUsd=${leg.capitalUsd.toFixed(2)}`);
      logEvent({ leg: legName, action: 'SELL', mint, netPct, pnlUsd, capitalUsdAfter: leg.capitalUsd, sig });
    }
  }
  saveState();
}

// ---------- JLP leg: real live price mark-to-market ----------
async function getJlpPriceUsd() {
  const r = await fetch('https://lite-api.jup.ag/tokens/v2/search?query=' + JLP_MINT);
  if (!r.ok) return null;
  const j = await r.json();
  const entry = Array.isArray(j) ? j.find(t => t.id === JLP_MINT) : null;
  return entry && entry.usdPrice ? Number(entry.usdPrice) : null;
}

async function tickJlp() {
  const leg = state.legs.jlp;
  const price = await getJlpPriceUsd();
  if (!price) { console.log('[four-leg-sim] [jlp] real price fetch failed this tick, skipping'); return; }

  if (!leg.initialized) {
    const netStartUsd = LEG_START_USD - REAL_ONE_TIME_GAS_USD; // real one-time entry gas, charged once
    leg.units = netStartUsd / price;
    leg.entryPriceUsd = price;
    leg.initialized = true;
    console.log(`[four-leg-sim] [jlp] INITIALIZED entryPriceUsd=${price.toFixed(4)} units=${leg.units.toFixed(4)}`);
    logEvent({ leg: 'jlp', action: 'INIT', entryPriceUsd: price, units: leg.units });
  }
  leg.lastPriceUsd = price;
  leg.capitalUsd = leg.units * price;
  saveState();
}

// ---------- Kamino leg: real Reserve decode mark-to-market ----------
async function decodeKaminoExchangeRate() {
  const res = await fetch('https://mainnet.helius-rpc.com/?api-key=' + HELIUS_KEY, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getAccountInfo', params: [KAMINO_RESERVE, { encoding: 'base64' }] })
  });
  const j = await res.json();
  if (!j.result || !j.result.value) return null;
  const buf = Buffer.from(j.result.value.data[0], 'base64');
  const d = KAMINO_SDK.Reserve.layout.decode(buf.slice(8));
  const SF = 2n ** 60n;
  const avail = BigInt(d.liquidity.totalAvailableAmount.toString());
  const borrowed = BigInt(d.liquidity.borrowedAmountSf.toString()) / SF;
  const totalDeposits = avail + borrowed;
  const kSupply = BigInt(d.collateral.mintTotalSupply.toString());
  if (kSupply === 0n) return null;
  return Number(totalDeposits) / Number(kSupply); // real USDC per kToken, same method validated earlier this month
}

async function tickKamino() {
  const leg = state.legs.kamino;
  let rate;
  try { rate = await decodeKaminoExchangeRate(); } catch (e) { console.log('[four-leg-sim] [kamino] decode error this tick:', e.message); return; }
  if (!rate) { console.log('[four-leg-sim] [kamino] real decode failed this tick, skipping'); return; }

  if (!leg.initialized) {
    const netStartUsd = LEG_START_USD - REAL_ONE_TIME_GAS_USD;
    leg.kTokens = netStartUsd / rate;
    leg.entryExchangeRate = rate;
    leg.initialized = true;
    console.log(`[four-leg-sim] [kamino] INITIALIZED entryExchangeRate=${rate.toFixed(6)} kTokens=${leg.kTokens.toFixed(4)}`);
    logEvent({ leg: 'kamino', action: 'INIT', entryExchangeRate: rate, kTokens: leg.kTokens });
  }
  leg.lastExchangeRate = rate;
  leg.capitalUsd = leg.kTokens * rate;
  saveState();
}

// ---------- combined status ----------
function printCombinedStatus() {
  const legs = state.legs;
  const total = legs.d3m.capitalUsd + legs.xf2y3g.capitalUsd + legs.jlp.capitalUsd + legs.kamino.capitalUsd;
  const baseline = LEG_START_USD * 4;
  console.log('[four-leg-sim] ==== COMBINED STATUS ====');
  console.log(`  d3m:    $${legs.d3m.capitalUsd.toFixed(2)} (closed=${legs.d3m.closedCount}, open=${Object.keys(legs.d3m.openPositions).length})`);
  console.log(`  xf2y3g: $${legs.xf2y3g.capitalUsd.toFixed(2)} (closed=${legs.xf2y3g.closedCount}, open=${Object.keys(legs.xf2y3g.openPositions).length})`);
  console.log(`  jlp:    $${legs.jlp.capitalUsd.toFixed(2)} (price=${legs.jlp.lastPriceUsd ? legs.jlp.lastPriceUsd.toFixed(4) : 'n/a'})`);
  console.log(`  kamino: $${legs.kamino.capitalUsd.toFixed(2)} (rate=${legs.kamino.lastExchangeRate ? legs.kamino.lastExchangeRate.toFixed(6) : 'n/a'})`);
  console.log(`  TOTAL:  $${total.toFixed(2)} vs baseline $${baseline.toFixed(2)} (${(100 * (total - baseline) / baseline).toFixed(3)}%)`);
}

// ---------- boot ----------
console.log('[four-leg-sim] DRY RUN -- no wallet, no signing, no real orders. $1500 split $375/leg: D3M, 8XF2y3g, JLP, Kamino.');
printCombinedStatus();

let ws = null, connectedAt = Date.now(), reconnectAttempts = 0;
const SUSTAINED_CONNECTION_MS = 30000;
const subs = {}; // subId -> legName

function connect() {
  ws = new WebSocket(`wss://mainnet.helius-rpc.com/?api-key=${HELIUS_KEY}`);
  connectedAt = Date.now();
  ws.onopen = () => {
    console.log('[four-leg-sim] websocket open, subscribing to D3M and 8XF2y3g logs...');
    ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'logsSubscribe', params: [{ mentions: [D3M] }, { commitment: 'confirmed' }] }));
    ws.send(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'logsSubscribe', params: [{ mentions: [XF2Y3G] }, { commitment: 'confirmed' }] }));
  };
  ws.onmessage = (ev) => {
    lastMsgAt = Date.now();
    const msg = JSON.parse(ev.data.toString());
    if (msg.result !== undefined && msg.id === 1) { subs[msg.result] = 'd3m'; console.log('[four-leg-sim] D3M subscription confirmed, subId=' + msg.result); return; }
    if (msg.result !== undefined && msg.id === 2) { subs[msg.result] = 'xf2y3g'; console.log('[four-leg-sim] 8XF2y3g subscription confirmed, subId=' + msg.result); return; }
    if (msg.method === 'logsNotification') {
      const subId = msg.params.subscription;
      const legName = subs[subId];
      if (!legName) return;
      const sig = msg.params.result.value.signature;
      const trackedAddr = legName === 'd3m' ? D3M : XF2Y3G;
      const seenSigs = legName === 'd3m' ? seenSigsD3M : seenSigsXf2y3g;
      handleCopyTradeSignature(legName, trackedAddr, sig, seenSigs).catch(e => console.log(`[four-leg-sim] [${legName}] error handling sig`, sig, e.message));
    }
  };
  ws.onerror = (e) => console.log('[four-leg-sim] WS ERROR', e.message);
  ws.onclose = (ev) => {
    const aliveMs = Date.now() - connectedAt;
    if (aliveMs >= SUSTAINED_CONNECTION_MS) reconnectAttempts = 0; else reconnectAttempts++;
    const delaySec = Math.min(120, 2 ** reconnectAttempts);
    console.log(`[four-leg-sim] WS closed. code=${ev.code} aliveMs=${aliveMs} -- reconnecting in ${delaySec}s`);
    setTimeout(connect, delaySec * 1000);
  };
}
connect();

// Real periodic mark-to-market for the two passive legs -- 5 min cadence, real API/RPC pulls each time.
setInterval(() => { tickJlp().catch(e => console.log('[four-leg-sim] [jlp] tick error:', e.message)); }, 5 * 60 * 1000);
setInterval(() => { tickKamino().catch(e => console.log('[four-leg-sim] [kamino] tick error:', e.message)); }, 5 * 60 * 1000);
// Run once immediately on boot rather than waiting a full 5 minutes for first real data.
tickJlp().catch(e => console.log('[four-leg-sim] [jlp] initial tick error:', e.message));
tickKamino().catch(e => console.log('[four-leg-sim] [kamino] initial tick error:', e.message));

setInterval(printCombinedStatus, 15 * 60 * 1000);

// Watchdog: force a reconnect if the WS goes silent for too long -- same real, previously-confirmed-necessary
// pattern from d3m_papertrade.js (a subscription can silently die with zero further events).
let lastMsgAt = Date.now();
setInterval(() => {
  const silentForMs = Date.now() - lastMsgAt;
  if (silentForMs > 20 * 60 * 1000 && ws && ws.readyState !== WebSocket.CONNECTING) {
    console.log('[four-leg-sim] WATCHDOG: no message for ' + Math.round(silentForMs / 60000) + 'min, forcing reconnect');
    try { ws.close(); } catch (e) {}
  }
}, 5 * 60 * 1000);
