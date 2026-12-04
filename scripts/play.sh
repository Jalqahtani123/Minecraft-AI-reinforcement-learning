#!/usr/bin/env bash
# DriftAI real-match mode: ONE bot, inference only (no training, no buffers, no disk writes).
# Asks: [1] Singleplayer world (Open to LAN) or [2] Multiplayer server.
# Flags skip the menu:  scripts/play.sh --lan 55916  |  scripts/play.sh --server host:port [--microsoft]
set -euo pipefail
cd "$(dirname "$0")/.."
exec .venv/bin/python -m rl.play "$@"
