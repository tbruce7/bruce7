import os
import httpx

WALLET = "GkEkidMzKmaYRDB9xBCFGXz6eS47ajx9QSimevDg5zXq"
RPC = f"https://mainnet.helius-rpc.com/?api-key={os.environ['HELIUS_API_KEY_OLD_FREE_TIER']}"

# SOL balance
r = httpx.post(RPC, json={"jsonrpc":"2.0","id":1,"method":"getBalance","params":[WALLET]})
sol = r.json()["result"]["value"] / 1e9
print(f"SOL: {sol:.4f}")

# Token-2022 tokens (CASH)
r2 = httpx.post(RPC, json={"jsonrpc":"2.0","id":1,"method":"getTokenAccountsByOwner","params":[WALLET,{"programId":"TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"},{"encoding":"jsonParsed"}]})
accounts = r2.json().get("result",{}).get("value",[])
if accounts:
    for a in accounts:
        info = a["account"]["data"]["parsed"]["info"]
        print(f"Token: {info['mint'][:20]}... amount: {info['tokenAmount']['uiAmount']}")
else:
    print("No Token-2022 tokens found")

# Regular SPL tokens (in case CASH is SPL)
r3 = httpx.post(RPC, json={"jsonrpc":"2.0","id":1,"method":"getTokenAccountsByOwner","params":[WALLET,{"programId":"TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"},{"encoding":"jsonParsed"}]})
accounts2 = r3.json().get("result",{}).get("value",[])
if accounts2:
    for a in accounts2:
        info = a["account"]["data"]["parsed"]["info"]
        amt = info["tokenAmount"]["uiAmount"]
        if amt and amt > 0:
            print(f"SPL Token: {info['mint'][:20]}... amount: {amt}")
