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

async function main() {
  const key = process.env.HELIUS_API_KEY_RESEARCH3;
  const conn = new Connection(`https://mainnet.helius-rpc.com/?api-key=${key}`, 'confirmed');
  const NFT_MINT = new PublicKey(process.argv[2]);
  const largest = await conn.getTokenLargestAccounts(NFT_MINT);
  console.log('largest accounts:', largest.value.map(v => ({ address: v.address.toBase58(), amount: v.amount })));
  const holderTokenAccount = largest.value[0].address;
  const info = await conn.getParsedAccountInfo(holderTokenAccount);
  const owner = info.value.data.parsed.info.owner;
  console.log('holder token account:', holderTokenAccount.toBase58());
  console.log('REAL OWNER:', owner);

  // Confirm owner's WSOL / target ATAs existence
  const mintA = new PublicKey('So11111111111111111111111111111111111111112'); // WSOL
  const mintB = new PublicKey('pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn'); // PUMP
  const { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } = require('@solana/spl-token');
  const ataA = getAssociatedTokenAddressSync(mintA, new PublicKey(owner), false, TOKEN_PROGRAM_ID);
  const ataB = getAssociatedTokenAddressSync(mintB, new PublicKey(owner), false, TOKEN_PROGRAM_ID);
  const [ataAInfo, ataBInfo, ownerInfo] = await Promise.all([
    conn.getAccountInfo(ataA),
    conn.getAccountInfo(ataB),
    conn.getAccountInfo(new PublicKey(owner)),
  ]);
  console.log('owner WSOL ATA', ataA.toBase58(), 'exists:', !!ataAInfo);
  console.log('owner PUMP ATA', ataB.toBase58(), 'exists:', !!ataBInfo);
  console.log('owner account lamports:', ownerInfo ? ownerInfo.lamports : 'NOT FOUND', 'owner-of-account:', ownerInfo ? ownerInfo.owner.toBase58() : null);
}
main().catch(e => { console.error(e.stack || e.message); process.exit(1); });
