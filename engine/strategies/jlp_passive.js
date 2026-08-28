// Strategy: passive mark-to-market against JLP's real, live price. Real, verified yield
// mechanism (backed by real trading fees + real, adversarial market-beta exposure -- see
// detector/TIER_FINDINGS.md's JLP verification work, corrected basket-comparison method).
// Full JLP-grade verification: multi-month, on-chain-cross-checked. Real, live price pulled
// directly via Solscan token/meta (JLP mint 27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4).
const { createPassiveMarkToMarketStrategy } = require('./_passive_base.js');

const JLP_MINT = '27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4';
const SOLSCAN_KEY = process.env.SOLSCAN_API_KEY;

async function getRealJlpPrice() {
  const r = await fetch(`https://pro-api.solscan.io/v2.0/token/meta?address=${JLP_MINT}`, { headers: { token: SOLSCAN_KEY } });
  const j = await r.json();
  if (!j.success || j.data.price == null) throw new Error('real JLP price fetch failed or returned no price');
  return j.data.price;
}

module.exports = createPassiveMarkToMarketStrategy('jlp_passive', { getPrice: getRealJlpPrice, priceLabel: 'JLP/USD (Solscan real live price)' });
