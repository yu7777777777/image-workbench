from __future__ import annotations

import json

from fastapi import FastAPI
from fastapi.testclient import TestClient

from api import shared_image_proxy


def test_shared_image_proxy_forwards_json_and_preserves_upstream_error(monkeypatch) -> None:
    profiles = [{
        "id": "image",
        "name": "Shared image",
        "role": "image",
        "provider": "openai",
        "base_url": "https://sub.example/v1",
        "api_key": "shared-secret",
        "model": "gpt-image-2-auto",
        "enabled": True,
    }]
    monkeypatch.setattr(shared_image_proxy.config, "get_shared_profiles", lambda enabled_only=False: profiles)

    captured: dict[str, object] = {}

    class FakeResponse:
        status_code = 502
        content = b'{"error":{"message":"upstream forbidden"}}'
        headers = {"content-type": "application/json"}

    def fake_post(url, **kwargs):
        captured["url"] = url
        captured["headers"] = kwargs["headers"]
        captured["body"] = kwargs["data"]
        return FakeResponse()

    monkeypatch.setattr(shared_image_proxy.requests, "post", fake_post)
    app = FastAPI()
    app.include_router(shared_image_proxy.create_router())

    payload = {"model": "gpt-image-2-auto", "prompt": "a test image"}
    with TestClient(app) as client:
        response = client.post(
            "/api-proxy/images/generations",
            headers={"Authorization": "Bearer shared-secret"},
            json=payload,
        )

    assert response.status_code == 502
    assert response.json()["error"]["message"] == "upstream forbidden"
    assert captured["url"] == "https://sub.example/v1/images/generations"
    assert captured["headers"]["Authorization"] == "Bearer shared-secret"
    assert json.loads(captured["body"].decode("utf-8")) == payload


def test_shared_image_proxy_rejects_unknown_key(monkeypatch) -> None:
    monkeypatch.setattr(shared_image_proxy.config, "get_shared_profiles", lambda enabled_only=False: [])
    app = FastAPI()
    app.include_router(shared_image_proxy.create_router())
    with TestClient(app) as client:
        response = client.post(
            "/api-proxy/images/generations",
            headers={"Authorization": "Bearer invalid"},
            json={"model": "gpt-image-2-auto", "prompt": "test"},
        )
    assert response.status_code == 403

def test_managed_shared_routes_keep_credentials_on_the_server(monkeypatch) -> None:
    import json
    from fastapi.responses import Response

    profiles = [
        {"id": "drawing", "name": "Drawing", "role": "image", "provider": "openai",
         "base_url": "https://images.example/v1", "api_key": "image-secret", "model": "image-model",
         "description": "", "group": "", "enabled": True},
        {"id": "writing", "name": "Writing", "role": "chat", "provider": "custom",
         "base_url": "https://text.example", "api_key": "text-secret", "model": "text-model",
         "description": "", "group": "", "enabled": True},
    ]
    calls = []

    async def forward(url, method, body, headers, *, stream=False):
        calls.append((url, method, body, headers, stream))
        return Response("data: {}\n\n" if stream else '{"ok":true}', media_type="text/event-stream" if stream else "application/json")

    def identity(auth):
        if auth != "Bearer site-session":
            raise shared_image_proxy.HTTPException(401)
        return {"id": "user-1", "role": "user"}

    monkeypatch.setattr(shared_image_proxy.config, "get_shared_profiles", lambda enabled_only=False: profiles)
    monkeypatch.setattr(shared_image_proxy, "require_identity", identity)
    monkeypatch.setattr(shared_image_proxy, "_forward_managed", forward)
    app = FastAPI()
    app.include_router(shared_image_proxy.create_router())
    headers = {"Authorization": "Bearer site-session"}
    with TestClient(app) as client:
        base = "/v1/workbench/shared/"
        assert client.post(base + "drawing/images/generations", json={"model": "image-model"}).status_code == 401
        assert client.post(base + "drawing/images/generations", headers=headers, json={"model": "wrong"}).status_code == 403
        assert client.post(base + "writing/images/generations", headers=headers, json={"model": "text-model"}).status_code == 403
        assert client.post(base + "drawing/images/generations", headers=headers, json={"model": "image-model"}).status_code == 200
        assert client.post(base + "drawing/images/edits", headers=headers, data={"model": "image-model"}, files={"image": ("ref.png", b"image")}).status_code == 200
        assert client.post(base + "writing/chat/completions", headers=headers, json={"model": "text-model"}).status_code == 200
        stream = client.post(base + "writing/responses", headers=headers, json={"model": "text-model", "stream": True})
        assert stream.text == "data: {}\n\n"
    assert [call[0] for call in calls] == [
        "https://images.example/v1/images/generations", "https://images.example/v1/images/edits",
        "https://text.example/v1/chat/completions", "https://text.example/v1/responses",
    ]
    assert [call[3]["Authorization"] for call in calls] == ["Bearer image-secret"] * 2 + ["Bearer text-secret"] * 2
    assert b"image" in calls[1][2]
    assert calls[-1][-1] is True
    catalog = json.dumps(shared_image_proxy.managed_shared_profiles())
    assert "secret" not in catalog and "example" not in catalog
    assert "generate_image" in catalog and "run_agent" in catalog


