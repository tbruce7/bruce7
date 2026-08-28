import asyncio
import logging
import os
import httpx

log = logging.getLogger("watcher")

TARGET_WALLET = "54Pz1e35z9uoFdnxtzjp7xZQoFiofqhdayQWBMN7dsuy"
POLL_INTERVAL_S = 8

SOL_MINT  = "So11111111111111111111111111111111111111112"
USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"
CASH_MINT = "CASHx9KJUStyftLFWGvEVf59SGeG9sh5FfcnZMVPCASH"

# Tokens we never trade — base currencies + known spam
SKIP_MINTS = {
    SOL_MINT,
    USDC_MINT,
    USDT_MINT,
    CASH_MINT,
    "9G4Z9wkL851RZfMFHQETQ6v5GSNqkUTXC5oBtUXcXw1W",  # CASHx9KJ spam
}

# Base currencies he uses to BUY with
BASE_MINTS = {SOL_MINT, USDC_MINT, USDT_MINT, CASH_MINT}


class WalletWatcher:
    def __init__(self, on_signal):
        self.on_signal = on_signal
        self.helius_api_key = os.getenv("HELIUS_API_KEY", "")
        self.seen_sigs: set[str] = set()
        self.tip_sig: str | None = None

    async def _fetch(self, client: httpx.AsyncClient, until_sig: str | None = None) -> list[dict]:
        params = {"api-key": self.helius_api_key, "limit": "10", "type": "SWAP"}
        if until_sig:
            params["until"] = until_sig
        url = f"https://api.helius.xyz/v0/addresses/{TARGET_WALLET}/transactions"
        try:
            resp = await client.get(url, params=params, timeout=10)
            resp.raise_for_status()
            return resp.json()
        except Exception as e:
            log.warning(f"Helius fetch error: {e}")
            return []

    def _parse_signal(self, tx: dict) -> dict | None:
        """
        Parse signal from tokenTransfers.
        BUY:  target wallet receives a non-base token (meme coin coming IN)
        SELL: target wallet sends a non-base token (meme coin going OUT)
        """
        transfers = tx.get("tokenTransfers", [])
        if not transfers:
            return None

        sig = tx.get("signature", "")
        source = tx.get("source", "")

        # Find tokens flowing TO the target wallet (potential BUY)
        incoming = [
            t for t in transfers
            if t.get("toUserAccount") == TARGET_WALLET
            and t.get("mint") not in SKIP_MINTS
        ]

        # Find tokens flowing FROM the target wallet (potential SELL)
        outgoing = [
            t for t in transfers
            if t.get("fromUserAccount") == TARGET_WALLET
            and t.get("mint") not in SKIP_MINTS
        ]

        # Also check if base currency is flowing in (confirms it's a SELL of meme)
        base_incoming = [
            t for t in transfers
            if t.get("toUserAccount") == TARGET_WALLET
            and t.get("mint") in BASE_MINTS
        ]

        # Also check if base currency is flowing out (confirms it's a BUY of meme)
        base_outgoing = [
            t for t in transfers
            if t.get("fromUserAccount") == TARGET_WALLET
            and t.get("mint") in BASE_MINTS
        ]

        # BUY: meme token coming in + base going out
        if incoming and base_outgoing:
            token = incoming[0]
            base = base_outgoing[0]
            mint = token.get("mint", "")
            return {
                "type": "BUY",
                "input_mint": base.get("mint", USDC_MINT),
                "output_mint": mint,
                "amount_in": base.get("tokenAmount", 0),
                "amount_out": token.get("tokenAmount", 0),
                "source": source,
                "sig": sig,
            }

        # SELL: meme token going out + base coming in
        if outgoing and base_incoming:
            token = outgoing[0]
            base = base_incoming[0]
            mint = token.get("mint", "")
            return {
                "type": "SELL",
                "input_mint": mint,
                "output_mint": base.get("mint", USDC_MINT),
                "amount_in": token.get("tokenAmount", 0),
                "amount_out": base.get("tokenAmount", 0),
                "source": source,
                "sig": sig,
            }

        return None

    async def run(self):
        log.info(f"Watching {TARGET_WALLET} every {POLL_INTERVAL_S}s")
        async with httpx.AsyncClient() as client:
            # Seed tip
            seed_txns = await self._fetch(client)
            for tx in seed_txns:
                sig = tx.get("signature", "")
                if sig:
                    self.seen_sigs.add(sig)
            if seed_txns:
                self.tip_sig = seed_txns[0].get("signature")
            log.info(f"Seeded {len(self.seen_sigs)} sigs. Tip: {self.tip_sig[:20] if self.tip_sig else 'none'}... Watching for NEW trades.")

            while True:
                await asyncio.sleep(POLL_INTERVAL_S)
                try:
                    new_txns = await self._fetch(client, until_sig=self.tip_sig)
                except Exception as e:
                    log.warning(f"Poll error: {e}")
                    continue

                fresh = [t for t in new_txns if t.get("signature") not in self.seen_sigs]
                if not fresh:
                    continue

                log.info(f"Detected {len(fresh)} new transaction(s)")

                for tx in reversed(fresh):
                    sig = tx.get("signature", "")
                    self.seen_sigs.add(sig)
                    signal = self._parse_signal(tx)
                    if signal:
                        log.info(f"[SIGNAL] {signal}")
                        try:
                            await self.on_signal(signal)
                        except Exception as e:
                            log.error(f"Signal handler error: {e}", exc_info=True)
                    else:
                        log.debug(f"No signal from tx {sig[:20]} (source={tx.get('source')})")

                self.tip_sig = new_txns[0].get("signature")
