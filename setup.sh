#!/usr/bin/env bash
# Convenience wrapper: same as scripts/setup.sh (checks Java 21+, Python 3.10+, Node.js 18+, then installs).
exec bash "$(dirname "$0")/scripts/setup.sh" "$@"
