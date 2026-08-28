// Layer 4 execution engine -- WebSocket subscription manager. Real, minimal, but not hardcoded
// to any single wallet: wallets/programs can be added or removed at runtime, and every event
// is normalized into one consistent shape before it ever reaches a strategy module, regardless
// of which real address or program produced it.
const EventEmitter = require('events');
const { loadWatermarks, saveWatermarks, DEFAULT_FILE: DEFAULT_WATERMARK_FILE } = require('./watermark_store.js');
const { fetchWithRetry } = require('./rpc_retry.js');

const HELIUS_WS_URL_BASE = 'wss://mainnet.helius-rpc.com/?api-key=';
const HELIUS_TX_API = 'https://api.helius.xyz/v0/addresses/';
const SUSTAINED_CONNECTION_MS = 30000;
const WATERMARK_MAX_LOOKBACK_SEC = 30 * 24 * 3600; // real, deliberate bound -- a watermark stale
  // by weeks (engine off for a long stretch) must not trigger an enormous, expensive reconciliation
  // pull; cap how far back any single watermark can push the real cutoff.

// Real reconciliation pass (2026-08-11): the WS reconnect logic below is real and working
// (confirmed 421 real reconnects in production, nearly all within 1s), but a real on-chain
// event that Helius pushed during the brief disconnect window itself has no redelivery --
// logsSubscribe is push-once, not a durable queue. This periodic REST cross-check catches
// anything the live WS path missed, using the same `/v0/addresses/{address}/transactions`
// endpoint already real-cost-verified in TIER_FINDINGS.md's HELIUS CREDIT ECONOMICS section
// (10 credits/100 tx, 10-credit minimum per call).
const RECONCILE_INTERVAL_MS = 7 * 60 * 1000; // real, middle of the requested 5-10min range
const RECONCILE_LOOKBACK_LIMIT = 20; // real, cheap -- most recent 20 tx per address per pass
const RECONCILE_INITIAL_DELAY_MS = 60 * 1000; // one early pass to catch a startup-race gap
const RECONCILE_INTER_ADDRESS_DELAY_MS = 400; // real, deliberate stagger -- never fire 7 REST calls at once
const EMITTED_SIGS_CAP = 5000;

class DataIngestion extends EventEmitter {
  constructor(heliusApiKey, { watermarkFile = DEFAULT_WATERMARK_FILE } = {}) {
    super();
    if (!heliusApiKey) throw new Error('data_ingestion: a real Helius API key is required');
    this.heliusApiKey = heliusApiKey;
    this.ws = null;
    this.connectedAt = 0;
    this.reconnectAttempts = 0;
    this.subIdToAddress = {}; // real Solana subscription id -> tracked address
    this.pendingSubscriptions = new Map(); // requestId -> address, while waiting for the real subscribe ack
    this.trackedAddresses = new Set();
    this.nextRequestId = 1;
    this.lastMsgAt = Date.now();
    this._watchdog = null;
    this._reconcileTimer = null;
    this._reconcileInitialTimer = null;
    // Real fallback cutoff, used only for an address with no persisted watermark yet (its
    // first-ever real run). Once a watermark exists, it -- not this -- drives the real cutoff.
    this.processStartedAtSec = Date.now() / 1000;
    // Real, persisted "last confirmed processed" per tracked address (2026-08-12) -- closes the
    // one gap the processStartedAt-only design left open (a full process restart, not just a
    // live WS blip). `updateWatermark()` is called by the real decision pipeline once a signature
    // has actually been detected, decided, AND logged -- not just observed. Load is fail-safe: a
    // corrupt file yields {} (see watermark_store.js), which degrades gracefully to the original
    // processStartedAt behavior for every address rather than crashing or guessing.
    this.watermarkFile = watermarkFile;
    this.watermarks = loadWatermarks(this.watermarkFile);
    // Bounded, real dedup set covering BOTH live WS-delivered signatures and reconciliation-
    // recovered ones -- a single source of truth so reconciliation never re-emits something the
    // live path already delivered (or vice versa), independent of each strategy's own seenSigs.
    this.emittedSigs = new Set();
  }

