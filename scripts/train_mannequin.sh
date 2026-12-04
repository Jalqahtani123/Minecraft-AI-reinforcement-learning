#!/usr/bin/env bash
# Mode A: mannequin target training. Usage: scripts/train_mannequin.sh [stand|strafe|jump]
set -euo pipefail
cd "$(dirname "$0")/.."
VARIANT="${1:-stand}"
mkdir -p logs
node bot/index.js --mode mannequin --variant "$VARIANT" > logs/bot.log 2>&1 &
BOT_PID=$!
trap 'kill $BOT_PID 2>/dev/null || true' EXIT
.venv/bin/python -m rl.train --mode mannequin --variant "$VARIANT"
