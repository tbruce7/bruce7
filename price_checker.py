import asyncio
import httpx

SOL_MINT = "So11111111111111111111111111111111111111112"
USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
JUPITER_QUOTE_URL = "https://api.jup.ag/swap/v1/quote"
MIN_LIQ_USD = 5000
MIN_VOL_H24 = 500
MIN_SPREAD_PCT = 1.5
MIN_PROFIT_BPS = 30
IGNORE_MINTS = {
    SOL_MINT,
    USDC_MINT,
    "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
    "mSoLzYCx93zkkxD7491jZ6Lf9s7QFCFMsEDVQjMUoKP",
}

DEX_PAIRS = [
    ("pumpswap", "raydium"),
    ("pumpswap", "orca"),
    ("pumpswap", "meteora"),
    ("raydium",  "orca"),
    ("raydium",  "meteora"),
    ("orca",     "meteora"),
]

DEX_LABEL_MAP = {
    "pumpswap": "Pumpswap",
    "raydium":  "Raydium",
    "orca":     "Orca",
    "meteora":  "Meteora DLMM",
}

async def get_pairs(session, token_mint):
    try:
        r = await session.get(
            "https://api.dexscreener.com/latest/dex/search",
            params={"q": token_mint},
            timeout=8,
        )
        if r.status_code == 200:
            all_pairs = r.json().get("pairs", [])
            return [p for p in all_pairs if p.get("chainId") == "solana"
                    and p.get("baseToken", {}).get("address") == token_mint]
    except Exception:
        pass
    return []

def best_sol_pair(pairs, dex_id):
    best = None
    for p in pairs:
        if p.get("dexId", "").lower() != dex_id:
            continue
        quote = p.get("quoteToken", {}).get("symbol", "").upper()
        if quote not in ("SOL", "WSOL"):
            continue
        liq = float(p.get("liquidity", {}).get("usd", 0) or 0)
        vol = float(p.get("volume", {}).get("h24", 0) or 0)
        price = float(p.get("priceNative", 0) or 0)
        if liq < MIN_LIQ_USD or vol < MIN_VOL_H24 or price <= 0:
            continue
        if best is None or liq > best["liq"]:
            best = {"price": price, "liq": liq, "vol": vol}
    return best

async def jup_circular_quote(session, token_mint, buy_label, sell_label, trade_lamports):
    """
    True circular arb: SOL -> Token (via buy_label) -> SOL (via sell_label).
    Uses Jupiter's swapMode and intermediate token routing.
    Returns (profit_bps, q1, q2) or None.
    """
    # Leg 1: SOL -> Token restricted to buy DEX
    params1 = {
        "inputMint":  SOL_MINT,
        "outputMint": token_mint,
        "amount":     str(trade_lamports),
        "slippageBps": "50",
        "dexes":      buy_label,
    }
    try:
        r1 = await session.get(JUPITER_QUOTE_URL, params=params1, timeout=8)
        if r1.status_code != 200:
            return None
        q1 = r1.json()
        if "outAmount" not in q1:
            return None
    except Exception:
        return None

    tokens_out = int(q1["outAmount"])

    # Leg 2: Token -> SOL restricted to sell DEX
    params2 = {
        "inputMint":  token_mint,
        "outputMint": SOL_MINT,
        "amount":     str(tokens_out),
        "slippageBps": "50",
        "dexes":      sell_label,
    }
    try:
        r2 = await session.get(JUPITER_QUOTE_URL, params=params2, timeout=8)
        if r2.status_code != 200:
            return None
        q2 = r2.json()
        if "outAmount" not in q2:
            return None
    except Exception:
        return None

    sol_back   = int(q2["outAmount"])
    profit_lam = sol_back - trade_lamports
    profit_bps = profit_lam / trade_lamports * 10000
    return profit_bps, q1, q2

