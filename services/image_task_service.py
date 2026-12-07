from __future__ import annotations

import json
import tempfile
import threading
import time
from collections.abc import Callable
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from uuid import uuid4

from services.config import DATA_DIR, config
from services.content_filter import request_text
from services.analytics_service import (
    AnalyticsService, CallStatus, ImageTimings, ModelCall, analytics_service, count_image_outputs,
)
from services.log_service import LOG_TYPE_CALL, log_service
from services.protocol import openai_v1_image_edit, openai_v1_image_generations
from services.protocol.conversation import public_image_error_message

TASK_STATUS_QUEUED = "queued"
TASK_STATUS_RUNNING = "running"
TASK_STATUS_SUCCESS = "success"
TASK_STATUS_ERROR = "error"

SPOOL_PREFIX = "__spool__"
SPOOL_PATH_KEY = "path"


def _spool_directory() -> Path:
    return Path(DATA_DIR) / "image_task_spool"


def _is_spool_descriptor(value: object) -> bool:
    """判断是否为图片素材 spool 描述符（含 DATA_DIR 下真实文件路径）。

    只认 DATA_DIR/image_task_spool 下的普通文件，避免把请求里的外部路径
    当成内部 spool 读取，也不会因路径不存在而误判。
    """
    if not isinstance(value, dict) or SPOOL_PATH_KEY not in value:
        return False
    raw_path = value.get(SPOOL_PATH_KEY)
    if not isinstance(raw_path, str) or not raw_path:
        return False
    if set(value) - {SPOOL_PATH_KEY, "file_name", "mime_type"}:
        return False
    try:
        candidate = Path(raw_path).resolve()
        spool_root = _spool_directory().resolve()
        if candidate.parent != spool_root:
            return False
    except OSError:
        return False
    return candidate.is_file()


def _spool_payload_assets(payload: dict[str, Any]) -> dict[str, Any]:
    """把载荷中的图片字节元组落盘为 spool 描述符。

    任务载荷会被写入任务状态 JSON（不含图片字节），不能把 bytes 直接放进
    队列载荷：那样既无法 JSON 序列化，也会让任务状态体积暴涨。这里把
    images/mask/markup 的字节写到临时目录，载荷只保留内部路径键，
    执行任务前由 _materialize_payload 还原为原始字节元组。
    """
    spooled = dict(payload)
    for key in ("images", "mask", "markup"):
        items = payload.get(key)
        if not items:
            continue
        descriptors: list[dict[str, str]] = []
        for item in items:
            if isinstance(item, tuple) and len(item) == 3:
                data, filename, mime_type = item
            elif isinstance(item, tuple) and len(item) == 2:
                data, filename = item
                mime_type = "image/png"
            else:
                descriptors = []
                break
            descriptor = _write_spool_file(data, str(filename or "image.png"), str(mime_type or "image/png"))
            if descriptor is None:
                descriptors = []
                break
            descriptors.append(descriptor)
        if descriptors:
            spooled[key] = descriptors
    return spooled


def _write_spool_file(data: bytes, filename: str, mime_type: str) -> dict[str, str] | None:
    directory = _spool_directory()
    try:
        directory.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=directory, prefix="asset-", suffix=".bin", delete=False) as handle:
            handle.write(data)
            path = Path(handle.name)
    except OSError:
        return None
    return {SPOOL_PATH_KEY: str(path), "file_name": filename, "mime_type": mime_type}


def _read_spool_file(descriptor: dict[str, Any]) -> tuple[bytes, str, str]:
    path = Path(str(descriptor[SPOOL_PATH_KEY]))
    data = path.read_bytes()
    return data, str(descriptor.get("file_name") or "image.png"), str(descriptor.get("mime_type") or "image/png")


def _cleanup_spool_descriptors(items: object) -> None:
    if not isinstance(items, list):
        return
    for descriptor in items:
        if not _is_spool_descriptor(descriptor):
            continue
        try:
            Path(str(descriptor[SPOOL_PATH_KEY])).unlink(missing_ok=True)
        except OSError:
            continue



