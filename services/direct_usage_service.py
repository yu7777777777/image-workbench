from __future__ import annotations

import sqlite3
import time
from contextlib import closing
from pathlib import Path


class DirectUsageService:
    """Member-only, browser-reported image results. Independent from server counters."""

    def __init__(self, path: Path) -> None:
        self.path = path

    def _connect(self) -> sqlite3.Connection:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        db = sqlite3.connect(self.path, timeout=5)
        try:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS browser_image_calls (
                    member_id TEXT NOT NULL,
                    call_id TEXT NOT NULL,
                    received_at REAL NOT NULL,
                    provider TEXT NOT NULL,
                    status TEXT NOT NULL,
                    image_count INTEGER NOT NULL,
                    PRIMARY KEY (member_id, call_id)
                );
                CREATE INDEX IF NOT EXISTS browser_usage_member_time ON browser_image_calls (member_id, received_at);
                CREATE INDEX IF NOT EXISTS browser_usage_time ON browser_image_calls (received_at);
            """)
        except sqlite3.Error:
            db.close()
            raise
        return db

    def record(self, member_id: str, call_id: str, provider: str, status: str, image_count: int) -> None:
        now = time.time()
        with closing(self._connect()) as db, db:
            db.execute("""
                DELETE FROM browser_image_calls WHERE rowid IN (
                    SELECT rowid FROM browser_image_calls WHERE received_at < ? ORDER BY received_at LIMIT 100
                )
            """, (now - 90 * 86400,))
            db.execute("""
                INSERT OR IGNORE INTO browser_image_calls
                    (member_id, call_id, received_at, provider, status, image_count)
                SELECT ?, ?, ?, ?, ?, ? WHERE (
                    SELECT COUNT(*) FROM browser_image_calls WHERE member_id = ? AND received_at >= ?
                ) < 1000
            """, (member_id, call_id, now, provider, status, image_count, member_id, now - 86400))

    def summarize(self, member_id: str, days: int) -> list[dict[str, int | str]]:
        with closing(self._connect()) as db:
            rows = db.execute("""
                SELECT provider, COUNT(*), SUM(image_count), SUM(status = 'success'),
                       SUM(status = 'partial'), SUM(status = 'failed'), SUM(status = 'cancelled')
                FROM browser_image_calls WHERE member_id = ? AND received_at >= ?
                GROUP BY provider ORDER BY COUNT(*) DESC, provider
            """, (member_id, time.time() - days * 86400)).fetchall()
        return [dict(zip(("provider", "calls", "images", "succeeded", "partial", "failed", "cancelled"), row, strict=True)) for row in rows]
