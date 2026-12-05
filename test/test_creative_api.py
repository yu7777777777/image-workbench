import base64
import io
import sqlite3

from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

from api import support
from api.creative import create_router


def test_creative_reads_and_favorites_allow_users_while_writes_respect_owner(tmp_path, monkeypatch):
    monkeypatch.setenv("CHATGPT2API_AUTH_KEY", "creative-test-admin")
    users = {
        "creative-test-user": {"id": "user-a", "role": "user"},
        "creative-test-user-b": {"id": "user-b", "role": "user"},
    }
    monkeypatch.setattr(support.auth_service, "authenticate", lambda token: users.get(token))
    app = FastAPI()
    app.include_router(create_router(tmp_path / "creative.db"))
    client = TestClient(app)
    admin = {"Authorization": "Bearer creative-test-admin"}
    user_a = {"Authorization": "Bearer creative-test-user"}
    user_b = {"Authorization": "Bearer creative-test-user-b"}
    image = io.BytesIO()
    Image.new("RGB", (1920, 1280), "teal").save(image, "PNG")
    payload = {"kind": "prompt", "title": "胶片", "content": "低饱和\n细颗粒", "tags": ["#胶片", " 人像 ", "胶片"]}

    created = client.post("/api/creative", headers=admin, json={
        **payload, "cover": base64.b64encode(image.getvalue()).decode(),
    })
    assert created.status_code == 201
    item = created.json()
    assert item["tags"] == ["胶片", "人像"]
    assert item["is_mine"] is True and item["can_manage"] is True
    item_path = f"/api/creative/{item['id']}"
    cover_path = f"{item_path}/cover"
    example_path = f"{item_path}/examples/{item['example_ids'][0]}"
    listed = client.get("/api/creative?kind=prompt", headers=admin)
    assert listed.headers["cache-control"] == "private, no-store"
    assert listed.json() == {"items": [item]}
    assert client.get("/api/creative?kind=skill", headers=admin).json() == {"items": []}
    assert client.get(item_path, headers=admin).json() == item
    cover = client.get(cover_path, headers=admin)
    assert cover.headers["content-type"] == "image/webp"
    assert Image.open(io.BytesIO(cover.content)).size == (1280, 853)

    # Regular users can read items, read cover/examples, and manage their own favorites,
    # but cannot edit or delete items created by admin.
    user_view = client.get(item_path, headers=user_a).json()
    assert user_view["is_mine"] is False and user_view["can_manage"] is False
    assert client.get(cover_path, headers=user_a).content == cover.content
    assert client.get(example_path, headers=user_a).content == cover.content
    thumbnail = client.get(example_path, headers=user_a, params={"thumbnail": True})
    assert thumbnail.status_code == 200
    assert thumbnail.headers["content-type"] == "image/webp"
    assert thumbnail.headers["cache-control"] == "private, no-store"
    assert Image.open(io.BytesIO(thumbnail.content)).size == (512, 341)
    assert len(thumbnail.content) < len(cover.content)
    assert client.get(cover_path, headers=user_a, params={"thumbnail": True}).content == thumbnail.content
    assert client.get(cover_path, params={"thumbnail": True}).status_code == 401
    assert client.get(example_path, params={"thumbnail": True}).status_code == 401
    revision = item["updated_at"]
    for path in (cover_path, example_path):
        params = {"thumbnail": True, "revision": revision}
        cached = client.get(path, headers=user_a, params=params)
        assert cached.content == thumbnail.content
        assert cached.headers["cache-control"] == "private, max-age=86400"
        assert cached.headers["vary"] == "Authorization"
        assert client.get(path, params=params).status_code == 401
        stale = client.get(path, headers=user_a, params={**params, "revision": "old"})
        assert stale.headers["cache-control"] == "private, no-store"
        original = client.get(path, headers=user_a, params={"revision": revision})
        assert original.headers["cache-control"] == "private, no-store"
    assert client.put(f"{item_path}/favorite", headers=user_a, json={"favorite": True}).status_code == 204
    assert client.get("/api/creative?favorites_only=true", headers=user_a).json()["items"][0]["is_favorite"] is True
    assert client.get("/api/creative?favorites_only=true", headers=admin).json() == {"items": []}
    assert client.put(item_path, headers=user_a, json=payload).status_code == 403
    assert client.delete(item_path, headers=user_a).status_code == 403

    # Regular user A can create, edit, and delete their own item; user B cannot modify it, while admin can.
    own_created = client.post("/api/creative", headers=user_a, json={
        "kind": "prompt", "title": "用户自建", "content": "柔和自然光", "tags": ["自建"],
    })
    assert own_created.status_code == 201
    own_item = own_created.json()
    assert own_item["is_mine"] is True and own_item["can_manage"] is True
    own_path = f"/api/creative/{own_item['id']}"

    user_b_view = client.get(own_path, headers=user_b).json()
    assert user_b_view["is_mine"] is False and user_b_view["can_manage"] is False
    assert client.put(own_path, headers=user_b, json={"kind": "prompt", "title": "越权改", "content": "x"}).status_code == 403
    assert client.delete(own_path, headers=user_b).status_code == 403

    own_updated = client.put(own_path, headers=user_a, json={
        "kind": "prompt", "title": "用户自建-已改", "content": "柔和自然光2", "tags": ["自建", "自然光"],
    })
    assert own_updated.status_code == 200
    assert own_updated.json()["title"] == "用户自建-已改"
    assert own_updated.json()["tags"] == ["自建", "自然光"]

    # Admin can view can_manage=True on user A's item and edit it, and user A can still delete own item.
    admin_view_own = client.get(own_path, headers=admin).json()
    assert admin_view_own["is_mine"] is False and admin_view_own["can_manage"] is True
    assert client.delete(own_path, headers=user_a).status_code == 204
    assert client.get(own_path, headers=admin).status_code == 404

    # Admin can also delete a regular user's item.
    second_own = client.post("/api/creative", headers=user_a, json={"kind": "prompt", "content": "管理员可清理"}).json()
    assert client.delete(f"/api/creative/{second_own['id']}", headers=admin).status_code == 204

    # Unauthenticated requests are rejected everywhere.
    for method, path, kwargs in (
        ("GET", "/api/creative", {}), ("GET", item_path, {}), ("GET", cover_path, {}),
        ("GET", example_path, {}), ("PUT", f"{item_path}/favorite", {"json": {"favorite": True}}),
        ("POST", "/api/creative", {"json": payload}), ("PUT", item_path, {"json": payload}), ("DELETE", item_path, {}),
    ):
        assert client.request(method, path, **kwargs).status_code == 401

    # Updating without tags field preserves existing tags; cover preserved when omitted.
    updated_without_tags = client.put(item_path, headers=admin, json={"kind": "prompt", "title": "新标题", "content": payload["content"]}).json()
    assert updated_without_tags["has_cover"]
    assert updated_without_tags["tags"] == ["胶片", "人像"]
    assert client.get(cover_path, headers=admin).content == cover.content
    assert client.put(item_path, headers=admin, json={**payload, "cover": "not base64"}).status_code == 422
    assert not client.put(item_path, headers=admin, json={**payload, "cover": None}).json()["has_cover"]
    assert client.get(cover_path, headers=admin).status_code == 404
    assert client.delete(item_path, headers=admin).status_code == 204
    assert client.get(item_path, headers=admin).status_code == 404


