import asyncio
import base64
import hashlib
import hmac
import logging
import os
import time
from datetime import datetime, timezone

import httpx

log = logging.getLogger("scanner")

# ── Mints ─────────────────────────────────────────────────────────────────────
CASH_MINT = "CASHx9KJUStyftLFWGvEVf59SGeG9sh5FfcnZMVPCASH"
USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"
WSOL_MINT = "So11111111111111111111111111111111111111112"

# Mid tokens to route through (same as target wallet)
MID_TOKENS = [
    ("USDT", USDT_MINT),
    ("USDC", USDC_MINT),
    ("WSOL", WSOL_MINT),
]

# ── Jupiter ───────────────────────────────────────────────────────────────────
JUP_QUOTE_URL = "https://api.jup.ag/swap/v1/quote"
JUP_SWAP_URL  = "https://api.jup.ag/swap/v1/swap"
JUP_API_KEY   = os.getenv("JUP_API_KEY", "")
JUP_HEADERS   = {"x-api-key": JUP_API_KEY} if JUP_API_KEY else {}

# ── OKX DEX ───────────────────────────────────────────────────────────────────
OKX_BASE_URL    = "https://web3.okx.com"
OKX_QUOTE_PATH  = "/api/v5/dex/aggregator/quote"
OKX_SWAP_PATH   = "/api/v5/dex/aggregator/swap"
OKX_API_KEY     = os.getenv("OKX_API_KEY", "")
OKX_SECRET_KEY  = os.getenv("OKX_SECRET_KEY", "")
OKX_PASSPHRASE  = os.getenv("OKX_PASSPHRASE", "")
OKX_PROJECT_ID  = os.getenv("OKX_PROJECT_ID", "")
SOLANA_CHAIN_ID = "501"

# ── DFlow ─────────────────────────────────────────────────────────────────────
DFLOW_QUOTE_URL = "https://quote-api.dflow.net/order"
DFLOW_API_KEY   = os.getenv("DFLOW_API_KEY", "")

# ── Config ────────────────────────────────────────────────────────────────────
TRADE_SIZE_CASH = int(os.getenv("TRADE_SIZE_CASH", "10000000"))  # 10 CASH (6 decimals)
MIN_PROFIT_BPS  = int(os.getenv("MIN_PROFIT_BPS", "15"))
SCAN_INTERVAL_S = float(os.getenv("SCAN_INTERVAL_S", "4"))
COOLDOWN_SECS   = int(os.getenv("COOLDOWN_SECS", "30"))


def _okx_headers(method: str, path: str, query_string: str) -> dict:
    """Generate OKX HMAC-SHA256 signed headers."""
    ts = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
    pre_hash = ts + method.upper() + path + query_string
    sig = base64.b64encode(
        hmac.new(OKX_SECRET_KEY.encode(), pre_hash.encode(), hashlib.sha256).digest()
    ).decode()
    headers = {
        "OK-ACCESS-KEY":       OKX_API_KEY,
        "OK-ACCESS-SIGN":      sig,
        "OK-ACCESS-TIMESTAMP": ts,
        "OK-ACCESS-PASSPHRASE": OKX_PASSPHRASE,
        "Content-Type":        "application/json",
    }
    if OKX_PROJECT_ID:
        headers["OK-ACCESS-PROJECT"] = OKX_PROJECT_ID
    return headers


