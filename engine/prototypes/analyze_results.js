// Run this SEPARATELY, later, once real data has accumulated in fast_signal_test_log.jsonl AND
// the live engine_log.jsonl has real sell_executed outcomes for the same real positions. Not
// runnable meaningfully right after the prototype starts -- it needs real, live, forward time to
// pass. Pre-registered comparison: fixed-horizon hypothetical exit (+60s/+300s/+900s, this
// prototype's real data) vs. the current pipeline's actual real outcome (wait for the source
// wallet's own sell, engine_log.jsonl's real sell_executed netPct).
const fs = require('fs');
const path = require('path');

const PROTO_LOG = path.join(__dirname, 'fast_signal_test_log.jsonl');
const ENGINE_LOG = path.join(__dirname, '..', 'logs', 'engine_log.jsonl');

function loadJsonl(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch (e) { return null; } }).filter(Boolean);
}

const protoLines = loadJsonl(PROTO_LOG);
const engineLines = loadJsonl(ENGINE_LOG);

const marks = protoLines.filter(l => l.event === 'fixed_horizon_mark');
const buys = protoLines.filter(l => l.event === 'buy_detected');
const realSells = engineLines.filter(l => l.event === 'sell_executed' && l.synthetic !== true);

console.log('real buy_detected events:', buys.length);
console.log('real fixed_horizon_mark events:', marks.length);
console.log('real sell_executed events (current pipeline, all strategies):', realSells.length);

// real latency summary (point 1 of the pre-registered scope)
const withLatency = buys.filter(b => b.realOnChainToWsLatencySec !== null);
if (withLatency.length) {
  const onChainToWs = withLatency.map(b => b.realOnChainToWsLatencySec).sort((a, b) => a - b);
  const onChainToParse = withLatency.map(b => b.realOnChainToParseLatencySec).sort((a, b) => a - b);
  const median = arr => arr[Math.floor(arr.length / 2)];
  console.log(`\nreal, measured pipeline latency (n=${withLatency.length}):`);
  console.log(`  real onchain -> WS receipt: median=${median(onChainToWs).toFixed(2)}s`);
  console.log(`  real onchain -> tx parsed (usable price known): median=${median(onChainToParse).toFixed(2)}s`);
} else {
  console.log('\nreal latency data: none yet (no real buy_detected events with a resolvable on-chain timestamp so far)');
}

// pair fixed-horizon marks against the SAME real position's eventual real sell outcome
const paired = [];
for (const m of marks) {
  const sell = realSells.find(s => s.mint === m.mint && new Date(s.ts).getTime() > new Date(m.ts).getTime());
  if (sell) paired.push({ mint: m.mint, wallet: m.wallet, offsetSec: m.offsetSec, hypotheticalPct: m.pctChange, actualNetPct: sell.netPct });
}
console.log(`\nreal paired observations (fixed-horizon hypothetical vs. current pipeline's actual real outcome): n=${paired.length}`);

if (paired.length < 15) {
  console.log('\nreal, honest status: not enough paired real data yet to run the pre-registered significance test (need n>=15 minimum, same bar used throughout this project). Let the prototype keep running.');
} else {
  const N_BOOT = 20000;
  for (const off of [60, 300, 900]) {
    const diffs = paired.filter(p => p.offsetSec === off).map(p => p.hypotheticalPct - p.actualNetPct);
    if (diffs.length < 15) { console.log(`+${off}s: real n=${diffs.length} -- still below the n>=15 bar`); continue; }
    const realMean = diffs.reduce((a, b) => a + b, 0) / diffs.length;
    let countLE0 = 0;
    for (let b = 0; b < N_BOOT; b++) { let sum = 0; for (let i = 0; i < diffs.length; i++) sum += diffs[Math.floor(Math.random() * diffs.length)]; if (sum / diffs.length <= 0) countLE0++; }
    const bootP = countLE0 / N_BOOT;
    console.log(`+${off}s: real n=${diffs.length} | real mean diff (hypothetical - actual)=${realMean.toFixed(2)}pp | real bootP=${bootP.toFixed(4)} ${bootP < 0.05 ? '<<< fixed-horizon exit SIGNIFICANTLY BETTER' : 'not significant'}`);
  }
}
