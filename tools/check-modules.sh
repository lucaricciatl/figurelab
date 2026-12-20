#!/usr/bin/env bash
# Syntax-check the browser ES modules. `node --check foo.js` parses as CommonJS and
# silently accepts a broken ESM file, so copy to .mjs first.
set -euo pipefail
cd "$(dirname "$0")/../app/static/js"
tmp="/tmp/figurelab-modcheck"
mkdir -p "$tmp"
fail=0
for f in *.js; do
  cp "$f" "$tmp/${f%.js}.mjs"
  if ! node --check "$tmp/${f%.js}.mjs" 2>"$tmp/err.txt"; then
    echo "FAIL $f"
    sed 's/^/    /' "$tmp/err.txt"
    fail=1
  fi
done
[ "$fail" -eq 0 ] && echo "all modules parse"
exit "$fail"
