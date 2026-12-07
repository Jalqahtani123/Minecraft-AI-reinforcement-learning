#!/usr/bin/env bash
# Linux / macOS counterpart of START.bat: no menu and no questions. Checks Java 21+, Python 3.10+ and Node.js 18+, sets
# everything up by itself on the first run, repairs config/, restores your brains from ~/.mc-rl-bot-backups/ if this folder is
# new, starts the dashboard and opens http://localhost:3001, where you pick Training, Screen Control, 1v1 Match or Fight Bot
# (the local PaperMC server starts only when a mode needs it). Ctrl+C stops everything and saves the active brain first.
# Updating or repairing: ./update-repair.sh (keeps your brains, custom skills and settings).
set -euo pipefail
cd "$(dirname "$0")"

# Node.js runs the launcher itself; without it, setup.sh prints every missing requirement and exits cleanly.
command -v node >/dev/null 2>&1 || exec bash scripts/setup.sh

exec node scripts/launcher.js "$@"
