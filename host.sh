#!/usr/bin/env bash
# Host FigureLab on the local network (and on this machine).
# A token is generated once and required by "/" and every /api/* call; open the printed
# URL once and the browser keeps it in a cookie.
set -euo pipefail
cd "$(dirname "$0")"

SUPPORT="$HOME/Library/Application Support/FigureLab"
mkdir -p "$SUPPORT"
TOKEN_FILE="$SUPPORT/token"
if [ ! -s "$TOKEN_FILE" ]; then
  openssl rand -hex 16 > "$TOKEN_FILE"
  chmod 600 "$TOKEN_FILE"
fi
TOKEN="$(cat "$TOKEN_FILE")"
export FL_TOKEN="$TOKEN"

PORT="${FL_PORT:-8770}"
BIND="${FL_BIND:-0.0.0.0}"
LAN_IP="$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || echo 127.0.0.1)"

if [ "$BIND" = "127.0.0.1" ]; then
  echo "FigureLab local → http://127.0.0.1:$PORT/?token=$TOKEN"
else
  echo "FigureLab local → http://127.0.0.1:$PORT/?token=$TOKEN"
  echo "FigureLab LAN   → http://$LAN_IP:$PORT/?token=$TOKEN"
fi

exec python3 -m uvicorn app.main:app --host "$BIND" --port "$PORT" --log-level warning