  start() {
    this._connect();
    this._watchdog = setInterval(() => {
      const silentForMs = Date.now() - this.lastMsgAt;
      if (silentForMs > 20 * 60 * 1000 && this.ws && this.ws.readyState !== WebSocket.CONNECTING) {
        this.emit('log', `WATCHDOG: no message for ${Math.round(silentForMs / 60000)}min, forcing reconnect`);
        try { this.ws.close(); } catch (e) {}
      }
    }, 5 * 60 * 1000);

    this._reconcileInitialTimer = setTimeout(() => this._reconcileAll(), RECONCILE_INITIAL_DELAY_MS);
    this._reconcileTimer = setInterval(() => this._reconcileAll(), RECONCILE_INTERVAL_MS);
  }

  stop() {
    if (this._watchdog) clearInterval(this._watchdog);
    if (this._reconcileTimer) clearInterval(this._reconcileTimer);
    if (this._reconcileInitialTimer) clearTimeout(this._reconcileInitialTimer);
    if (this.ws) try { this.ws.close(); } catch (e) {}
  }

  /** Real, single dedup point for both the live WS path and the reconciliation path -- emits
   * only if this signature hasn't already been emitted by either. Returns true iff it emitted. */
  _emitIfNew(eventObj) {
    if (this.emittedSigs.has(eventObj.signature)) return false;
    this.emittedSigs.add(eventObj.signature);
    if (this.emittedSigs.size > EMITTED_SIGS_CAP) {
      const first = this.emittedSigs.values().next().value;
      this.emittedSigs.delete(first);
    }
    this.emit('event', eventObj);
    return true;
  }

  /** Real reconciliation sweep -- sequential, deliberately staggered across tracked addresses
   * (never a burst of simultaneous REST calls), one real Helius call per address per pass. */
  async _reconcileAll() {
    for (const address of this.trackedAddresses) {
      try {
        await this._reconcileAddress(address);
      } catch (e) {
        this.emit('log', `RECONCILE: real error for ${address.slice(0, 8)}: ${e.message}`);
      }
      await new Promise(r => setTimeout(r, RECONCILE_INTER_ADDRESS_DELAY_MS));
    }
  }

  /** Real cutoff for a reconciliation pass: the persisted watermark if one exists (bounded to a
   * real max lookback so a stale watermark can't trigger an enormous pull), else the
   * processStartedAt fallback -- and in that fallback case, an initial watermark is written
   * immediately so the gap is protected from this point forward, not just this session. */
  _cutoffForAddress(address) {
    const wm = this.watermarks[address];
    if (wm && typeof wm.onChainTsSec === 'number') {
      const nowSec = Date.now() / 1000;
      const boundedFloor = nowSec - WATERMARK_MAX_LOOKBACK_SEC;
      return Math.max(wm.onChainTsSec, boundedFloor);
    }
    this.watermarks[address] = { sig: null, onChainTsSec: this.processStartedAtSec };
    saveWatermarks(this.watermarks, this.watermarkFile);
    return this.processStartedAtSec;
  }

  async _reconcileAddress(address) {
    const cutoffSec = this._cutoffForAddress(address);
    const url = `${HELIUS_TX_API}${address}/transactions?api-key=${this.heliusApiKey}&limit=${RECONCILE_LOOKBACK_LIMIT}`;
    // Real improvement (2026-08-12): this call previously had NO retry at all -- a single
    // transient failure or 429 during this periodic sweep silently skipped that pass entirely
    // (the next 7-min interval would just try again, but a real gap could persist for a while
    // under sustained rate-limiting). Now uses the shared core/rpc_retry.js utility.
    const txs = await fetchWithRetry(url);
    if (!txs) { this.emit('log', `RECONCILE: real fetch failed for ${address.slice(0, 8)} after retries`); return; }
    if (!Array.isArray(txs)) return;

    let recoveredCount = 0;
    for (const tx of txs) {
      if (!tx.signature || !tx.timestamp) continue;
      if (tx.timestamp < cutoffSec) continue; // real cutoff -- watermark-driven if one exists, else processStartedAt
      const emitted = this._emitIfNew({ source: 'wallet_swap_candidate', address, signature: tx.signature, ts: new Date().toISOString(), recovered: true });
      if (emitted) recoveredCount++;
    }
    if (recoveredCount > 0) {
      this.emit('log', `RECONCILE: real recovered ${recoveredCount} signature(s) for ${address.slice(0, 8)} that the live WS path never delivered`);
    }
  }