TERMINAL_STATUSES = {TASK_STATUS_SUCCESS, TASK_STATUS_ERROR}
UNFINISHED_STATUSES = {TASK_STATUS_QUEUED, TASK_STATUS_RUNNING}


def _now_iso() -> str:
    return datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m-%d %H:%M:%S")


def _timestamp(value: object) -> float:
    if not isinstance(value, str) or not value.strip():
        return 0.0
    # 任务时间统一按北京时间写入；naive 格式必须显式挂上 +8 时区再取 epoch，
    # 否则容器为 UTC 时会按 UTC 解析，导致保留期提前 8 小时。
    tz = timezone(timedelta(hours=8))
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S.%f", "%Y-%m-%dT%H:%M:%S"):
        try:
            return datetime.strptime(value[:26], fmt).replace(tzinfo=tz).timestamp()
        except ValueError:
            continue
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
    except Exception:
        return 0.0


def _clean(value: object, default: str = "") -> str:
    return str(value or default).strip()


def _owner_id(identity: dict[str, object]) -> str:
    return _clean(identity.get("id")) or "anonymous"


def _task_key(owner_id: str, task_id: str) -> str:
    return f"{owner_id}:{task_id}"


def _collect_image_urls(data: list[Any]) -> list[str]:
    urls: list[str] = []
    for item in data:
        if isinstance(item, dict):
            url = item.get("url")
            if isinstance(url, str) and url:
                urls.append(url)
    return urls


def _public_task(task: dict[str, Any]) -> dict[str, Any]:
    item = {
        "id": task.get("id"),
        "status": task.get("status"),
        "mode": task.get("mode"),
        "model": task.get("model"),
        "size": task.get("size"),
        "quality": task.get("quality"),
        "created_at": task.get("created_at"),
        "updated_at": task.get("updated_at"),
    }
    if task.get("conversation_id"):
        item["conversation_id"] = task.get("conversation_id")
    if task.get("data") is not None:
        item["data"] = task.get("data")
    if task.get("usage") is not None:
        item["usage"] = task.get("usage")
    if task.get("failed_requests"):
        item["failed_requests"] = task["failed_requests"]
    if task.get("error"):
        item["error"] = public_image_error_message(task["error"])
    if task.get("progress"):
        item["progress"] = task.get("progress")
    if task.get("duration_ms") is not None:
        item["duration_ms"] = task.get("duration_ms")
    if task.get("status") in (TASK_STATUS_RUNNING, TASK_STATUS_QUEUED):
        if task.get("status") == TASK_STATUS_RUNNING:
            # RUNNING 状态仅在 started_ts 被设置后（image_stream_resolve_start）才计时
            base_ts = task.get("started_ts")
        else:
            # QUEUED 状态从 created_ts 开始计时（排队等待中）
            base_ts = task.get("created_ts") or task.get("updated_ts")
        if base_ts:
            item["elapsed_secs"] = round(time.time() - base_ts, 1)
    return item


