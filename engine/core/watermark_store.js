// Real, dedicated persistence for reconciliation watermarks -- deliberately separate from
// risk_ledger.json (a different concern: "what have we already checked for", not "what capital
// is deployed"). Same atomic-write / fail-safe-on-corruption discipline as risk_manager.js.
const fs = require('fs');
const path = require('path');

const DEFAULT_FILE = path.join(__dirname, '..', 'state', 'reconciliation_watermarks.json');

/**
 * Real fail-safe load: a corrupt/unreadable watermark file must never crash the process or
 * silently produce a wrong cutoff -- fall back to an empty watermark set (which makes every
 * address behave exactly like the pre-watermark, processStartedAt-only design) and log an
 * explicit warning so the degradation is visible, not silent.
 */
function loadWatermarks(file = DEFAULT_FILE) {
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    console.log(`[watermark_store] WARNING: real watermark file at ${file} is corrupt/unreadable (${e.message}) -- failing safe, falling back to processStartedAt cutoff for every address until a fresh watermark is written.`);
    return {};
  }
}

function saveWatermarks(watermarks, file = DEFAULT_FILE) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(watermarks, null, 1));
  fs.renameSync(tmp, file);
}

module.exports = { loadWatermarks, saveWatermarks, DEFAULT_FILE };
