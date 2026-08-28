const fs = require('fs');
const sustained = JSON.parse(fs.readFileSync('sustained_for_mcap_age.json','utf8'));

async function fetchOne(mint) {
  const url = 'https://frontend-api-v3.pump.fun/coins/' + mint;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
      if (res.status === 429) {
        const ra = res.headers.get('retry-after');
        const waitMs = ra ? Math.min(Number(ra)*1000, 120000) : 30000;
        console.error(`rate-limited on ${mint.slice(0,8)}, waiting ${Math.round(waitMs/1000)}s`);
        await new Promise(r=>setTimeout(r, waitMs));
        continue;
      }
      if (!res.ok) return null;
      const d = await res.json();
      return typeof d.created_timestamp === 'number' ? d.created_timestamp : null;
    } catch (e) { return null; }
  }
  return null;
}

(async () => {
  for (const e of sustained) {
    const created = await fetchOne(e.mint);
    e.createdTimestamp = created;
    console.log(e.symbol, created ? new Date(created).toISOString() : 'NOT FOUND');
    await new Promise(r=>setTimeout(r, 500));
  }
  fs.writeFileSync('sustained_with_age.json', JSON.stringify(sustained, null, 2));
  console.log('DONE');
})();
