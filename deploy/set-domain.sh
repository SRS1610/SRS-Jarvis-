#!/bin/bash
# Moves Argus on this server to a domain of yours, with HTTPS. Run as root in the Argus folder:
#
#   bash deploy/set-domain.sh argus.example.com
#
# First, at your domain's DNS provider, add an A record for that name pointing to this server's IPv4
# address. The script checks that, updates .env, restarts what uses the address (Caddy gets the
# certificate by itself), waits until https://<domain> answers, and lists what to update elsewhere.
set -euo pipefail
cd "$(dirname "$0")/.."

say() { printf '\n== %s\n' "$*"; }
die() { printf '\nStopped: %s\n' "$*" >&2; exit 1; }
env_set() { if grep -q "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env; else printf '%s=%s\n' "$1" "$2" >> .env; fi; }

[ "$(id -u)" = 0 ] || die "run this as root."
[ -f .env ] || die "no .env here: run deploy/install.sh first."
domain=$(printf '%s' "${1:-}" | tr 'A-Z' 'a-z' | sed -E 's#^https?://##; s#/.*$##')
[[ "$domain" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ ]] \
  || die "give the domain name, for example: bash deploy/set-domain.sh argus.example.com"
old=$(grep '^ARGUS_HOST=' .env | cut -d= -f2- || true)
[ "$domain" != "$old" ] || die "Argus already uses $domain."

say "Checking that $domain points to this server"
me=$(curl -fsS -4 https://api.ipify.org || hostname -I | awk '{print $1}')
found=$( (getent ahostsv4 "$domain" || true) | awk '{print $1}' | sort -u | paste -sd ' ' -)
if [ -z "$found" ]; then
  if [ "$(tr -cd . <<<"$domain" | wc -c)" -eq 1 ]; then name="@"; else name=${domain%%.*}; fi
  die "$domain has no address yet. At your DNS provider add an A record: name $name, value $me. DNS changes can take a few minutes to an hour; then run this again."
fi
if [ "$found" != "$me" ]; then
  die "$domain points to $found, not to this server ($me). Change its A record to $me, remove any other A or AAAA records for it, wait a few minutes and run this again. (Behind Cloudflare: set the record to \"DNS only\", grey cloud.)"
fi
echo "$domain → $me"

say "Updating the settings"
cp .env ".env.before-$domain"
chmod 600 ".env.before-$domain"
env_set ARGUS_HOST "$domain"
env_set FRONTEND_URL "https://$domain"
env_set BASE_URL "https://$domain/api"

say "Restarting with the new address (the certificate takes up to a minute)"
files=(-f docker-compose.yml -f deploy/compose.server.yml)
if grep -q '^ARGUS_TAG=' .env; then files+=(-f deploy/compose.images.yml); fi
docker compose "${files[@]}" up -d --no-build

for _ in $(seq 1 36); do
  if curl -fsS -o /dev/null "https://$domain/api/health"; then
    cat <<DONE

Argus is at https://$domain  (the old address${old:+, https://$old,} no longer answers)

Also update:
- Your phone: remove the old Argus icon, open https://$domain in the browser, add it to the home
  screen again and sign in. Computers: sign in again at the new address.
- Google (if you connect Gmail): in Google Cloud → APIs & Services → Credentials → your OAuth client,
  add the redirect URIs  https://$domain/api/connections/google/callback
                     and  https://$domain/api/auth/google/callback  (Sign in with Google)
  and, if you use Gmail push, set the Pub/Sub push endpoint to  https://$domain/api/webhooks/gmail?token=<GOOGLE_WEBHOOK_TOKEN>
- WhatsApp (Meta): webhook URL  https://$domain/api/webhooks/whatsapp
- Twilio SMS: incoming message webhook  https://$domain/api/webhooks/twilio/sms
  (until it is changed, Twilio's messages are refused, because they are signed for the old address)

The previous settings are kept in $(pwd)/.env.before-$domain.
DONE
    exit 0
  fi
  sleep 5
done
docker compose "${files[@]}" logs --no-color --tail 30 caddy >&2 || true
die "https://$domain did not answer within 3 minutes. Caddy's log is above. To go back: cp .env.before-$domain .env && docker compose ${files[*]} up -d --no-build"