def test_creative_tags_filtering_validation_and_cascade(tmp_path, monkeypatch):
    monkeypatch.setenv("CHATGPT2API_AUTH_KEY", "creative-test-admin")
    path = tmp_path / "creative.db"
    app = FastAPI()
    app.include_router(create_router(path))
    client = TestClient(app)
    admin = {"Authorization": "Bearer creative-test-admin"}

    first = client.post("/api/creative", headers=admin, json={
        "kind": "prompt", "title": "海岸日落", "content": "橙色余晖", "tags": ["Film", "风景", "film", ""],
    }).json()
    second = client.post("/api/creative", headers=admin, json={
        "kind": "skill", "title": "电商图", "content": "分步骤生成", "tags": ["电商", "风景"],
    }).json()
    assert first["tags"] == ["Film", "风景"]
    assert second["tags"] == ["电商", "风景"]

    assert [item["id"] for item in client.get("/api/creative?tag=film", headers=admin).json()["items"]] == [first["id"]]
    assert len(client.get("/api/creative?tag=风景", headers=admin).json()["items"]) == 2
    assert [item["id"] for item in client.get("/api/creative?kind=skill&tag=风景", headers=admin).json()["items"]] == [second["id"]]

    # Validation: >16 chars or >10 tags rejected.
    assert client.post("/api/creative", headers=admin, json={
        "kind": "prompt", "content": "测试", "tags": ["这是一个超过十六个字符限制的超长标签测试"],
    }).status_code == 422
    assert client.post("/api/creative", headers=admin, json={
        "kind": "prompt", "content": "测试", "tags": [f"标签{i}" for i in range(11)],
    }).status_code == 422

    # Updating tags replaces them and deleting item cascades tags.
    updated = client.put(f"/api/creative/{first['id']}", headers=admin, json={
        "kind": "prompt", "title": "海岸日落", "content": "橙色余晖", "tags": ["人像"],
    }).json()
    assert updated["tags"] == ["人像"]
    assert client.delete(f"/api/creative/{first['id']}", headers=admin).status_code == 204
    with sqlite3.connect(path) as connection:
        assert connection.execute(
            "SELECT count(*) FROM creative_item_tags WHERE item_id = ?", (first["id"],),
        ).fetchone() == (0,)


