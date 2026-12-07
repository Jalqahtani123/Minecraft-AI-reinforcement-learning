#!/usr/bin/env bash
# Linux / WSL setup helper (Windows 11 users: run START.bat).
set -euo pipefail
cd "$(dirname "$0")/.."

# ---- Step 0: check Java 21+, Python 3.10+, Node.js 18+ (with npm) together, before doing anything else ----
java_ok() {
  command -v java >/dev/null 2>&1 || return 1
  local v major
  v=$(java -version 2>&1 | grep -v '^Picked up' | head -n 1 | sed -n 's/.*version "\([0-9]*\)\(\.\([0-9]*\)\)\{0,1\}.*/\1 \3/p')
  [ -n "$v" ] || return 1
  set -- $v
  major=$1; [ "$major" = "1" ] && major=${2:-0}
  [ "${major:-0}" -ge 21 ] 2>/dev/null
}
PYBIN=""
for cand in python3 python python3.14 python3.13 python3.12 python3.11 python3.10; do
  if command -v "$cand" >/dev/null 2>&1 && "$cand" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)' >/dev/null 2>&1; then
    PYBIN=$cand; break
  fi
done
node_ok() {
  command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1 || return 1
  local major
  major=$(node -v 2>/dev/null | sed -n 's/^v\([0-9]*\).*/\1/p')
  [ -n "$major" ] && [ "$major" -ge 18 ] && npm -v >/dev/null 2>&1
}

missing=0
if ! java_ok; then
  missing=1
  printf '\n[MISSING] Java 21 is required \xe2\x80\x94 the local Minecraft server will not work without it.\n'
  echo 'Download: https://adoptium.net  |  Or run: winget install -e --id EclipseAdoptium.Temurin.21.JRE'
  echo '(Linux/macOS: use your package manager, e.g. sudo apt install openjdk-21-jre or brew install --cask temurin@21)'
fi
if [ -z "$PYBIN" ]; then
  missing=1
  printf '\n[MISSING] Python 3.10+ is required \xe2\x80\x94 the AI trainer will not work without it.\n'
  echo 'Download: https://www.python.org/downloads/ (check "Add python.exe to PATH")  |  Or run: winget install -e --id Python.Python.3.12'
  echo '(Linux/macOS: use your package manager, e.g. sudo apt install python3 python3-venv)'
fi
if ! node_ok; then
  missing=1
  printf '\n[MISSING] Node.js 18+ is required \xe2\x80\x94 the dashboard and bot bridge will not work without it.\n'
  echo 'Download LTS: https://nodejs.org  |  Or run: winget install -e --id OpenJS.NodeJS.LTS'
fi
if [ "$missing" -ne 0 ]; then
  echo
  echo 'The project will not work until the requirement(s) above are installed.'
  echo 'After installing, CLOSE this terminal, open a new one (so it sees the new PATH), and run this again.'
  exit 2
fi

[ -d .venv ] || "$PYBIN" -m venv .venv
PY=.venv/bin/python

$PY -m pip install --upgrade pip

# Smart PyTorch installer: NVIDIA -> CUDA wheels, AMD ROCm -> ROCm wheels, Intel Arc/Iris -> XPU wheels,
# macOS -> default wheels (Apple MPS), anything else -> CPU wheels. Override: MCPVP_TORCH=cu128|cu126|rocm6.4|xpu|cpu|default
flavor="${MCPVP_TORCH:-}"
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

echo "Checking config/ (recreates missing or broken settings / rewards files from the built-in defaults)..."
node bot/defaults.js

echo "Setting up the local PaperMC 1.21.11 training server (local_server/)..."
java -version 2>&1 | grep -v JAVA_TOOL_OPTIONS | head -1
# Downloads the latest Paper build to local_server/paper.jar and writes eula.txt, server.properties,
# bukkit.yml (connection-throttle: -1) and ops.json (Referee pre-opped at level 4).
node scripts/setup_local_server.js

$PY -m rl.device  # which compute hardware PyTorch can use on this machine
echo "Setup complete. Next: ./start.sh (opens the dashboard at http://localhost:3001; pick a mode there). Updates and repairs: ./update-repair.sh"
