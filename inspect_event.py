import asyncio
import json
import os
import websockets
from dotenv import load_dotenv
load_dotenv()
RPC_URL = os.getenv("RPC_URL", "")
API_KEY = RPC_URL.split("api-key=")[-1] if "api-key=" in RPC_URL else ""
WS_URL = f"wss://atlas-mainnet.helius-rpc.com?api-key={API_KEY}"
PUMPSWAP_PROGRAM = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P"

async def inspect():
    async with websockets.connect(WS_URL, max_size=10_000_000) as ws:
        await ws.send(json.dumps({
            "jsonrpc": "2.0", "id": 1, "method": "transactionSubscribe",
            "params": [
                {"accountInclude": [PUMPSWAP_PROGRAM], "failed": False},
                {"commitment": "processed", "encoding": "jsonParsed", "transactionDetails": "accounts", "maxSupportedTransactionVersion": 0}
            ]
        }))
        count = 0
        async for msg in ws:
            data = json.loads(msg)
            if "params" in data:
                count += 1
                print(f"\n=== EVENT {count} ===")
                print(json.dumps(data["params"]["result"], indent=2)[:2000])
                if count >= 2:
                    break

asyncio.run(inspect())