class ImageTaskService:
    def __init__(
        self,
        path: Path,
        *,
        generation_handler: Callable[[dict[str, Any]], dict[str, Any]] = openai_v1_image_generations.handle,
        edit_handler: Callable[[dict[str, Any]], dict[str, Any]] = openai_v1_image_edit.handle,
        retention_days_getter: Callable[[], int] | None = None,
        analytics: AnalyticsService | None = None,
    ):
        self.path = path
        self.analytics = analytics
        self.generation_handler = generation_handler
        self.edit_handler = edit_handler
        self.retention_days_getter = retention_days_getter or (lambda: config.image_retention_days)
        self._lock = threading.RLock()
        self._tasks: dict[str, dict[str, Any]] = {}
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self._lock:
            self._tasks = self._load_locked()
            changed = self._recover_unfinished_locked()
            changed = self._cleanup_locked() or changed
            if changed:
                self._save_locked()

    def submit_generation(
        self,
        identity: dict[str, object],
        *,
        client_task_id: str,
        prompt: str,
        model: str,
        size: str | None,
        quality: str = "auto",
        n: int = 1,
        base_url: str = "",
    ) -> dict[str, Any]:
        payload = {
            "prompt": prompt,
            "model": model,
            "n": n,
            "size": size,
            "quality": quality,
            "response_format": "url",
            "base_url": base_url,
        }
        return self._submit(identity, client_task_id=client_task_id, mode="generate", payload=payload)

    def submit_edit(
        self,
        identity: dict[str, object],
        *,
        client_task_id: str,
        prompt: str,
        model: str,
        size: str | None,
        quality: str = "auto",
        n: int = 1,
        base_url: str = "",
        images: list[tuple[bytes, str, str]] | None = None,
        masks: list[tuple[bytes, str, str]] | None = None,
        comments: list[dict[str, Any]] | None = None,
        markup_overlays: list[tuple[bytes, str, str]] | None = None,
        markup_strokes: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        payload = self._build_edit_payload(
            prompt=prompt,
            model=model,
            size=size,
            quality=quality,
            n=n,
            base_url=base_url,
            images=images,
            masks=masks,
            comments=comments,
            markup_overlays=markup_overlays,
            markup_strokes=markup_strokes,
        )
        return self._submit(identity, client_task_id=client_task_id, mode="edit", payload=payload)

    def _build_edit_payload(
        self,
        *,
        prompt: str,
        model: str,
        size: str | None,
        quality: str,
        n: int,
        base_url: str,
        images: list[tuple[bytes, str, str]] | None,
        masks: list[tuple[bytes, str, str]] | None,
        comments: list[dict[str, Any]] | None = None,
        markup_overlays: list[tuple[bytes, str, str]] | None = None,
        markup_strokes: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        """构造图片编辑任务载荷（含评论/标注笔迹的语义键）。

        markup 键始终存在：无标注覆盖层时为空列表（编辑协议依据它区分
        「无标注」与「标注覆盖层」，因此不能省略该键）；markup_strokes
        与 comments 仅在真正有内容时写入，保持已有测试断言的键形状。
        """
        payload: dict[str, Any] = {
            "prompt": prompt,
            "images": images or [],
            "mask": masks or [],
            "model": model,
            "n": n,
            "size": size,
            "quality": quality,
            "response_format": "url",
            "base_url": base_url,
            "markup": markup_overlays or [],
        }
        if comments:
            payload["comments"] = comments
        if markup_strokes:
            payload["markup_strokes"] = markup_strokes
        return payload

    def list_tasks(self, identity: dict[str, object], task_ids: list[str]) -> dict[str, Any]:
        owner = _owner_id(identity)
        requested_ids = [_clean(task_id) for task_id in task_ids if _clean(task_id)]
        with self._lock:
            if self._cleanup_locked():
                self._save_locked()
            items = []
            missing_ids = []
            for task_id in requested_ids:
                task = self._tasks.get(_task_key(owner, task_id))
                if task is None:
                    missing_ids.append(task_id)
                else:
                    items.append(_public_task(task))
            if not requested_ids:
                items = [
                    _public_task(task)
                    for task in self._tasks.values()
                    if task.get("owner_id") == owner
                ]
                items.sort(key=lambda item: str(item.get("updated_at") or ""), reverse=True)
                missing_ids = []
            return {"items": items, "missing_ids": missing_ids}

    def _submit(
        self,
        identity: dict[str, object],
        *,
        client_task_id: str,
        mode: str,
        payload: dict[str, Any],
    ) -> dict[str, Any]:
        task_id = _clean(client_task_id)
        if not task_id:
            raise ValueError("client_task_id is required")
        owner = _owner_id(identity)
        key = _task_key(owner, task_id)
        now = _now_iso()
        should_start = False
        queue_payload: dict[str, Any] = payload
        with self._lock:
            cleaned = self._cleanup_locked()
            task = self._tasks.get(key)
            if task is not None:
                if cleaned:
                    self._save_locked()
                return _public_task(task)
            task = {
                "id": task_id,
                "owner_id": owner,
                "status": TASK_STATUS_QUEUED,
                "mode": mode,
                "model": _clean(payload.get("model"), "gpt-image-2"),
                "size": _clean(payload.get("size")),
                "quality": _clean(payload.get("quality"), "auto"),
                "created_at": now,
                "updated_at": now,
                "created_ts": time.time(),
            }
            if self.analytics is not None:
                task["analytics_id"] = uuid4().hex
            self._tasks[key] = task
            self._save_locked()
            # 任务载荷会进入任务状态存储，图片字节改由 spool 文件承载
            queue_payload = _spool_payload_assets(payload)
            should_start = True

        if should_start:
            thread = threading.Thread(
                target=self._run_task,
                args=(key, mode, queue_payload, dict(identity), _clean(payload.get("model"), "gpt-image-2")),
                name=f"image-task-{task_id[:16]}",
                daemon=True,
            )
            thread.start()
        return _public_task(task)

    def _run_task(
        self,
        key: str,
        mode: str,
        payload: dict[str, Any],
        identity: dict[str, object],
        model: str,
    ) -> None:
        started = time.time()
        # 载荷里的图片素材是 spool 描述符，执行前还原为真实字节元组
        payload = self._materialize_payload(payload)
        self._update_task(key, status=TASK_STATUS_RUNNING, error="")
        # 创建进度回调，每个步骤完成后更新任务状态
        def progress_callback(step: str) -> None:
            if step == "image_stream_resolve_start":
                self._update_task(key, started_ts=time.time())
            self._update_task(key, progress=step)
        # 将进度回调添加到 payload 中（handler 会提取并传递给 ConversationRequest）
        payload_with_progress = {**payload, "progress_callback": progress_callback}
        image_timings = ImageTimings()
        if self.analytics is not None:
            payload_with_progress["image_timing_callback"] = image_timings.observe
        try:
            handler = self.edit_handler if mode == "edit" else self.generation_handler
            result = handler(payload_with_progress)
            if not isinstance(result, dict):
                raise RuntimeError("image task returned streaming result unexpectedly")
            data = result.get("data")
            account_email = _clean(result.get("_account_email") or result.get("account_email"))
            if not isinstance(data, list) or not data:
                upstream = _clean(result.get("message"))
                if upstream:
                    message = upstream
                else:
                    message = "号池中没有可用账号或所有账号均被限流，请检查号池状态（账号额度、是否被封禁、是否到达生图上限）"
                error = RuntimeError(message)
                if account_email:
                    setattr(error, "account_email", account_email)
                raise error
            usage = result.get("usage")
            duration_ms = int((time.time() - started) * 1000)
            self._update_task(
                key, status=TASK_STATUS_SUCCESS, data=data, usage=usage,
                failed_requests=result.get("failed_requests"), error="", duration_ms=duration_ms,
            )
            image_count = count_image_outputs(data)
            self._record_analytics(
                key,
                status=("partial" if result.get("failed_requests") else "success") if image_count else "failed",
                started=started,
                response_ms=duration_ms,
                image_count=image_count,
                image_timings=image_timings,
            )
            self._log_call(
                identity,
                mode,
                model,
                started,
                "调用完成",
                request_preview=request_text(payload.get("prompt")),
                urls=_collect_image_urls(data),
                account_email=account_email,
            )
        except Exception as exc:
            error_message = str(exc) or "image task failed"
            account_email = _clean(getattr(exc, "account_email", ""))
            conversation_id = _clean(getattr(exc, "conversation_id", ""))
            # 续轮询需要用原账号会话轮询该 conversation，超时异常里带有当时的 token
            account_token = _clean(getattr(exc, "account_token", ""))
            duration_ms = int((time.time() - started) * 1000)
            self._update_task(key, status=TASK_STATUS_ERROR, error=error_message, data=[],
                              duration_ms=duration_ms,
                              **({"conversation_id": conversation_id} if conversation_id else {}),
                              **({"account_token": account_token} if account_token else {}))
            self._record_analytics(key, status="failed", started=started, response_ms=duration_ms)
            self._log_call(
                identity,
                mode,
                model,
                started,
                "调用失败",
                request_preview=request_text(payload.get("prompt")),
                status="failed",
                error=error_message,
                account_email=account_email,
            )
        finally:
            # 素材已物化到内存，spool 文件在任务结束后即可回收
            _cleanup_spool_descriptors(payload.get("images"))
            _cleanup_spool_descriptors(payload.get("mask"))
            _cleanup_spool_descriptors(payload.get("markup"))

    def _record_analytics(
        self,
        key: str,
        *,
        status: CallStatus,
        started: float,
        response_ms: int | None = None,
        image_count: int = 0,
        image_timings: ImageTimings | None = None,
    ) -> None:
        if self.analytics is None:
            return
        finished = time.time()
        with self._lock:
            task = self._tasks.get(key, {})
            event_id = _clean(task.get("analytics_id"))
            member_id = _clean(task.get("owner_id"))
            model = _clean(task.get("model"))
            called_at = task.get("created_ts")
        if not event_id or not member_id:
            return
        duration_ms, samples = image_timings.totals() if image_count and image_timings else (None, 0)
        self.analytics.record_safely(ModelCall(
            event_id=event_id,
            member_id=member_id,
            model=model,
            kind="image",
            called_at=float(called_at) if isinstance(called_at, (int, float)) else started,
            finished_at=finished,
            status=status,
            image_count=image_count,
            response_ms=response_ms,
            image_duration_ms=duration_ms,
            image_time_sample_count=samples,
        ))

    def _materialize_payload(self, payload: dict[str, Any]) -> dict[str, Any]:
        """把载荷中的 spool 描述符还原为 (bytes, filename, mime_type) 元组。"""
        materialized = dict(payload)
        for key in ("images", "mask", "markup"):
            items = payload.get(key)
            if not isinstance(items, list):
                continue
            restored: list[Any] = []
            changed = False
            for item in items:
                if _is_spool_descriptor(item):
                    restored.append(_read_spool_file(item))
                    changed = True
                else:
                    restored.append(item)
            if changed:
                materialized[key] = restored
        return materialized

    def _cleanup_payload_spool(self, payload: dict[str, Any]) -> None:
        """回收载荷对应的 spool 文件（任务完成或失败后调用）。"""
        for key in ("images", "mask", "markup"):
            _cleanup_spool_descriptors(payload.get(key))

    def _log_call(
        self,
        identity: dict[str, object],
        mode: str,
        model: str,
        started: float,
        suffix: str,
        *,
        request_preview: str = "",
        status: str = "success",
        error: str = "",
        urls: list[str] | None = None,
        account_email: str = "",
    ) -> None:
        endpoint = "/v1/images/edits" if mode == "edit" else "/v1/images/generations"
        summary_prefix = "图生图" if mode == "edit" else "文生图"
        detail = {
            "key_id": identity.get("id"),
            "key_name": identity.get("name"),
            "role": identity.get("role"),
            "endpoint": endpoint,
            "model": model,
            "started_at": datetime.fromtimestamp(started, tz=timezone(timedelta(hours=8))).strftime("%Y-%m-%d %H:%M:%S"),
            "ended_at": _now_iso(),
            "duration_ms": int((time.time() - started) * 1000),
            "status": status,
        }
        if request_preview:
            detail["request_text"] = request_preview
        if error:
            detail["error"] = error
        if account_email:
            detail["account_email"] = account_email
        if urls:
            detail["urls"] = list(dict.fromkeys(urls))
        try:
            log_service.add(LOG_TYPE_CALL, f"{summary_prefix}{suffix}", detail)
        except Exception:
            pass

    def _update_task(self, key: str, **updates: Any) -> None:
        with self._lock:
            task = self._tasks.get(key)
            if task is None:
                return
            task.update(updates)
            task["updated_at"] = _now_iso()
            task["updated_ts"] = time.time()
            self._save_locked()

    def _load_locked(self) -> dict[str, dict[str, Any]]:
        if not self.path.exists():
            return {}
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
        except Exception:
            return {}
        raw_items = raw.get("tasks") if isinstance(raw, dict) else raw
        if not isinstance(raw_items, list):
            return {}
        tasks: dict[str, dict[str, Any]] = {}
        for item in raw_items:
            if not isinstance(item, dict):
                continue
            task_id = _clean(item.get("id"))
            owner = _clean(item.get("owner_id"))
            if not task_id or not owner:
                continue
            status = _clean(item.get("status"))
            if status not in {TASK_STATUS_QUEUED, TASK_STATUS_RUNNING, TASK_STATUS_SUCCESS, TASK_STATUS_ERROR}:
                status = TASK_STATUS_ERROR
            task = {
                "id": task_id,
                "owner_id": owner,
                "status": status,
                "mode": "edit" if item.get("mode") == "edit" else "generate",
                "model": _clean(item.get("model"), "gpt-image-2"),
                "size": _clean(item.get("size")),
                "quality": _clean(item.get("quality"), "auto"),
                "created_at": _clean(item.get("created_at"), _now_iso()),
                "updated_at": _clean(item.get("updated_at"), _clean(item.get("created_at"), _now_iso())),
                "created_ts": item.get("created_ts"),
                "updated_ts": item.get("updated_ts"),
                "started_ts": item.get("started_ts"),
                "duration_ms": item.get("duration_ms"),
            }
            data = item.get("data")
            if isinstance(data, list):
                task["data"] = data
            # 续轮询依赖这两个字段，重启后仍需可用（仅存在于服务端任务存档，不对外返回）
            for field in ("conversation_id", "account_token", "analytics_id"):
                value = _clean(item.get(field))
                if value:
                    task[field] = value
            failed_requests = item.get("failed_requests")
            if isinstance(failed_requests, list):
                task["failed_requests"] = failed_requests
            usage = item.get("usage")
            if isinstance(usage, dict):
                task["usage"] = usage
            error = _clean(item.get("error"))
            if error:
                task["error"] = error
            tasks[_task_key(owner, task_id)] = task
        return tasks

    def _save_locked(self) -> None:
        items = sorted(self._tasks.values(), key=lambda item: str(item.get("updated_at") or ""), reverse=True)
        tmp_path = self.path.with_suffix(self.path.suffix + ".tmp")
        tmp_path.write_text(json.dumps({"tasks": items}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        tmp_path.replace(self.path)

    def _recover_unfinished_locked(self) -> bool:
        changed = False
        for task in self._tasks.values():
            if task.get("status") in UNFINISHED_STATUSES:
                task["status"] = TASK_STATUS_ERROR
                task["error"] = "服务已重启，未完成的图片任务已中断"
                task["updated_at"] = _now_iso()
                changed = True
        return changed

    def _cleanup_locked(self) -> bool:
        try:
            retention_days = max(1, int(self.retention_days_getter()))
        except Exception:
            retention_days = 30
        cutoff = time.time() - retention_days * 86400
        removed_keys = [
            key
            for key, task in self._tasks.items()
            if task.get("status") in TERMINAL_STATUSES and _timestamp(task.get("updated_at")) < cutoff
        ]
        for key in removed_keys:
            self._tasks.pop(key, None)
        return bool(removed_keys)

    def resume_poll(
        self,
        identity: dict[str, object],
        task_id: str,
        extra_timeout_secs: float = 30.0,
    ) -> dict[str, Any]:
        """恢复对已超时任务的轮询，额外等待 extra_timeout_secs 秒。"""
        owner = _owner_id(identity)
        key = _task_key(owner, _clean(task_id))
        with self._lock:
            task = self._tasks.get(key)
            if task is None:
                raise ValueError("task not found")
            if task.get("status") != TASK_STATUS_ERROR:
                raise ValueError("task is not in error state")
            error_msg = _clean(task.get("error"))
            if "超时" not in error_msg:
                raise ValueError("task error is not a timeout error")
            conversation_id = _clean(task.get("conversation_id"))
            if not conversation_id:
                raise ValueError("task has no conversation_id")
            # 轮询已有 conversation 必须沿用创建它的账号会话（token 可能已轮转，先解析）
            stored_token = _clean(task.get("account_token"))
            if not stored_token:
                raise ValueError("task has no account token to resume")
            mode = task.get("mode", "generate")
            model = task.get("model", "gpt-image-2")
            # 将任务状态重置为 running
            self._update_task(key, status=TASK_STATUS_RUNNING, error="")

        # 启动新线程继续轮询
        thread = threading.Thread(
            target=self._run_resume_poll,
            args=(key, stored_token, conversation_id, extra_timeout_secs, dict(identity), mode, model),
            name=f"image-resume-{_clean(task_id)[:16]}",
            daemon=True,
        )
        thread.start()
        return _public_task(task)

    def _run_resume_poll(
        self,
        key: str,
        stored_token: str,
        conversation_id: str,
        extra_timeout_secs: float,
        identity: dict[str, object],
        mode: str,
        model: str,
    ) -> None:
        """后台线程：继续轮询已有 conversation_id 的图片结果。"""
        started = time.time()
        backend = None
        try:
            from services.account_service import account_service
            from services.openai_backend_api import OpenAIBackendAPI
            from services.protocol.conversation import format_image_result

            # 任务存档时记录的 access_token 可能已因刷新而轮转，先按别名表解析到当前 token
            resolved_token = account_service.resolve_access_token(stored_token)
            if account_service.get_account(resolved_token) is None:
                raise RuntimeError("任务所用账号已不在号池中，无法继续轮询")
            backend = OpenAIBackendAPI(access_token=resolved_token)
            file_ids, sediment_ids = backend._poll_image_results(
                conversation_id,
                extra_timeout_secs,
            )
            if not file_ids and not sediment_ids:
                raise RuntimeError(
                    f"继续等待 {extra_timeout_secs} 秒后仍未找到图片结果。"
                )

            image_urls = backend.resolve_conversation_image_urls(
                conversation_id, file_ids, sediment_ids, poll=False,
            )
            if not image_urls:
                raise RuntimeError("图片 URL 解析失败")

            image_items = [
                {"b64_json": __import__("base64").b64encode(image_data).decode("ascii")}
                for image_data in backend.download_image_bytes(image_urls)
            ]
            # 获取 task 的原始 prompt（从 _public_task 的 mode 判断）
            with self._lock:
                task = self._tasks.get(key)
                quality = _clean(task.get("quality"), "auto") if task else "auto"
                size = _clean(task.get("size")) if task else None
            data = format_image_result(
                image_items,
                "",  # prompt 已不重要，结果已经拿到了
                "b64_json",
                "",
                int(time.time()),
            )["data"]
            self._update_task(key, status=TASK_STATUS_SUCCESS, data=data, error="", duration_ms=int((time.time() - started) * 1000))
            image_count = count_image_outputs(data)
            self._record_analytics(
                key, status="success" if image_count else "failed", started=started, image_count=image_count,
            )
            self._log_call(
                identity,
                mode,
                model,
                started,
                "调用完成（续轮询）",
                status="success",
                urls=_collect_image_urls(data),
            )
        except Exception as exc:
            error_message = str(exc) or "resume poll failed"
            duration_ms = int((time.time() - started) * 1000)
            self._update_task(key, status=TASK_STATUS_ERROR, error=error_message, data=[], duration_ms=duration_ms)
            self._log_call(
                identity,
                mode,
                model,
                started,
                "调用失败（续轮询）",
                status="failed",
                error=error_message,
            )
        finally:
            if backend is not None:
                backend.close()


image_task_service = ImageTaskService(DATA_DIR / "image_tasks.json", analytics=analytics_service)
