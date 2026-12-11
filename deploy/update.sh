#!/bin/bash
# Brings the server's Argus up to date with its branch and restarts what changed. Settings, secrets
# and data are kept. Run as root in the Argus folder: bash deploy/update.sh
set -euo pipefail
cd "$(dirname "$0")/.."
if grep -q '^ARGUS_TAG=' .env 2>/dev/null; then
  echo "This server is updated by GitHub Actions (.github/workflows/deploy.yml), not by this script."
  echo "To deploy now: in GitHub, Actions → Deploy → Run workflow."
  exit 1
fi
BRANCH=$(git rev-parse --abbrev-ref HEAD)
git pull -q --ff-only origin "$BRANCH"
docker compose -f docker-compose.yml -f deploy/compose.server.yml up -d --build
docker image prune -f >/dev/null
echo "Argus is up to date: $(git log -1 --format='%h %s')"
