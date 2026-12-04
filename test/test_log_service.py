from datetime import datetime, timedelta
import json

from services.log_service import LogService, _protocol_error_response
from utils.helper import sse_json_stream


def test_protected_knowledge_call_logs_metrics_without_content(monkeypatch):
    import services.log_service as module

    captured = []
    monkeypatch.setattr(module.log_service, "add", lambda *args: captured.append(args))
    call = module.LoggedCall(
        {"id": "owner", "role": "user"}, "/v1/responses", "auto", "Responses",
        request_text="private material", request_shape={"messages": 1}, protect_content=True,
    )
    call.log("调用失败", result={"url": "https://example.test/private"}, error="private excerpt", status="failed")
    detail = captured[0][2]
    assert detail["content_protected"] and detail["status"] == "failed"
    assert detail["key_id"] == "owner" and detail["duration_ms"] >= 0
    assert detail.keys().isdisjoint({"request_text", "request_shape", "error", "urls", "account_email", "conversation_id"})


def test_cleanup_before_removes_only_old_account_logs(tmp_path):
    service = LogService(tmp_path / "logs.jsonl")
    service.add("account", "old")
    service.add("call", "keep-call")
    lines = service.path.read_text(encoding="utf-8").splitlines()
    lines[0] = lines[0].replace(datetime.now().strftime("%Y-%m-%d"), (datetime.now() - timedelta(days=40)).strftime("%Y-%m-%d"), 1)
    service.path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    assert service.cleanup_before(30) == {"removed": 1}
    assert [item["summary"] for item in service.list(limit=10)] == ["keep-call"]


def test_timezone_migration_converts_legacy_rows_without_shifting_new_rows(tmp_path):
    service = LogService(tmp_path / "logs.jsonl")
    legacy = {
        "time": "2026-11-30 03:31:20",
        "type": "call",
        "summary": "legacy UTC",
        "detail": {"started_at": "2026-11-30 03:31:05", "ended_at": "2026-11-30 03:31:20"},
    }
    service.path.write_text(json.dumps(legacy) + "\n", encoding="utf-8")
    local_detail = {"started_at": "2026-11-30 11:31:05", "ended_at": "2026-11-30 11:31:20"}
    service.add("call", "new local", local_detail)
    written = json.loads(service.path.read_text(encoding="utf-8").splitlines()[-1])
    first_read = service.list()
    assert first_read[0]["time"] == written["time"]
    assert first_read[0]["detail"] == local_detail
    assert first_read[1]["time"] == "2026-11-30 11:31:20"
    assert first_read[1]["detail"] == local_detail
    assert all("_time_is_local" not in row for row in first_read)

    # A restart before the migration marker is written can safely retry.
    (tmp_path / ".logs_timezone_migrated").unlink()
    assert LogService(service.path).list() == first_read


def test_upstream_html_is_kept_out_of_api_error_responses():
    raw = "bootstrap failed: status=403, body=<html><style>body{display:none}</style></html>"
    exc = RuntimeError(raw)
    response = _protocol_error_response(exc, 502, "openai")
    expected = "上游服务暂时拒绝了请求，请稍后重试。"
    assert json.loads(response.body)["error"]["message"] == expected

    def broken_stream():
        yield {"type": "response.created"}
        raise exc

    events = list(sse_json_stream(broken_stream()))
    message = next(json.loads(event[6:])["error"]["message"] for event in events if '"error"' in event)
    assert message == expected
    assert all("<style>" not in event for event in events)
    assert json.loads(_protocol_error_response(RuntimeError("provider quota exhausted"), 502, "openai").body
                      )["error"]["message"] == "provider quota exhausted"


def test_image_api_keepalive_delivers_the_same_policy_error_as_the_log(monkeypatch):
    import threading

    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from api import ai
    from services.log_service import log_service
    from services.protocol.conversation import ImageGenerationError

    message = "生成的图片触发了内容相似性限制，请修改提示词。"
    captured = []
    monkeypatch.setattr(ai, "require_identity", lambda _: {"id": "test", "role": "user"})
    monkeypatch.setattr(ai, "check_request", lambda _: None)
    monkeypatch.setattr(ai, "_IMAGE_RESPONSE_HEARTBEAT_SECONDS", 0.005)
    monkeypatch.setattr(log_service, "add", lambda *args: captured.append(args))
    monkeypatch.setattr(ai.LoggedCall, "_record_analytics", lambda *args: None)

    def upstream_error(_):
        # A slow final response gives the HTTP stream time to send heartbeats.
        threading.Event().wait(0.05)
        raise ImageGenerationError(message, status_code=400)

    monkeypatch.setattr(ai.openai_v1_image_generations, "handle", upstream_error)
    app = FastAPI()
    app.include_router(ai.create_router())
    client = TestClient(app)
    response = client.post("/v1/images/generations", json={"prompt": "test"}, headers={"Accept": "text/event-stream"})

    assert response.status_code == 200
    assert response.headers["x-accel-buffering"] == "no"
    lines = response.text.splitlines()
    assert lines[0] == ": stream-open"
    assert ": keep-alive" in lines
    data = [line.removeprefix("data: ") for line in lines if line.startswith("data: ")]
    assert data[-1] == "[DONE]"
    assert json.loads(data[0])["error"]["message"] == captured[0][2]["error"] == message

    ordinary = client.post("/v1/images/generations", json={"prompt": "test"})
    assert ordinary.status_code == 400
    assert ordinary.json()["error"]["message"] == message
