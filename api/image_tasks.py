from __future__ import annotations

from fastapi import APIRouter, Header, HTTPException, Query, Request, Response
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field

from api.image_inputs import parse_image_edit_request, read_image_sources
from api.support import require_identity, resolve_image_base_url
from services.content_filter import check_request
from services.image_task_service import image_task_service
from services.log_service import LoggedCall


class ImageGenerationTaskRequest(BaseModel):
    client_task_id: str = Field(..., min_length=1)
    prompt: str = Field(..., min_length=1)
    model: str = "gpt-image-2"
    size: str | None = None
    quality: str = "auto"
    n: int = Field(default=1, ge=1, le=4)


class ResumePollRequest(BaseModel):
    extra_timeout_secs: float = Field(default=30.0, ge=5.0, le=120.0)


def _parse_task_ids(value: str) -> list[str]:
    return [item.strip() for item in value.split(",") if item.strip()]


async def filter_or_log(call: LoggedCall, text: str) -> None:
    try:
        await run_in_threadpool(check_request, text)
    except HTTPException as exc:
        call.log("调用失败", status="failed", error=str(exc.detail))
        raise


def _materialize_local_assets(value: object) -> list[tuple[bytes, str, str]]:
    """把请求里内联的本地素材（含任务服务的 spool 描述符）还原为图片元组。"""
    if not isinstance(value, list):
        return []
    assets: list[tuple[bytes, str, str]] = []
    for item in value:
        if isinstance(item, tuple) and len(item) >= 2 and isinstance(item[0], (bytes, bytearray)):
            filename = str(item[1]) if len(item) > 1 else "image.png"
            mime_type = str(item[2]) if len(item) > 2 else "image/png"
            assets.append((bytes(item[0]), filename, mime_type))
    return assets


def create_router() -> APIRouter:
    router = APIRouter()

    @router.get("/api/image-tasks")
    async def list_image_tasks(
        response: Response,
        ids: str = Query(default=""),
        authorization: str | None = Header(default=None),
    ):
        identity = require_identity(authorization)
        response.headers["Cache-Control"] = "private, no-store"
        return await run_in_threadpool(image_task_service.list_tasks, identity, _parse_task_ids(ids))

    @router.post("/api/image-tasks/generations")
    async def create_generation_task(
        body: ImageGenerationTaskRequest,
        request: Request,
        authorization: str | None = Header(default=None),
    ):
        identity = require_identity(authorization)
        await filter_or_log(LoggedCall(identity, "/api/image-tasks/generations", body.model, "文生图任务", request_text=body.prompt), body.prompt)
        try:
            return await run_in_threadpool(
                image_task_service.submit_generation,
                identity,
                client_task_id=body.client_task_id,
                prompt=body.prompt,
                model=body.model,
                size=body.size,
                quality=body.quality,
                n=body.n,
                base_url=resolve_image_base_url(request),
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail={"error": str(exc)}) from exc

    @router.post("/api/image-tasks/edits")
    async def create_edit_task(
        request: Request,
        authorization: str | None = Header(default=None),
    ):
        identity = require_identity(authorization)
        payload, image_sources, mask_sources, markup_sources = await parse_image_edit_request(request)
        client_task_id = str(payload.get("client_task_id") or "").strip()
        if not client_task_id:
            raise HTTPException(status_code=400, detail={"error": "client_task_id is required"})
        prompt = str(payload["prompt"])
        model = str(payload["model"])
        comments = payload.get("comments") or []
        filter_text = prompt + "\n" + "\n".join(str(item.get("text") or "") for item in comments if isinstance(item, dict))
        await filter_or_log(LoggedCall(identity, "/api/image-tasks/edits", model, "图生图任务", request_text=filter_text), filter_text)
        # 任务服务可能把图片素材 spool 成内部描述符，这里统一还原后再进入任务队列
        images = _materialize_local_assets(payload.get("images")) or await read_image_sources(image_sources)
        masks = _materialize_local_assets(payload.get("mask")) or (await read_image_sources(mask_sources) if mask_sources else None)
        markup_overlays = _materialize_local_assets(payload.get("markup")) or (
            await read_image_sources(markup_sources) if markup_sources else None
        )
        try:
            return await run_in_threadpool(
                image_task_service.submit_edit,
                identity,
                client_task_id=client_task_id,
                prompt=prompt,
                model=model,
                size=payload["size"],
                quality=payload["quality"],
                n=payload["n"],
                base_url=resolve_image_base_url(request),
                images=images,
                masks=masks,
                comments=comments,
                markup_overlays=markup_overlays,
                markup_strokes=payload.get("markup_strokes") or [],
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail={"error": str(exc)}) from exc

    @router.post("/api/image-tasks/{task_id}/resume-poll")
    async def resume_image_poll(
        task_id: str,
        body: ResumePollRequest,
        request: Request,
        authorization: str | None = Header(default=None),
    ):
        identity = require_identity(authorization)
        try:
            return await run_in_threadpool(
                image_task_service.resume_poll,
                identity,
                task_id,
                body.extra_timeout_secs,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail={"error": str(exc)}) from exc

    return router
