from __future__ import annotations

import asyncio
import sqlite3
from datetime import datetime, timedelta, timezone
from threading import Event

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from api import ai, analytics as analytics_api, support
from services import image_task_service as tasks, log_service as calls
from services.analytics_service import AnalyticsService, ImageTimings, ModelCall
from services.protocol import conversation


NOW = datetime(2026, 12, 1, 4, tzinfo=timezone.utc)
USERS = [
    {"id": "owner-a", "name": "Alpha"},
    {"id": "owner-b", "name": "Beta"},
    {"id": "pending", "name": "Pending", "review_status": "pending"},
]


def test_time_windows_models_and_ranking(tmp_path):
    clock = NOW - timedelta(days=45)
    service = AnalyticsService(tmp_path / "analytics.db", clock=lambda: clock)
    service.initialize_safely()
    clock = NOW
    assert service.overview(USERS)["model_outcomes_24h"] == {"success_rate": None, "failed": 0}
    now = NOW.timestamp()
    yesterday = (NOW - timedelta(hours=25)).timestamp()
    recent = now - 30
    service.record(ModelCall("a1", "owner-a", "image-v1", "image", recent, now, "success", 2, 2400,
                             image_duration_ms=2900, image_time_sample_count=2))
    service.record(ModelCall("a2", "owner-a", "image-v1", "image", yesterday, yesterday + 10, "partial", 1, 1400,
                             image_duration_ms=1300, image_time_sample_count=1))
    service.record(ModelCall("a3", "owner-a", "text-v1", "text", recent, now, "success",
                             response_ms=400, first_response_ms=80))
    service.record(ModelCall("b1", "owner-b", "text-v1", "text", recent, now, "cancelled"))
    service.record(ModelCall("b2", "owner-b", "image-v1", "image", recent, now, "failed", 0, 600))
    service.record(ModelCall("deleted", "former-owner", "text-v1", "text", recent, now, "success", response_ms=100))
    service.record(ModelCall("pending", "pending", "text-v1", "text", recent, now, "success"))
    month_ago = (NOW - timedelta(days=31)).timestamp()
    service.record(ModelCall("old", "owner-b", "image-v1", "image", month_ago, month_ago + 1, "success", 7))

    overview = service.overview(USERS)
    assert overview["call_count_24h"] == 6
    assert overview["model_outcomes_24h"] == {"success_rate": 4 / 5, "failed": 1}
    assert overview["images"] == {"today": 2, "week": 3, "month": 2}
    assert overview["member_count"] == 2
    assert overview["active_members_7d"] == 2
    assert overview["active_members_24h"] == 2
    assert overview["daily"][-1] == {"date": "2026-12-01", "calls": 6, "images": 2}
    assert overview["daily"][-2] == {"date": "2026-11-30", "calls": 1, "images": 1}
    assert overview["coverage"]["since"]

    models = {row["model"]: row for row in service.models(7)["models"]}
    assert models["image-v1"] == {
        "model": "image-v1", "kind": "image", "calls": 3,
        "succeeded": 1, "partial": 1, "failed": 1, "cancelled": 0,
        "success_rate": 1 / 3, "image_count": 3,
        "avg_response_ms": 1467, "response_sample_count": 3,
        "avg_first_response_ms": None, "first_response_sample_count": 0,
        "avg_image_ms": 1400, "image_time_sample_count": 3,
    }
    assert models["text-v1"]["cancelled"] == 1
    assert models["text-v1"]["success_rate"] == 1.0
    assert models["text-v1"]["image_count"] is None
    assert models["text-v1"]["avg_first_response_ms"] == 80
    assert models["text-v1"]["first_response_sample_count"] == 1

    members = service.members(USERS)
    assert members["top_members"] == [{
        "id": "owner-a", "name": "Alpha", "calls": 3, "successful_calls": 3,
        "image_count": 3, "active_days": 2,
    }]
    personal = service.me("owner-b", 7)
    assert personal["call_count_24h"] == 2
    assert personal["images"] == {"today": 0, "week": 0, "month": 0}
    assert not {"members", "top_members", "member_count", "model_outcomes_24h", "account_pool"}.intersection(personal)
    assert next(row for row in personal["models"] if row["model"] == "text-v1")["success_rate"] is None


