#!/bin/bash
# Turns on "Sign in with Google" (and connecting Gmail and Calendar) for Argus on this server.
# Run as root in the Argus folder:
#
#   bash deploy/set-google.sh
#
# It prints the two addresses to give Google, asks for the Client ID and Client secret Google shows
# you, saves them in .env, restarts Argus and checks that the sign-in page offers Google.
# Without questions: GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=... bash deploy/set-google.sh
set -euo pipefail
cd "$(dirname "$0")/.."

say() { printf '\n== %s\n' "$*"; }
die() { printf '\nStopped: %s\n' "$*" >&2; exit 1; }
env_get() { grep "^$1=" .env | tail -1 | cut -d= -f2- || true; }
env_set() { if grep -q "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env; else printf '%s=%s\n' "$1" "$2" >> .env; fi; }

[ "$(id -u)" = 0 ] || die "run this as root."
[ -f .env ] || die "no .env here: run deploy/install.sh first."
host=$(env_get ARGUS_HOST)
[ -n "$host" ] || die ".env has no ARGUS_HOST."
base=$(env_get BASE_URL)
base=${base:-https://$host/api}
if [ "$(env_get DEMO_MODE | tr 'A-Z' 'a-z')" = true ]; then
  die "Argus runs in demo mode, which has no real accounts, so Google sign-in stays off. Set DEMO_MODE=false in .env (sign-in then needs SMTP_URL too) and run this again."
fi

cat <<STEPS

In Google Cloud Console (console.cloud.google.com), signed in with your Google account:
  1. Pick or create a project (top bar).
  2. APIs & Services → OAuth consent screen: set it up (External; app name Argus; your email).
     Under "Test users" (or Audience), add your own Google address.
  3. APIs & Services → Credentials → Create credentials → OAuth client ID
     → Application type: Web application → Name: Argus
     → Authorized redirect URIs: add both of these, exactly:
         $base/auth/google/callback
         $base/connections/google/callback
     → Create. Google then shows a Client ID and a Client secret.
  (To connect Gmail and Calendar later, also enable the Gmail API and the Google Calendar API.)
STEPS
case "$host" in
  *.sslip.io|*.nip.io)
    echo
    echo "Note: Argus is at $host. If Google refuses these addresses, give Argus a domain of your own"
    echo "first (bash deploy/set-domain.sh <domain>) and run this again." ;;
esac

id=${GOOGLE_CLIENT_ID:-}
secret=${GOOGLE_CLIENT_SECRET:-}
if [ -z "$id" ]; then echo; read -r -p "Client ID: " id </dev/tty; fi
if [ -z "$secret" ]; then read -r -s -p "Client secret (typing is hidden): " secret </dev/tty; echo; fi
id=$(printf '%s' "$id" | tr -d '[:space:]')
secret=$(printf '%s' "$secret" | tr -d '[:space:]')
[[ "$id" =~ ^[A-Za-z0-9-]+\.apps\.googleusercontent\.com$ ]] \
  || die "that is not a Client ID. It ends in .apps.googleusercontent.com; copy it again from Credentials."
[[ "$secret" =~ ^[A-Za-z0-9_-]{10,100}$ ]] \
  || die "that is not a Client secret (it usually starts with GOCSPX-). Copy it again from the client's page."

say "Saving them in .env"
cp .env .env.before-google
chmod 600 .env.before-google
env_set GOOGLE_CLIENT_ID "$id"
env_set GOOGLE_CLIENT_SECRET "$secret"

say "Restarting Argus"
files=(-f docker-compose.yml -f deploy/compose.server.yml)
if grep -q '^ARGUS_TAG=' .env; then files+=(-f deploy/compose.images.yml); fi
docker compose "${files[@]}" up -d --no-build

for _ in $(seq 1 36); do
  if curl -fsS -m 5 "https://$host/api/health" 2>/dev/null | grep -q '"google_sign_in":true'; then
    cat <<DONE

Google sign-in is on. Open https://$host/login and choose "Sign in with Google" with the Google
account whose address is OWNER_EMAIL ($(env_get OWNER_EMAIL)). Any other Google account is turned away.
If Google shows "redirect_uri_mismatch", the addresses in step 3 do not match exactly; fix them
there (no need to run this again). The previous settings are in $(pwd)/.env.before-google.
DONE
    exit 0
  fi
  sleep 5
done
if curl -fsS -m 5 "https://$host/api/health" >/dev/null 2>&1; then
  die "Argus answers but does not offer Google sign-in: this server runs an older Argus. Update it (bash deploy/update.sh, or push to main with GitHub deploys) and run this again."
fi
docker compose "${files[@]}" logs --no-color --tail 30 api >&2 || true
die "https://$host did not answer within 3 minutes. The API's log is above. To go back: cp .env.before-google .env && docker compose ${files[*]} up -d --no-build"
