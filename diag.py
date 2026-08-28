import asyncio, json, os, websockets
from dotenv import load_dotenv
load_dotenv()
RPC_URL = os.getenv("RPC_URL")
WS_URL = RPC_URL.replace("https://", "wss://")

async def check():
    async with websockets.connect(WS_URL) as ws:
        await ws.send(json.dumps({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "logsSubscribe",
            "params": [
                {"mentions": ["6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P"]},
                {"commitment": "processed"}
            ]
        }))
        print("Subscribed - waiting for events...")
        count = 0
        async for msg in ws:
            data = json.loads(msg)
            if "params" in data:
                count += 1
                logs = data["params"]["result"].get("value", {}).get("logs", [])
                first = logs[0][:80] if logs else "none"
                print(f"Event #{count} | {len(logs)} log lines | {first}")
                if count >= 5:
                    print("Done - events are flowing!")
                    break

asyncio.run(check())
