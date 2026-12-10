"""Background worker entry points.

    python -m app.worker worker      # RQ worker on the "jarvis" queue (needs REDIS_URL)
    python -m app.worker scheduler   # minute scheduler: enqueues (or runs) the periodic tick
"""
from __future__ import annotations

import sys

from .config import get_settings
from .db import init_db
from .observability import setup_logging
from .timeutil import apply_demo_clock


def main() -> None:
    setup_logging()
    init_db()
    apply_demo_clock()
    mode = sys.argv[1] if len(sys.argv) > 1 else "worker"
    if mode == "scheduler":
        from .jobs import run_scheduler

        run_scheduler()
        return
    s = get_settings()
    if not s.redis_url:
        raise SystemExit("REDIS_URL is not set. Without Redis the API process runs the scheduler itself.")
    from redis import Redis
    from rq import Queue, Worker

    conn = Redis.from_url(s.redis_url)
    Worker([Queue("jarvis", connection=conn)], connection=conn).work()


if __name__ == "__main__":
    main()
