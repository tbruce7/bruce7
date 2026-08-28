process.loadEnvFile('C:/Users/Hector/solana-arb-bot/.env');
const { Keypair, Connection, SystemProgram, Transaction, PublicKey } = require('@solana/web3.js');
const bs58 = require('bs58').default;

// One-off setup script, not continuously running -- uses the RESEARCH key explicitly (split 2026-08-05).
const RPC_URL = `https://mainnet.helius-rpc.com/?api-key=${process.env.HELIUS_API_KEY_RESEARCH}`;
const connection = new Connection(RPC_URL, 'confirmed');

const sponsor = Keypair.fromSecretKey(bs58.decode(process.env.SPONSOR_WALLET_PRIVATE_KEY));
const testUserPubkey = new PublicKey(process.env.TEST_USER_PUBLIC_KEY);
const LAMPORTS = 25000000; // 0.025 SOL

(async () => {
  console.log(`Transferring 0.025 SOL from sponsor (${sponsor.publicKey.toBase58()}) to test user (${testUserPubkey.toBase58()})...`);
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
  const tx = new Transaction({ feePayer: sponsor.publicKey, blockhash, lastValidBlockHeight }).add(
    SystemProgram.transfer({ fromPubkey: sponsor.publicKey, toPubkey: testUserPubkey, lamports: LAMPORTS })
  );
  tx.sign(sponsor);
  const sig = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: false, maxRetries: 3 });
  console.log('signature:', sig);
  const conf = await connection.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, 'confirmed');
  console.log('confirmation:', JSON.stringify(conf.value));

  const bal = await connection.getBalance(testUserPubkey);
  console.log('test user new balance:', bal / 1e9, 'SOL');
})().catch(e => { console.error('ERROR:', e.message); process.exitCode = 1; });
