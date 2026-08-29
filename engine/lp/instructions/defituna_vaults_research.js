// Real, read-only fetch of the two specific DefiTuna Vault accounts backing the SOL/HYPE Market
// (Orca Whirlpool 31KrYUDzgEQhEgr1JSNVfHAknWACcF97CtUaU8enKQsy), to get real borrow-rate/utilization
// data. No wallet, no signer, no instruction building, no simulate/broadcast.
const fs = require('fs');
(function loadDotEnv() {
  const envPath = 'C:\\Users\\Hector\\solana-arb-bot\\.env';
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
const { fetchVault } = require('@crypticdot/defituna-client');

function heliusRpcUrl() {
  const key = process.env.HELIUS_API_KEY_RESEARCH3;
  if (!key) throw new Error('HELIUS_API_KEY_RESEARCH3 not set');
  return `https://mainnet.helius-rpc.com/?api-key=${key}`;
}

async function main() {
  const rpc = createSolanaRpc(heliusRpcUrl());
  const vaultA = 'Ev5X54o83Z3MDV6PzTT9jyGkCPj7zQUXe9apWmGcwLHF'; // SOL side (shared across many markets)
  const vaultB = 'DGPtsXHZz2WsRcAvJAfUBwsbC2E1zpy9YHJzawCu3Frk'; // HYPE side (this market's own vault)

  for (const [label, addr] of [['vaultA (SOL)', vaultA], ['vaultB (HYPE)', vaultB]]) {
    const acc = await fetchVault(rpc, address(addr));
    console.log(`\n=== ${label}: ${addr} ===`);
    console.log(JSON.stringify(acc.data, (k, v) => typeof v === 'bigint' ? v.toString() : v, 2));
  }
}

main().catch(e => { console.error('ERROR', e.stack || e.message); process.exitCode = 1; });
