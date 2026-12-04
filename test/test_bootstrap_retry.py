from __future__ import annotations

from types import SimpleNamespace
from typing import Any, Iterator
from unittest.mock import Mock

import pytest

from curl_cffi import requests as cffi_requests
from services import openai_backend_api
from services.openai_backend_api import OpenAIBackendAPI
from services.protocol import conversation
from utils.helper import UpstreamHTTPError


def _challenge_response(status_code: int = 403) -> SimpleNamespace:
    return SimpleNamespace(
        status_code=status_code,
        headers={"Cf-Mitigated": "challenge"},
        text="<html><title>Just a moment...</title></html>",
    )


def _ok_bootstrap_response() -> SimpleNamespace:
    return SimpleNamespace(
        status_code=200,
        headers={},
        text="<html><body>ok</body></html>",
    )


def test_bootstrap_resets_curl_session_after_challenge(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(openai_backend_api.time, "sleep", lambda *_: None)
    backend = OpenAIBackendAPI()
    try:
        calls: list[cffi_requests.Session] = []
        created_sessions: list[cffi_requests.Session] = [backend.session]
        orig_build_session = backend._build_session

        class SpySession(cffi_requests.Session):
            def __init__(self, *args: Any, **kwargs: Any) -> None:
                super().__init__(*args, **kwargs)
                self.closed_flag = False

            def close(self) -> None:
                self.closed_flag = True
                super().close()

            def get(self, *args: Any, **kwargs: Any) -> Any:
                calls.append(self)
                if len(calls) == 1:
                    return _challenge_response(403)
                return _ok_bootstrap_response()

        first_session = SpySession()
        first_session.headers.update(backend.session.headers)
        backend.session.close()
        backend.session = first_session
        created_sessions = [first_session]

        def fake_build_session() -> cffi_requests.Session:
            built = orig_build_session()
            try:
                session = SpySession()
                session.headers.update(built.headers)
            finally:
                built.close()
            created_sessions.append(session)
            return session

        monkeypatch.setattr(backend, "_build_session", fake_build_session)
        old_fp = dict(backend.fp)

        backend._bootstrap()

        assert len(calls) == 2
        assert calls[0] is first_session
        assert first_session.closed_flag is True
        assert backend.session is created_sessions[1]
        assert backend.session is not first_session
        assert calls[1] is backend.session
        assert backend.fp["oai-session-id"] != old_fp["oai-session-id"]
    finally:
        backend.close()


def test_bootstrap_skips_reset_for_injected_mock_session(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(openai_backend_api.time, "sleep", lambda *_: None)
    backend = OpenAIBackendAPI.__new__(OpenAIBackendAPI)
    backend.base_url = "https://chatgpt.com"
    backend.pow_script_sources = []
    backend.pow_data_build = ""
    backend.user_agent = "test-ua"
    mock_session = SimpleNamespace(
        headers={
            "Sec-Ch-Ua": '"Chromium"',
            "Sec-Ch-Ua-Mobile": "?0",
            "Sec-Ch-Ua-Platform": '"Windows"',
        },
        get=Mock(side_effect=[_challenge_response(403), _ok_bootstrap_response()]),
    )
    backend.session = mock_session

    backend._bootstrap()

    assert backend.session is mock_session
    assert mock_session.get.call_count == 2


def test_stream_text_deltas_switches_account_on_bootstrap_challenge(monkeypatch: pytest.MonkeyPatch) -> None:
    accounts = SimpleNamespace(
        get_text_access_token=Mock(return_value="acc-2"),
        mark_text_used=Mock(),
        refresh_access_token=Mock(),
    )
    closed: list[str] = []
    monkeypatch.setattr(conversation, "account_service", accounts)
    monkeypatch.setattr(
        conversation,
        "OpenAIBackendAPI",
        lambda access_token="": SimpleNamespace(access_token=access_token, close=lambda: closed.append(access_token)),
    )

    def fake_events(backend: Any, **kwargs: Any) -> Iterator[dict[str, Any]]:
        if backend.access_token == "acc-1":
            raise UpstreamHTTPError("bootstrap", 403, "cf challenge")
        yield {"type": "conversation.delta", "delta": "反推成功"}

    monkeypatch.setattr(conversation, "conversation_events", fake_events)
    req = conversation.ConversationRequest(model="auto", messages=[{"role": "user", "content": "hi"}])

    out = list(conversation.stream_text_deltas(SimpleNamespace(access_token="acc-1"), req))

    assert out == ["反推成功"]
    accounts.get_text_access_token.assert_called_once_with(excluded_tokens={"acc-1"}, model="auto")
    accounts.mark_text_used.assert_called_once_with("acc-2")
    assert closed == ["acc-1", "acc-2"]


def test_stream_text_items_switches_account_and_caps_bootstrap_retries(monkeypatch: pytest.MonkeyPatch) -> None:
    accounts = SimpleNamespace(
        get_text_access_token=Mock(side_effect=["acc-2", "acc-3"]),
        mark_text_used=Mock(),
        refresh_access_token=Mock(),
    )
    monkeypatch.setattr(conversation, "account_service", accounts)
    monkeypatch.setattr(
        conversation,
        "OpenAIBackendAPI",
        lambda access_token="": SimpleNamespace(access_token=access_token, close=lambda: None),
    )

    def fake_events(backend: Any, **kwargs: Any) -> Iterator[dict[str, Any]]:
        if backend.access_token in {"acc-1", "acc-2"}:
            raise UpstreamHTTPError("bootstrap", 403, "cf challenge")
        yield {"type": "conversation.delta", "delta": "结果"}

    monkeypatch.setattr(conversation, "conversation_events", fake_events)
    rich_calls: list[tuple[str, str]] = []
    rich = SimpleNamespace(
        observe=lambda *a: None,
        finish=lambda *a: None,
        record_status=lambda stage, label, detail="": rich_calls.append((stage, label)),
        pop_status=lambda: {"stage": "retrying", "label": "正在切换可用账号重试"} if rich_calls else None,
    )
    req = conversation.ConversationRequest(model="auto", messages=[{"role": "user", "content": "hi"}])

    items = list(conversation.stream_text_items(SimpleNamespace(access_token="acc-1"), req, rich_content=rich))

    assert ("status", {"stage": "retrying", "label": "正在切换可用账号重试"}) in items
    assert ("delta", "结果") in items
    assert accounts.get_text_access_token.call_count == 2


def test_stream_text_deltas_does_not_retry_bootstrap_after_output(monkeypatch: pytest.MonkeyPatch) -> None:
    accounts = SimpleNamespace(
        get_text_access_token=Mock(),
        mark_text_used=Mock(),
        refresh_access_token=Mock(),
    )
    monkeypatch.setattr(conversation, "account_service", accounts)
    monkeypatch.setattr(
        conversation,
        "OpenAIBackendAPI",
        lambda access_token="": SimpleNamespace(access_token=access_token, close=lambda: None),
    )

    def fake_events(backend: Any, **kwargs: Any) -> Iterator[dict[str, Any]]:
        yield {"type": "conversation.delta", "delta": "partial"}
        raise UpstreamHTTPError("bootstrap", 403, "cf challenge")

    monkeypatch.setattr(conversation, "conversation_events", fake_events)
    req = conversation.ConversationRequest(model="auto", messages=[{"role": "user", "content": "hi"}])

    stream = conversation.stream_text_deltas(SimpleNamespace(access_token="acc-1"), req)
    assert next(stream) == "partial"
    with pytest.raises(UpstreamHTTPError):
        next(stream)
    accounts.get_text_access_token.assert_not_called()
