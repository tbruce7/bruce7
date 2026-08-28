import httpx
import asyncio
import json

SOL_MINT = "So11111111111111111111111111111111111111112"

async def check():
    async with httpx.AsyncClient() as client:
        # Get trending Solana tokens
        r = await client.get(
            "https://api.dexscreener.com/token-profiles/latest/v1",
            timeout=15
        )
        data = r.json()
        solana = [x for x in data if x.get("chainId") == "solana"]
        print(f"Found {len(solana)} Solana tokens")

        for token in solana[:5]:
            mint = token.get("tokenAddress")
            print(f"\nMint: {mint}")
            r2 = await client.get(
                "https://api.jup.ag/swap/v1/quote",
                params={
                    "inputMint": SOL_MINT,
                    "outputMint": mint,
                    "amount": "100000000",
                    "slippageBps": "50"
                },
                timeout=15
            )
            data2 = r2.json()
            for step in data2.get("routePlan", []):
                info = step.get("swapInfo", {})
                print(f"  DEX: {info.get('label')}")

asyncio.run(check())