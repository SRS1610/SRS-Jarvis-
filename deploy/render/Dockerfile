# Argus on Render: the web app and the API in one container (see render.yaml and DECISIONS D53).
# Build context is the repository root:  docker build -f deploy/render/Dockerfile .

# The web app, built as a standalone Next.js server.
FROM node:22-bookworm-slim AS web
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 \
    NEXT_OUTPUT=standalone
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

# The API, plus Node.js to run the web app beside it.
FROM python:3.12-slim-bookworm
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1
COPY --from=web /usr/local/bin/node /usr/local/bin/node

WORKDIR /srv/argus/api
COPY backend/pyproject.toml ./
RUN mkdir app && touch app/__init__.py && pip install -e . && rm -rf app
COPY backend/alembic.ini ./
COPY backend/migrations ./migrations
COPY backend/app ./app

COPY --from=web /app/.next/standalone /srv/argus/web
COPY --from=web /app/.next/static /srv/argus/web/.next/static
COPY --from=web /app/public /srv/argus/web/public
COPY deploy/render/start.sh /srv/argus/start.sh

# Unprivileged. Secrets arrive through the environment, never in the image.
RUN useradd --system --uid 10001 --home-dir /srv/argus argus && chown -R argus /srv/argus
USER argus

EXPOSE 10000
CMD ["bash", "/srv/argus/start.sh"]
