import json

from fastapi import FastAPI
from fastapi.testclient import TestClient

from api import support, system
from services.config import ConfigStore


def test_site_announcement_permissions_lifecycle_and_validation(tmp_path, monkeypatch):
    cfg_file = tmp_path / "config.json"
    cfg_file.write_text(json.dumps({"auth-key": "ann-admin-key"}), encoding="utf-8")
    store = ConfigStore(cfg_file)
    monkeypatch.setattr(system, "config", store)
    monkeypatch.setenv("CHATGPT2API_AUTH_KEY", "ann-admin-key")
    monkeypatch.setattr(
        support.auth_service,
        "authenticate",
        lambda token: {"id": "u1", "role": "user"} if token == "ann-user-key" else None,
    )

    app = FastAPI()
    app.include_router(system.create_router(app_version="1.16.54"))
    client = TestClient(app)
    admin = {"Authorization": "Bearer ann-admin-key"}
    user = {"Authorization": "Bearer ann-user-key"}

    # Unauthenticated blocked everywhere
    assert client.get("/api/announcement").status_code == 401
    assert client.get("/api/admin/announcement").status_code == 401
    assert client.put("/api/admin/announcement", json={"enabled": True, "content": "hi"}).status_code == 401

    # Regular user cannot manage announcements, sees None initially
    assert client.get("/api/admin/announcement", headers=user).status_code == 403
    assert client.put("/api/admin/announcement", headers=user, json={"enabled": True, "content": "hi"}).status_code == 403
    assert client.get("/api/announcement", headers=user).json() == {"announcement": None}

    # Validation: cannot enable empty content, reject oversized title
    assert client.put("/api/admin/announcement", headers=admin, json={"enabled": True, "title": "通知", "content": "   "}).status_code == 400
    assert client.put("/api/admin/announcement", headers=admin, json={"enabled": False, "title": "a" * 81, "content": "ok"}).status_code == 400

    # Publish announcement
    res = client.put(
        "/api/admin/announcement",
        headers=admin,
        json={"enabled": True, "title": "系统维护通知", "content": "今晚 23:00 例行维护 5 分钟。", "level": "important"},
    )
    assert res.status_code == 200
    published = res.json()["announcement"]
    assert published["enabled"] is True
    assert published["title"] == "系统维护通知"
    assert published["content"] == "今晚 23:00 例行维护 5 分钟。"
    assert published["level"] == "important"
    assert published["id"]
    assert published["updated_at"]

    # Regular user sees the published announcement with no-store header
    user_res = client.get("/api/announcement", headers=user)
    assert user_res.status_code == 200
    assert "no-store" in user_res.headers.get("cache-control", "")
    assert user_res.json()["announcement"] == published

    # Saving unchanged content without republish keeps same id
    same_res = client.put(
        "/api/admin/announcement",
        headers=admin,
        json={"enabled": True, "title": "系统维护通知", "content": "今晚 23:00 例行维护 5 分钟。", "level": "important", "republish": False},
    )
    assert same_res.json()["announcement"]["id"] == published["id"]

    # Republishing rotates id so users receive a fresh popup
    repub_res = client.put(
        "/api/admin/announcement",
        headers=admin,
        json={"enabled": True, "title": "系统维护通知", "content": "今晚 23:00 例行维护 5 分钟。", "level": "important", "republish": True},
    )
    repub_id = repub_res.json()["announcement"]["id"]
    assert repub_id and repub_id != published["id"]

    # Disabling hides from /api/announcement while preserving draft in /api/admin/announcement
    off_res = client.put(
        "/api/admin/announcement",
        headers=admin,
        json={"enabled": False, "title": "系统维护通知", "content": "今晚 23:00 例行维护 5 分钟。", "level": "important"},
    )
    assert off_res.status_code == 200
    assert client.get("/api/announcement", headers=user).json() == {"announcement": None}
    draft = client.get("/api/admin/announcement", headers=admin).json()["announcement"]
    assert draft["enabled"] is False
    assert draft["content"] == "今晚 23:00 例行维护 5 分钟。"
