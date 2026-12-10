#!/bin/bash
# One compressed dump of Argus's database in /var/backups/argus, keeping the last 14.
# The dump holds encrypted tokens and message text: restoring it needs the MASTER_KEY from .env.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=/var/backups/argus
install -m 700 -d "$OUT"
FILE="$OUT/argus-$(date +%Y-%m-%d-%H%M).sql.gz"
docker compose -f docker-compose.yml -f deploy/compose.server.yml exec -T db pg_dump -U jarvis jarvis | gzip > "$FILE"
chmod 600 "$FILE"
ls -1t "$OUT"/argus-*.sql.gz | tail -n +15 | xargs -r rm --
echo "$(date -Is) backup written: $FILE"
