#!/bin/bash
# Brings the server's Argus up to date with its branch and restarts what changed. Settings, secrets
# and data are kept. Run as root in the Argus folder: bash deploy/update.sh
set -euo pipefail
cd "$(dirname "$0")/.."
BRANCH=$(git rev-parse --abbrev-ref HEAD)
git pull -q --ff-only origin "$BRANCH"
docker compose -f docker-compose.yml -f deploy/compose.server.yml up -d --build
docker image prune -f >/dev/null
echo "Argus is up to date: $(git log -1 --format='%h %s')"
