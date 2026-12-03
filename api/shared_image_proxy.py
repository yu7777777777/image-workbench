from __future__ import annotations

import hashlib
import hmac
import json
import re
import time
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urlsplit
from uuid import uuid4

from anyio import CancelScope, get_cancelled_exc_class
from curl_cffi import requests
from fastapi import APIRouter, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, Response, StreamingResponse

from api.support import require_identity
from services.analytics_service import CallKind, CallStatus, ModelCall, analytics_service, count_image_outputs
from services.config import config


def _bearer_token(value: str | None) -> str:
    scheme, _, token = str(value or "").partition(" ")
    return token.strip() if scheme.lower() == "bearer" else ""


def _find_profile(token: str, model: str) -> dict[str, object]:
    if not token:
        raise HTTPException(status_code=401, detail={"error": "共享模型密钥无效"})

    for profile in config.get_shared_profiles(enabled_only=True):
        if profile.get("role") != "image":
            continue
        if profile.get("provider") not in {"openai", "custom"}:
            continue
        if str(profile.get("api_key") or "").strip() != token:
            continue
        configured_model = str(profile.get("model") or "").strip()
        if configured_model and model and configured_model != model:
            continue
        return profile

    raise HTTPException(status_code=403, detail={"error": "共享图片模型未授权或模型不匹配"})


def _upstream_url(base_url: str, path: str) -> str:
    value = str(base_url or "").strip().rstrip("/")
    parsed = urlsplit(value)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc or parsed.query or parsed.fragment:
        raise HTTPException(status_code=502, detail={"error": "共享图片模型地址无效"})
    if parsed.username or parsed.password:
        raise HTTPException(status_code=502, detail={"error": "共享图片模型地址不允许携带账号信息"})
    if parsed.path.rstrip("/").endswith("/v1"):
        return f"{value}/{path.lstrip('/')}"
    return f"{value}/v1/{path.lstrip('/')}"


def _model_from_body(content_type: str, body: bytes) -> str:
    if content_type.split(";", 1)[0].strip().lower() != "application/json":
        return ""
    try:
        payload = json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return ""
    return str(payload.get("model") or "").strip() if isinstance(payload, dict) else ""


def _forward_sync(url: str, body: bytes, content_type: str, api_key: str, accept: str, user_agent: str):
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": content_type,
        "Accept": accept or "*/*",
    }
    if user_agent:
        headers["User-Agent"] = user_agent
    try:
        return requests.post(url, data=body, headers=headers, timeout=(15, 600), verify=True)
    except Exception as exc:
        raise HTTPException(status_code=502, detail={"error": f"共享图片上游请求失败: {exc}"}) from exc


OPENAI_OPERATIONS = {
    "image": {"generate_image": "images/generations", "edit_image": "images/edits"},
    "chat": {"complete_text": "chat/completions", "run_agent": "responses"},
}


def _profile_model(profile: dict[str, object]) -> str:
    return str(profile.get("model") or (
        "gpt-4o" if profile.get("role") == "chat" else
        "fal-ai/flux/schnell" if profile.get("provider") == "fal" else "dall-e-3"
    ))


def managed_shared_profiles() -> list[dict[str, object]]:
    profiles = []
    for profile in config.get_shared_profiles(enabled_only=True):
        role = str(profile["role"])
        provider = str(profile["provider"])
        if provider == "fal" and role != "image":
            continue
        profiles.append({
            **{field: profile[field] for field in ("id", "name", "role", "provider", "description", "group", "enabled")},
            "model": _profile_model(profile),
            "managed": True,
            "operations": list(OPENAI_OPERATIONS[role]),
        })
    return profiles


def _managed_profile(profile_id: str) -> dict[str, object]:
    for profile in config.get_shared_profiles(enabled_only=True):
        if profile["id"] == profile_id:
            return profile
    raise HTTPException(status_code=404, detail={"error": "共享渠道不存在或已停用"})


