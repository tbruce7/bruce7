import os
from pathlib import Path

# Check what dotenv would load
env_path = Path('.env')
print(f".env exists: {env_path.exists()}")
if env_path.exists():
    with open('.env') as f:
        lines = f.readlines()
    print("Keys found in .env:")
    for line in lines:
        line = line.strip()
        if line and not line.startswith('#') and '=' in line:
            key = line.split('=')[0].strip()
            val_preview = line.split('=',1)[1].strip()[:20]
            print(f"  {key} = {val_preview}...")