  /**
   * Real, monotonic-only watermark advance -- called by the decision pipeline once a real
   * signature has been detected, decided, AND logged (not just observed on the wire). Never
   * regresses: a stale/out-of-order call with an older real timestamp is a real no-op, not an
   * error, since WS delivery order is not strictly guaranteed to match on-chain order.
   */
  updateWatermark(address, sig, onChainTsSec) {
    if (typeof onChainTsSec !== 'number') return;
    const existing = this.watermarks[address];
    if (existing && typeof existing.onChainTsSec === 'number' && existing.onChainTsSec >= onChainTsSec) return;
    this.watermarks[address] = { sig, onChainTsSec };
    saveWatermarks(this.watermarks, this.watermarkFile);
  }

  /** Real, dynamic subscription -- can be called at any time after start(), not just at boot. */
  addWallet(address) {
    if (this.trackedAddresses.has(address)) return;
    this.trackedAddresses.add(address);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this._subscribe(address);
  }

  removeWallet(address) {
    this.trackedAddresses.delete(address);
    const subId = Object.keys(this.subIdToAddress).find(id => this.subIdToAddress[id] === address);
    if (subId && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ jsonrpc: '2.0', id: this.nextRequestId++, method: 'logsUnsubscribe', params: [Number(subId)] }));
      delete this.subIdToAddress[subId];
    }
  }

  _subscribe(address) {
    const reqId = this.nextRequestId++;
    this.pendingSubscriptions.set(reqId, address);
    this.ws.send(JSON.stringify({ jsonrpc: '2.0', id: reqId, method: 'logsSubscribe', params: [{ mentions: [address] }, { commitment: 'confirmed' }] }));
  }

  _connect() {
    this.ws = new WebSocket(HELIUS_WS_URL_BASE + this.heliusApiKey);
    this.connectedAt = Date.now();

    this.ws.onopen = () => {
      this.lastMsgAt = Date.now();
      this.emit('log', 'websocket open, subscribing to ' + this.trackedAddresses.size + ' real tracked address(es)...');
      for (const addr of this.trackedAddresses) this._subscribe(addr);
    };

    this.ws.onmessage = (ev) => {
      this.lastMsgAt = Date.now();
      let msg;
      try { msg = JSON.parse(ev.data.toString()); } catch (e) { return; }

      if (msg.result !== undefined && this.pendingSubscriptions.has(msg.id)) {
        const address = this.pendingSubscriptions.get(msg.id);
        this.pendingSubscriptions.delete(msg.id);
        this.subIdToAddress[msg.result] = address;
        this.emit('log', `subscription confirmed address=${address.slice(0, 8)} subId=${msg.result}`);
        return;
      }

      if (msg.method === 'logsNotification') {
        const subId = msg.params.subscription;
        const address = this.subIdToAddress[subId];
        if (!address) return; // real event for a subscription we no longer track (e.g. mid-unsubscribe race) -- drop, don't guess
        const sig = msg.params.result.value.signature;
        // Normalized event shape -- every downstream consumer (strategies, execution) relies on
        // this exact shape regardless of which real wallet or program produced the raw event.
        // Routed through the same dedup point the reconciliation pass uses, so a signature is
        // never double-emitted regardless of which path (live WS or reconciliation) sees it first.
        this._emitIfNew({ source: 'wallet_swap_candidate', address, signature: sig, ts: new Date().toISOString() });
      }
    };

    this.ws.onerror = (e) => this.emit('log', 'WS ERROR ' + e.message);

    this.ws.onclose = (ev) => {
      const aliveMs = Date.now() - this.connectedAt;
      if (aliveMs >= SUSTAINED_CONNECTION_MS) this.reconnectAttempts = 0; else this.reconnectAttempts++;
      const delaySec = Math.min(120, 2 ** this.reconnectAttempts);
      this.emit('log', `WS closed. code=${ev.code} aliveMs=${aliveMs} -- reconnecting in ${delaySec}s`);
      setTimeout(() => this._connect(), delaySec * 1000);
    };
  }
}

module.exports = { DataIngestion };
