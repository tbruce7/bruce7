process.loadEnvFile('C:/Users/Hector/solana-arb-bot/.env');
const KEY = process.env.SOLSCAN_API_KEY;
const fs = require('fs');
const FILE = 'C:/Users/Hector/solana-arb-bot/detector/graduations_156_dataset.json';

async function getJson(url) {
  const r = await fetch(url, { headers: { token: KEY } });
  if (!r.ok) return { success: false, httpStatus: r.status };
  return await r.json();
}

(async () => {
  const data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  let ok = 0, failed = 0;
  const failedMints = [];
  for (let i = 0; i < data.length; i++) {
    const entry = data[i];
    const res = await getJson('https://pro-api.solscan.io/v2.0/token/meta?address=' + entry.mint);
    if (res.success && res.data && (res.data.name || res.data.symbol)) {
      entry.name = res.data.name || null;
      entry.ticker = res.data.symbol || null;
      ok++;
    } else {
      entry.name = null;
      entry.ticker = null;
      failed++;
      failedMints.push(entry.mint);
    }
    if ((i + 1) % 20 === 0) console.log('processed', i + 1, 'of', data.length);
    await new Promise(res => setTimeout(res, 120));
  }
  fs.writeFileSync(FILE, JSON.stringify(data, null, 1));
  console.log('\nreal enrichment complete: ok=' + ok, 'failed=' + failed, 'of', data.length);
  if (failedMints.length) {
    console.log('failed mints:', JSON.stringify(failedMints, null, 1));
  }
})();
