// D3MuDmrs live copy-trade PAPER SIMULATION -- forward-looking dry run.
// DRY RUN -- no wallet, no signing, no real execution, no funds moved. Read-only WebSocket + REST parsing only.
process.loadEnvFile('C:/Users/Hector/solana-arb-bot/.env');
const fs = require('fs');
const path = require('path');
// Explicitly the PRODUCTION key -- this is a continuously-running background process, not an
// ad-hoc research script. Split 2026-08-05, see helius_rate_limiter.js for the matching per-key split.
const HELIUS_KEY = process.env.HELIUS_API_KEY_PRODUCTION;
if (!HELIUS_KEY) {
  console.error('[papertrade] HELIUS_API_KEY_PRODUCTION missing from .env — refusing to start.');
  process.exit(1);
}
const { acquireSlot } = require('./helius_rate_limiter.js');

const D3M = 'D3MuDmrs2dm6U9CiZur651CnPjLwUWjs9p1a3PoDs76H';
const SOL = 'So11111111111111111111111111111111111111112';
const ROUND_TRIP_FEE = 0.0266; // real, established this month
const START_CAPITAL = 1500; // USD-equivalent, tracked in SOL terms below
const SIZING_PCTS = [0.01, 0.02]; // both bands tracked in parallel, per established 1-2% Kelly sizing

const STATE_FILE = path.join(__dirname, 'd3m_papertrade_state.json');
const LOG_FILE = path.join(__dirname, 'd3m_papertrade_trades.jsonl');

function loadState() {
  if (fs.existsSync(STATE_FILE)) {
    try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch (e) {}
  }
  const books = {};
  for (const pct of SIZING_PCTS) books[pct] = { capitalSol: START_CAPITAL / 74, openPositions: {}, closedCount: 0, totalPnlSol: 0 };
  return { startedAt: new Date().toISOString(), solUsdAtStart: 74, books, seenSigs: [] };
}
function saveState(state) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 1));
}

let state = loadState();
const seenSigs = new Set(state.seenSigs || []);

function logTrade(entry) {
  fs.appendFileSync(LOG_FILE, JSON.stringify(entry) + '\n');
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

// FIX 2026-08-06: root cause of the token-to-token corruption bug -- this MUST resolve the SOL leg
// per-tokenLeg, matched to that specific leg's own counterparty. The original version computed one
// SOL amount for the whole transaction (matched to whichever tokenLeg it happened to find first) and
// reused it across every tokenLeg in the loop -- when D3M made a direct token-to-token swap (no SOL
// intermediary, e.g. real tx 3ZwsZ97W...) this silently applied an unrelated mint's SOL amount to a
// completely different mint's token leg, producing nonsensical prices (99,897%-102,345% "gains") that
// then cascaded into corrupted capital/sizing for every subsequent simulated trade. Never reuse a
// single transaction-level SOL amount across multiple independent token legs -- see this bug for why.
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
  return null; // no real SOL leg matched to THIS leg's counterparty -- genuine token-to-token, caller must skip
}

async function handleSignature(sig) {
  if (seenSigs.has(sig)) return;
  seenSigs.add(sig);
  state.seenSigs = [...seenSigs].slice(-2000); // bounded memory

  const tx = await fetchParsedTx(sig);
  if (!tx || tx.type !== 'SWAP') return;

  const tokenLegs = (tx.tokenTransfers || []).filter(t => t.mint !== SOL && (t.fromUserAccount === D3M || t.toUserAccount === D3M));
  if (tokenLegs.length === 0) {
    console.log('[papertrade] real D3M swap seen but no real token legs found, skipping', sig);
    return;
  }

  for (const tl of tokenLegs) {
    const mint = tl.mint;
    const solAmount = getSolAmountForLeg(tx, D3M, tl);
    if (solAmount === null) {
      // Genuine token-to-token swap (e.g. memecoin-for-memecoin, no SOL intermediary) -- explicitly
      // skip rather than fabricate a price basis. Logged loudly so this is auditable, same standard
      // as every other script this month.
      console.log(`[papertrade] TOKEN-TO-TOKEN SWAP DETECTED, no direct SOL leg for this counterparty -- skipping (not fabricating a price) mint=${mint.slice(0,8)} sig=${sig}`);
      continue;
    }
    const isBuy = tl.toUserAccount === D3M;
    const priceSolPerToken = solAmount / tl.tokenAmount;
    const nowIso = new Date().toISOString();

    for (const pct of SIZING_PCTS) {
      const book = state.books[pct];
      if (isBuy) {
        if (book.openPositions[mint]) continue; // already have a simulated position open on this mint for this book
        const sizeSol = book.capitalSol * pct;
        book.openPositions[mint] = { entryPriceSolPerToken: priceSolPerToken, sizeSol, entryTs: nowIso, entrySig: sig };
        console.log(`[papertrade] SIM BUY (${pct*100}% book) mint=${mint.slice(0,8)} sizeSol=${sizeSol.toFixed(4)} price=${priceSolPerToken.toExponential(3)}`);
        logTrade({ book: pct, action: 'BUY', mint, sizeSol, priceSolPerToken, ts: nowIso, sig });
      } else {
        const pos = book.openPositions[mint];
        if (!pos) continue; // no real follower position open (never saw the entry, or already closed) -- honestly skip, don't fabricate
        const grossPct = 100 * (priceSolPerToken - pos.entryPriceSolPerToken) / pos.entryPriceSolPerToken;
        const netPct = grossPct - 100 * ROUND_TRIP_FEE;
        const pnlSol = pos.sizeSol * (netPct / 100);
        book.capitalSol += pnlSol;
        book.totalPnlSol += pnlSol;
        book.closedCount++;
        delete book.openPositions[mint];
        console.log(`[papertrade] SIM SELL (${pct*100}% book) mint=${mint.slice(0,8)} netPct=${netPct.toFixed(1)}% pnlSol=${pnlSol.toFixed(4)} newCapitalSol=${book.capitalSol.toFixed(4)}`);
        logTrade({ book: pct, action: 'SELL', mint, netPct, pnlSol, capitalSolAfter: book.capitalSol, entryTs: pos.entryTs, exitTs: nowIso, entrySig: pos.entrySig, exitSig: sig });
      }
    }
  }
  saveState(state);
}

