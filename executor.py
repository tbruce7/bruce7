import asyncio
import base64
import os
import httpx
from dotenv import load_dotenv
from solders.keypair import Keypair
from solders.transaction import VersionedTransaction

load_dotenv()

JUPITER_QUOTE_API = "https://api.jup.ag/swap/v1/quote"
JUPITER_SWAP_API  = "https://api.jup.ag/swap/v1/swap"
SOL_MINT          = "So11111111111111111111111111111111111111112"
RPC_URL           = os.getenv("RPC_URL", "https://api.mainnet-beta.solana.com")
PRIVATE_KEY       = os.getenv("PRIVATE_KEY", "")

MIN_SPREAD_TO_EXECUTE = 0.3
PRIORITY_FEE          = 5000

DEX_LABEL_MAP = {
    "pumpswap":    "Pumpswap",
    "pumpfun":     "Pump.fun Amm",
    "pump-amm":    "Pump.fun Amm",
    "meteora":     "Meteora DLMM",
    "meteora-dlmm":"Meteora DLMM",
}

def load_wallet():
    if not PRIVATE_KEY:
        raise ValueError("PRIVATE_KEY not set in .env")
    return Keypair.from_base58_string(PRIVATE_KEY)

async def get_quote(input_mint, output_mint, amount, dex_label=None):
    params = {
        "inputMint":   input_mint,
        "outputMint":  output_mint,
        "amount":      str(amount),
        "slippageBps": "100",
    }
    if dex_label:
        params["dexes"] = dex_label
    async with httpx.AsyncClient() as client:
        try:
            r = await client.get(JUPITER_QUOTE_API, params=params, timeout=10)
            data = r.json()
            return data if "outAmount" in data else None
        except Exception as e:
            print(f"    Quote error [{dex_label}]: {e}")
            return None

async def build_swap_tx(quote_response, wallet_pubkey):
    async with httpx.AsyncClient() as client:
        try:
            r = await client.post(
                JUPITER_SWAP_API,
                json={
                    "quoteResponse":             quote_response,
                    "userPublicKey":             str(wallet_pubkey),
                    "wrapAndUnwrapSol":          True,
                    "dynamicComputeUnitLimit":   True,
                    "prioritizationFeeLamports": PRIORITY_FEE,
                },
                timeout=15
            )
            return r.json()
        except Exception as e:
            print(f"    Swap build error: {e}")
            return None

async def send_tx(signed_bytes, rpc_url):
    tx_b64 = base64.b64encode(bytes(signed_bytes)).decode()
    async with httpx.AsyncClient() as client:
        try:
            r = await client.post(
                rpc_url,
                json={
                    "jsonrpc": "2.0",
                    "id":      1,
                    "method":  "sendTransaction",
                    "params":  [tx_b64, {
                        "encoding":      "base64",
                        "skipPreflight": True,
                        "maxRetries":    3
                    }]
                },
                timeout=30
            )
            return r.json()
        except Exception as e:
            print(f"    RPC send error: {e}")
            return None

def sign_tx(tx_bytes, keypair):
    tx = VersionedTransaction.from_bytes(tx_bytes)
    return VersionedTransaction(tx.message, [keypair])

async def execute_arb(token_mint, buy_dex, sell_dex, amount_lamports=5_000_000):
    buy_label  = DEX_LABEL_MAP.get(buy_dex, buy_dex)
    sell_label = DEX_LABEL_MAP.get(sell_dex, sell_dex)

    print(f"\n  [EXECUTOR] Token: {token_mint[:8]}...")
    print(f"  [EXECUTOR] {buy_label} -> {sell_label} | {amount_lamports/1e9:.4f} SOL")

    try:
        keypair = load_wallet()
        pubkey  = keypair.pubkey()

        print(f"  [1/6] Fresh quote: SOL -> Token via {buy_label}")
        q1 = await get_quote(SOL_MINT, token_mint, amount_lamports, buy_label)
        if not q1:
            print(f"  [!!] No route via {buy_label} - trying unrestricted")
            q1 = await get_quote(SOL_MINT, token_mint, amount_lamports)
        if not q1:
            return {"success": False, "reason": "no_quote_leg1"}

        tokens_out = int(q1["outAmount"])

        print(f"  [2/6] Fresh quote: Token -> SOL via {sell_label}")
        q2 = await get_quote(token_mint, SOL_MINT, tokens_out, sell_label)
        if not q2:
            print(f"  [!!] No route via {sell_label} - trying unrestricted")
            q2 = await get_quote(token_mint, SOL_MINT, tokens_out)
        if not q2:
            return {"success": False, "reason": "no_quote_leg2"}

        sol_back     = int(q2["outAmount"])
        profit_lamps = sol_back - amount_lamports
        spread_pct   = (profit_lamps / amount_lamports) * 100

        print(f"  [--] Fresh spread: {spread_pct:.3f}% | Profit: {profit_lamps/1e9:.6f} SOL")

        if spread_pct < MIN_SPREAD_TO_EXECUTE:
            print(f"  [!!] Spread below {MIN_SPREAD_TO_EXECUTE}% - aborting")
            return {"success": False, "reason": "spread_gone", "spread_pct": spread_pct}

        print(f"  [3/6] Building leg 1 transaction...")
        swap1 = await build_swap_tx(q1, pubkey)
        if not swap1 or "swapTransaction" not in swap1:
            return {"success": False, "reason": "build_failed_leg1", "detail": swap1}

        signed1 = sign_tx(base64.b64decode(swap1["swapTransaction"]), keypair)

        print(f"  [4/6] Submitting leg 1 (SOL -> Token)...")
        res1 = await send_tx(signed1, RPC_URL)
        sig1 = res1.get("result") if res1 else None

        if not sig1 or "error" in (res1 or {}):
            print(f"  [!!] Leg 1 failed: {res1}")
            return {"success": False, "reason": "tx_failed_leg1", "detail": res1}

        print(f"  [OK] Leg 1 submitted: {sig1[:20]}...")
        await asyncio.sleep(2)

        print(f"  [5/6] Building leg 2 transaction...")
        q2_fresh = await get_quote(token_mint, SOL_MINT, tokens_out, sell_label) or q2
        swap2    = await build_swap_tx(q2_fresh, pubkey)

        if not swap2 or "swapTransaction" not in swap2:
            return {"success": False, "reason": "build_failed_leg2", "leg1_sig": sig1}

        signed2 = sign_tx(base64.b64decode(swap2["swapTransaction"]), keypair)

        print(f"  [6/6] Submitting leg 2 (Token -> SOL)...")
        res2 = await send_tx(signed2, RPC_URL)
        sig2 = res2.get("result") if res2 else None

        if not sig2 or "error" in (res2 or {}):
            print(f"  [!!] Leg 2 failed: {res2}")
            return {"success": False, "reason": "tx_failed_leg2", "leg1_sig": sig1}

        print(f"  [OK] Leg 2 submitted: {sig2[:20]}...")
        print(f"  [$$] ARB COMPLETE - profit: {profit_lamps/1e9:.6f} SOL ({spread_pct:.2f}%)")

        return {
            "success":             True,
            "leg1_sig":            sig1,
            "leg2_sig":            sig2,
            "expected_profit_sol": profit_lamps / 1e9,
            "spread_pct":          spread_pct,
        }

    except Exception as e:
        print(f"  [!!] Executor exception: {e}")
        import traceback; traceback.print_exc()
        return {"success": False, "reason": "exception", "error": str(e)}