def test_creative_auto_compresses_images_larger_than_5mb(tmp_path, monkeypatch):
    import os

    monkeypatch.setenv("CHATGPT2API_AUTH_KEY", "creative-test-admin")
    app = FastAPI()
    app.include_router(create_router(tmp_path / "creative.db"))
    client = TestClient(app)
    admin = {"Authorization": "Bearer creative-test-admin"}

    # Generate a noisy 1600x1600 PNG whose raw size exceeds 5 MB.
    noisy = Image.frombytes("RGB", (1600, 1600), os.urandom(1600 * 1600 * 3))
    raw_buf = io.BytesIO()
    noisy.save(raw_buf, "PNG", compress_level=1)
    raw_bytes = raw_buf.getvalue()
    assert len(raw_bytes) > 5 * 1024 * 1024

    created = client.post("/api/creative", headers=admin, json={
        "kind": "prompt",
        "title": "大图自动压缩",
        "content": "测试超过 5MB 原图自动压缩",
        "examples": [{"data": base64.b64encode(raw_bytes).decode()}],
    })
    assert created.status_code == 201
    item = created.json()
    cover = client.get(f"/api/creative/{item['id']}/cover", headers=admin)
    assert cover.status_code == 200
    assert cover.headers["content-type"] == "image/webp"
    assert len(cover.content) <= 1_500_000
    assert max(Image.open(io.BytesIO(cover.content)).size) <= 1280


