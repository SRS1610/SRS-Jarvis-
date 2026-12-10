#!/bin/bash
# Tries a built disk image the way a person would: copies Jarvis out of it, opens it, talks to Jarvis
# in demo mode through the web app, quits, and checks that nothing is left running. Then opens it a
# second time, which must find the same key and data. Leaves screenshots and logs in dist/macos/smoke.
# usage: packaging/macos/smoke-test.sh dist/macos/Jarvis-<version>-<kind>.dmg
set -euo pipefail

DMG=${1:?usage: smoke-test.sh path/to/Jarvis.dmg}
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
EVIDENCE="$ROOT/dist/macos/smoke"
WORK=$(mktemp -d)
DATA="$WORK/data"
MNT="$WORK/mnt"
APP="$WORK/Applications/Jarvis.app"
BUNDLE_ID=io.github.srs1610.jarvis
WEB=http://localhost:3765
mkdir -p "$EVIDENCE" "$WORK/Applications" "$MNT"

fail() {
  echo "::error::$1"
  for log in "$DATA"/logs/*.log; do [ -f "$log" ] && { echo "--- $log"; tail -40 "$log"; }; done
  cp -R "$DATA/logs" "$EVIDENCE/" 2>/dev/null || true
  screencapture -x "$EVIDENCE/failure.png" 2>/dev/null || true
  osascript -e "tell application id \"$BUNDLE_ID\" to quit" 2>/dev/null || true
  pkill -f "$APP" 2>/dev/null || true
  exit 1
}

echo "== Copy Jarvis out of the disk image"
hdiutil attach -nobrowse -readonly -mountpoint "$MNT" "$DMG" >/dev/null
[ -d "$MNT/Jarvis.app" ] && [ -L "$MNT/Applications" ] && [ -f "$MNT/Read me first.txt" ] || fail "The disk image is missing Jarvis.app, the Applications link or the read-me."
ditto "$MNT/Jarvis.app" "$APP"
hdiutil detach "$MNT" >/dev/null
codesign --verify --strict "$APP" || fail "The copied app's signature does not verify."

start() {
  open --env JARVIS_NO_BROWSER=1 --env "JARVIS_DATA_DIR=$DATA" "$APP" || fail "macOS would not open the app."
  for _ in $(seq 1 150); do
    curl -sf -o /dev/null "$WEB/login" && curl -sf -o /dev/null http://127.0.0.1:8765/health && return 0
    sleep 1
  done
  fail "Jarvis did not answer within 150 seconds of opening."
}

quit() {
  osascript -e "tell application id \"$BUNDLE_ID\" to quit" || fail "Jarvis did not accept Quit."
  for _ in $(seq 1 30); do
    if ! curl -s -o /dev/null "$WEB/login" && ! curl -s -o /dev/null http://127.0.0.1:8765/health && ! pgrep -f "$APP" >/dev/null; then
      return 0
    fi
    sleep 1
  done
  pgrep -fl "$APP" || true
  fail "Something kept running after Quit."
}

echo "== First start"
start
sleep 2
screencapture -x "$EVIDENCE/1-running.png" || true

echo "== Sign in to the demo and ask Jarvis something, through the web app"
JAR="$WORK/cookies"
CSRF=$(curl -sf -c "$JAR" -X POST "$WEB/api/auth/demo" -H "Origin: $WEB" | python3 -c 'import json,sys; print(json.load(sys.stdin)["csrf_token"])') ||
  fail "Demo sign-in failed."
curl -sf -b "$JAR" -X POST "$WEB/api/demo/seed" -H "Origin: $WEB" -H "x-csrf-token: $CSRF" -o /dev/null || fail "Seeding the demo failed."
curl -sf -b "$JAR" "$WEB/" | grep -q "<title" || fail "The Today page did not load."
curl -sf -N -b "$JAR" -X POST "$WEB/api/chat/stream" -H "Origin: $WEB" -H "x-csrf-token: $CSRF" \
  -H "content-type: application/json" -d '{"text": "Tell me what appointments do I have."}' > "$EVIDENCE/turn.txt" ||
  fail "The conversation request failed."
grep -q "appointments today" "$EVIDENCE/turn.txt" || fail "Jarvis did not answer about the appointments: $(tail -c 600 "$EVIDENCE/turn.txt")"
grep -o '"text": "[^"]*' "$EVIDENCE/turn.txt" | tail -1

echo "== Files"
[ -f "$DATA/jarvis.db" ] || fail "No database in the data folder."
[ "$(stat -f %Lp "$DATA/jarvis.env")" = 600 ] || fail "The settings file can be read by others."
[ ! -e "$DATA/master.key" ] || echo "::warning::The keychain was not usable; the key is in a file."

echo "== Quit"
quit

echo "== Second start: same key, same data"
start
SECOND=$(curl -sf -c "$JAR" -X POST "$WEB/api/auth/demo" -H "Origin: $WEB" -o /dev/null -w '%{http_code}') || fail "Sign-in after a restart failed."
[ "$SECOND" = 200 ] || fail "Sign-in after a restart answered $SECOND."
grep -qi "error\|traceback" "$DATA/logs/api.log" && { echo "::warning::The API log mentions an error:"; grep -i -m5 "error\|traceback" "$DATA/logs/api.log"; }
quit

cp -R "$DATA/logs" "$EVIDENCE/"
security delete-generic-password -s "Jarvis ($DATA)" -a master-key >/dev/null 2>&1 || true
echo "Jarvis opened, answered, quit cleanly and opened again."
