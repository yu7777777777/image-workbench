from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from api import analytics
from services.analytics_service import AnalyticsService
from services.direct_usage_service import DirectUsageService


def test_browser_reports_are_bounded_deduplicated_and_personal(tmp_path, monkeypatch):
    def identity(token):
        if token not in {"alice", "bob"}:
            raise HTTPException(401)
        return {"id": token}

    path = tmp_path / "analytics.db"
    monkeypatch.setattr(analytics, "require_identity", identity)
    monkeypatch.setattr(analytics, "analytics_service", AnalyticsService(path))
    monkeypatch.setattr(analytics, "direct_usage", DirectUsageService(path))
    app = FastAPI()
    app.include_router(analytics.create_router())
    client = TestClient(app)
    report = "/api/analytics/me/browser-image-calls"
    event = {"id": "usage-test-1234", "provider": "openai", "status": "partial", "images": 2}
    alice = {"Authorization": "alice"}
    bob = {"Authorization": "bob"}

    assert client.post(report, json=event).status_code == 401
    assert client.post(report, headers=alice, json={**event, "owner": "bob"}).status_code == 422
    assert client.post(report, headers=alice, json={**event, "images": 101}).status_code == 422
    assert client.post(report, headers=alice, json={**event, "status": "failed"}).status_code == 422
    assert client.post(report, headers=alice, json=event).status_code == 204
    assert client.post(report, headers=alice, json=event).status_code == 204

    first = client.get("/api/analytics/me?member_id=bob", headers=alice).json()
    assert first["call_count_24h"] == 0
    assert first["browser_image_usage"] == [{
        "provider": "openai", "calls": 1, "images": 2, "succeeded": 0,
        "partial": 1, "failed": 0, "cancelled": 0,
    }]
    assert client.get("/api/analytics/me?member_id=alice", headers=bob).json()["browser_image_usage"] == []
    assert analytics.analytics_service.models(1)["models"] == []