async def _forward_managed(
    url: str, method: str, body: bytes, headers: dict[str, str], *, stream: bool = False,
) -> Response:
    session = requests.AsyncSession()
    try:
        response = await session.request(
            method, url, data=body or None, headers=headers, timeout=(15, 600),
            verify=True, allow_redirects=False, stream=stream,
        )
    except Exception as exc:
        await session.close()
        raise HTTPException(status_code=502, detail={"error": "共享上游请求失败"}) from exc
    except BaseException:
        await session.close()
        raise
    content_type = response.headers.get("content-type") or "application/json"
    if stream and response.ok and "text/event-stream" in content_type.lower():
        async def chunks():
            try:
                async for chunk in response.aiter_content():
                    yield chunk
            finally:
                with CancelScope(shield=True):
                    try:
                        await response.aclose()
                    finally:
                        await session.close()

        return StreamingResponse(chunks(), status_code=response.status_code, headers={
            "Content-Type": content_type, "Cache-Control": "no-store", "X-Accel-Buffering": "no",
        })
    try:
        if 300 <= response.status_code < 400:
            raise HTTPException(status_code=502, detail={"error": "共享渠道暂不支持上游重定向"})
        content = await response.acontent() if stream else response.content
        return Response(content, status_code=response.status_code, headers={"Content-Type": content_type})
    finally:
        await session.close()


_MAX_ANALYTICS_PAYLOAD_BYTES = 32 * 1024 * 1024
_OPENAI_IMAGE_EVENT_TYPES = {"image_generation.completed", "image_edit.completed"}


@dataclass
class _SharedCall:
    member_id: str
    model: str
    kind: CallKind
    started: float = field(default_factory=time.time)
    monotonic_start: float = field(default_factory=time.monotonic)
    event_id: str = field(default_factory=lambda: uuid4().hex)

    async def record(
        self, status: CallStatus, image_count: int | None = None, first_response_ms: int | None = None,
    ) -> None:
        if self.member_id:
            await run_in_threadpool(analytics_service.record_safely, ModelCall(
                event_id=self.event_id,
                member_id=self.member_id,
                model=self.model,
                kind=self.kind,
                called_at=self.started,
                finished_at=time.time(),
                status=status,
                image_count=image_count,
                response_ms=(
                    int((time.monotonic() - self.monotonic_start) * 1000)
                    if status != "cancelled" else None
                ),
                first_response_ms=first_response_ms,
            ))


def _json_object(data: bytes | memoryview) -> dict[str, Any]:
    if len(data) > _MAX_ANALYTICS_PAYLOAD_BYTES:
        return {}
    try:
        parsed = json.loads(bytes(data))
    except (UnicodeError, ValueError, RecursionError):
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _response_image_outputs(payload: dict[str, Any]) -> int | None:
    output = payload.get("output")
    if not isinstance(output, list):
        return None
    return sum(
        1 for item in output if isinstance(item, dict)
        and item.get("type") == "image_generation_call"
        and item.get("status") in (None, "completed")
        and isinstance(item.get("result"), str) and bool(item["result"].strip())
    )


def _terminal_status(payload: dict[str, Any]) -> CallStatus | None:
    status = payload.get("status")
    if payload.get("error") or status == "failed":
        return "failed"
    if status == "completed":
        return "success"
    if status == "incomplete":
        return "partial"
    if status in ("cancelled", "canceled"):
        return "cancelled"
    return None


def _image_batch_status(
    payload: dict[str, Any], count: int | None, status: CallStatus | None = None,
) -> CallStatus | None:
    if count:
        return "partial" if status in ("failed", "partial") or payload.get("failed_requests") else (status or "success")
    if status is None and count == 0:
        return "failed"
    return status


