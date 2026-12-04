#!/usr/bin/env bash
# Linux / WSL setup helper (Windows 11 users: use scripts/setup.bat).
set -euo pipefail
cd "$(dirname "$0")/.."

for tool in python3 node npm; do
  command -v "$tool" >/dev/null || { echo "'$tool' not found on PATH" >&2; exit 1; }
done

[ -d .venv ] || python3 -m venv .venv
PY=.venv/bin/python

$PY -m pip install --upgrade pip
$PY -m pip install torch torchvision torchaudio --index-url https://download.pytorch.org/whl/xpu
$PY -m pip install -r rl/requirements.txt
npm install --no-audit --no-fund
mkdir -p models logs local_server

echo "Setting up the local PaperMC 1.21.11 training server (local_server/)..."
if command -v java >/dev/null; then java -version 2>&1 | head -1; else
  echo "WARNING: Java not found. Install Java 21 or newer - the local server needs it." >&2
fi
# Downloads the latest Paper build to local_server/paper.jar and writes eula.txt, server.properties,
# bukkit.yml (connection-throttle: -1) and ops.json (Referee pre-opped at level 4).
node scripts/setup_local_server.js

$PY -c "import torch; ok = hasattr(torch, 'xpu') and torch.xpu.is_available(); print('torch', torch.__version__, '| XPU available:', ok)"
echo "Setup complete. Next: scripts/train.sh (starts the local server for you)"
