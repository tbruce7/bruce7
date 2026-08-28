// Entrypoint: market-making spread simulator, standing pm2 process. DRY RUN -- no wallet, no signing, no real orders.
const path = require('path');
const { JsonlLogger, CapitalScenarios, runForever } = require('./harness/strategy_harness.js');
const { tick, PAIR, SPREAD_BPS } = require('./harness/modules/market_making_sim.js');

const LOG_FILE = path.join(__dirname, 'harness', 'market_making_sim_log.jsonl');
const STATE_FILE = path.join(__dirname, 'harness', 'market_making_sim_state.json');
const CAPITAL_LEVELS_USD = [1500, 50000, 500000]; // real, configurable capital scenarios run in parallel

const logger = new JsonlLogger(LOG_FILE);
const scenarios = new CapitalScenarios(CAPITAL_LEVELS_USD, STATE_FILE);

console.log(`[market-making-sim] DRY RUN -- pair=${PAIR.label} spreadBps=${SPREAD_BPS} capitalScenarios=${CAPITAL_LEVELS_USD.join(',')}`);
for (const level of CAPITAL_LEVELS_USD) {
  const b = scenarios.get(level);
  console.log(`  scenario $${level}: capitalUsd=${b.capitalUsd.toFixed(2)} closedCount=${b.closedCount} totalPnlUsd=${b.totalPnlUsd.toFixed(2)}`);
}

let prevState = null;

runForever({
  name: 'market-making-sim',
  intervalMs: 30 * 1000, // real quote sampled every 30s -- fast enough to catch real short-lived price crosses of our simulated quotes
  tickFn: async () => {
    prevState = await tick(scenarios, logger, prevState);
  },
  statusFn: () => {
    for (const [level, b] of Object.entries(scenarios.all())) {
      console.log(`  scenario $${level}: capitalUsd=${b.capitalUsd.toFixed(2)} closedCount=${b.closedCount} totalPnlUsd=${b.totalPnlUsd.toFixed(2)}`);
    }
  },
});