def test_managed_fal_queue_is_bound_to_owner_and_configured_app(monkeypatch) -> None:
    from fastapi.responses import JSONResponse

    calls = []

    async def forward(url, method, body, headers, *, stream=False):
        calls.append((url, method, headers["Authorization"]))
        return JSONResponse({"request_id": "upstream-job", "status": "COMPLETED"})

    profile = {"id": "fal", "role": "image", "provider": "fal", "base_url": "https://fal.run",
               "model": "openai/gpt-image-2", "api_key": "server-key"}
    monkeypatch.setattr(shared_image_proxy.config, "get_shared_profiles", lambda enabled_only=False: [profile])
    monkeypatch.setattr(shared_image_proxy, "require_identity", lambda key: {"id": key, "role": "user"})
    monkeypatch.setattr(shared_image_proxy, "_forward_managed", forward)

    app = FastAPI()
    app.include_router(shared_image_proxy.create_router())
    with TestClient(app) as client:
        endpoint = "/v1/workbench/shared/fal/fal"
        app_url = "https://queue.fal.run/openai/gpt-image-2"
        headers = {"Authorization": "Bearer owner-a", "X-Fal-Target-Url": app_url}
        response = client.post(endpoint, headers=headers, json={"prompt": "test"})
        assert response.status_code == 200
        ticket = response.json()["request_id"]
        assert ticket != "upstream-job"
        headers["X-Fal-Target-Url"] = f"{app_url}/requests/{ticket}/status?logs=1"
        assert client.get(endpoint, headers={**headers, "Authorization": "Bearer owner-b"}).status_code == 403
        assert client.get(endpoint, headers=headers).status_code == 200
        headers["X-Fal-Target-Url"] = f"{app_url}/requests/{ticket}/cancel"
        assert client.put(endpoint, headers=headers).status_code == 200

    assert calls == [
        (app_url, "POST", "Key server-key"),
        (app_url + "/requests/upstream-job/status?logs=1", "GET", "Key server-key"),
        (app_url + "/requests/upstream-job/cancel", "PUT", "Key server-key"),
    ]


def test_managed_openai_records_verified_json_and_sse_without_touching_bytes(monkeypatch, tmp_path):
    from fastapi.responses import JSONResponse, StreamingResponse

    from services.analytics_service import AnalyticsService

    analytics = AnalyticsService(tmp_path / "analytics.db")
    monkeypatch.setattr(shared_image_proxy, "analytics_service", analytics)
    profiles = [
        {"id": "images", "role": "image", "provider": "openai", "base_url": "https://images.example/v1",
         "api_key": "server-secret", "model": "test-image-model"},
        {"id": "text", "role": "chat", "provider": "openai", "base_url": "https://text.example/v1",
         "api_key": "text-secret", "model": "test-text-model"},
    ]
    monkeypatch.setattr(shared_image_proxy.config, "get_shared_profiles", lambda enabled_only=False: profiles)
    monkeypatch.setattr(shared_image_proxy, "require_identity", lambda _header: {"id": "owner-a", "role": "user"})
    frames = [
        b": keepalive\r\n\r\ndata: {\"type\":\"image_generation.partial_image\",\"b64_json\":\"preview\"}\r\n\r\n",
        b"data: {\"type\":\"image_generation.completed\",",
        b"\"b64_json\":\"image-a\"}\r\n\r\n",
        b"data: {\"type\":\"image_generation.completed\",\"b64_json\":\"image-b\"}\n\n",
    ]

    async def forward(url, method, body, headers, *, stream=False):
        if stream:
            async def chunks():
                for frame in frames:
                    yield frame
            return StreamingResponse(chunks(), media_type="text/event-stream")
        if url.endswith("/chat/completions"):
            return JSONResponse({"choices": [{"message": {"content": "answer"}}]})
        return JSONResponse({"data": [{"url": "https://output.example/a.png"}], "failed_requests": [{"index": 2}]})

    monkeypatch.setattr(shared_image_proxy, "_forward_managed", forward)
    app = FastAPI()
    app.include_router(shared_image_proxy.create_router())
    with TestClient(app) as client:
        base = "/v1/workbench/shared"
        image = f"{base}/images/images/generations"
        assert client.post(image, json={"model": "test-image-model"}).status_code == 200
        stream = client.post(image, json={"model": "test-image-model", "stream": True})
        assert stream.content == b"".join(frames)
        assert client.post(f"{base}/text/chat/completions", json={"model": "test-text-model"}).status_code == 200
    models = {row["model"]: row for row in analytics.me("owner-a", 7)["models"]}
    image = models["test-image-model"]
    assert image["calls"] == 2 and image["succeeded"] == image["partial"] == 1
    assert image["image_count"] == 3 and image["first_response_sample_count"] == 1
    assert image["avg_image_ms"] is None
    assert models["test-text-model"]["succeeded"] == 1
    assert models["test-text-model"]["first_response_sample_count"] == 0
    assert analytics.me("owner-b", 7)["models"] == []


