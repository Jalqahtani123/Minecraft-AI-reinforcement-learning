#!/usr/bin/env bash
# Linux / macOS equivalent of START.bat: local Paper server + bot server + rl.hub, then opens the
# dashboard http://localhost:3001 in the default browser. Pick a card there; Ctrl+C stops everything.
set -euo pipefail
cd "$(dirname "$0")/.."
PY=.venv/bin/python
[ -x "$PY" ] || PY=python3
if [ ! -f local_server/paper.jar ]; then
  echo "local_server/paper.jar is missing. Run scripts/setup.sh first." >&2
  exit 1
fi
(
  for _ in $(seq 1 120); do
    curl -s -o /dev/null -m 2 http://localhost:3001/api/ping && break
    sleep 1
  done
  (xdg-open http://localhost:3001 || open http://localhost:3001) >/dev/null 2>&1 || true
) &
exec node scripts/launcher.js --local-server --bot-early --bot "--mode idle" --bot-log logs/bot.log -- "$PY" -m rl.hub
