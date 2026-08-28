import asyncio
import httpx

async def main():
    # First get one real pumpswap mint
    async with httpx.AsyncClient() as session:
        r = await session.get(
            "https://api.dexscreener.com/latest/dex/search",
            params={"q": "pump sol"},
            timeout=10,
        )
        pairs = r.json().get("pairs", [])
        pump_pairs = [p for p in pairs if p.get("chainId") == "solana" and p.get("dexId", "").lower() == "pumpswap"]
        
        if not pump_pairs:
            print("No pumpswap pairs found in search")
            return
            
        mint = pump_pairs[0]["baseToken"]["address"]
        print(f"Testing mint: {mint}")
        print(f"Token: {pump_pairs[0]['baseToken']['symbol']}")

        # Now hit the tokens endpoint
        r2 = await session.get(
            f"https://api.dexscreener.com/tokens/v1/solana/{mint}",
            timeout=8,
        )
        print(f"Status: {r2.status_code}")
        data = r2.json()
        print(f"Keys: {list(data.keys())}")
        pairs2 = data.get("pairs", [])
        print(f"Pairs count: {len(pairs2)}")
        if pairs2:
            for p in pairs2[:3]:
                print(f"  DEX: {p.get('dexId')} | Quote: {p.get('quoteToken',{}).get('symbol')} | Liq: ${p.get('liquidity',{}).get('usd')}")
        else:
            print("Raw response:", str(data)[:300])

asyncio.run(main())