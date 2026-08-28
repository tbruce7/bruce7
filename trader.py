import asyncio
import base64
import logging
import os

import httpx
from solana.rpc.async_api import AsyncClient
from solders.keypair import Keypair
from solders.transaction import VersionedTransaction

log = logging.getLogger("trader")

JUP_SWAP_URL     = "https://api.jup.ag/swap/v1/swap"
JUP_API_KEY      = os.getenv("JUP_API_KEY", "")
JUP_HEADERS      = {"x-api-key": JUP_API_KEY} if JUP_API_KEY else {}
LAMPORTS_PER_SOL = 1_000_000_000


class Trader:
    def __init__(self):
        self.rpc: AsyncClient | None = None
        self.keypair: Keypair | None = None
        self.min_sol_balance = float(os.getenv("MIN_SOL_BALANCE", "0.05"))
        self.dry_run = os.getenv("DRY_RUN", "false").lower() == "true"
        self._trade_count  = 0
        self._total_profit = 0  # raw CASH units (6 decimals)

    async def init(self):
        rpc_url = os.getenv("HELIUS_RPC_URL", "")
        if not rpc_url:
            raise ValueError("HELIUS_RPC_URL not set in .env")
        private_key = os.getenv("PRIVATE_KEY", "")
        if not private_key:
            raise ValueError("PRIVATE_KEY not set in .env")

        self.keypair = Keypair.from_base58_string(private_key)
        self.rpc     = AsyncClient(rpc_url)

        sol = await self._sol_balance()
        mode = "DRY RUN (paper trading)" if self.dry_run else "LIVE"
        log.info(f"Trader ready | wallet={str(self.keypair.pubkey())[:16]}... | SOL={sol:.4f} | mode={mode}")

    async def _sol_balance(self) -> float:
        resp = await self.rpc.get_balance(self.keypair.pubkey())
        return resp.value / LAMPORTS_PER_SOL

    async def _sign_and_send(self, tx_b64: str) -> str | None:
        try:
            tx_bytes = base64.b64decode(tx_b64)
            tx       = VersionedTransaction.from_bytes(tx_bytes)
            signed   = VersionedTransaction(tx.message, [self.keypair])
            result   = await self.rpc.send_raw_transaction(bytes(signed))
            sig      = str(result.value)
            log.info(f"  Submitted: {sig[:20]}...")
            await asyncio.sleep(3)
            confirm = await self.rpc.confirm_transaction(result.value, commitment="confirmed")
            if confirm.value and confirm.value[0].err:
                log.error(f"  On-chain error: {confirm.value[0].err}")
                return None
            log.info(f"  Confirmed: {sig[:20]}...")
            return sig
        except Exception as e:
            log.error(f"  Sign/send error: {e}", exc_info=True)
            return None

    async def _build_jup_tx(self, client: httpx.AsyncClient, quote: dict) -> str | None:
        """Build Jupiter swap transaction from quote. Returns base64 tx string."""
        try:
            resp = await client.post(
                JUP_SWAP_URL,
                json={
                    "quoteResponse":             quote,
                    "userPublicKey":             str(self.keypair.pubkey()),
                    "wrapAndUnwrapSol":          True,
                    "prioritizationFeeLamports": "auto",
                    "dynamicComputeUnitLimit":   True,
                },
                headers=JUP_HEADERS,
                timeout=15,
            )
            data = resp.json()
            tx   = data.get("swapTransaction")
            if not tx:
                log.error(f"  Jupiter build failed: {data}")
            return tx
        except Exception as e:
            log.error(f"  Jupiter build error: {e}")
            return None

    async def handle_opportunity(self, opp: dict):
        """Execute CASH→mid→CASH circular arb."""
        sol = await self._sol_balance()
        if sol < self.min_sol_balance:
            log.warning(f"SOL too low ({sol:.4f}), skipping")
            return

        route      = opp["route"]
        leg1       = opp["leg1"]
        leg2       = opp["leg2"]
        leg1_src   = opp["leg1_source"]

        log.info(f"Executing | {route} | {opp['profit_bps']:.2f}bps | leg1={leg1_src}")

        if self.dry_run:
            log.info(
                f"[DRY RUN] Would execute: {opp['trade_size']/1e6:.4f} CASH via {route} "
                f"(leg1={leg1_src}) | expected profit: {opp['profit_bps']:.2f} bps "
                f"({opp['profit_raw']/1e6:.4f} CASH)"
            )
            return

        async with httpx.AsyncClient() as client:
            # ── Leg 1 ──────────────────────────────────────────────────────────
            # DFlow and OKX return pre-built transactions under "transaction" key
            # Jupiter quotes need to be built first
            if leg1_src in ("DFlow", "OKX"):
                leg1_tx = leg1.get("transaction")
                if not leg1_tx:
                    log.error(f"Leg1 {leg1_src} transaction missing")
                    return
            else:
                leg1_tx = await self._build_jup_tx(client, leg1)
                if not leg1_tx:
                    log.error("Leg1 Jupiter build failed")
                    return

            sig1 = await self._sign_and_send(leg1_tx)
            if not sig1:
                log.error("Leg1 failed — no position open, safe to retry")
                return

            log.info(f"Leg1 done: {sig1[:20]}...")
            await asyncio.sleep(2)

            # ── Leg 2 (always Jupiter) ─────────────────────────────────────────
            leg2_tx = await self._build_jup_tx(client, leg2)
            if not leg2_tx:
                log.error(f"Leg2 build failed — OPEN POSITION on {opp['mid_name']}, close manually")
                return

            sig2 = await self._sign_and_send(leg2_tx)
            if not sig2:
                log.error(f"Leg2 failed — OPEN POSITION on {opp['mid_name']}, close manually")
                return

        # ── Stats ─────────────────────────────────────────────────────────────
        self._trade_count  += 1
        self._total_profit += opp["profit_raw"]

        log.info(
            f"[COMPLETE] {route} | "
            f"profit={opp['profit_raw']/1e6:.4f} CASH | "
            f"trades={self._trade_count} | "
            f"total={self._total_profit/1e6:.4f} CASH"
        )