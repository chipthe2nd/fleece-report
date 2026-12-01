#!/usr/bin/env bash
# Compare the working-tree site/ against the last commit (or a ref you pass).
#   tests/check.sh            # baseline = HEAD
#   tests/check.sh origin/main
set -euo pipefail
cd "$(dirname "$0")/.."
REF="${1:-HEAD}"
BASE="$(mktemp -d)"
git archive "$REF" site | tar -x -C "$BASE"
for f in site/*.js; do node --check "$f"; done
node --test tests/unit.js
BASE_DIR="$BASE/site" HEAD_DIR="site" node tests/regress.js
node tests/playoffs.js
node tests/seasons.js
node tests/meta.js
node tests/switchover.js
node tests/legal.js