class ArbScanner:
    def __init__(self, on_opportunity):
        self.on_opportunity = on_opportunity
        self._cooldowns: dict[str, float] = {}

    def _on_cooldown(self, key: str) -> bool:
        return (time.time() - self._cooldowns.get(key, 0)) < COOLDOWN_SECS

    def _set_cooldown(self, key: str):
        self._cooldowns[key] = time.time()

    # ── Jupiter quote ─────────────────────────────────────────────────────────
    async def _jup_quote(self, client: httpx.AsyncClient,
                         input_mint: str, output_mint: str,
                         amount: int) -> dict | None:
        try:
            resp = await client.get(
                JUP_QUOTE_URL,
                params={"inputMint": input_mint, "outputMint": output_mint,
                        "amount": str(amount), "slippageBps": "200"},
                headers=JUP_HEADERS,
                timeout=8,
            )
            if resp.status_code == 429:
                log.warning("Jupiter rate limited, sleeping 5s")
                await asyncio.sleep(5)
                return None
            if resp.status_code == 200:
                data = resp.json()
                if "outAmount" in data:
                    return data
        except Exception as e:
            log.debug(f"Jupiter quote error: {e}")
        return None

    # ── OKX DEX quote ─────────────────────────────────────────────────────────
    async def _okx_quote(self, client: httpx.AsyncClient,
                         input_mint: str, output_mint: str,
                         amount: int) -> dict | None:
        if not all([OKX_API_KEY, OKX_SECRET_KEY, OKX_PASSPHRASE]):
            return None
        try:
            params = {
                "chainId":          SOLANA_CHAIN_ID,
                "fromTokenAddress": input_mint,
                "toTokenAddress":   output_mint,
                "amount":           str(amount),
                "slippage":         "0.005",
            }
            qs = "?" + "&".join(f"{k}={v}" for k, v in params.items())
            headers = _okx_headers("GET", OKX_QUOTE_PATH, qs)
            resp = await client.get(
                OKX_BASE_URL + OKX_QUOTE_PATH,
                params=params,
                headers=headers,
                timeout=8,
            )
            if resp.status_code == 200:
                data = resp.json()
                if data.get("code") == "0" and data.get("data"):
                    d = data["data"][0]
                    out = d.get("toTokenAmount", "0")
                    if int(out) > 0:
                        # Normalise to same shape as Jupiter quote
                        return {"outAmount": out, "_okx_raw": d, "_source": "OKX"}
        except Exception as e:
            log.debug(f"OKX quote error: {e}")
        return None

    # ── OKX DEX swap tx ───────────────────────────────────────────────────────
    async def _okx_swap_tx(self, client: httpx.AsyncClient,
                           input_mint: str, output_mint: str,
                           amount: int, wallet: str) -> dict | None:
        """Get a pre-built swap transaction from OKX."""
        if not all([OKX_API_KEY, OKX_SECRET_KEY, OKX_PASSPHRASE]):
            return None
        try:
            params = {
                "chainId":           SOLANA_CHAIN_ID,
                "fromTokenAddress":  input_mint,
                "toTokenAddress":    output_mint,
                "amount":            str(amount),
                "slippage":          "0.005",
                "userWalletAddress": wallet,
            }
            qs = "?" + "&".join(f"{k}={v}" for k, v in params.items())
            headers = _okx_headers("GET", OKX_SWAP_PATH, qs)
            resp = await client.get(
                OKX_BASE_URL + OKX_SWAP_PATH,
                params=params,
                headers=headers,
                timeout=10,
            )
            if resp.status_code == 200:
                data = resp.json()
                if data.get("code") == "0" and data.get("data"):
                    tx = data["data"][0].get("tx", {}).get("data")
                    if tx:
                        return {"transaction": tx, "_source": "OKX", "outAmount": data["data"][0].get("routerResult", {}).get("toTokenAmount", "0")}
        except Exception as e:
            log.debug(f"OKX swap tx error: {e}")
        return None

    # ── DFlow quote ───────────────────────────────────────────────────────────
    async def _dflow_quote(self, client: httpx.AsyncClient,
                           input_mint: str, output_mint: str,
                           amount: int, wallet: str) -> dict | None:
        if not DFLOW_API_KEY:
            return None
        try:
            resp = await client.get(
                DFLOW_QUOTE_URL,
                params={"inputMint": input_mint, "outputMint": output_mint,
                        "amount": str(amount), "slippageBps": "200",
                        "userPublicKey": wallet, "apiKey": DFLOW_API_KEY},
                timeout=8,
            )
            if resp.status_code == 200:
                data = resp.json()
                if data.get("transaction") and data.get("outAmount"):
                    data["_source"] = "DFlow"
                    return data
        except Exception as e:
            log.debug(f"DFlow quote error: {e}")
        return None

    # ── Best leg 1 quote ──────────────────────────────────────────────────────
    async def _best_leg1(self, client: httpx.AsyncClient,
                         input_mint: str, output_mint: str,
                         amount: int, wallet: str) -> tuple[dict | None, str]:
        """
        Query DFlow, OKX, and Jupiter in parallel for leg 1.
        Returns (best_quote, source_name).
        DFlow preferred if key present (pre-built tx).
        Otherwise best output amount wins.
        """
        tasks = {
            "dflow":   self._dflow_quote(client, input_mint, output_mint, amount, wallet),
            "okx":     self._okx_swap_tx(client, input_mint, output_mint, amount, wallet),
            "jupiter": self._jup_quote(client, input_mint, output_mint, amount),
        }
        results = {}
        for name, coro in tasks.items():
            try:
                results[name] = await coro
            except Exception:
                results[name] = None

        # DFlow first (priority routing, pre-built tx)
        if results["dflow"]:
            return results["dflow"], "DFlow"

        # Pick best between OKX and Jupiter by outAmount
        okx_out = int(results["okx"]["outAmount"]) if results["okx"] else 0
        jup_out = int(results["jupiter"]["outAmount"]) if results["jupiter"] else 0

        if okx_out >= jup_out and okx_out > 0:
            return results["okx"], "OKX"
        if jup_out > 0:
            return results["jupiter"], "Jupiter"
        return None, "none"

    # ── Main scan ─────────────────────────────────────────────────────────────
    async def scan_route(self, client: httpx.AsyncClient,
                         mid_name: str, mid_mint: str,
                         wallet: str) -> dict | None:
        key = f"CASH-{mid_name}-CASH"
        if self._on_cooldown(key):
            return None

        # Leg 1: best available source
        leg1, leg1_source = await self._best_leg1(
            client, CASH_MINT, mid_mint, TRADE_SIZE_CASH, wallet
        )
        if not leg1:
            log.debug(f"[{key}] Leg1 no quote from any source")
            return None

        leg1_out = int(leg1.get("outAmount", 0))
        if not leg1_out:
            return None

        await asyncio.sleep(0.3)

        # Leg 2: always Jupiter (best public route back to CASH)
        leg2 = await self._jup_quote(client, mid_mint, CASH_MINT, leg1_out)
        if not leg2:
            log.debug(f"[{key}] Leg2 no quote")
            return None

        leg2_out   = int(leg2["outAmount"])
        profit_raw = leg2_out - TRADE_SIZE_CASH
        profit_bps = (profit_raw / TRADE_SIZE_CASH) * 10_000

        log.info(
            f"[{key}] leg1={leg1_source} "
            f"in={TRADE_SIZE_CASH/1e6:.2f} "
            f"mid={leg1_out/1e6:.4f} "
            f"out={leg2_out/1e6:.4f} CASH "
            f"profit={profit_raw/1e6:.4f} ({profit_bps:.2f}bps)"
        )

        if profit_bps < MIN_PROFIT_BPS:
            return None

        self._set_cooldown(key)

        return {
            "route":       key,
            "mid_name":    mid_name,
            "mid_mint":    mid_mint,
            "leg1":        leg1,
            "leg2":        leg2,
            "leg1_source": leg1_source,
            "trade_size":  TRADE_SIZE_CASH,
            "profit_raw":  profit_raw,
            "profit_bps":  profit_bps,
        }

    async def run(self, wallet: str):
        sources = []
        if DFLOW_API_KEY:   sources.append("DFlow")
        if all([OKX_API_KEY, OKX_SECRET_KEY, OKX_PASSPHRASE]): sources.append("OKX")
        sources.append("Jupiter")

        log.info(f"Scanner online | sources={'+'.join(sources)} | min={MIN_PROFIT_BPS}bps | size={TRADE_SIZE_CASH/1e6:.0f} CASH")

        async with httpx.AsyncClient() as client:
            while True:
                try:
                    for mid_name, mid_mint in MID_TOKENS:
                        opp = await self.scan_route(client, mid_name, mid_mint, wallet)
                        if opp:
                            log.info(f"[OPPORTUNITY] {opp['route']} | {opp['profit_bps']:.2f}bps via {opp['leg1_source']}")
                            try:
                                await self.on_opportunity(opp)
                            except Exception as e:
                                log.error(f"Opportunity handler error: {e}", exc_info=True)
                        await asyncio.sleep(0.5)

                except Exception as e:
                    log.error(f"Scanner loop error: {e}", exc_info=True)

                await asyncio.sleep(SCAN_INTERVAL_S)