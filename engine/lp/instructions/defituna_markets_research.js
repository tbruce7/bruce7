// Read-only real on-chain scan of ALL DefiTuna Market + Vault accounts. No wallet, no signer, no
// instruction building, no simulateTransaction/broadcast. Pure getProgramAccounts + decode.
const fs = require('fs');
const path = require('path');
(function loadDotEnv() {
  const envPath = 'C:\\Users\\Hector\\solana-arb-bot\\.env';
  if (!fs.existsSync(envPath)) { console.error('no .env at', envPath); return; }
  const raw = fs.readFileSync(envPath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    process.env[key] = val;
  }
})();

const { createSolanaRpc, address } = require('@solana/kit');
const {
  TUNA_PROGRAM_ADDRESS,
  getMarketDecoder,
  getVaultDecoder,
  MARKET_DISCRIMINATOR,
  VAULT_DISCRIMINATOR,
} = require('@crypticdot/defituna-client');

const SOL_HYPE_WHIRLPOOL = '31KrYUDzgEQhEgr1JSNVfHAknWACcF97CtUaU8enKQsy';

function heliusRpcUrl() {
  const key = process.env.HELIUS_API_KEY_RESEARCH3;
  if (!key) throw new Error('HELIUS_API_KEY_RESEARCH3 not set');
  return `https://mainnet.helius-rpc.com/?api-key=${key}`;
}

async function main() {
  const rpc = createSolanaRpc(heliusRpcUrl());
  console.log('MARKET_DISCRIMINATOR:', MARKET_DISCRIMINATOR);
  console.log('VAULT_DISCRIMINATOR:', VAULT_DISCRIMINATOR);

  const marketDiscB64 = Buffer.from(MARKET_DISCRIMINATOR).toString('base64');
  const vaultDiscB64 = Buffer.from(VAULT_DISCRIMINATOR).toString('base64');

  const marketAccounts = await rpc.getProgramAccounts(address(TUNA_PROGRAM_ADDRESS), {
    encoding: 'base64',
    filters: [{ memcmp: { offset: 0n, bytes: marketDiscB64, encoding: 'base64' } }],
  }).send();
  console.log(`\nReal Market accounts found: ${marketAccounts.length}`);

  const marketDecoder = getMarketDecoder();
  const markets = [];
  for (const acc of marketAccounts) {
    let decoded;
    try { decoded = marketDecoder.decode(Buffer.from(acc.account.data[0], 'base64')); }
    catch (e) { console.log('  decode fail', acc.pubkey, e.message); continue; }
    markets.push({ pubkey: acc.pubkey, decoded });
  }

  for (const m of markets) {
    const d = m.decoded;
    console.log('---');
    console.log('Market PDA:', m.pubkey);
    console.log('  pool:', d.pool);
    console.log('  marketMaker:', d.marketMaker);
    console.log('  maxLeverage:', d.maxLeverage ? d.maxLeverage.toString() : d.maxLeverage);
    console.log('  liquidationThreshold:', d.liquidationThreshold ? d.liquidationThreshold.toString() : d.liquidationThreshold);
    console.log('  liquidationFee:', d.liquidationFee ? d.liquidationFee.toString() : d.liquidationFee);
    console.log('  protocolFee:', d.protocolFee ? d.protocolFee.toString() : d.protocolFee);
    console.log('  borrowLimitA:', d.borrowLimitA ? d.borrowLimitA.toString() : d.borrowLimitA);
    console.log('  borrowLimitB:', d.borrowLimitB ? d.borrowLimitB.toString() : d.borrowLimitB);
    console.log('  borrowedSharesA:', d.borrowedSharesA ? d.borrowedSharesA.toString() : d.borrowedSharesA);
    console.log('  borrowedSharesB:', d.borrowedSharesB ? d.borrowedSharesB.toString() : d.borrowedSharesB);
    console.log('  vaultA:', d.vaultA);
    console.log('  vaultB:', d.vaultB);
    console.log('  disabled:', d.disabled);
    if (d.pool === SOL_HYPE_WHIRLPOOL) console.log('  *** MATCHES this project\'s tracked SOL/HYPE Whirlpool ***');
  }

  console.log(`\n\nReal Vault accounts scan...`);
  const vaultAccounts = await rpc.getProgramAccounts(address(TUNA_PROGRAM_ADDRESS), {
    encoding: 'base64',
    filters: [{ memcmp: { offset: 0n, bytes: vaultDiscB64, encoding: 'base64' } }],
  }).send();
  console.log(`Real Vault accounts found: ${vaultAccounts.length}`);
  const vaultDecoder = getVaultDecoder();
  for (const acc of vaultAccounts) {
    let decoded;
    try { decoded = vaultDecoder.decode(Buffer.from(acc.account.data[0], 'base64')); }
    catch (e) { console.log('  decode fail', acc.pubkey, e.message); continue; }
    console.log('---');
    console.log('Vault PDA:', acc.pubkey);
    console.log(JSON.stringify(decoded, (k,v)=> typeof v==='bigint'? v.toString(): v, 2));
  }

  fs.writeFileSync(path.join(__dirname, 'defituna_markets_raw.json'), JSON.stringify({ markets: markets.map(m=>({pubkey:m.pubkey, decoded:m.decoded})), vaultCount: vaultAccounts.length }, (k,v)=> typeof v==='bigint'? v.toString(): v, 2));
  console.log('\nWrote defituna_markets_raw.json');
}

main().catch(e => { console.error('ERROR', e.stack || e.message); process.exitCode = 1; });