async def check_arb(session, token_mint, dex_a, dex_b, trade_lamports=500000000):
    pairs = await get_pairs(session, token_mint)
    side_a = best_sol_pair(pairs, dex_a)
    side_b = best_sol_pair(pairs, dex_b)
    if not side_a or not side_b:
        return None

    p1, p2 = side_a["price"], side_b["price"]
    spread = abs(p1 - p2) / min(p1, p2) * 100
    print(f"    {dex_a}={p1:.8f}(${side_a['liq']:.0f}) "
          f"{dex_b}={p2:.8f}(${side_b['liq']:.0f}) Spread={spread:.2f}%")

    if spread < MIN_SPREAD_PCT:
        return None

    buy_dex  = dex_a if p1 < p2 else dex_b
    sell_dex = dex_b if p1 < p2 else dex_a
    buy_label  = DEX_LABEL_MAP.get(buy_dex,  buy_dex)
    sell_label = DEX_LABEL_MAP.get(sell_dex, sell_dex)

    result = await jup_circular_quote(session, token_mint, buy_label, sell_label, trade_lamports)
    if not result:
        # Try reversed direction
        result = await jup_circular_quote(session, token_mint, sell_label, buy_label, trade_lamports)
        if result:
            buy_label, sell_label = sell_label, buy_label

    if not result:
        print(f"    [SKIP] No circular route found")
        return None

    profit_bps, q1, q2 = result
    sol_back = int(q2["outAmount"])
    print(f"    Circular: {profit_bps:.1f} bps | "
          f"in={trade_lamports/1e9:.3f} out={sol_back/1e9:.4f} SOL")

    if profit_bps < MIN_PROFIT_BPS:
        return None

    return {
        "token_mint": token_mint,
        "buy_dex":    buy_label,
        "sell_dex":   sell_label,
        "spread_pct": spread,
        "profit_bps": profit_bps,
        "profit_sol": (sol_back - trade_lamports) / 1e9,
        "q1": q1,
        "q2": q2,
    }

async def get_new_pumpswap_mints(session, limit=80):
    mints = []
    seen  = set()
    try:
        r = await session.get(
            "https://api.dexscreener.com/latest/dex/search",
            params={"q": "pumpswap"},
            timeout=10,
        )
        if r.status_code == 200:
            for p in r.json().get("pairs", []):
                if p.get("chainId") != "solana":
                    continue
                if p.get("dexId", "").lower() != "pumpswap":
                    continue
                quote = p.get("quoteToken", {}).get("symbol", "").upper()
                if quote not in ("SOL", "WSOL"):
                    continue
                liq = float(p.get("liquidity", {}).get("usd", 0) or 0)
                vol = float(p.get("volume", {}).get("h24", 0) or 0)
                if liq < MIN_LIQ_USD or vol < MIN_VOL_H24:
                    continue
                mint = p.get("baseToken", {}).get("address", "")
                if mint and mint not in IGNORE_MINTS and mint not in seen:
                    mints.append(mint)
                    seen.add(mint)
                if len(mints) >= limit:
                    break
    except Exception as e:
        print(f"  Pumpswap discovery error: {e}")
    return mints

async def discover_tokens(session):
    print("[DISCOVERY] Fetching Pumpswap tokens...")
    pump_mints = await get_new_pumpswap_mints(session, limit=80)
    print(f"[DISCOVERY] Pumpswap={len(pump_mints)}")

    dual = []
    for mint in pump_mints:
        try:
            r = await session.get(
                "https://api.dexscreener.com/latest/dex/search",
                params={"q": mint},
                timeout=6,
            )
            if r.status_code == 200:
                pairs = r.json().get("pairs", [])
                dexes = set()
                for p in pairs:
                    if p.get("chainId") != "solana":
                        continue
                    if p.get("baseToken", {}).get("address") != mint:
                        continue
                    dex   = p.get("dexId", "").lower()
                    quote = p.get("quoteToken", {}).get("symbol", "").upper()
                    liq   = float(p.get("liquidity", {}).get("usd", 0) or 0)
                    vol   = float(p.get("volume", {}).get("h24", 0) or 0)
                    if quote in ("SOL", "WSOL") and liq >= MIN_LIQ_USD and vol >= MIN_VOL_H24:
                        dexes.add(dex)
                for dex_a, dex_b in DEX_PAIRS:
                    if dex_a in dexes and dex_b in dexes and mint not in dual:
                        print(f"  HIT: {mint[:8]}... on {dex_a} + {dex_b}")
                        dual.append(mint)
            await asyncio.sleep(0.15)
        except Exception:
            pass

    print(f"[DISCOVERY] {len(dual)} actionable multi-dex tokens")
    return dual