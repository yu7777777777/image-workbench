from fastapi import FastAPI
from fastapi.testclient import TestClient

from api import support, system
from services import image_service
from services.log_service import LogService


def admin_client(monkeypatch):
    monkeypatch.setenv("CHATGPT2API_AUTH_KEY", "pagination-fixture-admin")
    monkeypatch.setattr(
        support.auth_service, "authenticate",
        lambda token: {"id": "member", "role": "user"} if token == "pagination-fixture-member" else None,
    )
    app = FastAPI()
    app.include_router(system.create_router("pagination-fixture"))
    return TestClient(app)


ADMIN = {"Authorization": "Bearer pagination-fixture-admin"}
MEMBER = {"Authorization": "Bearer pagination-fixture-member"}


def test_images_page_filters_before_slicing_and_omits_duplicate_groups(monkeypatch):
    client = admin_client(monkeypatch)
    rows = [
        {"path": f"2026/12/05/image-{index}.png", "date": "2026-12-05", "size": 100}
        for index in range(5)
    ]
    tags = {row["path"]: ["a", *(["b"] if index % 2 == 0 else [])] for index, row in enumerate(rows)}
    monkeypatch.setattr(image_service.image_storage_service, "list_items", lambda *_: rows)
    monkeypatch.setattr(image_service, "load_tags", lambda: tags)

    params = [("page", 2), ("page_size", 2), ("tag", "a"), ("tag", "b")]
    response = client.get("/api/images", headers=ADMIN, params=params)
    assert response.status_code == 200
    result = response.json()
    assert result.keys() == {"items", "total", "page", "unfiltered_total"}
    assert (result["total"], result["unfiltered_total"], result["page"]) == (3, 5, 2)
    assert [row["path"] for row in result["items"]] == [rows[4]["path"]]
    assert result["items"][0]["thumbnail_url"].endswith("/image-4.png")

    compact = client.get("/api/images?compact=true&tag=b", headers=ADMIN).json()
    assert set(compact) == {"items"} and len(compact["items"]) == 3
    legacy = client.get("/api/images", headers=ADMIN).json()
    assert legacy["groups"][0]["items"] == legacy["items"]
    assert client.get("/api/images?page=1", headers=MEMBER).status_code == 403
    assert client.get("/api/images?page=1&page_size=101", headers=ADMIN).status_code == 422


def test_logs_page_defers_details_but_still_supports_bulk_selection(tmp_path, monkeypatch):
    client = admin_client(monkeypatch)
    log_service = LogService(tmp_path / "logs.jsonl")
    monkeypatch.setattr(system, "log_service", log_service)
    log_service.add("call", "first", {"key_name": "fixture", "request_text": "full detail"})
    log_service.add("account", "excluded")
    log_service.add("call", "second", {"status": "success", "urls": ["/example.webp"]})

    response = client.get("/api/logs?type=call&page=2&page_size=1", headers=ADMIN)
    assert response.status_code == 200
    result = response.json()
    assert result["page"] == result["total"] == 2
    first = result["items"][0]
    assert first["summary"] == "first"
    assert first["detail"] == {"key_name": "fixture"}
    ids = client.get("/api/logs?type=call&ids_only=true", headers=ADMIN).json()["ids"]
    assert len(ids) == 2 and ids[1] == first["id"]

    detail_url = f"/api/logs/{first['id']}"
    assert client.get(detail_url, headers=ADMIN).json()["item"]["detail"]["request_text"] == "full detail"
    assert client.get(detail_url, headers=MEMBER).status_code == 403
    assert client.get("/api/logs/missing", headers=ADMIN).status_code == 404
    assert len(client.get("/api/logs", headers=ADMIN).json()["items"]) == 3