def test_single_event_upgrades_only_failed_task_and_preserves_call_time(tmp_path):
    path = tmp_path / "analytics.db"
    service = AnalyticsService(path, clock=lambda: NOW)
    original = (NOW - timedelta(hours=25)).timestamp()
    now = NOW.timestamp()
    service.record(ModelCall("task", "owner-a", "model", "image", original, original + 5, "failed", 0, 5000))
    service.record(ModelCall("task", "owner-a", "model", "image", now - 3, now, "success", 2))
    service.record(ModelCall("task", "owner-a", "model", "image", now - 1, now, "success", 9))
    service.record(ModelCall("task", "owner-b", "model", "image", now - 1, now, "partial", 4))

    restarted = AnalyticsService(path, clock=lambda: NOW)
    assert restarted.me("owner-a", 7)["call_count_24h"] == 0
    assert restarted.me("owner-a", 7)["images"]["today"] == 2
    model, = restarted.models(7)["models"]
    assert model["calls"] == 1 and model["succeeded"] == 1 and model["image_count"] == 2
    assert model["avg_response_ms"] is None
    assert restarted.me("owner-b", 7)["models"] == []


def test_router_admin_and_owner_permissions(tmp_path, monkeypatch):
    service = AnalyticsService(tmp_path / "analytics.db", clock=lambda: NOW)
    now = NOW.timestamp()
    service.record(ModelCall("a", "owner-a", "private-alice-model", "text", now - 2, now, "success"))
    service.record(ModelCall("b", "owner-b", "private-bob-model", "text", now - 2, now, "success"))
    identity_map = {
        "Bearer alice": {"id": "owner-a", "role": "user"},
        "Bearer bob": {"id": "owner-b", "role": "user"},
        "Bearer admin": {"id": "admin", "role": "admin", "name": "Admin"},
    }

    def authenticate(header):
        if result := identity_map.get(header):
            return result
        raise HTTPException(status_code=401)

    monkeypatch.setattr(support, "require_identity", authenticate)
    monkeypatch.setattr(analytics_api, "require_identity", authenticate)
    monkeypatch.setattr(analytics_api, "analytics_service", service)
    monkeypatch.setattr(analytics_api.auth_service, "list_users", lambda: list(USERS))
    pool_status = {"total": 3, "normal": 2, "limited": 1, "abnormal": 0, "remaining_quota": 12}
    monkeypatch.setattr(analytics_api.account_service, "get_pool_status", lambda: pool_status)
    app = FastAPI()
    app.include_router(analytics_api.create_router())
    with TestClient(app) as client:
        for path in ("overview", "models", "members"):
            assert client.get(f"/api/analytics/{path}").status_code == 401
            assert client.get(f"/api/analytics/{path}", headers={"Authorization": "Bearer alice"}).status_code == 403
            result = client.get(f"/api/analytics/{path}", headers={"Authorization": "Bearer admin"})
            assert result.status_code == 200 and result.headers["Cache-Control"] == "private, no-store"
            if path == "overview":
                overview = result.json()
                assert overview["account_pool"] == pool_status
                assert overview["model_outcomes_24h"] == {"success_rate": 1, "failed": 0}
                assert "private-alice-model" not in result.text
        assert client.get("/api/analytics/me", headers={"Authorization": "Bearer forged"}).status_code == 401
        result = client.get("/api/analytics/me?days=7&member_id=owner-b&owner=owner-b",
                            headers={"Authorization": "Bearer alice"})
        assert result.status_code == 200
        assert [row["model"] for row in result.json()["models"]] == ["private-alice-model"]
        assert client.get("/api/analytics/me?days=91", headers={"Authorization": "Bearer alice"}).status_code == 422


def test_synchronous_and_streaming_capture(tmp_path, monkeypatch):
    stats = AnalyticsService(tmp_path / "analytics.db")
    monkeypatch.setattr(calls, "analytics_service", stats)
    monkeypatch.setattr(calls, "log_service", calls.LogService(tmp_path / "logs.jsonl"))
    identity = {"id": "owner-a", "role": "user"}
    image = calls.LoggedCall(identity, "/v1/images/edits", "image-v1", "image", analytics_kind="image")
    image.image_timings.observe(123)
    payload = {"data": [{"b64_json": "sample"}], "failed_requests": [{"index": 2}]}
    assert asyncio.run(image.run(lambda: payload)) == payload

    text_call = calls.LoggedCall(identity, "/v1/chat/completions", "text-v1", "text", analytics_kind="text")
    list(text_call.stream([{"choices": [{"delta": {"role": "assistant"}}]},
                           {"choices": [{"delta": {"content": "answer"}}]}]))
    response_call = calls.LoggedCall(identity, "/v1/responses", "chat-v1", "response",
                                     analytics_kind="image", analytics_model="tool-image-model")
    output = {"type": "image_generation_call", "status": "completed", "result": "sample"}
    list(response_call.stream([{"type": "response.created"},
                               {"type": "response.output_item.done", "item": output},
                               {"type": "response.completed", "response": {"output": [output]}}]))
    cancelled_call = calls.LoggedCall(identity, "/v1/chat/completions", "cancelled-text", "text", analytics_kind="text")
    stream = cancelled_call.stream([{"choices": [{"delta": {"content": "answer"}}]}])
    next(stream)
    stream.close()

    data = stats.me("owner-a", 1)
    assert data["call_count_24h"] == 4 and data["images"]["today"] == 2
    rows = {row["model"]: row for row in data["models"]}
    assert rows["image-v1"]["partial"] == 1 and rows["image-v1"]["avg_image_ms"] == 123
    assert rows["text-v1"]["first_response_sample_count"] == 1
    assert rows["tool-image-model"]["image_count"] == 1
    assert rows["cancelled-text"]["cancelled"] == 1 and rows["cancelled-text"]["avg_response_ms"] is None


