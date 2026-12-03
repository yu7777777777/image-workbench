from __future__ import annotations

import logging
import sqlite3
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path
from threading import Lock
from typing import Literal

from services.config import DATA_DIR

BEIJING = timezone(timedelta(hours=8))
_RETENTION = timedelta(days=90)
_PRUNE_INTERVAL_SECONDS = 60 * 60
_PRUNE_BATCH_SIZE = 2000
CallKind = Literal["image", "text"]
CallStatus = Literal["success", "partial", "failed", "cancelled"]

_logger = logging.getLogger(__name__)
_SOURCES = (
    "工作台账号池图片任务",
    "本站图片 API",
    "本站文本 API",
    "本站 Responses 生图工具",
    "聊天兼容 API 生图",
    "已登录的共享 OpenAI 和 fal 渠道",
)
_EXCLUDED = (
    "采集启用前及 90 天保留期之外的请求",
    "站外直连只在个人统计单独展示，未纳入全站统计",
    "无法识别站点成员的旧共享接口",
    "未观察到终态的共享队列及协议无法判定的共享响应",
    "请求进模型服务前被拦截或拒绝的调用",
    "进程异常中断且未记录终态的请求",
)


@dataclass(frozen=True)
class ModelCall:
    event_id: str
    member_id: str
    model: str
    kind: CallKind
    called_at: float
    finished_at: float
    status: CallStatus
    image_count: int | None = None
    response_ms: int | None = None
    first_response_ms: int | None = None
    image_duration_ms: int | None = None
    image_time_sample_count: int = 0


class ImageTimings:
    def __init__(self) -> None:
        self._lock = Lock()
        self._total_ms = 0
        self._samples = 0

    def observe(self, duration_ms: int) -> None:
        with self._lock:
            self._total_ms += duration_ms
            self._samples += 1

    def totals(self) -> tuple[int | None, int]:
        with self._lock:
            return self._total_ms if self._samples else None, self._samples


def _date_start(day: date) -> float:
    return datetime.combine(day, time.min, tzinfo=BEIJING).timestamp()


def _member_names(users: Sequence[dict[str, object]]) -> dict[str, str]:
    return {
        member_id: str(user.get("name") or user.get("username") or member_id)
        for user in users
        if user.get("review_status", "approved") == "approved"
        and (member_id := str(user.get("id") or "").strip())
    }


def count_image_outputs(data: object) -> int:
    if not isinstance(data, list):
        return 0
    return sum(
        1 for item in data
        if isinstance(item, dict) and any(
            isinstance(item.get(key), str) and item[key].strip()
            for key in ("url", "b64_json")
        )
    )


