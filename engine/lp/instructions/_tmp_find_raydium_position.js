const fs = require('fs');
const path = require('path');
(function loadDotEnv() {
  const envPath = path.join(__dirname, '..', '..', '..', '.env');
  if (!fs.existsSync(envPath)) return;
  const raw = fs.readFileSync(envPath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    if (!(key in process.env)) process.env[key] = val;
  }
})();
const { Connection, PublicKey } = require('@solana/web3.js');
const { PositionInfoLayout } = require('@raydium-io/raydium-sdk-v2');

async function main() {
  const key = process.env.HELIUS_API_KEY_RESEARCH3;
  if (!key) throw new Error('no key');
  const conn = new Connection(`https://mainnet.helius-rpc.com/?api-key=${key}`, 'confirmed');
  const CLMM_PROGRAM = new PublicKey('CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK');
  const POOL_ID = new PublicKey('45ssPkUQs1ssbeDqxD2mZrMdJYAXF7GyQyhS5xDXuWC5');

  console.log('PositionInfoLayout.span =', PositionInfoLayout.span);

  const accounts = await conn.getProgramAccounts(CLMM_PROGRAM, {
    filters: [
      { dataSize: PositionInfoLayout.span },
      { memcmp: { offset: 41, bytes: POOL_ID.toBase58() } },
    ],
  });
  console.log('candidate position accounts found:', accounts.length);

  let best = null;
  for (const { pubkey, account } of accounts) {
    try {
      const decoded = PositionInfoLayout.decode(account.data);
      if (decoded.liquidity && decoded.liquidity.gtn && decoded.liquidity.gtn(0)) {
        console.log('POS', pubkey.toBase58(), 'liquidity=', decoded.liquidity.toString(), 'feesA=', decoded.tokenFeesOwedA.toString(), 'feesB=', decoded.tokenFeesOwedB.toString(), 'nftMint=', decoded.nftMint.toBase58());
        if (!best || decoded.liquidity.gt(best.decoded.liquidity)) best = { pubkey, decoded };
      }
    } catch (e) {
      // skip
    }
  }
  if (best) {
    console.log('BEST:', best.pubkey.toBase58(), best.decoded.liquidity.toString(), 'nftMint', best.decoded.nftMint.toBase58());
  } else {
    console.log('No nonzero-liquidity position found');
  }
}
main().catch(e => { console.error(e.stack || e.message); process.exit(1); });
