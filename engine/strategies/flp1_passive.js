// Strategy: passive mark-to-market against FLP.1's (Flash Trade) real, live price. Real,
// on-chain-verified but PROVISIONAL finding (see detector/TIER_FINDINGS.md, "ADRENA (ALP) AND
// FLASH TRADE (FLP.1)" + its follow-up composition-verification entry): real +14.10pp basket
// excess over an 84-day real window using accurate on-chain custody weights -- a real, positive
// signal, but explicitly NOT full JLP-grade (84 real days vs. JLP's multi-month depth). Sized
// smaller than jlp_passive/kamino_passive in run.js's ALLOCATION_USD specifically because of this
// lower confidence level, not because the real signal itself was weak.
const { createPassiveMarkToMarketStrategy } = require('./_passive_base.js');

const FLP1_MINT = 'NUZ3FDWTtN5SP72BsefbsqpnbAY5oe21LE8bCSkqsEK';
const SOLSCAN_KEY = process.env.SOLSCAN_API_KEY;

async function getRealFlp1Price() {
  const r = await fetch(`https://pro-api.solscan.io/v2.0/token/meta?address=${FLP1_MINT}`, { headers: { token: SOLSCAN_KEY } });
  const j = await r.json();
  if (!j.success || j.data.price == null) throw new Error('real FLP.1 price fetch failed or returned no price');
  return j.data.price;
}

module.exports = createPassiveMarkToMarketStrategy('flp1_passive', { getPrice: getRealFlp1Price, priceLabel: 'FLP.1/USD (Solscan real live price)' });
