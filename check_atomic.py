import os
import httpx

TARGET = "54Pz1e35z9uoFdnxtzjp7xZQoFiofqhdayQWBMN7dsuy"
API_KEY = os.environ["HELIUS_API_KEY_OLD_FREE_TIER"]
BASE = {
    "So11111111111111111111111111111111111111112",
    "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
    "CASHx9KJUStyftLFWGvEVf59SGeG9sh5FfcnZMVPCASH",
}

resp = httpx.get(
    f"https://api.helius.xyz/v0/addresses/{TARGET}/transactions",
    params={"api-key": API_KEY, "limit": "100", "type": "SWAP"},
    timeout=15,
)
txns = resp.json()

atomic_count = 0
for tx in txns:
    ts = tx.get("timestamp", 0)
    transfers = tx.get("tokenTransfers", [])
    incoming = [t for t in transfers if t.get("toUserAccount") == TARGET and t.get("mint") not in BASE]
    outgoing = [t for t in transfers if t.get("fromUserAccount") == TARGET and t.get("mint") not in BASE]
    if incoming and outgoing:
        atomic_count += 1
        sig = tx.get("signature", "")[:20]
        in_mint = incoming[0].get("mint", "")[:16]
        out_mint = outgoing[0].get("mint", "")[:16]
        in_amt = incoming[0].get("tokenAmount", 0)
        out_amt = outgoing[0].get("tokenAmount", 0)
        same = "SAME MINT" if in_mint == out_mint else "DIFF MINT"
        print(f"ts={ts} sig={sig} [{same}]")
        print(f"  IN:  {in_mint}... {in_amt}")
        print(f"  OUT: {out_mint}... {out_amt}")

print(f"\nTotal atomic buy+sell in same tx: {atomic_count} / {len(txns)}")
