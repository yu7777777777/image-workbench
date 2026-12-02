from __future__ import annotations

import asyncio
import io
import json
import re
import uuid
import zipfile
from datetime import datetime
from typing import Any, Literal

from fastapi import APIRouter, Header, HTTPException
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import Response
from pydantic import BaseModel, Field

from services.auth_service import (
    AuthPermissionError,
    AuthReviewConflictError,
    RegistrationDecision,
    auth_service,
    validate_new_auth_key,
)

from api.support import (
    extract_bearer_token,
    require_admin,
    require_identity,
    require_legacy_key_identity,
    require_super_admin,
    sanitize_cpa_pool,
    sanitize_cpa_pools,
    sanitize_sub2api_server,
    sanitize_sub2api_servers,
)
from services.config import config
from services.account_service import account_service
from services.cpa_service import cpa_config, cpa_import_service, list_remote_files
from services.oauth_login_service import OAuthLoginError, oauth_login_service
from services.sub2api_service import (
    list_remote_accounts as sub2api_list_remote_accounts,
    list_remote_groups as sub2api_list_remote_groups,
    sub2api_config,
    sub2api_import_service,
)



class AuthSettingsUpdateRequest(BaseModel):
    registration_enabled: bool


class UserKeyCreateRequest(BaseModel):
    name: str = ""
    username: str | None = None
    password: str | None = None
    role: Literal["admin", "user"] | None = None
    generate_api_key: bool = False


class UserKeyUpdateRequest(BaseModel):
    username: str | None = None
    name: str | None = None
    enabled: bool | None = None
    role: Literal["admin", "user"] | None = None
    password: str | None = None
    key: str | None = None


class RegistrationReviewRequest(BaseModel):
    decision: RegistrationDecision


class ChangeSelfProfileRequest(BaseModel):
    name: str | None = None
    old_password: str | None = None
    new_password: str | None = None
    old_key: str | None = None
    new_key: str | None = None


class AccountCreateRequest(BaseModel):
    tokens: list[str] = Field(default_factory=list)
    accounts: list[dict[str, Any]] = Field(default_factory=list)


class AccountDeleteRequest(BaseModel):
    tokens: list[str] = Field(default_factory=list)


class AccountRefreshRequest(BaseModel):
    access_tokens: list[str] = Field(default_factory=list)


class AccountExportRequest(BaseModel):
    access_tokens: list[str] = Field(default_factory=list)
    format: Literal["json", "zip"] = "json"


class AccountUpdateRequest(BaseModel):
    access_token: str = ""
    type: str | None = None
    status: str | None = None
    quota: int | None = None
    proxy: str | None = None


class CPAPoolCreateRequest(BaseModel):
    name: str = ""
    base_url: str = ""
    secret_key: str = ""


class CPAPoolUpdateRequest(BaseModel):
    name: str | None = None
    base_url: str | None = None
    secret_key: str | None = None


class CPAImportRequest(BaseModel):
    names: list[str] = Field(default_factory=list)


class Sub2APIServerCreateRequest(BaseModel):
    name: str = ""
    base_url: str = ""
    email: str = ""
    password: str = ""
    api_key: str = ""
    group_id: str = ""


class Sub2APIServerUpdateRequest(BaseModel):
    name: str | None = None
    base_url: str | None = None
    email: str | None = None
    password: str | None = None
    api_key: str | None = None
    group_id: str | None = None


class Sub2APIImportRequest(BaseModel):
    account_ids: list[str] = Field(default_factory=list)


class OAuthLoginStartRequest(BaseModel):
    """起始 OAuth 桥。email_hint 可选，仅用于让 OpenAI 登录页预填邮箱。auth_type: 'codex' 或 'platform'。"""
    email_hint: str = ""
    auth_type: str = "codex"


class OAuthLoginFinishRequest(BaseModel):
    """提交 callback。callback 既可以是完整 URL 也可以只填 code。"""
    session_id: str = ""
    callback: str = ""


def _account_payload_token(item: dict[str, Any]) -> str:
    return str(item.get("access_token") or item.get("accessToken") or "").strip()


def _unique_tokens(tokens: list[str]) -> list[str]:
    return list(dict.fromkeys(str(token or "").strip() for token in tokens if str(token or "").strip()))


def _download_timestamp() -> str:
    return datetime.now().strftime("%Y%m%d-%H%M%S")