def test_fal_verified_outcomes_are_correlated_after_restart(monkeypatch, tmp_path):
    from fastapi.responses import JSONResponse

    from services.analytics_service import AnalyticsService

    path = tmp_path / "analytics.db"
    analytics = AnalyticsService(path)
    monkeypatch.setattr(shared_image_proxy, "analytics_service", analytics)
    provider = {"id": "drawing", "role": "image", "provider": "fal", "base_url": "https://fal.run",
                "model": "fal-ai/flux/schnell", "api_key": "server-key"}
    profiles = [provider, {**provider, "id": "alternate", "model": "fal-ai/flux/dev"}]
    monkeypatch.setattr(shared_image_proxy.config, "get_shared_profiles", lambda enabled_only=False: profiles)
    monkeypatch.setattr(shared_image_proxy, "require_identity", lambda key: {"id": key, "role": "user"})
    state = {"next_id": "shared", "poll": "IN_QUEUE", "cancel": ("CANCELLATION_REQUESTED", 202), "empty": False}

    async def forward(url, method, body, headers, *, stream=False):
        if method == "POST":
            return JSONResponse({"request_id": state["next_id"]}, status_code=202)
        if method == "PUT":
            value, code = state["cancel"]
            return JSONResponse({"status": value}, status_code=code)
        if "/status" in url:
            if state["poll"] == "TRANSIENT":
                return JSONResponse({"error": "try again later"}, status_code=503)
            return JSONResponse({"status": "COMPLETED", "error_type": "request_failed"}
                                if state["poll"] == "FAILED" else {"status": state["poll"]})
        if state["empty"]:
            return JSONResponse({"images": []})
        return JSONResponse({"images": [{"url": "https://output.example/a.png"},
                                        {"url": "https://output.example/b.png"}]})

    monkeypatch.setattr(shared_image_proxy, "_forward_managed", forward)
    app = FastAPI()
    app.include_router(shared_image_proxy.create_router())
    alice = "Bearer alice"
    bob = "Bearer bob"
    base = "https://queue.fal.run/fal-ai/flux"
    with TestClient(app) as client:
        def submit(owner, profile="drawing"):
            route = f"/v1/workbench/shared/{profile}/fal"
            action = "schnell" if profile == "drawing" else "dev"
            return client.post(route, headers={"Authorization": owner, "X-Fal-Target-Url": f"{base}/{action}"},
                               json={"prompt": "test"}).json()["request_id"]

        def follow(method, owner, ticket, suffix="", profile="drawing"):
            route = f"/v1/workbench/shared/{profile}/fal"
            return client.request(method, route, headers={
                "Authorization": owner, "X-Fal-Target-Url": f"{base}/requests/{ticket}{suffix}",
            })

        a_ticket = submit(alice)
        assert submit(alice) == a_ticket
        b_ticket = submit(bob)
        other_ticket = submit(alice, "alternate")
        assert a_ticket != b_ticket and a_ticket != other_ticket
        assert not analytics.models(7)["models"]
        assert follow("GET", bob, a_ticket, "/status").status_code == 403
        assert follow("GET", alice, a_ticket, "/status").status_code == 200
        assert follow("PUT", alice, a_ticket, "/cancel").status_code == 202
        state["poll"] = "TRANSIENT"
        assert follow("GET", alice, a_ticket, "/status").status_code == 503
        assert not analytics.models(7)["models"]

        analytics = AnalyticsService(path)
        monkeypatch.setattr(shared_image_proxy, "analytics_service", analytics)
        state["poll"] = "COMPLETED"
        for _ in range(2):
            assert follow("GET", alice, a_ticket, "/status").status_code == 200
        row, = analytics.me(alice, 7)["models"]
        assert row["calls"] == 1 and row["succeeded"] == 1 and row["image_count"] is None
        assert follow("GET", alice, a_ticket).status_code == 200
        assert follow("GET", alice, a_ticket).status_code == 200
        state["cancel"] = ("OK", 200)
        assert follow("PUT", bob, b_ticket, "/cancel").status_code == 200
        state["poll"] = "FAILED"
        assert follow("GET", alice, other_ticket, "/status", "alternate").status_code == 200
        state.update(next_id="empty-result", poll="COMPLETED", empty=True)
        empty_ticket = submit(alice, "alternate")
        assert follow("GET", alice, empty_ticket, "/status", "alternate").status_code == 200
        assert follow("GET", alice, empty_ticket, "", "alternate").status_code == 200
        state["empty"] = False
        legacy = shared_image_proxy._fal_ticket(provider, {"id": alice, "role": "user"}, "legacy")
        assert follow("GET", alice, legacy).status_code == 200
    a_res = {row["model"]: row for row in analytics.me(alice, 7)["models"]}
    b_res, = analytics.me(bob, 7)["models"]
    assert a_res["fal-ai/flux/schnell"]["image_count"] == 2
    assert a_res["fal-ai/flux/schnell"]["calls"] == 1
    assert a_res["fal-ai/flux/dev"]["failed"] == 2
    assert b_res["cancelled"] == 1 and b_res["image_count"] == 0
    assert b_res["success_rate"] is None and b_res["avg_response_ms"] is None
