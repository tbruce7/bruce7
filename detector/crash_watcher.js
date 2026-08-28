const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const LOG_PATH = path.join(__dirname, 'crash_watcher.log');
const LOCK_PATH = path.join(__dirname, 'crash_watcher.lock');
const POLL_MS = 30000;
const lastRestarts = {};

function log(line) {
  const stamped = `${new Date().toISOString()} | ${line}\n`;
  fs.appendFileSync(LOG_PATH, stamped);
}

// Confirmed live (see conversation) that two separate OS processes ended up running at once,
// each with its own independent lastRestarts state, causing every real restart to get logged
// twice — not a logic bug in poll() itself, just nothing stopping a second instance from
// starting. This lock refuses to start a second instance while a first one's PID is still alive.
function isProcessAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return false; }
}

if (fs.existsSync(LOCK_PATH)) {
  const existingPid = parseInt(fs.readFileSync(LOCK_PATH, 'utf8').trim(), 10);
  if (existingPid && isProcessAlive(existingPid)) {
    console.error(`[watcher] already running as PID ${existingPid} — refusing to start a second instance.`);
    process.exit(1);
  }
}
fs.writeFileSync(LOCK_PATH, String(process.pid));
process.on('exit', () => {
  try {
    if (fs.readFileSync(LOCK_PATH, 'utf8').trim() === String(process.pid)) fs.unlinkSync(LOCK_PATH);
  } catch (e) {}
});

function poll() {
  let list;
  try {
    const out = execSync('pm2 jlist', { maxBuffer: 1024 * 1024 * 10 }).toString();
    list = JSON.parse(out);
  } catch (e) {
    log(`WATCHER ERROR: failed to read pm2 jlist: ${e.message}`);
    return;
  }

  for (const p of list) {
    const name = p.name;
    const restarts = p.pm2_env.restart_time;
    const status = p.pm2_env.status;
    const uptimeSince = new Date(p.pm2_env.pm_uptime).toISOString();

    if (lastRestarts[name] === undefined) {
      lastRestarts[name] = restarts;
      log(`WATCHER STARTED tracking ${name} | baseline restarts=${restarts} | status=${status} | pid=${p.pid}`);
      continue;
    }

    if (restarts !== lastRestarts[name]) {
      log(`*** CRASH DETECTED *** process=${name} | restarts ${lastRestarts[name]} -> ${restarts} | new uptime-since=${uptimeSince} | status=${status} | pid=${p.pid}`);
      lastRestarts[name] = restarts;
    }
  }
}

log('WATCHER PROCESS STARTED');
poll();
setInterval(poll, POLL_MS);
