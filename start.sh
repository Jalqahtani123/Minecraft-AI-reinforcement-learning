#!/usr/bin/env bash
# Linux / macOS counterpart of START.bat: first-run setup, then the interactive brain / mode launcher.
set -euo pipefail
cd "$(dirname "$0")"

if [ ! -d .venv ] || [ ! -d node_modules ]; then
  echo "First run detected: installing everything needed (several minutes, needs internet)."
  bash scripts/setup.sh
fi
[ -f local_server/paper.jar ] || echo "local_server/paper.jar is missing - run: node scripts/setup_local_server.js" >&2

# Open the dashboard once it answers (best effort; ignored when no opener exists).
(
  for _ in $(seq 1 120); do
    if curl -s -o /dev/null -m 2 http://localhost:3001/api/ping 2>/dev/null; then
      (xdg-open http://localhost:3001 || open http://localhost:3001) >/dev/null 2>&1 || true
      break
    fi
    sleep 1
  done
) &

echo
echo "  MC-PvP-RL-Bot: pick a brain and a mode below. Dashboard: http://localhost:3001"
echo "  Ctrl+C stops everything (the active brain is saved first)."
echo
exec node scripts/launcher.js "$@"
