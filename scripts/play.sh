#!/usr/bin/env bash
# Mode C: DriftAI real-match mode. Inference only - collects zero data (bot log goes to /dev/null).
set -euo pipefail
cd "$(dirname "$0")/.."
node bot/index.js --mode play > /dev/null 2>&1 &
BOT_PID=$!
trap 'kill $BOT_PID 2>/dev/null || true' EXIT
.venv/bin/python -m rl.play
