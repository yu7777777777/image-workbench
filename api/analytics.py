from __future__ import annotations

from datetime import datetime, timezone
from typing import Annotated, Literal

from fastapi import APIRouter, Header, HTTPException, Query, Response
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, ConfigDict, Field, model_validator

from api.support import require_admin, require_identity
from services.account_service import account_service
from services.analytics_service import analytics_service
from services.auth_service import auth_service
from services.config import DATA_DIR, config
from services.direct_usage_service import DirectUsageService
from services.log_service import log_service


Days = Annotated[int, Query(ge=1, le=90)]
direct_usage = DirectUsageService(DATA_DIR / "analytics.db")


class BrowserImageCall(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=12, max_length=64, pattern=r"^[a-z0-9-]+$")
    provider: Literal["openai", "fal", "custom"]
    status: Literal["success", "partial", "failed", "cancelled"]
    images: int = Field(ge=0, le=100, strict=True)

    @model_validator(mode="after")
    def match_image_count(self) -> BrowserImageCall:
        if (self.images > 0) != (self.status in {"success", "partial"}):
            raise ValueError("图片数量与调用结果不符")
        return self


def _member_id(authorization: str | None) -> str:
    identity = require_identity(authorization)
    member_id = str(identity.get("id") or "").strip()
    if not member_id:
        raise HTTPException(status_code=401, detail={"error": "登录身份无效"})
    return member_id


def _members_with_admin(admin: dict[str, object]) -> list[dict[str, object]]:
    users = auth_service.list_users()
    if not any(user.get("id") == "admin" for user in users):
        # The built-in admin can exist before a legacy installation persists its member row.
        legacy = admin if admin.get("id") == "admin" else auth_service.get_legacy_admin_identity(config.auth_key)
        if legacy:
            users.append(legacy)
    return users


def _pool_analysis() -> dict:
    now = datetime.now(timezone.utc)
    snapshot = account_service.get_pool_analysis(now)
    return {
        **snapshot,
        "as_of": now.isoformat(),
        "auto_remove_invalid_enabled": config.auto_remove_invalid_accounts,
        "auto_remove_limited_enabled": config.auto_remove_rate_limited_accounts,
        "auto_removals": log_service.count_account_auto_removals(now, tuple(snapshot["recent_used"])),
    }


def _site_overview(admin: dict[str, object]) -> dict[str, object]:
    return {
        **analytics_service.overview(_members_with_admin(admin)),
        "account_pool": account_service.get_pool_status(),
    }


def create_router() -> APIRouter:
    router = APIRouter(prefix="/api/analytics")

    @router.get("/overview")
    async def overview(response: Response, authorization: str | None = Header(default=None)):
        admin = require_admin(authorization)
        response.headers["Cache-Control"] = "private, no-store"
        return await run_in_threadpool(_site_overview, admin)

    @router.get("/models")
    async def models(response: Response, days: Days = 7, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        response.headers["Cache-Control"] = "private, no-store"
        return await run_in_threadpool(analytics_service.models, days)

    @router.get("/members")
    async def members(response: Response, authorization: str | None = Header(default=None)):
        admin = require_admin(authorization)
        response.headers["Cache-Control"] = "private, no-store"
        return await run_in_threadpool(lambda: analytics_service.members(_members_with_admin(admin)))

    @router.get("/accounts")
    async def accounts(response: Response, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        response.headers["Cache-Control"] = "private, no-store"
        return await run_in_threadpool(_pool_analysis)

    @router.get("/me")
    async def me(response: Response, days: Days = 7, authorization: str | None = Header(default=None)):
        member_id = _member_id(authorization)
        response.headers["Cache-Control"] = "private, no-store"
        def summarize():
            result = analytics_service.me(member_id, days)
            return {**result, "browser_image_usage": direct_usage.summarize(member_id, days)}
        return await run_in_threadpool(summarize)

    @router.post("/me/browser-image-calls", status_code=204)
    async def report_browser_image(body: BrowserImageCall, authorization: str | None = Header(default=None)):
        member_id = _member_id(authorization)
        await run_in_threadpool(direct_usage.record, member_id, body.id, body.provider, body.status, body.images)
        return Response(status_code=204, headers={"Cache-Control": "private, no-store"})

    return router
