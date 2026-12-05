"""Production FastAPI server runner tuned for 1,000+ concurrent subscribers.

Usage:
    DATABASE_URL=postgresql+psycopg://... REDIS_URL=redis://... python scripts/run_prod_backend.py

Recommended environment variables for 1,000+ concurrent users:
    WEB_CONCURRENCY=4          # Worker processes (match CPU cores when Redis + PostgreSQL are configured)
    DB_POOL_SIZE=25            # Per-worker SQLAlchemy connection pool size
    DB_MAX_OVERFLOW=50         # Per-worker burst DB overflow connections
    ANYIO_THREAD_LIMITER=128   # Per-worker threadpool ceiling for sync endpoints
    PORT=8000
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
for p in (str(ROOT), str(ROOT / "backend"), str(ROOT / "trading-engine")):
    if p not in sys.path:
        sys.path.insert(0, p)

import uvicorn


def main() -> None:
    os.environ.setdefault("DB_POOL_SIZE", "25")
    os.environ.setdefault("DB_MAX_OVERFLOW", "50")
    os.environ.setdefault("ANYIO_THREAD_LIMITER", "128")

    host = os.environ.get("HOST", "0.0.0.0")
    port = int(os.environ.get("PORT", "8000"))
    workers = max(1, int(os.environ.get("WEB_CONCURRENCY", str(min(4, os.cpu_count() or 2)))))

    uvicorn.run(
        "app.main:app",
        host=host,
        port=port,
        workers=workers,
        backlog=2048,
        timeout_keep_alive=15,
        limit_concurrency=2000,
        proxy_headers=True,
        forwarded_allow_ips="*",
        log_level=os.environ.get("LOG_LEVEL", "info").lower(),
    )


if __name__ == "__main__":
    main()
