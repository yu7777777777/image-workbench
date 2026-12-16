from __future__ import annotations

import base64
import binascii
import http.client
import io
import json
import os
import re
import ssl
import threading
import time
from pathlib import Path

from fastapi import APIRouter, Header, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse
from PIL import Image

from api.support import SESSION_PREFIX, extract_bearer_token, require_super_admin

SECRET_FILE = Path("/run/secrets/workbench_official_openai_key")
HOST = "api.openai.com"
PATH = "/v1/images/generations"
LOOPBACK_HOSTS = frozenset({"127.0.0.1:3000", "localhost:3000"})
LOOPBACK_ORIGINS = frozenset("http://" + host for host in LOOPBACK_HOSTS)
MAX_REQUEST_BYTES = 8192
MAX_PROVIDER_BYTES = 8 * 1024 * 1024
NO_STORE = {"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"}


class ProviderUnavailable(Exception):
    pass


def _load_server_key() -> str | None:
    if os.getenv("WORKBENCH_OFFICIAL_IMAGE_DEMO") != "true":
        return None
    try:
        if not SECRET_FILE.is_file():
            return None
        with SECRET_FILE.open("rb") as handle:
            raw = handle.read(514)
            if len(raw) > 513:
                return None
            candidate = raw.strip().decode("ascii")
    except (OSError, UnicodeError):
        return None
    if not re.fullmatch(r"sk-[A-Za-z0-9_-]{16,509}", candidate):
        return None
    return candidate


def _require_local_staff(request: Request, authorization: str | None, *, submit: bool) -> None:
    # Never use a member/provider API key or the raw bootstrap key for this paid operation.
    if not extract_bearer_token(authorization).startswith(SESSION_PREFIX):
        raise HTTPException(status_code=401, detail="需要已登录的超级管理员会话。")
    require_super_admin(authorization)
    host = request.headers.get("host", "")
    origin = request.headers.get("origin")
    if host not in LOOPBACK_HOSTS or (submit and origin != "http://" + host) or (origin and origin not in LOOPBACK_ORIGINS):
        raise HTTPException(status_code=403, detail="此演示仅接受本机同源调用。")


async def _read_prompt(request: Request) -> str:
    if request.headers.get("content-type", "").split(";", 1)[0].strip().lower() != "application/json":
        raise HTTPException(status_code=415, detail="需要 JSON 请求。")
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > MAX_REQUEST_BYTES:
            raise HTTPException(status_code=413, detail="请求过大。")
        body.extend(chunk)
    try:
        data = json.loads(body)
    except (ValueError, RecursionError):
        raise HTTPException(status_code=400, detail="无效的 JSON。") from None
    if not isinstance(data, dict) or set(data) != {"prompt"} or not isinstance(data["prompt"], str):
        raise HTTPException(status_code=400, detail="仅接收文字提示词。")
    prompt = data["prompt"].strip()
    if not 1 <= len(prompt) <= 1200:
        raise HTTPException(status_code=400, detail="提示词须在 1 至 1200 字符之间。")
    return prompt


def _generate_png(prompt: str, server_key: str) -> bytes:
    # No environment proxy, request-provided URL/header, redirect or retry.
    request_body = json.dumps({
        "model": "gpt-image-2",
        "prompt": prompt,
        "n": 1,
        "size": "1024x1024",
        "quality": "medium",
        "output_format": "png",
        "moderation": "auto",
    }, ensure_ascii=True).encode("utf-8")
    connection = http.client.HTTPSConnection(HOST, port=443, timeout=120, context=ssl.create_default_context())
    try:
        connection.request("POST", PATH, body=request_body, headers={
            "Content-Type": "application/json",
            "Authorization": "Bearer " + server_key,
            "Accept": "application/json",
        })
        result = connection.getresponse()
        if result.status != 200:
            raise ProviderUnavailable()
        raw = result.read(MAX_PROVIDER_BYTES + 1)
        if len(raw) > MAX_PROVIDER_BYTES:
            raise ProviderUnavailable()
        data = json.loads(raw)
        entries = data.get("data") if isinstance(data, dict) else None
        if not isinstance(entries, list) or len(entries) != 1 or not isinstance(entries[0], dict):
            raise ProviderUnavailable()
        encoded = entries[0].get("b64_json")
        if not isinstance(encoded, str) or not encoded:
            raise ProviderUnavailable()
        png = base64.b64decode(encoded, validate=True)
        with Image.open(io.BytesIO(png), formats=["PNG"]) as image:
            if image.format != "PNG" or image.size != (1024, 1024):
                raise ProviderUnavailable()
            image.verify()
        return png
    except (http.client.HTTPException, OSError, ValueError, RecursionError, SyntaxError, binascii.Error, Image.DecompressionBombError):
        # Discard upstream strings, URLs, bodies, and exception text.
        raise ProviderUnavailable() from None
    finally:
        connection.close()


def create_router() -> APIRouter:
    router = APIRouter(prefix="/api/official-images", tags=["local-official-demo"])
    in_flight = threading.Lock()
    last_started = float("-inf")

    @router.get("/capability")
    def capability(request: Request, authorization: str | None = Header(default=None)):
        _require_local_staff(request, authorization, submit=False)
        return JSONResponse({"enabled": _load_server_key() is not None}, headers=NO_STORE)

    @router.post("/generations")
    async def generate(request: Request, authorization: str | None = Header(default=None)):
        nonlocal last_started
        _require_local_staff(request, authorization, submit=True)
        key = _load_server_key()
        if not key:
            raise HTTPException(status_code=503, detail="服务器尚未启用官方生图演示。", headers=NO_STORE)
        prompt = await _read_prompt(request)
        if not in_flight.acquire(blocking=False):
            raise HTTPException(status_code=429, detail="已有演示任务在运行。", headers=NO_STORE)
        try:
            now = time.monotonic()
            if now - last_started < 10:
                raise HTTPException(status_code=429, detail="请稍后再提交。", headers=NO_STORE)
            last_started = now
            png = await run_in_threadpool(_generate_png, prompt, key)
        except ProviderUnavailable:
            raise HTTPException(status_code=502, detail="官方 API 未生成有效图片，请检查服务器配置。", headers=NO_STORE) from None
        finally:
            in_flight.release()
        return Response(png, media_type="image/png", headers=NO_STORE)

    return router
