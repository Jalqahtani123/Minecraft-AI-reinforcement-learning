#!/usr/bin/env bash
# Linux / macOS counterpart of START.bat: the interactive launcher (1 Start Training, 2 Screen Control Mode,
# 3 Update & Repair Repository - keeps brains & skills, backed up to ~/.mc-rl-bot-backups/). The launcher checks Java 21+, Python 3.10+ and Node.js 18+ first and guides
# through setup on a first run.
set -euo pipefail
cd "$(dirname "$0")"

# Node.js runs the launcher itself; without it, setup.sh prints every missing requirement and exits cleanly.
command -v node >/dev/null 2>&1 || exec bash scripts/setup.sh

exec node scripts/launcher.js "$@"
