# Jarvis API, worker and scheduler: one image, three commands (see docker-compose.yml).
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /srv/jarvis

# Dependencies first, so a code change does not reinstall them.
COPY pyproject.toml ./
RUN mkdir app && touch app/__init__.py && pip install -e . && rm -rf app

COPY alembic.ini ./
COPY migrations ./migrations
COPY app ./app

# Run as an unprivileged user. Secrets arrive through the environment, never in the image.
RUN useradd --system --uid 10001 --home-dir /srv/jarvis jarvis && chown -R jarvis /srv/jarvis
USER jarvis

EXPOSE 8000
HEALTHCHECK --interval=15s --timeout=5s --start-period=40s --retries=5 \
  CMD ["python", "-c", "import sys, urllib.request; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=4).status == 200 else 1)"]

# One process: sessions and rate limits are per instance (one owner, one API).
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
