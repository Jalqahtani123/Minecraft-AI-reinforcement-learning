#!/usr/bin/env bash
# Auto-curriculum training on any number of parallel arenas.
# Usage: scripts/train.sh [--arenas N] [other rl.train flags, e.g. --stage scripted_pvp_bot]
# Watch the single spectator window at http://localhost:3000
set -euo pipefail
cd "$(dirname "$0")/.."

ARENAS=""
EXTRA=()
while [ $# -gt 0 ]; do
  case "$1" in
    --arenas) ARENAS="${2:-}"; shift 2 ;;
    --arenas=*) ARENAS="${1#--arenas=}"; shift ;;
    *) EXTRA+=("$1"); shift ;;
  esac
done

if [ -z "$ARENAS" ]; then
  read -r -p "Enter number of parallel arenas [default 20]: " ARENAS || true
  ARENAS="${ARENAS:-20}"
fi
if ! [[ "$ARENAS" =~ ^[1-9][0-9]*$ ]]; then
  echo "Invalid arena count '$ARENAS': enter a whole number >= 1." >&2
  exit 1
fi

mkdir -p logs
node bot/index.js --arenas "$ARENAS" --mode mannequin > logs/bot.log 2>&1 &
BOT_PID=$!
trap 'kill $BOT_PID 2>/dev/null || true' EXIT
.venv/bin/python -m rl.train --arenas "$ARENAS" ${EXTRA[@]+"${EXTRA[@]}"}
