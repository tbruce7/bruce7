import asyncio
import logging
import os

from dotenv import load_dotenv

load_dotenv()

from scanner import ArbScanner
from trader import Trader

# ── Logging ───────────────────────────────────────────────────────────────────
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(name)s] %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger("main")


async def main():
    print("=" * 55)
    print("  BRUCE 7 — CASH Circular Arb")
    print(f"  DFlow: {'ACTIVE' if os.getenv('DFLOW_API_KEY') else 'PENDING (Jupiter fallback)'}")
    print(f"  Jupiter API key: {'SET' if os.getenv('JUP_API_KEY') else 'MISSING'}")
    print("=" * 55 + "\n")

    trader = Trader()
    await trader.init()

    wallet = str(trader.keypair.pubkey())

    scanner = ArbScanner(on_opportunity=trader.handle_opportunity)

    try:
        await scanner.run(wallet)
    except KeyboardInterrupt:
        log.info("Shutting down.")


if __name__ == "__main__":
    asyncio.run(main())