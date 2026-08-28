// DFlow Trading API client -- quote -> swap-instructions, Sponsor Executes mode.
// Endpoint shapes verified against https://pond.dflow.net/resources/trading-api/imperative/{quote,swap-instructions}.md
// and https://pond.dflow.net/get-started/endpoints.md (2026-07-31).
//
// Dev tier (no key): https://dev-quote-api.dflow.net -- rate-limited, testing only.
// Production (x-api-key header required): https://quote-api.dflow.net
// Swaps automatically to production once DFLOW_API_KEY is set in .env -- no code change needed.
const BASE_URL = process.env.DFLOW_API_KEY ? 'https://quote-api.dflow.net' : 'https://dev-quote-api.dflow.net';
const QUOTE_URL = `${BASE_URL}/quote`;
const SWAP_INSTRUCTIONS_URL = `${BASE_URL}/swap-instructions`;

function apiHeaders() {
  const headers = { 'Content-Type': 'application/json' };
  if (process.env.DFLOW_API_KEY) headers['x-api-key'] = process.env.DFLOW_API_KEY;
  return headers;
}

async function getQuote({ inputMint, outputMint, amount, slippageBps = 100, platformFeeBps }) {
  const params = new URLSearchParams({
    inputMint, outputMint, amount: String(amount),
    slippageBps: String(slippageBps),
    sponsoredSwap: 'true',
    sponsorExec: 'true',
  });
  if (platformFeeBps) {
    params.set('platformFeeBps', String(platformFeeBps));
    params.set('platformFeeMode', 'outputMint');
  }
  const url = `${QUOTE_URL}?${params.toString()}`;
  const res = await fetch(url, { headers: apiHeaders() });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`DFlow quote failed: ${res.status} ${body.slice(0, 300)}`);
  }
  return res.json();
}

async function getSwapInstructions({ quoteResponse, userPublicKey, sponsorPublicKey, feeAccount }) {
  const body = {
    quoteResponse,
    userPublicKey,
    sponsor: sponsorPublicKey,
    sponsorExec: true,
    wrapAndUnwrapSol: true,
    dynamicComputeUnitLimit: true,
  };
  if (feeAccount) body.feeAccount = feeAccount;

  const res = await fetch(SWAP_INSTRUCTIONS_URL, {
    method: 'POST',
    headers: apiHeaders(),
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(`DFlow swap-instructions failed: ${res.status} ${errBody.slice(0, 300)}`);
  }
  return res.json();
}

module.exports = { getQuote, getSwapInstructions };