def test_creative_favorites_are_owner_scoped_and_removed_with_the_item(tmp_path, monkeypatch):
    monkeypatch.setenv("CHATGPT2API_AUTH_KEY", "creative-test-admin")
    monkeypatch.setattr(support.auth_service, "authenticate", lambda token: (
        {"id": "admin-two", "role": "admin"} if token == "creative-test-admin-two" else None
    ))
    path = tmp_path / "creative.db"
    app = FastAPI()
    app.include_router(create_router(path))
    client = TestClient(app)
    admin = {"Authorization": "Bearer creative-test-admin"}
    other = {"Authorization": "Bearer creative-test-admin-two"}
    payload = {"kind": "prompt", "title": "日落", "content": "海岸上的橙色余晖"}
    item = client.post("/api/creative", headers=admin, json=payload).json()
    item_path = f"/api/creative/{item['id']}"
    favorite_path = f"{item_path}/favorite"
    favorites = "/api/creative?favorites_only=true"

    assert client.get(favorites, headers=admin).json() == {"items": []}
    for _ in range(2):
        assert client.put(favorite_path, headers=admin, json={"favorite": True}).status_code == 204
    assert client.get(f"{favorites}&kind=prompt", headers=admin).json()["items"] == [{**item, "is_favorite": True}]
    assert client.get(f"{favorites}&kind=skill", headers=admin).json() == {"items": []}
    assert client.get(favorites, headers=other).json() == {"items": []}
    assert client.get(item_path, headers=other).json()["is_favorite"] is False
    assert client.put(item_path, headers=admin, json={**payload, "title": "傍晚"}).json()["is_favorite"] is True
    assert client.put(favorite_path, headers=other, json={"favorite": True}).status_code == 204
    assert client.put(favorite_path, headers=admin, json={"favorite": False}).status_code == 204
    assert client.get(favorites, headers=admin).json() == {"items": []}
    assert len(client.get(favorites, headers=other).json()["items"]) == 1
    assert client.delete(item_path, headers=admin).status_code == 204
    with sqlite3.connect(path) as connection:
        assert connection.execute("SELECT count(*) FROM creative_favorites").fetchone() == (0,)
    assert client.put(favorite_path, headers=admin, json={"favorite": True}).status_code == 404


def test_legacy_style_and_image_survive_upgrade_and_ordered_example_edits(tmp_path, monkeypatch):
    from uuid import uuid4

    monkeypatch.setenv("CHATGPT2API_AUTH_KEY", "creative-test-admin")
    admin = {"Authorization": "Bearer creative-test-admin"}
    path = tmp_path / "creative.db"
    item_id = str(uuid4())
    legacy = io.BytesIO()
    Image.new("RGB", (400, 400), "teal").save(legacy, "WEBP")
    with sqlite3.connect(path) as previous:
        previous.execute("""
            CREATE TABLE creative_items (
                id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL,
                content TEXT NOT NULL, cover BLOB, updated_at TEXT NOT NULL
            )
        """)
        previous.execute("""
            CREATE TABLE creative_favorites (
                owner_id TEXT NOT NULL, item_id TEXT NOT NULL REFERENCES creative_items(id) ON DELETE CASCADE,
                PRIMARY KEY (owner_id, item_id)
            )
        """)
        previous.execute("INSERT INTO creative_items VALUES (?, 'style', '', '低反差胶片', ?, '2026-11-27')", (item_id, legacy.getvalue()))
        previous.execute("INSERT INTO creative_favorites VALUES ('admin', ?)", (item_id,))
    app = FastAPI()
    app.include_router(create_router(path))
    client = TestClient(app)
    url = f"/api/creative/{item_id}"
    listed = client.get("/api/creative?kind=prompt&favorites_only=true", headers=admin).json()["items"]
    assert len(listed) == 1
    item = listed[0]
    assert (item["kind"], item["title"], item["display_title"], item["example_ids"]) == ("prompt", "", "低反差胶片", [item_id])
    assert client.get(f"{url}/examples/{item_id}", headers=admin).content == legacy.getvalue()
    assert client.get(f"{url}/examples/{item_id}").status_code == 401

    photo = io.BytesIO()
    Image.new("RGB", (800, 300), "orange").save(photo, "PNG")
    encoded = {"data": base64.b64encode(photo.getvalue()).decode()}
    input_data = {"kind": "prompt", "content": item["content"]}
    saved = client.put(url, headers=admin, json={**input_data, "examples": [encoded, {"id": item_id}]}).json()
    new_id, old_id = saved["example_ids"]
    assert old_id == item_id and new_id != old_id
    assert saved["title"] == "" and saved["is_favorite"]
    assert Image.open(io.BytesIO(client.get(f"{url}/cover", headers=admin).content)).size == (800, 300)
    assert client.put(url, headers=admin, json={**input_data, "examples": [{"id": old_id}, {"id": old_id}]}).status_code == 422
    assert client.get(url, headers=admin).json()["example_ids"] == [new_id, old_id]
    assert client.put(url, headers=admin, json={**input_data, "examples": [{"id": old_id}]}).json()["example_ids"] == [old_id]
    assert client.get(f"{url}/examples/{new_id}", headers=admin).status_code == 404
    assert client.get(f"{url}/cover", headers=admin).content == legacy.getvalue()
    assert client.post("/api/creative", headers=admin, json={**input_data, "examples": [encoded] * 7}).status_code == 422
    assert item["asset_category"] == ""