def test_async_task_capture_ignores_duplicate_submit_and_poll(tmp_path, monkeypatch):
    finished = Event()
    analytics = AnalyticsService(tmp_path / "analytics.db")
    record = analytics.record_safely

    def record_and_signal(call):
        record(call)
        finished.set()

    def generate(payload):
        payload["image_timing_callback"](460)
        return {"data": [{"url": "https://example.test/result.png"}]}

    monkeypatch.setattr(analytics, "record_safely", record_and_signal)
    monkeypatch.setattr(tasks, "log_service", calls.LogService(tmp_path / "task-log.jsonl"))
    service = tasks.ImageTaskService(
        tmp_path / "image_tasks.json", generation_handler=generate, analytics=analytics,
    )
    who = {"id": "owner-a", "role": "user"}
    kwargs = {"client_task_id": "same-task", "prompt": "a sample", "model": "image-v1",
              "size": None, "base_url": "http://localhost"}
    service.submit_generation(who, **kwargs)
    service.submit_generation(who, **kwargs)
    assert finished.wait(5)
    for _ in range(3):
        result = service.list_tasks(who, ["same-task"])
        assert result["items"][0]["status"] == "success"
        assert "analytics_id" not in result["items"][0]
    model, = analytics.models(7)["models"]
    assert model["calls"] == 1 and model["image_count"] == 1
    assert model["avg_image_ms"] == 460
    assert analytics.me("somebody-else", 7)["models"] == []


def test_native_api_capture_at_the_router(tmp_path, monkeypatch):
    stats = AnalyticsService(tmp_path / "analytics.db")
    monkeypatch.setattr(calls, "analytics_service", stats)
    monkeypatch.setattr(calls, "log_service", calls.LogService(tmp_path / "logs.jsonl"))
    monkeypatch.setattr(ai, "require_identity", lambda _header: {"id": "owner-a", "role": "user"})

    def generate(payload):
        payload["image_timing_callback"](1200)
        return {"data": [{"b64_json": "test-image"}]}

    def agent_image(payload):
        payload["image_timing_callback"](900)
        return iter([
            {"type": "response.created"},
            {"type": "response.output_item.done",
             "item": {"type": "image_generation_call", "status": "completed", "result": "result"}},
            {"type": "response.completed"},
        ])

    monkeypatch.setattr(ai.openai_v1_image_generations, "handle", generate)
    monkeypatch.setattr(ai.openai_v1_response, "handle", agent_image)
    monkeypatch.setattr(ai.anthropic_v1_messages, "handle", lambda _payload: {"content": [{"text": "hello"}]})
    app = FastAPI()
    app.include_router(ai.create_router())
    with TestClient(app) as client:
        images = client.post("/v1/images/generations", json={"prompt": "sample", "model": "gpt-image-2"})
        assert images.status_code == 200 and images.json()["data"] == [{"b64_json": "test-image"}]
        agent = client.post("/v1/responses", json={
            "model": "gpt-6",
            "input": "sample",
            "stream": True,
            "tools": [{"type": "image_generation", "model": "codex-gpt-image-2"}],
        })
        assert agent.status_code == 200 and "response.completed" in agent.text
        text = client.post("/v1/messages", json={"model": "text-model", "messages": []})
        assert text.status_code == 200 and text.json()["content"] == [{"text": "hello"}]
    models = {row["model"]: row for row in stats.me("owner-a", 1)["models"]}
    assert models["gpt-image-2"]["avg_image_ms"] == 1200
    assert models["codex-gpt-image-2"]["avg_image_ms"] == 900
    assert models["codex-gpt-image-2"]["first_response_sample_count"] == 1
    assert models["text-model"]["kind"] == "text"


