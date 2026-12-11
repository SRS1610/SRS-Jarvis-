#!/bin/bash
# Run once on the server, as root, after deploy/install.sh, to let GitHub Actions deploy Argus.
# Makes a new SSH key that can only run deploy/ci-deploy.sh, and prints what to paste into GitHub.
# Running it again replaces the key (the old one stops working).
set -euo pipefail
DIR=${ARGUS_DIR:-/opt/argus}
SSH_DIR=${ARGUS_SSH_DIR:-/root/.ssh}
HOST_KEY=${ARGUS_HOST_KEY:-/etc/ssh/ssh_host_ed25519_key.pub}
[ "$(id -u)" = 0 ] || { echo "Run this as root." >&2; exit 1; }
[ -f "$DIR/.env" ] || { echo "Run deploy/install.sh first." >&2; exit 1; }

tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
ssh-keygen -q -t ed25519 -N '' -C argus-github-deploy -f "$tmp/key"

install -m 700 -d "$SSH_DIR"
touch "$SSH_DIR/authorized_keys" && chmod 600 "$SSH_DIR/authorized_keys"
sed -i '/argus-github-deploy$/d' "$SSH_DIR/authorized_keys"
echo "command=\"$DIR/deploy/ci-deploy.sh\",restrict $(cat "$tmp/key.pub")" >> "$SSH_DIR/authorized_keys"

ip=${ARGUS_PUBLIC_IP:-$(curl -fsS -4 https://api.ipify.org || hostname -I | awk '{print $1}')}
cat <<DONE

In GitHub, open the repository's Settings → Secrets and variables → Actions, and add:

1. Variables tab → New repository variable
   Name:  DEPLOY_HOST
   Value: $ip

2. Secrets tab → New repository secret
   Name:  DEPLOY_KNOWN_HOSTS
   Value: $ip $(cut -d' ' -f1,2 "$HOST_KEY")

3. Secrets tab → New repository secret
   Name:  DEPLOY_SSH_KEY
   Value: everything between the two lines below, including the BEGIN and END lines
-----------------------------------------------------------------------------------------
$(cat "$tmp/key")
-----------------------------------------------------------------------------------------

The key above can only deploy a commit of Argus; it cannot open a shell. It is not stored on this
server, so copy it now. Then run the Deploy workflow (Actions → Deploy → Run workflow), or push.
DONE