class _SharedSseStats:
    def __init__(self, call: _SharedCall, path: str):
        self.call = call
        self.path = path
        self.line = bytearray()
        self.data = bytearray()
        self.usable = True
        self.status: CallStatus | None = None
        self.images: int | None = None
        self.response_image_keys: set[str | int] = set()
        self.first_response_ms: int | None = None
        self.failed_slots = False
        self.done = False

    def feed(self, chunk: bytes | memoryview | str) -> None:
        if not self.usable:
            return
        raw = chunk.encode("utf-8") if isinstance(chunk, str) else bytes(chunk)
        lines = raw.split(b"\n")
        for index, segment in enumerate(lines):
            if len(self.data) + len(self.line) + len(segment) > _MAX_ANALYTICS_PAYLOAD_BYTES:
                self.usable = False
                self.data.clear()
                self.line.clear()
                return
            self.line.extend(segment)
            if index == len(lines) - 1:
                break
            line = bytes(self.line).removesuffix(b"\r")
            self.line.clear()
            if line.startswith(b"data:"):
                if self.data:
                    self.data.extend(b"\n")
                value = line[5:]
                self.data.extend(value.removeprefix(b" "))
            elif not line and self.data:
                self._event(bytes(self.data))
                self.data.clear()

    def _event(self, data: bytes) -> None:
        if data == b"[DONE]":
            self.done = True
            return
        event = _json_object(data)
        event_type = str(event.get("type") or "")
        response = event.get("response")
        if event.get("error") or event_type == "error":
            self.status = "failed"
        if isinstance(response, dict) and event_type in (
            "response.completed", "response.failed", "response.incomplete", "response.cancelled",
        ):
            self.status = _terminal_status(response) or _terminal_status({"status": event_type[9:]})
            if self.call.kind == "image":
                final_count = _response_image_outputs(response)
                if final_count is not None:
                    self.images = final_count
        amount = 0
        if self.call.kind == "image":
            if event_type in _OPENAI_IMAGE_EVENT_TYPES:
                amount = count_image_outputs([event])
                if amount:
                    self.images = (self.images or 0) + amount
            elif event.get("object") == "image.generation.result":
                amount = count_image_outputs(event.get("data"))
                if amount:
                    self.images = (self.images or 0) + amount
            elif event.get("object") == "image.generation.failed":
                self.failed_slots = True
            elif event_type == "response.output_item.done":
                item = event.get("item")
                amount = _response_image_outputs({"output": [item]}) or 0
                if amount:
                    key = event.get("output_index")
                    if not isinstance(key, int):
                        key = item.get("id")
                    if isinstance(key, (str, int)):
                        self.response_image_keys.add(key)
        has_content = bool(amount)
        if self.call.kind == "text":
            choices = event.get("choices")
            if isinstance(choices, list):
                for item in choices:
                    if not isinstance(item, dict):
                        continue
                    if item.get("finish_reason") is not None and self.status is None:
                        self.status = "failed" if item["finish_reason"] == "error" else "success"
                    delta = item.get("delta")
                    has_content |= isinstance(delta, dict) and bool(delta.get("content"))
            has_content |= event_type == "response.output_text.delta" and bool(event.get("delta"))
        if has_content and self.first_response_ms is None:
            self.first_response_ms = int((time.monotonic() - self.call.monotonic_start) * 1000)

    async def record(self, stopped: CallStatus | None = None) -> None:
        status = stopped or self.status
        images = self.images
        if images is None and self.response_image_keys:
            images = len(self.response_image_keys)
        if not self.usable:
            # Response forwarding is independent of supported analytics frame sizes.
            images = None
            status = stopped or (self.status if self.status in ("failed", "cancelled") else None)
        elif self.call.kind == "image":
            if self.failed_slots and status is None:
                status = "failed"
            if status is None and self.done and images:
                status = "success"
            # OpenAI Images' completed events are definitive even without a [DONE] marker.
            if status is None and self.path.startswith("images/") and images:
                status = "success"
            status = _image_batch_status({"failed_requests": self.failed_slots}, images, status)
        if status:
            await self.call.record(status, images, self.first_response_ms)