class AnalyticsService:
    def __init__(self, path: Path, *, clock: Callable[[], datetime] | None = None):
        self.path = path
        self._clock = clock or (lambda: datetime.now(timezone.utc))
        self._schema_lock = Lock()
        self._prune_lock = Lock()
        self._next_prune_at = float("-inf")
        self._ready = False

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(self.path, timeout=1.0)
        connection.row_factory = sqlite3.Row
        try:
            if not self._ready:
                with self._schema_lock:
                    if not self._ready:
                        connection.execute("PRAGMA journal_mode=WAL")
                        with connection:
                            connection.executescript("""
                                CREATE TABLE IF NOT EXISTS analytics_meta (
                                    key TEXT PRIMARY KEY,
                                    value TEXT NOT NULL
                                );
                                CREATE TABLE IF NOT EXISTS model_calls (
                                    event_id TEXT PRIMARY KEY,
                                    member_id TEXT NOT NULL,
                                    model TEXT NOT NULL,
                                    kind TEXT NOT NULL CHECK (kind IN ('image', 'text')),
                                    called_at REAL NOT NULL,
                                    finished_at REAL NOT NULL,
                                    status TEXT NOT NULL CHECK (
                                        status IN ('success', 'partial', 'failed', 'cancelled')
                                    ),
                                    image_count INTEGER,
                                    response_ms INTEGER,
                                    first_response_ms INTEGER,
                                    image_duration_ms INTEGER,
                                    image_time_sample_count INTEGER NOT NULL
                                );
                                CREATE TABLE IF NOT EXISTS analytics_queue_calls (
                                    event_id TEXT PRIMARY KEY,
                                    member_id TEXT NOT NULL,
                                    model TEXT NOT NULL,
                                    called_at REAL NOT NULL
                                );
                                CREATE INDEX IF NOT EXISTS analytics_queue_called_at
                                    ON analytics_queue_calls (called_at);
                                CREATE INDEX IF NOT EXISTS model_calls_called_at
                                    ON model_calls (called_at);
                                CREATE INDEX IF NOT EXISTS model_calls_finished_at
                                    ON model_calls (finished_at);
                                CREATE INDEX IF NOT EXISTS model_calls_member_called_at
                                    ON model_calls (member_id, called_at);
                                CREATE INDEX IF NOT EXISTS model_calls_member_finished_at
                                    ON model_calls (member_id, finished_at);
                            """)
                            connection.execute(
                                "INSERT OR IGNORE INTO analytics_meta (key, value) VALUES ('since', ?)",
                                (self._clock().astimezone(timezone.utc).isoformat(),),
                            )
                        self._ready = True
            yield connection
        finally:
            connection.close()

    def _prune_if_due(self, connection: sqlite3.Connection) -> None:
        now = self._clock().timestamp()
        if now < self._next_prune_at or not self._prune_lock.acquire(blocking=False):
            return
        try:
            if now < self._next_prune_at:
                return
            self._next_prune_at = now + _PRUNE_INTERVAL_SECONDS
            with connection:
                removed = connection.execute("""
                    DELETE FROM model_calls WHERE event_id IN (
                        SELECT event_id FROM model_calls WHERE finished_at < ?
                        ORDER BY finished_at LIMIT ?
                    )
                """, (now - _RETENTION.total_seconds(), _PRUNE_BATCH_SIZE)).rowcount
                expired_queue = connection.execute("""
                    DELETE FROM analytics_queue_calls WHERE event_id IN (
                        SELECT event_id FROM analytics_queue_calls WHERE called_at < ?
                        ORDER BY called_at LIMIT ?
                    )
                """, (now - _RETENTION.total_seconds(), _PRUNE_BATCH_SIZE)).rowcount
            if removed == _PRUNE_BATCH_SIZE or expired_queue == _PRUNE_BATCH_SIZE:
                self._next_prune_at = now + 60
        except sqlite3.Error:
            _logger.warning("Could not prune model analytics events", exc_info=True)
        finally:
            self._prune_lock.release()

    def initialize_safely(self) -> None:
        try:
            with self._connect() as connection:
                self._prune_if_due(connection)
        except (OSError, sqlite3.Error):
            _logger.warning("Could not initialize model analytics storage", exc_info=True)

    def record(self, call: ModelCall) -> None:
        if call.finished_at < self._clock().timestamp() - _RETENTION.total_seconds():
            return
        with self._connect() as connection:
            self._prune_if_due(connection)
            with connection:
                connection.execute("""
                    INSERT INTO model_calls (
                        event_id, member_id, model, kind, called_at, finished_at,
                        status, image_count, response_ms, first_response_ms,
                        image_duration_ms, image_time_sample_count
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(event_id) DO UPDATE SET
                        finished_at = excluded.finished_at,
                        status = excluded.status,
                        image_count = excluded.image_count,
                        response_ms = excluded.response_ms,
                        first_response_ms = excluded.first_response_ms,
                        image_duration_ms = excluded.image_duration_ms,
                        image_time_sample_count = excluded.image_time_sample_count
                    WHERE model_calls.member_id = excluded.member_id
                        AND model_calls.status = 'failed'
                        AND excluded.status IN ('success', 'partial')
                        AND excluded.finished_at >= model_calls.finished_at
                """, (
                    call.event_id, call.member_id, call.model, call.kind, call.called_at, call.finished_at,
                    call.status, call.image_count, call.response_ms, call.first_response_ms,
                    call.image_duration_ms, call.image_time_sample_count,
                ))

    def record_safely(self, call: ModelCall) -> None:
        try:
            self.record(call)
        except (OSError, sqlite3.Error):
            _logger.warning("Could not persist a model analytics event", exc_info=True)

    def submit_queue_call_safely(self, event_id: str, member_id: str, model: str, called_at: float) -> None:
        try:
            with self._connect() as connection:
                self._prune_if_due(connection)
                with connection:
                    connection.execute("""
                        INSERT OR IGNORE INTO analytics_queue_calls (event_id, member_id, model, called_at)
                        VALUES (?, ?, ?, ?)
                    """, (event_id, member_id, model, called_at))
        except (OSError, sqlite3.Error):
            _logger.warning("Could not persist the shared queue submission", exc_info=True)

    def finish_queue_call_safely(
        self,
        event_id: str,
        member_id: str,
        finished_at: float,
        status: CallStatus,
        image_count: int | None,
    ) -> None:
        try:
            with self._connect() as connection, connection:
                connection.execute("""
                    INSERT INTO model_calls (
                        event_id, member_id, model, kind, called_at, finished_at,
                        status, image_count, image_time_sample_count
                    )
                    SELECT event_id, member_id, model, 'image', called_at, ?, ?, ?, 0
                    FROM analytics_queue_calls
                    WHERE event_id = ? AND member_id = ? AND called_at >= ?
                    ON CONFLICT(event_id) DO UPDATE SET
                        status = excluded.status,
                        image_count = excluded.image_count
                    WHERE model_calls.member_id = excluded.member_id
                        AND model_calls.status = 'success'
                        AND model_calls.image_count IS NULL
                        AND excluded.status IN ('success', 'partial', 'failed')
                        AND excluded.image_count IS NOT NULL
                """, (
                    finished_at, status, image_count, event_id, member_id,
                    finished_at - _RETENTION.total_seconds(),
                ))
        except (OSError, sqlite3.Error):
            _logger.warning("Could not persist the shared queue outcome", exc_info=True)

    @staticmethod
    def _coverage_start(connection: sqlite3.Connection, now: datetime) -> datetime | None:
        row = connection.execute("SELECT value FROM analytics_meta WHERE key = 'since'").fetchone()
        if row is None:
            return None
        started_at = datetime.fromisoformat(row["value"])
        return max(started_at, now.astimezone(timezone.utc) - _RETENTION)

    @staticmethod
    def _coverage(since: datetime | None) -> dict[str, object]:
        return {
            "since": since.isoformat() if since else None,
            "sources": list(_SOURCES),
            "excluded": list(_EXCLUDED),
        }

    @staticmethod
    def _scope(member_id: str | None) -> tuple[str, tuple[str, ...]]:
        return (" AND member_id = ?", (member_id,)) if member_id is not None else ("", ())

    def _overview(
        self,
        connection: sqlite3.Connection,
        now: datetime,
        days: int,
        member_id: str | None = None,
    ) -> dict[str, object]:
        today = now.astimezone(BEIJING).date()
        coverage_start = self._coverage_start(connection, now)
        start = today - timedelta(days=days - 1)
        if coverage_start:
            start = min(today, max(start, coverage_start.astimezone(BEIJING).date()))
        dates = [start + timedelta(days=offset) for offset in range((today - start).days + 1)]
        end = now.timestamp()
        start_of_day = _date_start(today)
        start_of_week = _date_start(today - timedelta(days=today.weekday()))
        start_of_month = _date_start(today.replace(day=1))
        scope_sql, scope_args = self._scope(member_id)

        call_summary = connection.execute(
            """
            SELECT COUNT(*) AS calls,
                   1.0 * SUM(status = 'success') / NULLIF(SUM(status != 'cancelled'), 0) AS success_rate,
                   COUNT(CASE WHEN status = 'failed' THEN 1 END) AS failed
            FROM model_calls WHERE called_at >= ? AND called_at <= ? AND finished_at <= ?
            """ + scope_sql,
            (end - 86400, end, end, *scope_args),
        ).fetchone()
        image_counts = connection.execute("""
            SELECT COALESCE(SUM(CASE WHEN finished_at >= ? THEN image_count END), 0) AS today,
                   COALESCE(SUM(CASE WHEN finished_at >= ? THEN image_count END), 0) AS week,
                   COALESCE(SUM(CASE WHEN finished_at >= ? THEN image_count END), 0) AS month
            FROM model_calls WHERE finished_at >= ? AND finished_at <= ? AND kind = 'image'
        """ + scope_sql, (
            start_of_day, start_of_week, start_of_month, min(start_of_week, start_of_month), end, *scope_args,
        )).fetchone()
        calls_by_day = {
            row["day"]: row["total"]
            for row in connection.execute("""
                SELECT date(called_at, 'unixepoch', '+8 hours') AS day, COUNT(*) AS total
                FROM model_calls WHERE called_at >= ? AND called_at <= ? AND finished_at <= ?
            """ + scope_sql + " GROUP BY day", (_date_start(start), end, end, *scope_args))
        }
        images_by_day = {
            row["day"]: row["total"]
            for row in connection.execute("""
                SELECT date(finished_at, 'unixepoch', '+8 hours') AS day, SUM(image_count) AS total
                FROM model_calls
                WHERE finished_at >= ? AND finished_at <= ? AND kind = 'image' AND image_count IS NOT NULL
            """ + scope_sql + " GROUP BY day", (_date_start(start), end, *scope_args))
        }
        summary = {
            "coverage": self._coverage(coverage_start),
            "call_count_24h": call_summary["calls"],
            "images": dict(image_counts),
            "daily": [
                {
                    "date": day.isoformat(),
                    "calls": calls_by_day.get(day.isoformat(), 0),
                    "images": images_by_day.get(day.isoformat(), 0),
                }
                for day in dates
            ],
        }
        if member_id is None:
            summary["model_outcomes_24h"] = {
                "success_rate": call_summary["success_rate"],
                "failed": call_summary["failed"],
            }
        return summary

    def _models(
        self,
        connection: sqlite3.Connection,
        now: datetime,
        days: int,
        member_id: str | None = None,
    ) -> list[dict[str, object]]:
        scope_sql, scope_args = self._scope(member_id)
        end = now.timestamp()
        rows = connection.execute("""
            SELECT model, kind, COUNT(*) AS calls,
                   SUM(status = 'success') AS succeeded,
                   SUM(status = 'partial') AS partial,
                   SUM(status = 'failed') AS failed,
                   SUM(status = 'cancelled') AS cancelled,
                   1.0 * SUM(status = 'success') / NULLIF(SUM(status != 'cancelled'), 0) AS success_rate,
                   SUM(image_count) AS image_count,
                   ROUND(AVG(response_ms)) AS avg_response_ms,
                   COUNT(response_ms) AS response_sample_count,
                   ROUND(AVG(first_response_ms)) AS avg_first_response_ms,
                   COUNT(first_response_ms) AS first_response_sample_count,
                   ROUND(1.0 * SUM(image_duration_ms) / NULLIF(SUM(image_time_sample_count), 0)) AS avg_image_ms,
                   SUM(image_time_sample_count) AS image_time_sample_count
            FROM model_calls WHERE called_at >= ? AND called_at <= ? AND finished_at <= ?
        """ + scope_sql + """
            GROUP BY model, kind ORDER BY calls DESC, model ASC, kind ASC
        """, (end - days * 86400, end, end, *scope_args))
        return [dict(row) for row in rows]

    @staticmethod
    def _members(
        connection: sqlite3.Connection,
        now: datetime,
        users: Sequence[dict[str, object]],
        *,
        ranking: bool,
    ) -> dict[str, object]:
        names = _member_names(users)
        now_seconds = now.timestamp()
        rows = connection.execute("""
            SELECT member_id, COUNT(*) AS calls, MAX(called_at) AS last_call,
                   SUM(status IN ('success', 'partial')) AS successful_calls,
                   COALESCE(SUM(image_count), 0) AS image_count,
                   COUNT(DISTINCT date(called_at, 'unixepoch', '+8 hours')) AS active_days
            FROM model_calls WHERE called_at >= ? AND called_at <= ? AND finished_at <= ? GROUP BY member_id
        """, (now_seconds - 7 * 86400, now_seconds, now_seconds))
        active = [row for row in rows if row["member_id"] in names]
        counts: dict[str, object] = {
            "member_count": len(names),
            "active_members_24h": sum(row["last_call"] >= now_seconds - 86400 for row in active),
            "active_members_7d": len(active),
        }
        if ranking:
            eligible = [row for row in active if row["successful_calls"] > 0]
            eligible.sort(key=lambda row: (-row["successful_calls"], -row["active_days"], row["member_id"]))
            counts["top_members"] = [
                {
                    "id": row["member_id"],
                    "name": names[row["member_id"]],
                    "calls": row["calls"],
                    "successful_calls": row["successful_calls"],
                    "image_count": row["image_count"],
                    "active_days": row["active_days"],
                }
                for row in eligible[:10]
            ]
        return counts

    def overview(self, users: Sequence[dict[str, object]]) -> dict[str, object]:
        now = self._clock()
        with self._connect() as connection:
            connection.execute("BEGIN")
            return {
                **self._overview(connection, now, 7),
                **self._members(connection, now, users, ranking=False),
            }

    def models(self, days: int) -> dict[str, object]:
        now = self._clock()
        with self._connect() as connection:
            connection.execute("BEGIN")
            return {
                "coverage": self._coverage(self._coverage_start(connection, now)),
                "days": days,
                "models": self._models(connection, now, days),
            }

    def members(self, users: Sequence[dict[str, object]]) -> dict[str, object]:
        now = self._clock()
        with self._connect() as connection:
            connection.execute("BEGIN")
            return {
                "coverage": self._coverage(self._coverage_start(connection, now)),
                **self._members(connection, now, users, ranking=True),
            }

    def me(self, member_id: str, days: int) -> dict[str, object]:
        if not member_id.strip():
            raise ValueError("member_id is required")
        now = self._clock()
        with self._connect() as connection:
            connection.execute("BEGIN")
            return {
                **self._overview(connection, now, days, member_id),
                "days": days,
                "models": self._models(connection, now, days, member_id),
            }


analytics_service = AnalyticsService(DATA_DIR / "analytics.db")
