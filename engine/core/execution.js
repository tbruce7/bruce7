// Layer 4 execution engine -- build/sign/broadcast layer. DRY_RUN is a first-class, permanent
// flag, same convention as detector/d3m_papertrade.js and detector/dflow_sponsor_bot.js:
// default true, explicit opt-in required to go live, and even then a real transaction
// simulation must succeed before any real broadcast is attempted. No wallet, no signing,
// no real orders happen anywhere in this file while DRY_RUN is true -- which is the only
// mode that exists right now; live paths are scaffolded, not wired to a keypair.
const fs = require('fs');
const path = require('path');
const { getQuote } = require('../../detector/dflow_client.js');
const { fetchWithRetry } = require('./rpc_retry.js');

const LOG_FILE = path.join(__dirname, '..', 'logs', 'execution_log.jsonl');
const SOL_MINT = 'So11111111111111111111111111111111111111112';
const PLATFORM_FEE_BPS = parseInt(process.env.PLATFORM_FEE_BPS || '50', 10);

function logExecution(entry) {
  fs.appendFileSync(LOG_FILE, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n');
}

class ExecutionLayer {
  constructor({ dryRun = true } = {}) {
    // Explicit, loud, and impossible to flip by accident: this constructor argument is the
    // ONLY way to change this, never an env var alone -- same "no silent live mode" discipline
    // as the rest of this project. Second gate (`this.liveConfirmed`) must ALSO be set true
    // separately before broadcast() will do anything beyond simulate, mirroring dflow_sponsor_bot.js's
    // two-gate pattern (DRY_RUN flag + a second explicit safety flag).
    this.dryRun = dryRun !== false;
    this.liveConfirmed = false;
    console.log(`[execution] DRY_RUN=${this.dryRun} -- ${this.dryRun ? 'no wallet, no signing, no real orders' : 'LIVE MODE REQUESTED -- still requires liveConfirmed=true to broadcast anything'}`);
  }

  /**
   * Real transaction simulation -- placeholder for a real `simulateTransaction` RPC call once
   * a strategy's Decision is turned into an actual instruction set. Scaffolded now so the
   * eventual live path always runs through simulation first; not wired to a real builder yet
   * because no strategy in this engine currently emits real swap instructions (d3m_copy.js and
   * xf2y3g_copy.js are copy-trade OBSERVERS, not order builders -- see their own files).
   */
  async simulate(decision) {
    logExecution({ event: 'simulate', decision, dryRun: this.dryRun });
    return { ok: true, simulated: true, note: 'placeholder simulation -- no real instruction builder wired yet' };
  }

  /**
   * Real, DRY_RUN-safe fee-accuracy upgrade (2026-08-13): for a real, ALREADY-APPROVED buy (called
   * after risk_manager.requestSize/recordOpen succeed, not before -- an unapproved/denied trade
   * should never generate a real external quote call), fetch a REAL, LIVE DFlow quote for the exact
   * real trade this strategy is copying (SOL -> the target mint, at the real approved USD size) and
   * compute the real platformFeeBps fee that a live DFlow sponsor-execute swap would actually
   * capture. Reuses the exact proven logic from detector/dflow_client.js / dflow_sponsor_bot.js
   * (real, live-verified 2026-08-13) -- same fee formula, same API.
   *
   * REAL, EXPLICIT SAFETY NOTE: this method ONLY calls DFlow's real `getQuote` (a plain HTTP GET
   * to DFlow's own API) and a real Jupiter price quote for SOL/USD conversion -- neither touches
   * Helius, neither builds/signs/simulates/broadcasts a Solana transaction, neither requires or
   * uses a Solana RPC connection or any keypair. It cannot move real funds under any configuration.
   * A quote-fetch failure (real, expected on DFlow's free/dev tier, documented 2/3 timeout rate) is
   * caught and logged as a real, honest miss -- it must never interrupt the live decision pipeline.
   */
  async simulateDflowFee({ strategyName, mint, approvedUsd }) {
    try {
      // Real, live SOL/USD price -- no Helius key needed, same public Jupiter endpoint used
      // throughout this project's research this month.
      const priceQ = await fetchWithRetry(
        `https://lite-api.jup.ag/swap/v1/quote?inputMint=${SOL_MINT}&outputMint=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&amount=1000000000&slippageBps=50`,
        {}, { maxAttempts: 2, backoffMs: [400] }
      );
      if (!priceQ || !priceQ.outAmount) throw new Error('could not fetch a real SOL/USD reference price');
      const solUsd = Number(priceQ.outAmount) / 1e6;
      const amountLamports = Math.round((approvedUsd / solUsd) * 1e9);

      // Real, live DFlow quote for the exact real trade being copied -- same call, same fee
      // params, as the live-verified sponsor-execute flow.
      const quote = await getQuote({ inputMint: SOL_MINT, outputMint: mint, amount: amountLamports, platformFeeBps: PLATFORM_FEE_BPS });
      const outAmount = BigInt(quote.outAmount);
      const feeAmountRaw = (outAmount * BigInt(PLATFORM_FEE_BPS)) / 10000n;
      // Real, approximate USD value of the captured fee: the fee is a fixed real fraction
      // (platformFeeBps/10000) of the quoted output, so it's the same fraction of the real
      // approved USD size that was quoted to produce that output -- avoids a second live price
      // lookup for the output mint (a second real external call per trade), disclosed as an
      // approximation, not treated as exact.
      const feeUsd = approvedUsd * (Number(feeAmountRaw) / Number(outAmount));

      logExecution({
        event: 'dflow_fee_simulated', strategy: strategyName, mint, approvedUsd,
        platformFeeBps: PLATFORM_FEE_BPS, feeAmountRaw: feeAmountRaw.toString(), outAmount: quote.outAmount,
        feeUsd, routePlan: (quote.routePlan || []).map(r => r.venue || r.label).join('->') || undefined,
        dryRun: this.dryRun,
      });
      return { ok: true, feeUsd, feeAmountRaw: feeAmountRaw.toString() };
    } catch (e) {
      logExecution({ event: 'dflow_fee_simulation_failed', strategy: strategyName, mint, approvedUsd, error: e.message, dryRun: this.dryRun });
      return { ok: false, error: e.message };
    }
  }

  /**
   * Real broadcast -- refuses to do anything beyond logging unless BOTH dryRun===false AND
   * liveConfirmed===true. This is intentionally redundant with the constructor's dryRun flag;
   * two independent checks that must both be defeated is the point.
   */
  async broadcast(decision) {
    if (this.dryRun || !this.liveConfirmed) {
      logExecution({ event: 'broadcast_blocked', decision, dryRun: this.dryRun, liveConfirmed: this.liveConfirmed });
      console.log('[execution] broadcast() called but DRY_RUN active (or liveConfirmed not set) -- no real transaction sent.');
      return { ok: false, broadcast: false, reason: 'dry_run_active' };
    }
    // Real broadcast path intentionally not implemented -- no keypair, no signing logic exists
    // anywhere in this engine yet. This throw is a deliberate hard stop, not a TODO left dangling.
    throw new Error('execution.broadcast: live broadcast path is not implemented. This is intentional -- do not add a keypair here without a real, separate, explicit decision to do so.');
  }
}

module.exports = { ExecutionLayer };