def test_parallel_image_timing_uses_only_individual_single_image_slots(monkeypatch):
    timings = ImageTimings()
    monkeypatch.setitem(conversation.config.data, "image_parallel_generation", True)

    def generate(request, index, total):
        data = [{"url": f"https://example.test/{index}-{slot}.png"} for slot in range(index)]
        return [conversation.ImageOutput("result", request.model, index, total, data=data)]

    monkeypatch.setattr(conversation, "_generate_single_image", generate)
    request = conversation.ConversationRequest(model="gpt-image-2", n=2, image_timing_callback=timings.observe)
    outputs = list(conversation.stream_image_outputs_with_pool(request))
    assert [len(output.data) for output in outputs] == [1, 2]
    total, samples = timings.totals()
    assert total is not None and total >= 0 and samples == 1


def test_retention_prunes_finished_events_and_bounds_coverage(tmp_path):
    path = tmp_path / "analytics.db"
    clock = NOW - timedelta(days=120)
    service = AnalyticsService(path, clock=lambda: clock)
    service.initialize_safely()
    stale = (NOW - timedelta(days=91)).timestamp()
    edge = (NOW - timedelta(days=90)).timestamp()
    still_relevant = (NOW - timedelta(days=89)).timestamp()
    clock = NOW - timedelta(days=88)
    service.record(ModelCall("expired", "owner-a", "image", "image", stale - 10, stale, "success", 2))
    service.record(ModelCall("edge", "owner-a", "text", "text", edge, edge, "success"))
    service.record(ModelCall("later-result", "owner-a", "image", "image",
                             stale, still_relevant, "success", 1))

    clock = NOW
    service.record(ModelCall("now", "owner-a", "text", "text", NOW.timestamp(), NOW.timestamp(), "success"))
    service.record(ModelCall("stale-import", "owner-a", "image", "image", stale, stale, "success", 3))
    with sqlite3.connect(path) as connection:
        assert {row[0] for row in connection.execute("SELECT event_id FROM model_calls")} == {
            "edge", "later-result", "now",
        }
    snapshot = service.me("owner-a", 90)
    assert snapshot["coverage"]["since"] == (NOW - timedelta(days=90)).isoformat()
    text, = snapshot["models"]
    assert text["calls"] == 2
    assert snapshot["daily"][0]["images"] == 1


def test_fresh_coverage_does_not_invent_earlier_zero_days(tmp_path):
    service = AnalyticsService(tmp_path / "analytics.db", clock=lambda: NOW)
    service.initialize_safely()
    snapshot = service.me("owner-a", 30)
    assert snapshot["coverage"]["since"] == NOW.isoformat()
    assert snapshot["call_count_24h"] == 0
    assert snapshot["models"] == []
    assert snapshot["daily"] == [{"date": "2026-12-01", "calls": 0, "images": 0}]


def test_chat_compatibility_capture_uses_internal_outputs(tmp_path, monkeypatch):
    stats = AnalyticsService(tmp_path / "analytics.db")
    monkeypatch.setattr(calls, "analytics_service", stats)
    monkeypatch.setattr(calls, "log_service", calls.LogService(tmp_path / "logs.jsonl"))
    monkeypatch.setattr(ai, "require_identity", lambda _header: {"id": "owner-a", "role": "user"})
    monkeypatch.setitem(conversation.config.data, "image_parallel_generation", True)

    def generate(request, index, total):
        if index == 2:
            raise conversation.ImageGenerationError("generation failed")
        return [conversation.ImageOutput(
            "result", request.model, index, total,
            data=[{"url": "https://sample.test/image.png", "b64_json": "YWJj"}],
        )]

    monkeypatch.setattr(conversation, "_generate_single_image", generate)
    app = FastAPI()
    app.include_router(ai.create_router())
    with TestClient(app) as client:
        payload = {"model": "gpt-image-2", "prompt": "sample drawing", "n": 2}
        sync = client.post("/v1/chat/completions", json=payload)
        assert sync.status_code == 200
        assert "![" in sync.json()["choices"][0]["message"]["content"]
        stream = client.post("/v1/chat/completions", json={**payload, "stream": True})
        assert stream.status_code == 200
        assert "generation failed" not in stream.text and "data: [DONE]" in stream.text
    model, = stats.me("owner-a", 7)["models"]
    assert model["model"] == "gpt-image-2" and model["kind"] == "image"
    assert model["calls"] == model["partial"] == model["image_count"] == 2
    assert model["image_time_sample_count"] == 2
    assert model["first_response_sample_count"] == 1