async def _observe_shared_response(response: Response, call: _SharedCall, path: str) -> Response:
    if isinstance(response, StreamingResponse):
        stats = _SharedSseStats(call, path)
        stream = response.body_iterator

        async def observed_chunks():
            stopped: CallStatus | None = None
            try:
                async for chunk in stream:
                    stats.feed(chunk)
                    yield chunk
            except (GeneratorExit, get_cancelled_exc_class()):
                stopped = "cancelled"
                raise
            except Exception:
                stopped = "failed"
                raise
            finally:
                with CancelScope(shield=True):
                    try:
                        if close := getattr(stream, "aclose", None):
                            await close()
                    finally:
                        await stats.record(stopped)

        response.body_iterator = observed_chunks()
        return response

    if not 200 <= response.status_code < 300:
        await call.record("failed", 0 if call.kind == "image" else None)
        return response
    payload = _json_object(response.body)
    status = _terminal_status(payload)
    images = None
    if call.kind == "image":
        if path == "responses":
            images = _response_image_outputs(payload)
        elif isinstance(data := payload.get("data"), list):
            valid_images = count_image_outputs(data)
            if valid_images or not data:
                images = valid_images
        status = _image_batch_status(payload, images, status)
    elif status is None and isinstance(payload.get("choices"), list) and payload["choices"]:
        status = "success"
    if status:
        await call.record(status, images)
    return response


async def _openai_request(
    request: Request, profile: dict[str, object], path: str, identity: dict[str, object],
) -> Response:
    body = await request.body()
    content_type = request.headers.get("content-type", "application/json")
    stream = False
    image_tool = None
    if content_type.split(";", 1)[0].strip().lower() == "application/json":
        try:
            payload = json.loads(body)
        except (UnicodeDecodeError, ValueError) as exc:
            raise HTTPException(status_code=400, detail={"error": "请求 JSON 无效"}) from exc
        if not isinstance(payload, dict):
            raise HTTPException(status_code=400, detail={"error": "请求 JSON 必须为对象"})
        model = payload.get("model")
        stream = payload.get("stream") is True
        if path == "responses" and isinstance(tools := payload.get("tools"), list):
            image_tool = next(
                (tool for tool in tools if isinstance(tool, dict) and tool.get("type") == "image_generation"),
                None,
            )
    elif path == "images/edits" and content_type.lower().startswith("multipart/form-data"):
        async with request.form() as form:
            model = form.get("model") if len(form.getlist("model")) == 1 else None
            stream = form.get("stream") == "true"
    else:
        raise HTTPException(status_code=415, detail={"error": "共享渠道不支持此请求格式"})
    if model != _profile_model(profile):
        raise HTTPException(status_code=403, detail={"error": "请求模型与共享配置不匹配"})
    upstream = _upstream_url(str(profile.get("base_url") or "https://api.openai.com/v1"), path)
    member_id = str(identity.get("id") or "").strip()
    call_kind = "image" if path.startswith("images/") or image_tool is not None else "text"
    # The managed profile identifies the top-level request model. A provider's
    # Responses tool can select its own image model and need not report it.
    model_label = _profile_model(profile)
    if image_tool is not None:
        model_label += " · 生图工具"
    call = _SharedCall(member_id, model_label, call_kind)
    try:
        response = await _forward_managed(upstream, "POST", body, {
            "Authorization": f"Bearer {profile['api_key']}",
            "Content-Type": content_type,
            "Accept": "text/event-stream" if stream else "application/json",
        }, stream=stream)
    except HTTPException:
        await call.record("failed", 0 if call.kind == "image" else None)
        raise
    return await _observe_shared_response(response, call, path)


def _fal_endpoints(model: str) -> tuple[str, str, str]:
    path = model.strip("/")
    if not re.fullmatch(r"[a-zA-Z0-9_-]+(?:/[a-zA-Z0-9_-]+)+", path):
        raise HTTPException(status_code=502, detail={"error": "共享 fal 模型配置无效"})
    app = "/".join(path.split("/")[:3 if path.startswith(("workflows/", "comfy/")) else 2])
    if path.endswith("/edit"):
        return path.removesuffix("/edit") + "/text-to-image", path, app
    if path.endswith("/text-to-image"):
        return path, path.removesuffix("/text-to-image") + "/edit", app
    if "gpt-image-2.5/" in path:
        return path + "/text-to-image", path + "/edit", app
    return path, path + "/edit", app


