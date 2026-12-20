#!/usr/bin/env bash
# FigureLab launcher: serves the editor on a fixed port and opens it.
set -euo pipefail
cd "$(dirname "$0")"
PORT=8770
if python3 -c "import fastapi, uvicorn, PIL" >/dev/null 2>&1; then
  PY=python3
else
  if [ ! -d .venv ]; then
    python3 -m venv .venv
    ./.venv/bin/pip install -q -r requirements.txt
  fi
  PY=./.venv/bin/python3
fi
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "FigureLab already running on :$PORT — opening browser"
  open "http://127.0.0.1:$PORT"
  exit 0
fi
echo "FigureLab → http://127.0.0.1:$PORT"
( sleep 1.2; open "http://127.0.0.1:$PORT" ) &
exec "$PY" -m uvicorn app.main:app --host 127.0.0.1 --port "$PORT" --log-level warning
