#!/usr/bin/env bash
# Mode A: mannequin target training. Usage: scripts/train_mannequin.sh [stand|strafe|jump] [--arenas N]
set -euo pipefail
VARIANT="${1:-stand}"
[ $# -gt 0 ] && shift
exec "$(dirname "$0")/train.sh" --mode mannequin --variant "$VARIANT" "$@"
