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
mkdir -p models logs

$PY -c "import torch; ok = hasattr(torch, 'xpu') and torch.xpu.is_available(); print('torch', torch.__version__, '| XPU available:', ok)"
echo "Setup complete. Next: scripts/train_mannequin.sh or scripts/train_20x.sh"