def _fal_ticket(profile: dict[str, object], identity: dict[str, object], request_id: str) -> str:
    scope = json.dumps([profile["id"], _profile_model(profile), identity.get("role"), identity.get("id"), request_id])
    signature = hmac.new(str(config.auth_key).encode(), scope.encode(), hashlib.sha256).hexdigest()
    return f"{request_id}.{signature}"


def _fal_analytics_id(profile: dict[str, object], member_id: str, request_id: str) -> str:
    scope = json.dumps([member_id, profile["id"], request_id], separators=(",", ":"))
    return "fal:" + hashlib.sha256(scope.encode()).hexdigest()


def _fal_image_count(payload: dict[str, Any]) -> int | None:
    images = payload.get("images")
    if isinstance(images, list):
        if not images:
            return 0
        candidates = images
    elif isinstance(payload.get("image"), (dict, str)):
        candidates = [payload["image"]]
    else:
        # An arbitrary top-level URL can point to a video or status page.
        return None

    normalized = [
        {"url": item} if isinstance(item, str) and item.startswith(("http://", "https://", "data:image/")) else item
        for item in candidates
    ]
    count = count_image_outputs(normalized)
    return count if count == len(candidates) else None


def _fal_outcome(operation: str | None, response: Response) -> tuple[CallStatus, int | None] | None:
    if not 200 <= response.status_code < 300:
        # A retryable transport/auth/queue error does not determine the job's outcome.
        return None
    payload = _json_object(response.body)
    status = str(payload.get("status") or "")
    if operation == "/cancel":
        return ("cancelled", 0) if response.status_code == 200 and status == "OK" else None
    if operation == "/status":
        if status in ("CANCELED", "CANCELLED"):
            return "cancelled", 0
        if status == "COMPLETED":
            return ("failed", 0) if payload.get("error") or payload.get("error_type") else ("success", None)
        return None
    count = _fal_image_count(payload)
    if payload.get("error") or payload.get("error_type"):
        return ("partial", count) if count else ("failed", 0)
    if count is not None:
        return ("success", count) if count else ("failed", 0)
    return None


