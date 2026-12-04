#!/usr/bin/env bash
# Auto-curriculum training on any number of parallel arenas, 100% on this machine.
# Starts local_server/paper.jar (java -Xms2G -Xmx3G -jar paper.jar --nogui) in the background, waits for
# 127.0.0.1:25565, runs the bot server + trainer (torch.xpu) and stops the local server on exit.
# Usage: scripts/train.sh [--arenas N] [--no-server] [other rl.train flags, e.g. --stage scripted_pvp_bot]
# Dashboard: http://localhost:3001 (phone: http://<LAN-IP>:3001). Type commands (save, pause, duel, team 2...) or Ctrl+C to save and quit.
set -euo pipefail
cd "$(dirname "$0")/.."

ARENAS=""
LAUNCH=(--local-server)
EXTRA=()
while [ $# -gt 0 ]; do
  case "$1" in
    --arenas) ARENAS="${2:-}"; shift 2 ;;
    --arenas=*) ARENAS="${1#--arenas=}"; shift ;;
    --no-server) LAUNCH=(); shift ;;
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
if [ ${#LAUNCH[@]} -gt 0 ] && [ ! -f local_server/paper.jar ]; then
  echo "local_server/paper.jar is missing. Run scripts/setup.sh first." >&2
  exit 1
fi

exec node scripts/launcher.js ${LAUNCH[@]+"${LAUNCH[@]}"} --bot "--arenas $ARENAS --mode mannequin" --bot-log logs/bot.log -- \
  "$PWD/.venv/bin/python" -m rl.train --arenas "$ARENAS" ${EXTRA[@]+"${EXTRA[@]}"}
