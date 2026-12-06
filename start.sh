#!/usr/bin/env bash
# Linux / macOS counterpart of START.bat: the interactive launcher (Start Training, Live Server / Screen Control,
# Setup / Repair, Update Repository). The launcher checks Java 21+, Python 3.10+ and Node.js 18+ first and guides
# through setup on a first run.
set -euo pipefail
cd "$(dirname "$0")"

# Node.js runs the launcher itself; without it, setup.sh prints every missing requirement and exits cleanly.
command -v node >/dev/null 2>&1 || exec bash scripts/setup.sh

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

exec node scripts/launcher.js "$@"