async def _fal_request(request: Request, profile: dict[str, object], identity: dict[str, object]) -> Response:
    generate, edit, app = _fal_endpoints(_profile_model(profile))
    target = urlsplit(request.headers.get("x-fal-target-url", ""))
    if target.scheme != "https" or target.netloc != "queue.fal.run" or target.fragment:
        raise HTTPException(status_code=403, detail={"error": "共享 fal 仅支持已配置的队列操作"})

    method = request.method
    requested_path = target.path.strip("/")
    submitting = method == "POST" and requested_path in {generate, edit} and not target.query
    if submitting:
        path = requested_path
    else:
        match = re.fullmatch(re.escape(app) + r"/requests/([a-zA-Z0-9_-]+)\.([a-f0-9]{64})(/status|/cancel)?", requested_path)
        if not match:
            raise HTTPException(status_code=403, detail={"error": "共享 fal 任务地址无效"})
        request_id, signature, operation = match.groups()
        valid_method = method == ("PUT" if operation == "/cancel" else "GET")
        allowed_query = target.query in {"", "logs=0", "logs=1"} if operation == "/status" else not target.query
        if not valid_method or not allowed_query or not hmac.compare_digest(_fal_ticket(profile, identity, request_id), f"{request_id}.{signature}"):
            raise HTTPException(status_code=403, detail={"error": "共享 fal 任务未授权"})
        path = f"{app}/requests/{request_id}{operation or ''}"
    upstream = f"https://queue.fal.run/{path}" + (f"?{target.query}" if target.query else "")
    headers = {"Authorization": f"Key {profile['api_key']}", "Content-Type": "application/json"}
    base_url = str(profile.get("base_url") or "https://fal.run").strip().rstrip("/")
    if base_url not in {"https://fal.run", "https://queue.fal.run"}:
        parsed = urlsplit(base_url)
        if parsed.scheme not in {"https", "http"} or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment:
            raise HTTPException(status_code=502, detail={"error": "共享 fal 代理地址无效"})
        headers["X-Fal-Target-Url"] = upstream
        upstream = base_url
    member_id = str(identity.get("id") or "").strip()
    call = _SharedCall(member_id, _profile_model(profile), "image") if submitting else None
    try:
        response = await _forward_managed(upstream, method, await request.body(), headers)
    except HTTPException:
        if call:
            await call.record("failed", 0)
        raise

    if not submitting:
        outcome = _fal_outcome(operation, response)
        if member_id and outcome is not None:
            await run_in_threadpool(
                analytics_service.finish_queue_call_safely,
                _fal_analytics_id(profile, member_id, request_id),
                member_id, time.time(), *outcome,
            )
        return response
    if not 200 <= response.status_code < 300:
        if call:
            await call.record("failed", 0)
        return response
    try:
        payload = json.loads(response.body)
        request_id = payload["request_id"]
        if not isinstance(request_id, str) or not re.fullmatch(r"[a-zA-Z0-9_-]+", request_id):
            raise ValueError
    except (ValueError, KeyError, TypeError) as exc:
        raise HTTPException(status_code=502, detail={"error": "共享 fal 未返回有效任务 ID"}) from exc
    if call and member_id:
        await run_in_threadpool(
            analytics_service.submit_queue_call_safely,
            _fal_analytics_id(profile, member_id, request_id),
            member_id, call.model, call.started,
        )
    return JSONResponse({"request_id": _fal_ticket(profile, identity, request_id)}, status_code=response.status_code)


def create_router() -> APIRouter:
    router = APIRouter()

    @router.api_route("/v1/workbench/shared/{profile_id}/fal", methods=["POST", "GET", "PUT"])
    async def managed_fal(profile_id: str, request: Request) -> Response:
        identity = require_identity(request.headers.get("authorization"))
        profile = _managed_profile(profile_id)
        if profile["provider"] != "fal" or profile["role"] != "image":
            raise HTTPException(status_code=404, detail={"error": "共享 fal 渠道不可用"})
        return await _fal_request(request, profile, identity)

    @router.post("/v1/workbench/shared/{profile_id}/{path:path}")
    async def managed_openai(profile_id: str, path: str, request: Request) -> Response:
        identity = require_identity(request.headers.get("authorization"))
        profile = _managed_profile(profile_id)
        allowed = OPENAI_OPERATIONS.get(str(profile["role"]), {})
        if profile["provider"] == "fal" or path not in allowed.values():
            raise HTTPException(status_code=403, detail={"error": "共享渠道不支持该操作"})
        return await _openai_request(request, profile, path, identity)

    @router.post("/api-proxy/images/generations")
    @router.post("/api-proxy/images/edits")
    async def proxy_shared_image(request: Request) -> Response:
        path = request.url.path.rsplit("/", 1)[-1]
        content_type = request.headers.get("content-type", "application/json")
        body = await request.body()
        profile = _find_profile(
            _bearer_token(request.headers.get("authorization")),
            _model_from_body(content_type, body),
        )
        upstream = _upstream_url(str(profile.get("base_url") or ""), f"images/{path}")
        response = await run_in_threadpool(
            _forward_sync,
            upstream,
            body,
            content_type,
            str(profile.get("api_key") or "").strip(),
            request.headers.get("accept", ""),
            request.headers.get("user-agent", ""),
        )
        response_content_type = response.headers.get("content-type") or "application/json"
        return Response(
            content=response.content,
            status_code=response.status_code,
            headers={"Content-Type": response_content_type},
        )

    return router
