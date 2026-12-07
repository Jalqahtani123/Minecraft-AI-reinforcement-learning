#!/usr/bin/env bash
# MC-RL-bot Update & Repair (Linux / macOS counterpart of UPDATE_REPAIR.bat; stop ./start.sh first):
#   1. backs up models/ (your brains), your custom skills/ and config/settings.json to ~/.mc-rl-bot-backups/ BEFORE anything else
#   2. pulls the latest code safely (git pull --ff-only; never deletes or overwrites brains, skills, settings or local_server/)
#   3. repairs the environment (.venv, PyTorch, Python + npm packages, config self-heal, local server files)
set -euo pipefail
cd "$(dirname "$0")"

# Node.js runs the updater itself; without it, setup.sh prints every missing requirement and exits cleanly.
command -v node >/dev/null 2>&1 || exec bash scripts/setup.sh

exec node scripts/launcher.js --choice 3 "$@"
