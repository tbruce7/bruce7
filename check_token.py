import httpx, asyncio
from price_checker import get_dual_dex_tokens, get_token_pairs

async def check():
    print("Fetching tokens...")
    tokens = await get_dual_dex_tokens(20)
    print(f"Got {len(tokens)} tokens\n")
    for mint in tokens[:5]:
        print(f"=== {mint[:8]}... ===")
        pairs = await get_token_pairs(mint)
        for p in pairs:
            dex   = p.get("dexId", "")
            price = p.get("priceNative", "N/A")
            liq   = p.get("liquidity", {}).get("usd", 0)
            vol   = p.get("volume", {}).get("h24", 0)
            qt    = p.get("quoteToken", {}).get("symbol", "")
            print(f"  DEX: {dex:15} | Quote: {qt:5} | Price: {str(price)[:10]} | Liq: ${float(liq or 0):<10,.0f} | Vol: ${float(vol or 0):,.0f}")
        print()

asyncio.run(check())
