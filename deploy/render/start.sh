#!/bin/bash
# Starts Argus's API (on the container's loopback) and its web app (on Render's port) together.
# If either stops, the other is stopped too and the container exits, so Render restarts both.
set -euo pipefail

API_DIR=${ARGUS_API_DIR:-/srv/argus/api}
WEB_DIR=${ARGUS_WEB_DIR:-/srv/argus/web}
API_PORT=${ARGUS_API_PORT:-8000}

# The public address: Render gives each web service its own (https://<name>.onrender.com).
# A domain of your own: set FRONTEND_URL to it in Render's Environment settings.
export FRONTEND_URL=${FRONTEND_URL:-${RENDER_EXTERNAL_URL:-}}
if [ -z "$FRONTEND_URL" ]; then
  echo "Argus does not know its own address: set FRONTEND_URL (for example https://argus.example.com)." >&2
  exit 1
fi
FRONTEND_URL=${FRONTEND_URL%/}
export BASE_URL=${BASE_URL:-$FRONTEND_URL/api}

# MASTER_KEY must be 32 bytes in base64. Render's generated value is used as it is when it already
# is one; any other value (a long random string) is turned into one by SHA-256, always the same way.
if [ -z "${MASTER_KEY:-}" ]; then
  echo "MASTER_KEY is not set." >&2
  exit 1
fi
MASTER_KEY=$(python - <<'PY'
import base64, binascii, hashlib, os
v = os.environ["MASTER_KEY"].strip()
try:
    ok = len(base64.b64decode(v, validate=True)) == 32
except (binascii.Error, ValueError):
    ok = False
print(v if ok else base64.b64encode(hashlib.sha256(v.encode()).digest()).decode())
PY
)
export MASTER_KEY

(cd "$API_DIR" && exec python -m uvicorn app.main:app --host 127.0.0.1 --port "$API_PORT") &
api=$!
(cd "$WEB_DIR" && API_URL="http://127.0.0.1:$API_PORT" HOSTNAME=0.0.0.0 PORT="${PORT:-10000}" exec node server.js) &
web=$!

trap 'kill -TERM "$api" "$web" 2>/dev/null' TERM INT
set +e
wait -n "$api" "$web"
status=$?
kill -TERM "$api" "$web" 2>/dev/null
wait
exit "$status"