console.log('[papertrade] DRY RUN -- no wallet, no signing, no real execution. Simulating a follower of', D3M);
console.log('[papertrade] books:', SIZING_PCTS.map(p => `${p*100}%`).join(', '), '| start capital (each book):', START_CAPITAL, 'USD-equiv');
for (const pct of SIZING_PCTS) console.log(`[papertrade] book ${pct*100}%: capitalSol=${state.books[pct].capitalSol.toFixed(4)} openPositions=${Object.keys(state.books[pct].openPositions).length} closedCount=${state.books[pct].closedCount} totalPnlSol=${state.books[pct].totalPnlSol.toFixed(4)}`);

let confirmedWorking = false;
let firstEventAt = null;
let totalEvents = 0;
let ws = null;
let reconnectAttempts = 0;
let lastEventOrPongAt = Date.now();
const SUSTAINED_CONNECTION_MS = 30000; // a connection must survive this long before we treat it as "healthy" and reset backoff

function connect() {
  ws = new WebSocket(`wss://mainnet.helius-rpc.com/?api-key=${HELIUS_KEY}`);
  connectedAt = Date.now();

  ws.onopen = () => {
    lastEventOrPongAt = Date.now();
    console.log('[papertrade] websocket open, subscribing to D3MuDmrs logs...');
    ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'logsSubscribe', params: [{ mentions: [D3M] }, { commitment: 'confirmed' }] }));
  };

  ws.onmessage = (ev) => {
    lastEventOrPongAt = Date.now();
    const msg = JSON.parse(ev.data.toString());
    if (msg.result !== undefined && msg.id) {
      console.log('[papertrade] subscription confirmed, subId=' + msg.result);
      return;
    }
    if (msg.method === 'logsNotification') {
      totalEvents++;
      if (!firstEventAt) { firstEventAt = Date.now(); confirmedWorking = true; console.log('[papertrade] CONFIRMED WORKING -- first live event received'); }
      const sig = msg.params.result.value.signature;
      handleSignature(sig).catch(e => console.log('[papertrade] error handling sig', sig, e.message));
    }
  };

  ws.onerror = (e) => console.log('[papertrade] WS ERROR', e.message, e.error ? e.error.stack : '');
  ws.onclose = (ev) => {
    const aliveMs = Date.now() - connectedAt;
    if (aliveMs >= SUSTAINED_CONNECTION_MS) {
      reconnectAttempts = 0; // only a real, sustained connection earns a backoff reset -- a connection that
                              // opens then immediately dies must NOT look "healthy" to the backoff logic
    } else {
      reconnectAttempts++;
    }
    const delaySec = Math.min(120, 2 ** reconnectAttempts);
    console.log(`[papertrade] WS closed. code=${ev.code} reason="${ev.reason || '(none)'}" wasClean=${ev.wasClean} aliveMs=${aliveMs} total_events=${totalEvents} -- reconnecting in ${delaySec}s (attempt ${reconnectAttempts})`);
    setTimeout(connect, delaySec * 1000);
  };
}
let connectedAt = Date.now();
connect();

// Watchdog: if the socket has gone silent (no message/pong) for too long, force a reconnect --
// a "confirmed" subscription is not proof the connection stayed alive. Confirmed necessary
// 2026-08-05: this exact process's WebSocket died silently right after subscribing and sat
// with total_events=0 for ~13.6h with no reconnect logic, missing real trades during that window.
setInterval(() => {
  const silentForMs = Date.now() - lastEventOrPongAt;
  if (silentForMs > 20 * 60 * 1000 && ws && ws.readyState !== WebSocket.CONNECTING) {
    console.log('[papertrade] WATCHDOG: no message on the socket for ' + Math.round(silentForMs/60000) + 'min, forcing reconnect');
    try { ws.close(); } catch (e) {}
  }
}, 5 * 60 * 1000);

setInterval(() => {
  console.log('[papertrade] STATUS total_events=' + totalEvents, 'confirmedWorking=' + confirmedWorking, 'wsReadyState=' + (ws ? ws.readyState : 'null'));
  for (const pct of SIZING_PCTS) {
    const b = state.books[pct];
    console.log(`  book ${pct*100}%: capitalSol=${b.capitalSol.toFixed(4)} openPositions=${Object.keys(b.openPositions).length} closedCount=${b.closedCount} totalPnlSol=${b.totalPnlSol.toFixed(4)}`);
  }
}, 15 * 60 * 1000);