def test_creative_visual_assets_categories_sharing_and_validation(tmp_path, monkeypatch):
    monkeypatch.setenv("CHATGPT2API_AUTH_KEY", "creative-test-admin")
    users = {
        "asset-user-a": {"id": "user-a", "role": "user"},
        "asset-user-b": {"id": "user-b", "role": "user"},
    }
    monkeypatch.setattr(support.auth_service, "authenticate", lambda token: users.get(token))
    app = FastAPI()
    app.include_router(create_router(tmp_path / "creative.db"))
    client = TestClient(app)
    admin = {"Authorization": "Bearer creative-test-admin"}
    user_a = {"Authorization": "Bearer asset-user-a"}
    user_b = {"Authorization": "Bearer asset-user-b"}

    photo = io.BytesIO()
    Image.new("RGB", (320, 320), "beige").save(photo, "PNG")
    encoded = {"data": base64.b64encode(photo.getvalue()).decode()}

    # Validation: asset requires valid category and at least image or content
    assert client.post("/api/creative", headers=user_a, json={
        "kind": "asset", "title": "无分类", "examples": [encoded],
    }).status_code == 422
    assert client.post("/api/creative", headers=user_a, json={
        "kind": "asset", "asset_category": "model", "title": "空资产", "content": "", "examples": [],
    }).status_code == 422

    # Image-only model asset by user_a
    model_resp = client.post("/api/creative", headers=user_a, json={
        "kind": "asset",
        "asset_category": "model",
        "title": "布偶猫模特",
        "content": "",
        "tags": ["宠物", "猫"],
        "examples": [encoded],
    })
    assert model_resp.status_code == 201
    model_item = model_resp.json()
    assert model_item["kind"] == "asset"
    assert model_item["asset_category"] == "model"
    assert model_item["display_title"] == "布偶猫模特"

    # Scene asset with description by admin
    scene_resp = client.post("/api/creative", headers=admin, json={
        "kind": "asset",
        "asset_category": "scene",
        "title": "",
        "content": "日系原木风客厅，落地窗柔和采光，米色地毯",
        "examples": [encoded],
    })
    assert scene_resp.status_code == 201
    scene_item = scene_resp.json()
    assert scene_item["asset_category"] == "scene"

    # Shared read & filtering across logged-in users
    all_assets = client.get("/api/creative?kind=asset", headers=user_b).json()["items"]
    assert {item["id"] for item in all_assets} == {model_item["id"], scene_item["id"]}
    model_only = client.get("/api/creative?kind=asset&category=model", headers=user_b).json()["items"]
    assert [item["id"] for item in model_only] == [model_item["id"]]
    scene_only = client.get("/api/creative?kind=asset&category=scene", headers=user_b).json()["items"]
    assert [item["id"] for item in scene_only] == [scene_item["id"]]
    assert client.get("/api/creative?kind=prompt", headers=user_b).json()["items"] == []

    # Favorites & permission isolation
    assert client.put(f"/api/creative/{model_item['id']}/favorite", headers=user_b, json={"favorite": True}).status_code == 204
    assert client.put(f"/api/creative/{model_item['id']}", headers=user_b, json={
        "kind": "asset", "asset_category": "scene", "title": "篡改", "examples": [encoded],
    }).status_code == 403
    assert client.delete(f"/api/creative/{model_item['id']}", headers=user_b).status_code == 403
    assert client.put(f"/api/creative/{model_item['id']}", headers=user_a, json={
        "kind": "asset", "asset_category": "model", "title": "蓝眼布偶猫", "content": "奶油色长毛", "examples": [encoded],
    }).status_code == 200
    assert client.delete(f"/api/creative/{model_item['id']}", headers=admin).status_code == 204
