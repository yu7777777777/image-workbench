import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

from api import analytics, support
from services.account_service import AccountService
from services.log_service import AUTO_REMOVED_INVALID, AUTO_REMOVED_LIMITED, LogService
from services.storage.json_storage import JSONStorageBackend


NOW = datetime(2026, 12, 2, 7, 0, tzinfo=timezone.utc)


def test_pool_summary_matches_management_quota_and_uses_beijing_time(tmp_path):
    storage = JSONStorageBackend(tmp_path / "accounts.json")
    storage.save_accounts([
        {"access_token": "unused-secret-1", "type": "free", "status": "正常", "quota": 9, "last_used_at": "2026-12-01 15:00:00"},
        {"access_token": "unused-secret-2", "type": "Plus", "status": "限流", "quota": 20, "last_used_at": "2026-12-01 14:59:59"},
        {"access_token": "unused-secret-3", "type": "Business", "status": "异常", "quota": 4, "last_used_at": "2026-11-25T07:00:00Z"},
        {"access_token": "unused-secret-4", "type": "unknown-plan", "status": "禁用", "quota": 8, "last_used_at": "2026-11-02T07:00:00Z"},
        {"access_token": "unused-secret-5", "type": "ProLite", "status": "正常", "quota": 2, "last_used_at": "2026-12-02 15:01:00"},
        {"access_token": "unused-secret-6", "type": "free", "status": "正常", "quota": 0, "last_used_at": "garbage"},
    ])
    pool = AccountService(storage)
    summary = pool.get_pool_analysis(NOW)
    assert (summary["total"], summary["free"], summary["memberships"], summary["other_plan"]) == (6, 2, 3, 1)
    assert (summary["normal"], summary["limited"], summary["abnormal"], summary["disabled"]) == (3, 1, 1, 1)
    assert summary["recent_used"] == {1: 1, 7: 3, 30: 4}
    assert summary["remaining_quota"] == pool.get_stats()["total_quota"] == 11
    assert pool.get_pool_status() == {key: summary[key] for key in (
        "total", "normal", "limited", "abnormal", "disabled", "other_status", "remaining_quota",
    )}
    assert summary["plans"][2] == {"plan": "ProLite", "accounts": 1, "remaining_quota": 2}
    assert "unused-secret" not in json.dumps(summary)


def test_retained_auto_removal_events_are_not_paginated_or_mixed_with_manual_deletions(tmp_path):
    logs = LogService(tmp_path / "logs.jsonl")

    def entry(reason, when, *, local=True, category="account"):
        stamp = when.astimezone(timezone(timedelta(hours=8))) if local else when
        return {"time": stamp.strftime("%Y-%m-%d %H:%M:%S"), "_time_is_local": local, "type": category, "summary": reason, "detail": {"token": "private"}}

    rows = [entry("删除 1 个账号", NOW)] * 220 + [
        entry(AUTO_REMOVED_INVALID, NOW - timedelta(days=1)),
        entry(AUTO_REMOVED_INVALID, NOW - timedelta(days=7), local=False),
        entry(AUTO_REMOVED_INVALID, NOW - timedelta(days=31)),
        entry(AUTO_REMOVED_LIMITED, NOW),
        entry(AUTO_REMOVED_INVALID, NOW, category="call"),
        entry(AUTO_REMOVED_INVALID, NOW + timedelta(hours=2)),
    ]
    logs.path.write_text("\n".join(json.dumps(row, ensure_ascii=index % 2 == 0) for index, row in enumerate(rows)) + "\n{" + AUTO_REMOVED_INVALID, encoding="utf-8")
    original = logs.path.read_bytes()
    assert logs.count_account_auto_removals(NOW, (1, 7, 30)) == {
        "total": {"invalid": 3, "limited": 1},
        "periods": {1: {"invalid": 1, "limited": 1}, 7: {"invalid": 2, "limited": 1}, 30: {"invalid": 2, "limited": 1}},
    }
    assert logs.path.read_bytes() == original


def test_only_admin_can_read_account_analysis(tmp_path, monkeypatch):
    pool = AccountService(JSONStorageBackend(tmp_path / "accounts.json"))
    monkeypatch.setattr(analytics, "account_service", pool)
    monkeypatch.setattr(analytics, "log_service", LogService(tmp_path / "empty.jsonl"))
    identities = {"member": {"id": "user", "role": "user"}, "admin": {"id": "admin", "role": "admin"}}
    monkeypatch.setattr(support, "auth_service", SimpleNamespace(authenticate=identities.get, get_legacy_admin_identity=lambda _: None))
    monkeypatch.setattr(analytics, "config", SimpleNamespace(auto_remove_invalid_accounts=True, auto_remove_rate_limited_accounts=False))

    app = FastAPI()
    app.include_router(analytics.create_router())
    with TestClient(app) as client:
        path = "/api/analytics/accounts"
        assert client.get(path).status_code == 401
        assert client.get(path, headers={"Authorization": "Bearer member"}).status_code == 403
        result = client.get(path, headers={"Authorization": "Bearer admin"})
        assert result.status_code == 200
        assert result.headers["cache-control"] == "private, no-store"
        assert result.json()["total"] == 0
        assert result.json()["auto_remove_invalid_enabled"] is True
