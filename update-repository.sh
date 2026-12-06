#!/usr/bin/env bash
# One-click updater: backs up your brains / config / custom skills (into models/trash_backups/update_backups/), pulls the latest version, merges new
# config defaults and refreshes dependencies. Your own files are never overwritten.
set -euo pipefail
cd "$(dirname "$0")"
command -v node >/dev/null || { echo "Node.js 18+ is required (https://nodejs.org)" >&2; exit 1; }
command -v git >/dev/null || { echo "git is required" >&2; exit 1; }
node scripts/updater.js "$@"
