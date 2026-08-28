// Entrypoint: cross-DEX arb watcher, standing pm2 process. DRY RUN -- no wallet, no signing, no real orders.
const path = require('path');
const { JsonlLogger, runForever } = require('./harness/strategy_harness.js');
const { checkPair, PAIRS } = require('./harness/modules/cross_dex_arb.js');

const LOG_FILE = path.join(__dirname, 'harness', 'cross_dex_arb_log.jsonl');
const logger = new JsonlLogger(LOG_FILE);

let opportunitiesFound = 0, ticks = 0;

runForever({
  name: 'cross-dex-arb',
  intervalMs: 60 * 1000, // real quote pull every 60s per pair -- frequent enough to catch real transient spreads, light enough to stay well within API budget
  tickFn: async () => {
    ticks++;
    for (const pair of PAIRS) {
      const result = await checkPair(pair, logger);
      if (result && result.netProfitable) {
        opportunitiesFound++;
        console.log(`[cross-dex-arb] REAL NET-PROFITABLE SPREAD FOUND: ${pair.label} best=${result.bestVenue} worst=${result.worstVenue} netSpreadUsd=${result.netSpreadUsd.toFixed(4)}`);
      }
    }
  },
  statusFn: () => {
    console.log(`[cross-dex-arb] STATUS pairsChecked=${PAIRS.length} realOpportunitiesFoundEver=${opportunitiesFound}`);
  },
});
