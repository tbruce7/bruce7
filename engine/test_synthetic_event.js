// Synthetic end-to-end pipeline test -- injects one real, genuine, already-confirmed D3M buy
// transaction directly into the strategy layer, bypassing the live WebSocket wait, to verify
// the full real chain (strategy decision -> risk_manager.getSizingUsd -> execution DRY_RUN gate
// -> logs/engine_log.jsonl) without waiting on new real wallet activity.
//
// Two deliberate, disclosed design choices:
//   1. The injected signature is a REAL, genuine on-chain transaction (D3M's actual confirmed
//      buy of Ge87EtsjwRQbHaqQmKRno69RFTwh9bfSsm99XNxTpump, captured in detector/'s real trade
//      logs earlier this month) -- not fabricated data. "Synthetic" here means the DELIVERY path
//      is synthetic (manually injected instead of arriving via live WebSocket), not the underlying
//      transaction data, so this genuinely exercises the real strategy logic (fetchParsedTx,
//      SOL-leg matching) against real on-chain state, not a mocked stub.
//   2. This test uses an ISOLATED risk-manager state file (state/test_synthetic_ledger.json),
//      NOT the live pm2 process's real risk_ledger.json. The live `engine-copytrade` process is
//      running concurrently with its own in-memory RiskManager instance that periodically
//      overwrites the real state file -- writing a synthetic position into that same file from
//      a separate process would risk a real race condition and could silently leave a fake
//      open position sitting in the live capital ledger. Every log entry below IS appended to
//      the real, shared logs/engine_log.jsonl (tagged `synthetic: true` throughout), since logs
//      are meant to be a unified record and the tag is what prevents confusion -- only the
//      capital-ledger STATE is isolated.
process.loadEnvFile(require('path').join(__dirname, '.env'));
const fs = require('fs');
const path = require('path');

const { RiskManager } = require('./core/risk_manager.js');
const { ExecutionLayer } = require('./core/execution.js');
const { validateStrategy } = require('./core/strategy_interface.js');
const { processEvent } = require('./core/decision_pipeline.js');
const d3mStrategy = require('./strategies/d3m_copy.js');

const HELIUS_KEY = process.env.HELIUS_API_KEY_ENGINE;
if (!HELIUS_KEY) { console.error('[synthetic-test] HELIUS_API_KEY_ENGINE missing.'); process.exit(1); }

const LOG_FILE = path.join(__dirname, 'logs', 'engine_log.jsonl');
const logger = { log(entry) { fs.appendFileSync(LOG_FILE, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n'); } };

const TEST_STATE_FILE = path.join(__dirname, 'state', 'test_synthetic_ledger.json');
if (fs.existsSync(TEST_STATE_FILE)) fs.unlinkSync(TEST_STATE_FILE); // real, clean slate every run -- no stale synthetic state leaking between test runs

const D3M_ADDRESS = 'D3MuDmrs2dm6U9CiZur651CnPjLwUWjs9p1a3PoDs76H';
// Real, genuine, already-confirmed transaction: D3M buying Ge87EtsjwRQbHaqQmKRno69RFTwh9bfSsm99XNxTpump,
// captured live in detector/d3m_papertrade_trades.jsonl on 2026-08-06T09:55:36.572Z.
const REAL_SIGNATURE = '46ZGnUz893eHD4FB8DyzKZGE8EuyFSn3Fcx3YqSKPBJii8PzphAKaZRAur64tXvCnh3kiVub21RyR8K1sLxcLbJP';

(async () => {
  console.log('[synthetic-test] === START === isolated stateFile=' + TEST_STATE_FILE);
  logger.log({ event: 'synthetic_test_start', signature: REAL_SIGNATURE, synthetic: true });

  validateStrategy(d3mStrategy);

  const riskManager = new RiskManager({ totalCapitalUsd: 1500, maxAccountUtilizationPct: 0.9, stateFile: TEST_STATE_FILE });
  const execution = new ExecutionLayer({ dryRun: true });
  riskManager.registerStrategy(d3mStrategy.name, { allocatedUsd: 375, maxPositionPct: 0.02 });

  console.log('[synthetic-test] real Kelly reference:', JSON.stringify(riskManager.d3mKelly));
  console.log('[synthetic-test] real getSizingUsd(d3m_copy) BEFORE injection:', riskManager.getSizingUsd(d3mStrategy.name).toFixed(4));

  const syntheticEvent = {
    source: 'wallet_swap_candidate',
    address: D3M_ADDRESS,
    signature: REAL_SIGNATURE,
    ts: new Date().toISOString(),
    synthetic: true, // the field strategies/decision_pipeline check to tag every downstream log entry
  };

  console.log('[synthetic-test] injecting synthetic event directly into strategy layer (bypassing WebSocket):', JSON.stringify(syntheticEvent));

  await processEvent(syntheticEvent, [d3mStrategy], { riskManager, execution, logger, heliusApiKey: HELIUS_KEY });

  const snap = riskManager.snapshot();
  console.log('[synthetic-test] real post-injection risk_manager snapshot:', JSON.stringify(snap, null, 1));
  logger.log({ event: 'synthetic_test_snapshot', snapshot: snap, synthetic: true });
  logger.log({ event: 'synthetic_test_end', synthetic: true });

  console.log('[synthetic-test] === END === full trace below, filtered from the real shared log ===');
  const lines = fs.readFileSync(LOG_FILE, 'utf8').trim().split('\n').map(JSON.parse);
  const trace = lines.filter(l => l.synthetic === true);
  trace.forEach(l => console.log('  ' + JSON.stringify(l)));
})();
