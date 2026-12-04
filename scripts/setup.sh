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

# Smart PyTorch installer: NVIDIA -> CUDA wheels, AMD ROCm -> ROCm wheels, Intel Arc/Iris -> XPU wheels,
# macOS -> default wheels (Apple MPS), anything else -> CPU wheels. Override: DRIFTAI_TORCH=cu128|cu126|rocm6.4|xpu|cpu|default
flavor="${DRIFTAI_TORCH:-}"
if [ -z "$flavor" ]; then
  if [ "$(uname -s)" = "Darwin" ]; then flavor=default
  elif command -v nvidia-smi >/dev/null && nvidia-smi -L >/dev/null 2>&1; then flavor=cu128
  elif command -v rocminfo >/dev/null || [ -d /opt/rocm ]; then flavor=rocm6.4
  elif command -v lspci >/dev/null && lspci 2>/dev/null | grep -Eiq 'VGA|Display|3D' && lspci 2>/dev/null | grep -Ei 'VGA|Display|3D' | grep -Eiq 'Intel.*(Arc|Iris)'; then flavor=xpu
  else flavor=cpu
  fi
fi
echo "Installing PyTorch build: $flavor"
if [ "$flavor" = default ]; then
  $PY -m pip install torch torchvision torchaudio
else
  $PY -m pip install torch torchvision torchaudio --index-url "https://download.pytorch.org/whl/$flavor"
fi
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

$PY -m rl.device  # which compute hardware PyTorch can use on this machine
echo "Setup complete. Next: scripts/train.sh (starts the local server for you)"
