#!/usr/bin/env bash
# Mode B: 20x parallel self-play. Watch Arena 1 at http://localhost:3000
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p logs
node bot/index.js --mode selfplay > logs/bot.log 2>&1 &
BOT_PID=$!
trap 'kill $BOT_PID 2>/dev/null || true' EXIT
.venv/bin/python -m rl.train --mode selfplay