def _safe_export_name(value: str, fallback: str) -> str:
    clean = re.sub(r"[^A-Za-z0-9._-]+", "-", value.strip()).strip("-._")
    return (clean or fallback)[:80]


def _account_zip_bytes(items: list[dict[str, str]]) -> bytes:
    buf = io.BytesIO()
    used_names: set[str] = set()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as archive:
        for index, item in enumerate(items, start=1):
            raw_name = item.get("email") or item.get("account_id") or f"account-{index:03d}"
            base_name = _safe_export_name(raw_name, f"account-{index:03d}")
            name = base_name
            suffix = 2
            while name in used_names:
                name = f"{base_name}-{suffix}"
                suffix += 1
            used_names.add(name)
            archive.writestr(
                f"{name}.json",
                json.dumps(item, ensure_ascii=False, indent=2) + "\n",
            )
    return buf.getvalue()


def create_router() -> APIRouter:
    router = APIRouter()
    active_refresh_jobs: dict[str | frozenset[str], str] = {}

    @router.get("/api/auth/settings")
    async def get_auth_settings(authorization: str | None = Header(default=None)):
        require_admin(authorization)
        return {"registration_enabled": config.auth_registration_enabled}

    @router.post("/api/auth/settings")
    async def update_auth_settings(
        body: AuthSettingsUpdateRequest,
        authorization: str | None = Header(default=None),
    ):
        require_super_admin(authorization)
        config.auth_registration_enabled = bool(body.registration_enabled)
        return {"registration_enabled": config.auth_registration_enabled}

    @router.get("/api/auth/users")
    async def list_user_keys(authorization: str | None = Header(default=None)):
        require_admin(authorization)
        return {"items": auth_service.list_users()}

    @router.post("/api/auth/users")
    async def create_user_key(body: UserKeyCreateRequest, authorization: str | None = Header(default=None)):
        actor = require_admin(authorization)
        try:
            if body.username is not None or body.password is not None:
                item, raw_key = auth_service.create_user(
                    username=body.username or "",
                    password=body.password or "",
                    name=body.name,
                    role=body.role or "user",
                    generate_api_key=bool(body.generate_api_key),
                    actor=actor,
                )
            else:
                item, raw_key = auth_service.create_key(role="user", name=body.name)
        except AuthPermissionError as exc:
            raise HTTPException(status_code=403, detail={"error": str(exc)}) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail={"error": str(exc)}) from exc
        return {"item": item, "key": raw_key, "items": auth_service.list_users()}

    @router.post("/api/auth/users/{key_id}")
    async def update_user_key(
            key_id: str,
            body: UserKeyUpdateRequest,
            authorization: str | None = Header(default=None),
    ):
        actor = require_admin(authorization)
        updates = {
            key: value
            for key, value in {
                "username": body.username,
                "name": body.name,
                "enabled": body.enabled,
                "role": body.role,
                "password": body.password,
                "key": body.key,
            }.items()
            if value is not None
        }
        if not updates:
            raise HTTPException(status_code=400, detail={"error": "还没有检测到改动，请修改后再保存"})
        try:
            item = auth_service.update_user(key_id, updates, actor=actor)
        except AuthReviewConflictError as exc:
            raise HTTPException(status_code=409, detail={"error": str(exc)}) from exc
        except AuthPermissionError as exc:
            raise HTTPException(status_code=403, detail={"error": str(exc)}) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail={"error": str(exc)}) from exc
        if item is None:
            raise HTTPException(status_code=404, detail={"error": "这个账号不存在，可能已经被删除"})
        return {"item": item, "items": auth_service.list_users()}

    @router.post("/api/auth/users/{key_id}/registration-review")
    async def review_registration(
        key_id: str,
        body: RegistrationReviewRequest,
        authorization: str | None = Header(default=None),
    ):
        actor = require_admin(authorization)
        try:
            item = auth_service.review_registration(key_id, body.decision, actor=actor)
        except AuthPermissionError as exc:
            raise HTTPException(status_code=403, detail={"error": str(exc)}) from exc
        except AuthReviewConflictError as exc:
            raise HTTPException(status_code=409, detail={"error": str(exc)}) from exc
        if item is None:
            raise HTTPException(status_code=404, detail={"error": "这个账号不存在，可能已经被删除"})
        return {"item": item}

    @router.post("/api/auth/users/{key_id}/api-key")
    async def rotate_user_api_key(key_id: str, authorization: str | None = Header(default=None)):
        actor = require_admin(authorization)
        try:
            item, raw_key = auth_service.rotate_api_key(key_id, actor=actor)
        except AuthReviewConflictError as exc:
            raise HTTPException(status_code=409, detail={"error": str(exc)}) from exc
        except AuthPermissionError as exc:
            raise HTTPException(status_code=403, detail={"error": str(exc)}) from exc
        except ValueError as exc:
            raise HTTPException(status_code=404, detail={"error": str(exc)}) from exc
        return {"item": item, "key": raw_key, "items": auth_service.list_users()}

    @router.delete("/api/auth/users/{key_id}/api-key")
    async def revoke_user_api_key(key_id: str, authorization: str | None = Header(default=None)):
        actor = require_admin(authorization)
        try:
            item = auth_service.revoke_api_key(key_id, actor=actor)
        except AuthPermissionError as exc:
            raise HTTPException(status_code=403, detail={"error": str(exc)}) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail={"error": str(exc)}) from exc
        if item is None:
            raise HTTPException(status_code=404, detail={"error": "这个账号不存在，可能已经被删除"})
        return {"item": item, "items": auth_service.list_users()}

    @router.delete("/api/auth/users/{key_id}")
    async def delete_user_key(key_id: str, authorization: str | None = Header(default=None)):
        actor = require_admin(authorization)
        try:
            deleted = auth_service.delete_user(key_id, actor=actor)
        except AuthPermissionError as exc:
            raise HTTPException(status_code=403, detail={"error": str(exc)}) from exc
        if not deleted:
            raise HTTPException(status_code=404, detail={"error": "这个账号不存在，可能已经被删除"})
        return {"items": auth_service.list_users()}

    @router.post("/api/auth/self/api-key")
    async def rotate_self_api_key(authorization: str | None = Header(default=None)):
        identity = require_identity(authorization)
        user_id = str(identity.get("id") or "")
        try:
            item, raw_key = auth_service.rotate_api_key(user_id, actor=identity)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail={"error": str(exc)}) from exc
        return {"item": item, "key": raw_key}

    @router.delete("/api/auth/self/api-key")
    async def revoke_self_api_key(authorization: str | None = Header(default=None)):
        identity = require_identity(authorization)
        user_id = str(identity.get("id") or "")
        try:
            item = auth_service.revoke_api_key(user_id, actor=identity)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail={"error": str(exc)}) from exc
        if item is None:
            raise HTTPException(status_code=404, detail={"error": "账号不存在"})
        return {"item": item}

    @router.post("/api/auth/self/profile")
    async def update_self_profile(
            body: ChangeSelfProfileRequest,
            authorization: str | None = Header(default=None),
    ):
        old_key = (body.old_key or "").strip()
        new_key = (body.new_key or "").strip()
        name = (body.name or "").strip() if body.name is not None else None
        if authorization is None and old_key and new_key and not name and body.new_password is None:
            identity = require_legacy_key_identity(old_key)
            current_token = old_key
        else:
            identity = require_identity(authorization)
            current_token = extract_bearer_token(authorization)
        user_id = str(identity.get("id") or "")

        # 账号密码自助改密 / 改昵称路径
        if body.new_password is not None or (body.new_key is None and name is not None):
            try:
                item = auth_service.update_self_profile(
                    user_id,
                    name=name,
                    old_password=body.old_password,
                    new_password=body.new_password,
                    current_session_token=current_token,
                )
            except ValueError as exc:
                raise HTTPException(status_code=400, detail={"error": str(exc)}) from exc
            if item is None:
                raise HTTPException(status_code=404, detail={"error": "用户账号不存在或已被停用"})
            return {
                "success": True,
                "message": "修改成功",
                "user": item,
            }

        # 兼容旧密钥自助更换路径
        updates: dict[str, object] = {}
        if name:
            updates["name"] = name

        if body.new_key is not None:
            if len(new_key) < 6:
                raise HTTPException(status_code=400, detail={"error": "新密钥长度至少 6 位"})
            if not old_key or old_key != current_token:
                raise HTTPException(status_code=400, detail={"error": "当前旧密钥不匹配，请重新确认当前密钥"})
            try:
                validate_new_auth_key(new_key)
            except ValueError as exc:
                raise HTTPException(status_code=400, detail={"error": str(exc)}) from exc
            updates["key"] = new_key

        if not updates:
            raise HTTPException(status_code=400, detail={"error": "没有检测到任何修改"})

        if user_id == "admin":
            if "name" in updates:
                identity["name"] = str(updates["name"])
            if "key" in updates:
                try:
                    config.auth_key = str(updates["key"])
                except ValueError as exc:
                    raise HTTPException(status_code=400, detail={"error": str(exc)}) from exc
            return {
                "success": True,
                "message": "修改成功",
                "new_key": new_key if new_key else None,
                "user": identity,
            }

        try:
            item = auth_service.update_key(user_id, updates, role="user")
        except ValueError as exc:
            raise HTTPException(status_code=400, detail={"error": str(exc)}) from exc

        if item is None:
            raise HTTPException(status_code=404, detail={"error": "用户账号不存在或已被停用"})

        return {
            "success": True,
            "message": "修改成功",
            "new_key": new_key if new_key else None,
            "user": item,
        }

    @router.get("/api/accounts")
    def get_accounts(
        authorization: str | None = Header(default=None),
        # 保持历史接口默认返回完整账号；管理页需要精简数据时显式传 compact=true。
        compact: bool = False,
        page: int = 1,
        page_size: int = 0,
        search: str = "",
        status: str = "all",
        type: str = "all",
    ):
        require_admin(authorization)
        if page_size > 0:
            result = account_service.get_accounts_paged(
                page=page,
                page_size=page_size,
                search=search,
                status=status,
                account_type=type,
                compact=compact,
            )
            return Response(
                content=json.dumps(result, ensure_ascii=False, separators=(",", ":")),
                media_type="application/json",
                headers={"Cache-Control": "no-store"},
            )
        return Response(
            content=json.dumps({"items": account_service.list_accounts(compact=compact)},
                               ensure_ascii=False, separators=(",", ":")),
            media_type="application/json",
            headers={"Cache-Control": "no-store"},
        )

    @router.post("/api/accounts")
    def create_accounts(body: AccountCreateRequest, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        account_payloads = [item for item in body.accounts if isinstance(item, dict)]
        payload_tokens = [_account_payload_token(item) for item in account_payloads]
        tokens = _unique_tokens([*body.tokens, *payload_tokens])
        if not tokens:
            raise HTTPException(status_code=400, detail={"error": "tokens is required"})
        if account_payloads:
            result = account_service.add_account_items(account_payloads)
            payload_token_set = set(_unique_tokens(payload_tokens))
            extra_tokens = [token for token in tokens if token not in payload_token_set]
            if extra_tokens:
                extra_result = account_service.add_accounts(extra_tokens)
                result["added"] = int(result.get("added") or 0) + int(extra_result.get("added") or 0)
                result["skipped"] = int(result.get("skipped") or 0) + int(extra_result.get("skipped") or 0)
        else:
            result = account_service.add_accounts(tokens)
        refresh_result = account_service.refresh_accounts(tokens)
        return {
            **result,
            "refreshed": refresh_result.get("refreshed", 0),
            "errors": refresh_result.get("errors", []),
            "items": refresh_result.get("items", result.get("items", [])),
        }

    @router.delete("/api/accounts")
    def delete_accounts(body: AccountDeleteRequest, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        tokens = [str(token or "").strip() for token in body.tokens if str(token or "").strip()]
        if not tokens:
            raise HTTPException(status_code=400, detail={"error": "tokens is required"})
        result = account_service.delete_accounts(tokens)
        # 响应瘦身：全量 items 序列化（3 万+ 账号）曾是删除卡顿的主因；
        # 管理页删除后自行 loadAccounts 刷新列表，这里只返回计数。
        return {"removed": result.get("removed", 0), "items": []}

    @router.post("/api/accounts/refresh")
    async def refresh_accounts(body: AccountRefreshRequest, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        access_tokens = [str(token or "").strip() for token in body.access_tokens if str(token or "").strip()]
        all_accounts = not access_tokens
        if not access_tokens:
            access_tokens = await run_in_threadpool(account_service.list_tokens)
        if not access_tokens:
            raise HTTPException(status_code=400, detail={"error": "access_tokens is required"})

        selection = "all" if all_accounts else frozenset(access_tokens)
        if selection in active_refresh_jobs:
            return {"progress_id": active_refresh_jobs[selection]}
        progress_id = str(uuid.uuid4())
        active_refresh_jobs[selection] = progress_id
        account_service.init_refresh_progress(progress_id, len(access_tokens))

        async def _do_refresh():
            try:
                await run_in_threadpool(account_service.refresh_accounts, access_tokens, progress_id, False, include_items=False)
            except Exception as e:
                account_service.finish_refresh_progress(progress_id, error=str(e))
            finally:
                active_refresh_jobs.pop(selection, None)

        asyncio.create_task(_do_refresh())

        return {"progress_id": progress_id}

    @router.get("/api/accounts/refresh/progress/{progress_id}")
    def get_refresh_progress(progress_id: str, authorization: str | None = Header(default=None), compact: bool = False, summary_only: bool = False):
        require_admin(authorization)
        progress = account_service.get_refresh_progress(progress_id)
        if progress is None:
            raise HTTPException(status_code=404, detail={"error": "progress not found"})
        # 用副本组装响应：把全量账号列表写回存储的 progress 会造成缓存污染与内存放大
        payload = dict(progress)
        if payload.get("result"):
            result = dict(payload["result"])
            if summary_only:
                result.pop("items", None)
            elif "items" not in result:
                result["items"] = account_service.list_accounts(compact=compact)
            elif compact:
                result["items"] = [account_service.compact_account(item) for item in result["items"]]
            payload["result"] = result
        return Response(content=json.dumps(payload, ensure_ascii=False, separators=(",", ":")),
                        media_type="application/json", headers={"Cache-Control": "no-store"})

    @router.post("/api/accounts/re-login")
    async def re_login_accounts(body: AccountRefreshRequest, authorization: str | None = Header(default=None)):
        """对选中账号执行密码重新登录流程（密码登录→验证码登录→刷新token）。"""
        require_admin(authorization)
        access_tokens = [str(token or "").strip() for token in body.access_tokens if str(token or "").strip()]
        if not access_tokens:
            raise HTTPException(status_code=400, detail={"error": "access_tokens is required"})

        progress_id = str(uuid.uuid4())

        async def _do_relogin():
            try:
                await run_in_threadpool(account_service.re_login_accounts, access_tokens, progress_id)
            except Exception as e:
                account_service.finish_relogin_progress(progress_id, error=str(e))

        asyncio.create_task(_do_relogin())

        return {"progress_id": progress_id}

    @router.get("/api/accounts/re-login/progress/{progress_id}")
    async def get_relogin_progress(progress_id: str, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        progress = account_service.get_relogin_progress(progress_id)
        if progress is None:
            raise HTTPException(status_code=404, detail={"error": "progress not found"})
        return progress

    @router.post("/api/accounts/export")
    async def export_accounts(body: AccountExportRequest, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        access_tokens = _unique_tokens(body.access_tokens)
        items = account_service.build_export_items(access_tokens)
        if not items:
            raise HTTPException(
                status_code=400,
                detail={"error": "没有可导出的完整账号，需要同时有 access_token、refresh_token 和 id_token"},
            )

        timestamp = _download_timestamp()
        if body.format == "zip":
            content = _account_zip_bytes(items)
            return Response(
                content,
                media_type="application/zip",
                headers={"Content-Disposition": f'attachment; filename="codex-accounts-{timestamp}.zip"'},
            )

        payload: dict[str, str] | list[dict[str, str]] = items[0] if len(items) == 1 else items
        return Response(
            json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
            media_type="application/json",
            headers={"Content-Disposition": f'attachment; filename="codex-accounts-{timestamp}.json"'},
        )

    @router.post("/api/accounts/update")
    async def update_account(body: AccountUpdateRequest, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        access_token = str(body.access_token or "").strip()
        if not access_token:
            raise HTTPException(status_code=400, detail={"error": "access_token is required"})
        updates = {key: value for key, value in {"type": body.type, "status": body.status, "quota": body.quota, "proxy": body.proxy}.items() if value is not None}
        if not updates:
            raise HTTPException(status_code=400, detail={"error": "还没有检测到改动，请修改后再保存"})
        account = account_service.update_account(access_token, updates)
        if account is None:
            raise HTTPException(status_code=404, detail={"error": "account not found"})
        return {"item": account, "items": account_service.list_accounts()}

    @router.post("/api/accounts/oauth/start")
    async def start_oauth_login(
            body: OAuthLoginStartRequest,
            authorization: str | None = Header(default=None),
    ):
        """登记一次 PKCE 会话，返回可让用户浏览器打开的 authorize URL。"""
        require_admin(authorization)
        try:
            return await run_in_threadpool(oauth_login_service.start, body.email_hint, body.auth_type)
        except OAuthLoginError as exc:
            raise HTTPException(status_code=400, detail={"error": str(exc)}) from exc

    @router.post("/api/accounts/oauth/finish")
    async def finish_oauth_login(
            body: OAuthLoginFinishRequest,
            authorization: str | None = Header(default=None),
    ):
        """收用户从浏览器抓回的 callback URL / code，换出 token 三件套并落盘。"""
        require_admin(authorization)
        # 入参日志只记长度与会话 ID 前缀：callback 含授权 code，任何预览片段都可能泄密
        cb_preview = f"<{len(body.callback or '')} chars>"
        sid_preview = (body.session_id or "")[:8]
        print(
            f"[oauth-login] finish called: session_id={sid_preview}..., callback={cb_preview}",
            flush=True,
        )
        try:
            tokens = await run_in_threadpool(oauth_login_service.finish, body.session_id, body.callback)
        except OAuthLoginError as exc:
            print(f"[oauth-login] finish rejected: {exc}", flush=True)
            raise HTTPException(status_code=400, detail={"error": str(exc)}) from exc

        is_codex = tokens.get("auth_type") == "codex"
        payload = {
            "access_token": tokens["access_token"],
            "refresh_token": tokens["refresh_token"],
            "id_token": tokens["id_token"],
            "source_type": "codex" if is_codex else "oauth_login",
            "export_type": "codex" if is_codex else "oauth",
        }
        add_result = await run_in_threadpool(account_service.add_account_items, [payload])
        refresh_result = await run_in_threadpool(
            account_service.refresh_accounts, [tokens["access_token"]]
        )
        return {
            **add_result,
            "refreshed": refresh_result.get("refreshed", 0),
            "errors": refresh_result.get("errors", []),
            "items": refresh_result.get("items", add_result.get("items", [])),
        }

    @router.get("/api/cpa/pools")
    async def list_cpa_pools(authorization: str | None = Header(default=None)):
        require_admin(authorization)
        return {"pools": sanitize_cpa_pools(cpa_config.list_pools())}

    @router.post("/api/cpa/pools")
    async def create_cpa_pool(body: CPAPoolCreateRequest, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        if not body.base_url.strip():
            raise HTTPException(status_code=400, detail={"error": "base_url is required"})
        if not body.secret_key.strip():
            raise HTTPException(status_code=400, detail={"error": "secret_key is required"})
        pool = cpa_config.add_pool(name=body.name, base_url=body.base_url, secret_key=body.secret_key)
        return {"pool": sanitize_cpa_pool(pool), "pools": sanitize_cpa_pools(cpa_config.list_pools())}

    @router.post("/api/cpa/pools/{pool_id}")
    async def update_cpa_pool(pool_id: str, body: CPAPoolUpdateRequest, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        pool = cpa_config.update_pool(pool_id, body.model_dump(exclude_none=True))
        if pool is None:
            raise HTTPException(status_code=404, detail={"error": "pool not found"})
        return {"pool": sanitize_cpa_pool(pool), "pools": sanitize_cpa_pools(cpa_config.list_pools())}

    @router.delete("/api/cpa/pools/{pool_id}")
    async def delete_cpa_pool(pool_id: str, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        if not cpa_config.delete_pool(pool_id):
            raise HTTPException(status_code=404, detail={"error": "pool not found"})
        return {"pools": sanitize_cpa_pools(cpa_config.list_pools())}

    @router.get("/api/cpa/pools/{pool_id}/files")
    async def cpa_pool_files(pool_id: str, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        pool = cpa_config.get_pool(pool_id)
        if pool is None:
            raise HTTPException(status_code=404, detail={"error": "pool not found"})
        return {"pool_id": pool_id, "files": await run_in_threadpool(list_remote_files, pool)}

    @router.post("/api/cpa/pools/{pool_id}/import")
    async def cpa_pool_import(pool_id: str, body: CPAImportRequest, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        pool = cpa_config.get_pool(pool_id)
        if pool is None:
            raise HTTPException(status_code=404, detail={"error": "pool not found"})
        try:
            job = cpa_import_service.start_import(pool, body.names)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail={"error": str(exc)}) from exc
        return {"import_job": job}

    @router.get("/api/cpa/pools/{pool_id}/import")
    async def cpa_pool_import_progress(pool_id: str, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        pool = cpa_config.get_pool(pool_id)
        if pool is None:
            raise HTTPException(status_code=404, detail={"error": "pool not found"})
        return {"import_job": pool.get("import_job")}

    @router.get("/api/sub2api/servers")
    async def list_sub2api_servers(authorization: str | None = Header(default=None)):
        require_admin(authorization)
        return {"servers": sanitize_sub2api_servers(sub2api_config.list_servers())}

    @router.post("/api/sub2api/servers")
    async def create_sub2api_server(body: Sub2APIServerCreateRequest, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        if not body.base_url.strip():
            raise HTTPException(status_code=400, detail={"error": "base_url is required"})
        has_login = body.email.strip() and body.password.strip()
        has_api_key = bool(body.api_key.strip())
        if not has_login and not has_api_key:
            raise HTTPException(status_code=400, detail={"error": "email+password or api_key is required"})
        server = sub2api_config.add_server(
            name=body.name,
            base_url=body.base_url,
            email=body.email,
            password=body.password,
            api_key=body.api_key,
            group_id=body.group_id,
        )
        return {"server": sanitize_sub2api_server(server), "servers": sanitize_sub2api_servers(sub2api_config.list_servers())}

    @router.post("/api/sub2api/servers/{server_id}")
    async def update_sub2api_server(server_id: str, body: Sub2APIServerUpdateRequest, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        server = sub2api_config.update_server(server_id, body.model_dump(exclude_none=True))
        if server is None:
            raise HTTPException(status_code=404, detail={"error": "server not found"})
        return {"server": sanitize_sub2api_server(server), "servers": sanitize_sub2api_servers(sub2api_config.list_servers())}

    @router.delete("/api/sub2api/servers/{server_id}")
    async def delete_sub2api_server(server_id: str, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        if not sub2api_config.delete_server(server_id):
            raise HTTPException(status_code=404, detail={"error": "server not found"})
        return {"servers": sanitize_sub2api_servers(sub2api_config.list_servers())}

    @router.get("/api/sub2api/servers/{server_id}/groups")
    async def sub2api_server_groups(server_id: str, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        server = sub2api_config.get_server(server_id)
        if server is None:
            raise HTTPException(status_code=404, detail={"error": "server not found"})
        try:
            groups = await run_in_threadpool(sub2api_list_remote_groups, server)
        except Exception as exc:
            raise HTTPException(status_code=502, detail={"error": str(exc)}) from exc
        return {"server_id": server_id, "groups": groups}

    @router.get("/api/sub2api/servers/{server_id}/accounts")
    async def sub2api_server_accounts(server_id: str, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        server = sub2api_config.get_server(server_id)
        if server is None:
            raise HTTPException(status_code=404, detail={"error": "server not found"})
        try:
            accounts = await run_in_threadpool(sub2api_list_remote_accounts, server)
        except Exception as exc:
            raise HTTPException(status_code=502, detail={"error": str(exc)}) from exc
        return {"server_id": server_id, "accounts": accounts}

    @router.post("/api/sub2api/servers/{server_id}/import")
    async def sub2api_server_import(server_id: str, body: Sub2APIImportRequest, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        server = sub2api_config.get_server(server_id)
        if server is None:
            raise HTTPException(status_code=404, detail={"error": "server not found"})
        try:
            job = sub2api_import_service.start_import(server, body.account_ids)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail={"error": str(exc)}) from exc
        return {"import_job": job}

    @router.get("/api/sub2api/servers/{server_id}/import")
    async def sub2api_server_import_progress(server_id: str, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        server = sub2api_config.get_server(server_id)
        if server is None:
            raise HTTPException(status_code=404, detail={"error": "server not found"})
        return {"import_job": server.get("import_job")}

    return router
