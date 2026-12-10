#!/bin/bash
# Sets up Argus on a fresh Ubuntu 22.04/24.04 or Debian 12 server, with HTTPS. Run as root:
#
#   curl -fsSL https://raw.githubusercontent.com/SRS1610/SRS-Jarvis-/claude/jarvis-ai-chief-of-staff-xgq6a9/deploy/install.sh -o install.sh
#   bash install.sh
#
# It asks a few questions, writes /opt/argus/.env with fresh secrets (readable by root only), starts
# Argus and prints its address. Running it again keeps the existing settings and secrets.
# Optional: ARGUS_HOST=argus.example.com (a domain whose DNS points here) instead of <ip>.sslip.io.
set -euo pipefail

REPO=${ARGUS_REPO:-https://github.com/SRS1610/SRS-Jarvis-.git}
BRANCH=${ARGUS_BRANCH:-claude/jarvis-ai-chief-of-staff-xgq6a9}
DIR=${ARGUS_DIR:-/opt/argus}
COMPOSE=(docker compose -f docker-compose.yml -f deploy/compose.server.yml)

say() { printf '\n== %s\n' "$*"; }
die() { printf '\nStopped: %s\n' "$*" >&2; exit 1; }
ask() { local prompt=$1 default=${2:-} answer; read -r -p "$prompt${default:+ [$default]}: " answer </dev/tty; echo "${answer:-$default}"; }
secret() { local prompt=$1 answer; read -r -s -p "$prompt: " answer </dev/tty; echo >&2; echo "$answer"; }
set_env() { # set_env KEY VALUE: replace the line, or add it
  local key=$1 value=$2
  if grep -q "^$key=" .env; then
    python3 - "$key" "$value" <<'PY'
import sys
key, value = sys.argv[1], sys.argv[2]
lines = open(".env").read().splitlines()
open(".env", "w").write("\n".join(f"{key}={value}" if l.startswith(key + "=") else l for l in lines) + "\n")
PY
  else
    printf '%s=%s\n' "$key" "$value" >> .env
  fi
}

[ "$(id -u)" = 0 ] || die "run this as root (sudo bash install.sh)."
. /etc/os-release
case "$ID" in ubuntu|debian) ;; *) die "this script knows Ubuntu and Debian; this is $PRETTY_NAME." ;; esac

say "Software: Docker, git and the firewall"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq ca-certificates curl git ufw python3 openssl >/dev/null
if ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sh
fi
systemctl enable --now docker >/dev/null

# Building the web app needs about 2 GB of memory; a small server gets swap so the build finishes.
if [ "$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)" -lt 3500 ] && ! swapon --show | grep -q .; then
  say "Adding 2 GB of swap (this server has little memory)"
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

ufw allow OpenSSH >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw allow 443/udp >/dev/null
ufw --force enable >/dev/null

say "Argus's code, in $DIR"
if [ -d "$DIR/.git" ]; then
  git -C "$DIR" fetch -q origin "$BRANCH" && git -C "$DIR" checkout -q "$BRANCH" && git -C "$DIR" pull -q --ff-only origin "$BRANCH"
else
  git clone -q --branch "$BRANCH" "$REPO" "$DIR"
fi
cd "$DIR"

if [ ! -f .env ]; then
  say "Settings (kept in $DIR/.env, readable by root only)"
  cp .env.example .env
  chmod 600 .env
  IP=$(curl -fsS -4 https://api.ipify.org || hostname -I | awk '{print $1}')
  HOST=${ARGUS_HOST:-${IP//./-}.sslip.io}
  echo "Argus's address will be https://$HOST"
  echo "Demo mode fills Argus with made-up data and lets ANYONE who finds the address sign in (and use"
  echo "your Claude key, if you give one). Use it only for a quick look; answer N for your own Argus."
  DEMO=$(ask "Demo mode? (y/N)" "N")
  EMAIL=$(ask "Your email address (the only one that can sign in)")
  [ -n "$EMAIL" ] || die "an email address is needed."
  NAME=$(ask "Your name" "Owner")
  TZ_NAME=$(ask "Your time zone" "$(timedatectl show -p Timezone --value 2>/dev/null || echo UTC)")
  echo
  echo "Argus signs you in by email, so it needs a mail server to send from. For Gmail, make an app"
  echo "password (Google Account -> Security -> App passwords) and use:"
  echo "  smtp://you%40gmail.com:<app password>@smtp.gmail.com:587"
  echo "  (write the @ in your address as %40, and the 16-letter app password without its spaces)"
  SMTP=$(secret "Mail server address (smtp://... ; typing is hidden)")
  [ -n "$SMTP" ] || [[ "$DEMO" =~ ^[yY] ]] || die "without a mail server you could not sign in. Run this again with one."
  CLAUDE=$(secret "Anthropic API key for Claude (optional, Enter to skip; typing is hidden)")

  set_env ENV prod
  set_env DEMO_MODE "$([[ "$DEMO" =~ ^[yY] ]] && echo true || echo false)"
  set_env ARGUS_HOST "$HOST"
  set_env FRONTEND_URL "https://$HOST"
  set_env BASE_URL "https://$HOST/api"
  set_env TRUST_PROXY true
  set_env OWNER_EMAIL "$EMAIL"
  set_env OWNER_NAME "$NAME"
  set_env OWNER_TIMEZONE "$TZ_NAME"
  set_env SMTP_URL "$SMTP"
  set_env MAIL_FROM "$(python3 -c 'import sys,urllib.parse as u; p=u.urlsplit(sys.argv[1]); print(u.unquote(p.username or "") if "@" in u.unquote(p.username or "") else "argus@"+sys.argv[2])' "$SMTP" "$HOST")"
  set_env ANTHROPIC_API_KEY "$CLAUDE"
  set_env WEATHER_PROVIDER open-meteo
  set_env MASTER_KEY "$(openssl rand -base64 32)"
  set_env POSTGRES_PASSWORD "$(openssl rand -hex 24)"
else
  say "Keeping the settings in $DIR/.env"
  HOST=$(grep '^ARGUS_HOST=' .env | cut -d= -f2-)
  [ -n "$HOST" ] || die "$DIR/.env has no ARGUS_HOST."
fi

say "Building and starting Argus (the first build takes several minutes)"
"${COMPOSE[@]}" up -d --build

say "Nightly backup of the database to /var/backups/argus"
install -m 700 -d /var/backups/argus
cat > /etc/cron.d/argus-backup <<CRON
# Argus: database backup every night at 03:17, keeping two weeks.
17 3 * * * root cd $DIR && bash deploy/backup.sh >> /var/log/argus-backup.log 2>&1
CRON

say "Waiting for https://$HOST to answer"
for _ in $(seq 1 90); do
  if curl -fsS -o /dev/null "https://$HOST/login"; then
    cat <<DONE

Argus is running at https://$HOST

- Sign in there with $(grep '^OWNER_EMAIL=' .env | cut -d= -f2-). On your phone, open the same address and add it to the home screen.
- Keep a copy of $DIR/.env somewhere safe, away from this server: its MASTER_KEY is the only key
  to your stored tokens and messages, and the database backups are useless without it.
- To update later: cd $DIR && bash deploy/update.sh
DONE
    exit 0
  fi
  sleep 10
done
die "Argus did not answer at https://$HOST within 15 minutes. See: cd $DIR && ${COMPOSE[*]} logs --tail 50"
