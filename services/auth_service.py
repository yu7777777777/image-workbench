from __future__ import annotations

import base64
import hashlib
import hmac
import os
import re
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from threading import Lock
from typing import Literal

from services.config import config
from services.storage.base import StorageBackend

AuthRole = Literal["admin", "user"]
RegistrationDecision = Literal["approved", "rejected"]

SUPER_ADMIN_ID = "admin"
SESSION_PREFIX = "sess-"
SESSION_TTL_SECONDS = 30 * 24 * 3600
MAX_SESSIONS_PER_USER = 20
SCRYPT_N = 16384
SCRYPT_R = 8
SCRYPT_P = 1
SCRYPT_DKLEN = 32
USERNAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{2,31}$")


class AuthPermissionError(Exception):
    """操作超出当前账号角色权限时抛出（映射 HTTP 403）。"""


class AuthDisabledError(Exception):
    """账号暂不能登录时抛出（映射 HTTP 403）。"""


class AuthReviewConflictError(Exception):
    """账号当前状态不允许执行此操作（映射 HTTP 409）。"""


def can_use_auth_header(key: str) -> bool:
    return bool(key) and all(" " <= char <= "~" or "\u00a0" <= char <= "\u00ff" for char in key)


def validate_new_auth_key(key: str) -> None:
    if not key or any(not " " <= char <= "~" for char in key):
        raise ValueError("新密钥只能使用可打印的 ASCII 字符，例如英文字母、数字和英文标点")


def validate_username(username: str) -> str:
    candidate = str(username or "").strip()
    if not candidate:
        raise ValueError("请输入用户名")
    if len(candidate) > 64:
        raise ValueError("用户名长度不能超过 64 位")
    if any(ch.isspace() for ch in candidate):
        raise ValueError("用户名不能包含空格")
    return candidate


def validate_password(password: str) -> str:
    value = str(password or "")
    if not value:
        raise ValueError("请输入密码")
    if len(value) > 128:
        raise ValueError("密码长度不能超过 128 位")
    return value


def hash_password(password: str) -> str:
    raw = validate_password(password)
    salt = secrets.token_bytes(16)
    derived = hashlib.scrypt(
        raw.encode("utf-8"),
        salt=salt,
        n=SCRYPT_N,
        r=SCRYPT_R,
        p=SCRYPT_P,
        dklen=SCRYPT_DKLEN,
    )
    salt_b64 = base64.b64encode(salt).decode("ascii")
    dk_b64 = base64.b64encode(derived).decode("ascii")
    return f"scrypt${SCRYPT_N}${SCRYPT_R}${SCRYPT_P}${salt_b64}${dk_b64}"


def verify_password(password: str, encoded: str) -> bool:
    raw = str(password or "")
    stored = str(encoded or "").strip()
    if not raw or not stored:
        return False
    parts = stored.split("$")
    if len(parts) != 6 or parts[0] != "scrypt":
        return False
    try:
        n = int(parts[1])
        r = int(parts[2])
        p = int(parts[3])
        salt = base64.b64decode(parts[4].encode("ascii"), validate=True)
        expected = base64.b64decode(parts[5].encode("ascii"), validate=True)
        if n <= 0 or r <= 0 or p <= 0 or not salt or not expected:
            return False
        derived = hashlib.scrypt(
            raw.encode("utf-8"),
            salt=salt,
            n=n,
            r=r,
            p=p,
            dklen=len(expected),
        )
    except Exception:
        return False
    return hmac.compare_digest(derived, expected)


def _now_utc() -> datetime:
    return datetime.now(timezone.utc)


def _now_iso() -> str:
    return _now_utc().isoformat()


def _parse_iso(value: object) -> datetime | None:
    text = str(value or "").strip()
    if not text:
        return None
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=timezone.utc)
    return parsed


def _hash_key(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _format_key_prefix(raw_key: str) -> str:
    cleaned = str(raw_key or "").strip()
    if not cleaned:
        return ""
    if len(cleaned) >= 12:
        return f"{cleaned[:7]}...{cleaned[-4:]}"
    if len(cleaned) >= 6:
        return f"{cleaned[:4]}..."
    return "已配置"


class AuthService:
    def __init__(self, storage: StorageBackend):
        self.storage = storage
        self._lock = Lock()
        self._items = self._load()
        self._sessions = self._load_sessions()
        self._last_used_flush_at: dict[str, datetime] = {}
        self._session_flush_at: dict[str, datetime] = {}
        self._ensure_env_super_admin()

    @staticmethod
    def _clean(value: object) -> str:
        return str(value or "").strip()

    @staticmethod
    def _default_name(role: object, *, is_super_admin: bool = False) -> str:
        if is_super_admin:
            return "超级管理员"
        return "管理员" if str(role or "").strip().lower() == "admin" else "普通用户"

    def _normalize_item(self, raw: object) -> dict[str, object] | None:
        if not isinstance(raw, dict):
            return None
        item_id = self._clean(raw.get("id")) or uuid.uuid4().hex[:12]
        is_super_admin = item_id == SUPER_ADMIN_ID
        raw_role = self._clean(raw.get("role")).lower()
        if is_super_admin:
            role: AuthRole = "admin"
        elif raw_role in {"admin", "user"}:
            role = "admin" if raw_role == "admin" else "user"
        else:
            return None

        key_hash = self._clean(raw.get("key_hash"))
        password_hash = self._clean(raw.get("password_hash"))
        if not key_hash and not password_hash and not is_super_admin:
            return None

        username = self._clean(raw.get("username"))
        name = self._clean(raw.get("name")) or username or self._default_name(role, is_super_admin=is_super_admin)
        owner_key = self._clean(raw.get("owner_key")) or ("admin:admin" if is_super_admin else f"user:{item_id}")
        created_at = self._clean(raw.get("created_at")) or _now_iso()
        last_login_at = self._clean(raw.get("last_login_at")) or None
        last_used_at = self._clean(raw.get("last_used_at")) or None
        password_updated_at = self._clean(raw.get("password_updated_at")) or None
        key_prefix = self._clean(raw.get("key_prefix"))
        legacy_key_disabled = bool(raw.get("legacy_key_disabled", False))
        review_status = "approved" if is_super_admin else self._clean(raw.get("review_status", "approved"))
        if review_status not in {"pending", "approved", "rejected"}:
            review_status = "rejected"
        return {
            "id": item_id,
            "owner_key": owner_key,
            "username": username,
            "name": name,
            "role": role,
            "is_super_admin": is_super_admin,
            "enabled": review_status == "approved" and (is_super_admin or bool(raw.get("enabled", True))),
            "review_status": review_status,
            "password_hash": password_hash,
            "key_hash": key_hash,
            "key_prefix": key_prefix,
            "legacy_key_disabled": legacy_key_disabled,
            "created_at": created_at,
            "last_login_at": last_login_at,
            "last_used_at": last_used_at,
            "password_updated_at": password_updated_at,
        }

    def _normalize_session(self, raw: object) -> dict[str, object] | None:
        if not isinstance(raw, dict):
            return None
        session_id = self._clean(raw.get("id"))
        token_hash = self._clean(raw.get("token_hash"))
        user_id = self._clean(raw.get("user_id"))
        expires_at = self._clean(raw.get("expires_at"))
        if not session_id or not token_hash or not user_id or not expires_at:
            return None
        parsed_exp = _parse_iso(expires_at)
        if parsed_exp is None or parsed_exp <= _now_utc():
            return None
        created_at = self._clean(raw.get("created_at")) or _now_iso()
        last_seen_at = self._clean(raw.get("last_seen_at")) or created_at
        return {
            "id": session_id,
            "token_hash": token_hash,
            "user_id": user_id,
            "created_at": created_at,
            "expires_at": expires_at,
            "last_seen_at": last_seen_at,
        }

    def _load(self) -> list[dict[str, object]]:
        try:
            items = self.storage.load_auth_keys()
        except Exception:
            return []
        if not isinstance(items, list):
            return []
        return [normalized for item in items if (normalized := self._normalize_item(item)) is not None]

    def _load_sessions(self) -> list[dict[str, object]]:
        try:
            sessions = self.storage.load_auth_sessions()
        except Exception:
            return []
        if not isinstance(sessions, list):
            return []
        return [normalized for item in sessions if (normalized := self._normalize_session(item)) is not None]

    def _save(self) -> None:
        self.storage.save_auth_keys(self._items)

    def _save_sessions(self) -> None:
        self.storage.save_auth_sessions(self._sessions)

    def _reload_locked(self) -> None:
        self._items = self._load()

    def _reload_sessions_locked(self) -> None:
        self._sessions = self._load_sessions()

    def _ensure_env_super_admin(self) -> None:
        env_username = self._clean(os.getenv("CHATGPT2API_ADMIN_USERNAME"))
        env_password = str(os.getenv("CHATGPT2API_ADMIN_PASSWORD") or "")
        if not env_username or not env_password:
            return
        with self._lock:
            self._reload_locked()
            if self._has_super_admin_password_locked():
                return
            try:
                normalized_username = validate_username(env_username)
                password_hash = hash_password(env_password)
            except ValueError:
                return
            if self._has_username_locked(normalized_username, exclude_id=SUPER_ADMIN_ID):
                return
            now = _now_iso()
            existing = self._find_item_locked(SUPER_ADMIN_ID)
            if existing is None:
                self._items.append({
                    "id": SUPER_ADMIN_ID,
                    "owner_key": "admin:admin",
                    "username": normalized_username,
                    "name": "超级管理员",
                    "role": "admin",
                    "is_super_admin": True,
                    "enabled": True,
                    "password_hash": password_hash,
                    "key_hash": "",
                    "key_prefix": "",
                    "legacy_key_disabled": False,
                    "created_at": now,
                    "last_login_at": None,
                    "last_used_at": None,
                    "password_updated_at": now,
                })
            else:
                existing["username"] = normalized_username
                existing["password_hash"] = password_hash
                existing["password_updated_at"] = now
                existing["enabled"] = True
                existing["role"] = "admin"
                existing["is_super_admin"] = True
                existing["owner_key"] = "admin:admin"
            self._save()

    def _has_legacy_admin_key_active(self, item: dict[str, object]) -> bool:
        if not bool(item.get("is_super_admin")):
            return False
        if bool(item.get("legacy_key_disabled", False)):
            return False
        return bool(self._clean(config.auth_key))

    def _public_item(self, item: dict[str, object]) -> dict[str, object]:
        has_personal_key = bool(self._clean(item.get("key_hash")))
        legacy_active = not has_personal_key and self._has_legacy_admin_key_active(item)
        prefix = self._clean(item.get("key_prefix"))
        if not prefix and has_personal_key:
            prefix = "已配置"
        elif not prefix and legacy_active:
            prefix = "默认管理员密钥"
        return {
            "id": item.get("id"),
            "owner_key": item.get("owner_key") or ("admin:admin" if bool(item.get("is_super_admin")) else f"user:{item.get('id')}"),
            "username": self._clean(item.get("username")),
            "name": item.get("name"),
            "role": item.get("role"),
            "is_super_admin": bool(item.get("is_super_admin", False)),
            "enabled": bool(item.get("enabled", True)),
            "review_status": item.get("review_status", "approved"),
            "has_password": bool(self._clean(item.get("password_hash"))),
            "has_api_key": has_personal_key or legacy_active,
            "api_key_prefix": prefix,
            "created_at": item.get("created_at"),
            "last_login_at": item.get("last_login_at"),
            "last_used_at": item.get("last_used_at"),
        }

    def _find_item_locked(self, user_id: str) -> dict[str, object] | None:
        target = self._clean(user_id)
        if not target:
            return None
        for item in self._items:
            if self._clean(item.get("id")) == target:
                return item
        return None

    def _find_item_index_locked(self, user_id: str) -> int:
        target = self._clean(user_id)
        if not target:
            return -1
        for index, item in enumerate(self._items):
            if self._clean(item.get("id")) == target:
                return index
        return -1

    def _has_super_admin_password_locked(self) -> bool:
        item = self._find_item_locked(SUPER_ADMIN_ID)
        return bool(item and self._clean(item.get("username")) and self._clean(item.get("password_hash")))

    def has_super_admin_password(self) -> bool:
        with self._lock:
            self._reload_locked()
            return self._has_super_admin_password_locked()

    def needs_admin_setup(self) -> bool:
        return not self.has_super_admin_password()

    def get_legacy_admin_identity(self, token: str) -> dict[str, object] | None:
        auth_key = self._clean(config.auth_key)
        candidate = self._clean(token)
        if not auth_key or not candidate:
            return None
        if not hmac.compare_digest(candidate.encode("utf-8"), auth_key.encode("utf-8")):
            return None
        with self._lock:
            self._reload_locked()
            admin_item = self._find_item_locked(SUPER_ADMIN_ID)
            if admin_item is not None:
                # 超级管理员一旦主动重置或停用了个人 API Key，就不再接受旧静态 auth-key。
                if self._has_super_admin_password_locked() and bool(admin_item.get("legacy_key_disabled", False)):
                    return None
                return self._public_item(admin_item)
        return {
            "id": SUPER_ADMIN_ID,
            "owner_key": "admin:admin",
            "username": "",
            "name": "管理员",
            "role": "admin",
            "is_super_admin": True,
            "enabled": True,
            "has_password": False,
            "has_api_key": True,
            "api_key_prefix": "默认管理员密钥",
            "created_at": None,
            "last_login_at": None,
            "last_used_at": None,
        }

    def list_keys(self, role: AuthRole | None = None) -> list[dict[str, object]]:
        with self._lock:
            self._reload_locked()
            items = [item for item in self._items if role is None or item.get("role") == role]
            return [self._public_item(item) for item in items]

    def list_users(self, *, include_super_admin: bool = True) -> list[dict[str, object]]:
        with self._lock:
            self._reload_locked()
            items = [
                item for item in self._items
                if include_super_admin or not bool(item.get("is_super_admin"))
            ]
            items.sort(
                key=lambda item: (
                    0 if bool(item.get("is_super_admin")) else (1 if item.get("role") == "admin" else 2),
                    str(item.get("created_at") or ""),
                )
            )
            return [self._public_item(item) for item in items]

    def get_user(self, user_id: str) -> dict[str, object] | None:
        with self._lock:
            self._reload_locked()
            item = self._find_item_locked(user_id)
            if item is None:
                return None
            return self._public_item(item)

    def _has_key_hash_locked(self, key_hash: str, *, exclude_id: str = "") -> bool:
        for item in self._items:
            item_id = self._clean(item.get("id"))
            if exclude_id and item_id == exclude_id:
                continue
            stored_hash = self._clean(item.get("key_hash"))
            if stored_hash and hmac.compare_digest(stored_hash, key_hash):
                return True
        return False

    def _has_username_locked(self, username: str, *, exclude_id: str = "") -> bool:
        candidate = self._clean(username).lower()
        if not candidate:
            return False
        for item in self._items:
            item_id = self._clean(item.get("id"))
            if exclude_id and item_id == exclude_id:
                continue
            if self._clean(item.get("username")).lower() == candidate:
                return True
        return False

    def _build_key_hash_locked(self, raw_key: str, *, exclude_id: str = "") -> tuple[str, str]:
        candidate = self._clean(raw_key)
        if not candidate:
            raise ValueError("请输入新的专用密钥")
        validate_new_auth_key(candidate)
        admin_key = self._clean(config.auth_key)
        if admin_key and exclude_id != SUPER_ADMIN_ID and hmac.compare_digest(candidate.encode("utf-8"), admin_key.encode("utf-8")):
            raise ValueError("这个密钥和管理员密钥冲突了，请换一个新的密钥")
        key_hash = _hash_key(candidate)
        if self._has_key_hash_locked(key_hash, exclude_id=exclude_id):
            raise ValueError("这个专用密钥已经存在，请换一个新的密钥")
        return key_hash, _format_key_prefix(candidate)

    def _generate_unique_api_key_locked(self, *, exclude_id: str = "") -> tuple[str, str, str]:
        while True:
            raw_key = f"sk-{secrets.token_urlsafe(24)}"
            try:
                key_hash, prefix = self._build_key_hash_locked(raw_key, exclude_id=exclude_id)
                return raw_key, key_hash, prefix
            except ValueError:
                continue

    def _has_name_locked(self, name: str, *, role: AuthRole | None = None, exclude_id: str = "") -> bool:
        candidate = self._clean(name)
        if not candidate:
            return False
        for item in self._items:
            item_id = self._clean(item.get("id"))
            if exclude_id and item_id == exclude_id:
                continue
            if role is not None and item.get("role") != role:
                continue
            if self._clean(item.get("name")) == candidate:
                return True
        return False

    def _build_default_name_locked(self, role: AuthRole, *, exclude_id: str = "") -> str:
        base_name = self._default_name(role)
        if not self._has_name_locked(base_name, role=role, exclude_id=exclude_id):
            return base_name
        suffix = 2
        while True:
            candidate = f"{base_name} {suffix}"
            if not self._has_name_locked(candidate, role=role, exclude_id=exclude_id):
                return candidate
            suffix += 1

    def _build_name_locked(self, name: str, *, role: AuthRole, exclude_id: str = "") -> str:
        candidate = self._clean(name)
        if not candidate:
            return self._build_default_name_locked(role, exclude_id=exclude_id)
        if self._has_name_locked(candidate, role=role, exclude_id=exclude_id):
            raise ValueError("这个名称已经在使用中了，换一个更容易区分的名称吧")
        return candidate

    def _prune_sessions_locked(self, now: datetime) -> None:
        fresh: list[dict[str, object]] = []
        for session in self._sessions:
            exp = _parse_iso(session.get("expires_at"))
            if exp is not None and exp > now:
                fresh.append(session)
        self._sessions = fresh

    def _create_session_locked(self, user_id: str) -> str:
        self._reload_sessions_locked()
        now = _now_utc()
        self._prune_sessions_locked(now)
        raw_token = f"{SESSION_PREFIX}{secrets.token_urlsafe(32)}"
        expires_at = (now + timedelta(seconds=SESSION_TTL_SECONDS)).isoformat()
        now_iso = now.isoformat()
        self._sessions.append({
            "id": uuid.uuid4().hex[:12],
            "token_hash": _hash_key(raw_token),
            "user_id": user_id,
            "created_at": now_iso,
            "expires_at": expires_at,
            "last_seen_at": now_iso,
        })
        # 限制单账号最大活跃会话数，避免无界增长。
        user_sessions = [s for s in self._sessions if s.get("user_id") == user_id]
        if len(user_sessions) > MAX_SESSIONS_PER_USER:
            drop_ids = {
                str(s.get("id"))
                for s in sorted(user_sessions, key=lambda s: str(s.get("last_seen_at") or s.get("created_at") or ""))[
                    : len(user_sessions) - MAX_SESSIONS_PER_USER
                ]
            }
            self._sessions = [s for s in self._sessions if str(s.get("id")) not in drop_ids]
        self._save_sessions()
        return raw_token

    def _revoke_user_sessions_locked(self, user_id: str, *, except_token: str = "") -> int:
        self._reload_sessions_locked()
        except_hash = _hash_key(except_token) if except_token else ""
        before = len(self._sessions)
        next_sessions: list[dict[str, object]] = []
        for session in self._sessions:
            if session.get("user_id") != user_id:
                next_sessions.append(session)
                continue
            stored_hash = self._clean(session.get("token_hash"))
            if except_hash and stored_hash and hmac.compare_digest(stored_hash, except_hash):
                next_sessions.append(session)
        self._sessions = next_sessions
        removed = before - len(self._sessions)
        if removed > 0:
            self._save_sessions()
        return removed

    def revoke_session(self, raw_token: str) -> bool:
        candidate = self._clean(raw_token)
        if not candidate or not candidate.startswith(SESSION_PREFIX):
            return False
        candidate_hash = _hash_key(candidate)
        with self._lock:
            self._reload_sessions_locked()
            before = len(self._sessions)
            self._sessions = [
                session
                for session in self._sessions
                if not hmac.compare_digest(self._clean(session.get("token_hash")), candidate_hash)
            ]
            if len(self._sessions) == before:
                return False
            self._save_sessions()
            return True

    def setup_super_admin(
        self,
        *,
        admin_key: str,
        username: str,
        password: str,
        name: str = "",
    ) -> tuple[dict[str, object], str]:
        with self._lock:
            self._reload_locked()
            if self._has_super_admin_password_locked():
                raise ValueError("超级管理员账号已经初始化，请直接使用用户名和密码登录")
            expected_key = self._clean(config.auth_key)
            if expected_key:
                provided_key = self._clean(admin_key)
                if not provided_key or not hmac.compare_digest(provided_key.encode("utf-8"), expected_key.encode("utf-8")):
                    raise ValueError("原管理员密钥不正确，请核对后重试")

            normalized_username = validate_username(username)
            if self._has_username_locked(normalized_username, exclude_id=SUPER_ADMIN_ID):
                raise ValueError("该用户名已被占用，请换一个用户名")
            password_hash = hash_password(password)
            display_name = self._clean(name) or normalized_username
            now = _now_iso()

            idx = self._find_item_index_locked(SUPER_ADMIN_ID)
            if idx >= 0:
                item = dict(self._items[idx])
                item.update({
                    "id": SUPER_ADMIN_ID,
                    "owner_key": "admin:admin",
                    "username": normalized_username,
                    "name": display_name,
                    "role": "admin",
                    "is_super_admin": True,
                    "enabled": True,
                    "password_hash": password_hash,
                    "last_login_at": now,
                    "last_used_at": now,
                    "password_updated_at": now,
                })
                self._items[idx] = item
            else:
                item = {
                    "id": SUPER_ADMIN_ID,
                    "owner_key": "admin:admin",
                    "username": normalized_username,
                    "name": display_name,
                    "role": "admin",
                    "is_super_admin": True,
                    "enabled": True,
                    "password_hash": password_hash,
                    "key_hash": "",
                    "key_prefix": "",
                    "legacy_key_disabled": False,
                    "created_at": now,
                    "last_login_at": now,
                    "last_used_at": now,
                    "password_updated_at": now,
                }
                self._items.append(item)

            self._save()
            session_token = self._create_session_locked(SUPER_ADMIN_ID)
            return self._public_item(item), session_token

    def register_user(self, *, username: str, password: str, name: str = "") -> None:
        with self._lock:
            self._reload_locked()
            normalized_username = validate_username(username)
            if self._has_username_locked(normalized_username):
                raise ValueError("该用户名已被注册，请换一个用户名")
            password_hash = hash_password(password)
            display_name = self._clean(name) or normalized_username
            item_id = uuid.uuid4().hex[:12]
            now = _now_iso()
            item: dict[str, object] = {
                "id": item_id,
                "owner_key": f"user:{item_id}",
                "username": normalized_username,
                "name": display_name,
                "role": "user",
                "is_super_admin": False,
                "enabled": False,
                "review_status": "pending",
                "password_hash": password_hash,
                "key_hash": "",
                "key_prefix": "",
                "legacy_key_disabled": False,
                "created_at": now,
                "last_login_at": None,
                "last_used_at": None,
                "password_updated_at": now,
            }
            self._items.append(item)
            self._save()

    def review_registration(
        self,
        user_id: str,
        decision: RegistrationDecision,
        *,
        actor: dict[str, object],
    ) -> dict[str, object] | None:
        if actor.get("role") != "admin":
            raise AuthPermissionError("需要管理员权限才能审核注册申请")
        with self._lock:
            self._reload_locked()
            item = self._find_item_locked(user_id)
            if item is None:
                return None
            self._assert_can_manage_target(item, actor=actor)
            if item.get("review_status") != "pending":
                raise AuthReviewConflictError("该账号没有待审核的注册申请，请刷新列表")
            item["review_status"] = decision
            item["enabled"] = decision == "approved"
            self._save()
            return self._public_item(item)

    def authenticate_password(self, username: str, password: str) -> tuple[dict[str, object], str] | None:
        candidate_user = self._clean(username).lower()
        if not candidate_user or not password:
            return None
        with self._lock:
            self._reload_locked()
            for index, item in enumerate(self._items):
                if self._clean(item.get("username")).lower() != candidate_user:
                    continue
                stored_pw = self._clean(item.get("password_hash"))
                if not stored_pw or not verify_password(password, stored_pw):
                    return None
                if item.get("review_status") == "pending":
                    raise AuthDisabledError("账号正在等待管理员审核，审核通过后即可登录")
                if item.get("review_status") == "rejected":
                    raise AuthDisabledError("注册申请未通过审核，请联系管理员")
                if not bool(item.get("enabled", True)):
                    raise AuthDisabledError("该账号已被禁用，请联系管理员")
                now = _now_iso()
                next_item = dict(item)
                next_item["last_login_at"] = now
                next_item["last_used_at"] = now
                self._items[index] = next_item
                self._save()
                session_token = self._create_session_locked(str(next_item["id"]))
                return self._public_item(next_item), session_token
        return None

    def authenticate_session(self, raw_token: str) -> dict[str, object] | None:
        candidate = self._clean(raw_token)
        if not candidate or not candidate.startswith(SESSION_PREFIX):
            return None
        candidate_hash = _hash_key(candidate)
        now = _now_utc()
        with self._lock:
            self._reload_sessions_locked()
            self._reload_locked()
            matched_index = -1
            for index, session in enumerate(self._sessions):
                stored_hash = self._clean(session.get("token_hash"))
                if stored_hash and hmac.compare_digest(stored_hash, candidate_hash):
                    exp = _parse_iso(session.get("expires_at"))
                    if exp is not None and exp > now:
                        matched_index = index
                    break
            if matched_index < 0:
                return None

            session = self._sessions[matched_index]
            user_id = self._clean(session.get("user_id"))
            user_index = self._find_item_index_locked(user_id)
            if user_index < 0:
                return None
            user = self._items[user_index]
            if not bool(user.get("enabled", True)):
                return None

            session_id = self._clean(session.get("id"))
            last_flush = self._session_flush_at.get(session_id)
            if last_flush is None or (now - last_flush).total_seconds() >= 60:
                now_iso = now.isoformat()
                next_session = dict(session)
                next_session["last_seen_at"] = now_iso
                self._sessions[matched_index] = next_session
                next_user = dict(user)
                next_user["last_used_at"] = now_iso
                self._items[user_index] = next_user
                try:
                    self._save_sessions()
                    self._save()
                    self._session_flush_at[session_id] = now
                except Exception:
                    pass
                return self._public_item(next_user)
            return self._public_item(user)

    def create_user(
        self,
        *,
        username: str,
        password: str,
        name: str = "",
        role: AuthRole = "user",
        generate_api_key: bool = False,
        actor: dict[str, object] | None = None,
    ) -> tuple[dict[str, object], str | None]:
        target_role: AuthRole = "admin" if role == "admin" else "user"
        if target_role == "admin" and not (actor and bool(actor.get("is_super_admin"))):
            raise AuthPermissionError("只有超级管理员可以创建管理员账号")
        with self._lock:
            self._reload_locked()
            normalized_username = validate_username(username)
            if self._has_username_locked(normalized_username):
                raise ValueError("该用户名已被占用，请换一个用户名")
            password_hash = hash_password(password)
            display_name = self._clean(name) or normalized_username
            item_id = uuid.uuid4().hex[:12]
            raw_key: str | None = None
            key_hash = ""
            key_prefix = ""
            if generate_api_key:
                raw_key, key_hash, key_prefix = self._generate_unique_api_key_locked()
            now = _now_iso()
            item: dict[str, object] = {
                "id": item_id,
                "owner_key": f"user:{item_id}",
                "username": normalized_username,
                "name": display_name,
                "role": target_role,
                "is_super_admin": False,
                "enabled": True,
                "password_hash": password_hash,
                "key_hash": key_hash,
                "key_prefix": key_prefix,
                "legacy_key_disabled": False,
                "created_at": now,
                "last_login_at": None,
                "last_used_at": None,
                "password_updated_at": now,
            }
            self._items.append(item)
            self._save()
            return self._public_item(item), raw_key

    def _assert_can_manage_target(
        self,
        target: dict[str, object],
        *,
        actor: dict[str, object],
        changing_role: bool = False,
        deleting: bool = False,
        disabling: bool = False,
    ) -> None:
        actor_is_super = bool(actor.get("is_super_admin"))
        target_is_super = bool(target.get("is_super_admin"))
        target_id = self._clean(target.get("id"))
        actor_id = self._clean(actor.get("id"))

        if target_is_super:
            if deleting:
                raise AuthPermissionError("不能删除超级管理员账号")
            if disabling:
                raise AuthPermissionError("不能禁用超级管理员账号")
            if changing_role:
                raise AuthPermissionError("不能修改超级管理员的角色")
            if not actor_is_super:
                raise AuthPermissionError("只有超级管理员可以操作超级管理员账号")
            return

        if deleting and target_id == actor_id:
            raise AuthPermissionError("不能删除当前登录的账号")

        if changing_role and not actor_is_super:
            raise AuthPermissionError("只有超级管理员可以设置或撤销管理员权限")

        if target.get("role") == "admin" and not actor_is_super:
            raise AuthPermissionError("普通管理员不能操作其他管理员账号")

    def update_user(
        self,
        user_id: str,
        updates: dict[str, object],
        *,
        actor: dict[str, object],
    ) -> dict[str, object] | None:
        normalized_id = self._clean(user_id)
        if not normalized_id:
            return None
        with self._lock:
            self._reload_locked()
            index = self._find_item_index_locked(normalized_id)
            if index < 0:
                return None
            current = self._items[index]
            changing_role = "role" in updates and updates.get("role") is not None and updates.get("role") != current.get("role")
            disabling = "enabled" in updates and updates.get("enabled") is False
            self._assert_can_manage_target(
                current,
                actor=actor,
                changing_role=changing_role,
                disabling=disabling,
            )

            if current.get("review_status") != "approved":
                raise AuthReviewConflictError("请先通过注册审核，再修改账号")

            next_item = dict(current)
            revoke_sessions = False

            if "username" in updates and updates.get("username") is not None:
                normalized_username = validate_username(str(updates.get("username") or ""))
                if self._has_username_locked(normalized_username, exclude_id=normalized_id):
                    raise ValueError("该用户名已被占用，请换一个用户名")
                next_item["username"] = normalized_username

            if "name" in updates and updates.get("name") is not None:
                candidate_name = self._clean(updates.get("name"))
                if not candidate_name:
                    raise ValueError("显示名称不能为空")
                next_item["name"] = candidate_name

            if "role" in updates and updates.get("role") is not None:
                next_role = self._clean(updates.get("role")).lower()
                if next_role not in {"admin", "user"}:
                    raise ValueError("角色只能为 admin 或 user")
                next_item["role"] = next_role

            if "enabled" in updates and updates.get("enabled") is not None:
                next_enabled = bool(updates.get("enabled"))
                next_item["enabled"] = next_enabled
                if not next_enabled:
                    revoke_sessions = True

            if "password" in updates and updates.get("password") is not None:
                next_item["password_hash"] = hash_password(str(updates.get("password") or ""))
                next_item["password_updated_at"] = _now_iso()
                revoke_sessions = True

            if "key" in updates and updates.get("key") is not None:
                key_hash, key_prefix = self._build_key_hash_locked(str(updates.get("key") or ""), exclude_id=normalized_id)
                next_item["key_hash"] = key_hash
                next_item["key_prefix"] = key_prefix
                if bool(next_item.get("is_super_admin")):
                    next_item["legacy_key_disabled"] = True

            self._items[index] = next_item
            self._save()
            if revoke_sessions:
                self._revoke_user_sessions_locked(normalized_id)
            return self._public_item(next_item)

    def delete_user(self, user_id: str, *, actor: dict[str, object]) -> bool:
        normalized_id = self._clean(user_id)
        if not normalized_id:
            return False
        with self._lock:
            self._reload_locked()
            index = self._find_item_index_locked(normalized_id)
            if index < 0:
                return False
            self._assert_can_manage_target(self._items[index], actor=actor, deleting=True)
            self._items.pop(index)
            self._save()
            self._revoke_user_sessions_locked(normalized_id)
            return True

    def _ensure_super_admin_record_locked(self) -> int:
        idx = self._find_item_index_locked(SUPER_ADMIN_ID)
        if idx >= 0:
            return idx
        now = _now_iso()
        self._items.append({
            "id": SUPER_ADMIN_ID,
            "owner_key": "admin:admin",
            "username": "",
            "name": "管理员",
            "role": "admin",
            "is_super_admin": True,
            "enabled": True,
            "password_hash": "",
            "key_hash": "",
            "key_prefix": "",
            "legacy_key_disabled": False,
            "created_at": now,
            "last_login_at": None,
            "last_used_at": None,
            "password_updated_at": None,
        })
        return len(self._items) - 1

    def rotate_api_key(self, user_id: str, *, actor: dict[str, object] | None = None) -> tuple[dict[str, object], str]:
        normalized_id = self._clean(user_id)
        with self._lock:
            self._reload_locked()
            index = self._find_item_index_locked(normalized_id)
            if index < 0 and normalized_id == SUPER_ADMIN_ID:
                index = self._ensure_super_admin_record_locked()
            if index < 0:
                raise ValueError("用户账号不存在")
            target = self._items[index]
            if actor is not None and self._clean(actor.get("id")) != normalized_id:
                self._assert_can_manage_target(target, actor=actor)
            if target.get("review_status", "approved") != "approved":
                raise AuthReviewConflictError("请先通过注册审核，再生成 API Key")
            raw_key, key_hash, key_prefix = self._generate_unique_api_key_locked(exclude_id=normalized_id)
            next_item = dict(target)
            next_item["key_hash"] = key_hash
            next_item["key_prefix"] = key_prefix
            if bool(next_item.get("is_super_admin")):
                next_item["legacy_key_disabled"] = True
            self._items[index] = next_item
            self._save()
            return self._public_item(next_item), raw_key

    def revoke_api_key(self, user_id: str, *, actor: dict[str, object] | None = None) -> dict[str, object] | None:
        normalized_id = self._clean(user_id)
        with self._lock:
            self._reload_locked()
            index = self._find_item_index_locked(normalized_id)
            if index < 0 and normalized_id == SUPER_ADMIN_ID:
                index = self._ensure_super_admin_record_locked()
            if index < 0:
                return None
            target = self._items[index]
            if actor is not None and self._clean(actor.get("id")) != normalized_id:
                self._assert_can_manage_target(target, actor=actor)
            if not self._clean(target.get("password_hash")) and not bool(target.get("is_super_admin")):
                raise ValueError("该旧账号尚未设置登录密码，不能停用唯一密钥，请先设置用户名和密码")
            next_item = dict(target)
            next_item["key_hash"] = ""
            next_item["key_prefix"] = ""
            if bool(next_item.get("is_super_admin")):
                next_item["legacy_key_disabled"] = True
            self._items[index] = next_item
            self._save()
            return self._public_item(next_item)

    def update_self_profile(
        self,
        user_id: str,
        *,
        name: str | None = None,
        old_password: str | None = None,
        new_password: str | None = None,
        current_session_token: str = "",
    ) -> dict[str, object] | None:
        normalized_id = self._clean(user_id)
        with self._lock:
            self._reload_locked()
            index = self._find_item_index_locked(normalized_id)
            if index < 0 and normalized_id == SUPER_ADMIN_ID:
                index = self._ensure_super_admin_record_locked()
            if index < 0:
                return None
            next_item = dict(self._items[index])
            changed = False
            password_changed = False

            if name is not None:
                cleaned_name = self._clean(name)
                if not cleaned_name:
                    raise ValueError("账号名称不能为空")
                next_item["name"] = cleaned_name
                changed = True

            if new_password is not None:
                stored_pw = self._clean(next_item.get("password_hash"))
                if not stored_pw:
                    raise ValueError("当前账号尚未设置密码，请联系管理员设置密码")
                if not old_password or not verify_password(old_password, stored_pw):
                    raise ValueError("当前密码不正确，请重新确认")
                validate_password(new_password)
                if verify_password(new_password, stored_pw):
                    raise ValueError("新密码不能与当前密码相同")
                next_item["password_hash"] = hash_password(new_password)
                next_item["password_updated_at"] = _now_iso()
                changed = True
                password_changed = True

            if not changed:
                raise ValueError("没有检测到任何修改")

            self._items[index] = next_item
            self._save()
            if password_changed:
                self._revoke_user_sessions_locked(normalized_id, except_token=current_session_token)
            return self._public_item(next_item)

    def create_key(self, *, role: AuthRole, name: str = "") -> tuple[dict[str, object], str]:
        with self._lock:
            self._reload_locked()
            normalized_name = self._build_name_locked(name, role=role)
            raw_key, key_hash, key_prefix = self._generate_unique_api_key_locked()
            item_id = uuid.uuid4().hex[:12]
            item: dict[str, object] = {
                "id": item_id,
                "owner_key": f"user:{item_id}",
                "username": "",
                "name": normalized_name,
                "role": role,
                "is_super_admin": False,
                "enabled": True,
                "password_hash": "",
                "key_hash": key_hash,
                "key_prefix": key_prefix,
                "legacy_key_disabled": False,
                "created_at": _now_iso(),
                "last_login_at": None,
                "last_used_at": None,
                "password_updated_at": None,
            }
            self._items.append(item)
            self._save()
            return self._public_item(item), raw_key

    def update_key(
        self,
        key_id: str,
        updates: dict[str, object],
        *,
        role: AuthRole | None = None,
    ) -> dict[str, object] | None:
        normalized_id = self._clean(key_id)
        if not normalized_id:
            return None
        with self._lock:
            self._reload_locked()
            for index, item in enumerate(self._items):
                if item.get("id") != normalized_id:
                    continue
                if role is not None and item.get("role") != role:
                    return None
                next_item = dict(item)
                next_role: AuthRole = "admin" if str(next_item.get("role") or "").strip().lower() == "admin" else "user"
                if "name" in updates and updates.get("name") is not None:
                    next_item["name"] = self._build_name_locked(
                        str(updates.get("name") or ""),
                        role=next_role,
                        exclude_id=normalized_id,
                    )
                if "enabled" in updates and updates.get("enabled") is not None:
                    next_item["enabled"] = bool(updates.get("enabled"))
                if "key" in updates and updates.get("key") is not None:
                    key_hash, key_prefix = self._build_key_hash_locked(str(updates.get("key") or ""), exclude_id=normalized_id)
                    next_item["key_hash"] = key_hash
                    next_item["key_prefix"] = key_prefix
                self._items[index] = next_item
                self._save()
                if "enabled" in updates and updates.get("enabled") is False:
                    self._revoke_user_sessions_locked(normalized_id)
                return self._public_item(next_item)
        return None

    def delete_key(self, key_id: str, *, role: AuthRole | None = None) -> bool:
        normalized_id = self._clean(key_id)
        if not normalized_id or normalized_id == SUPER_ADMIN_ID:
            return False
        with self._lock:
            self._reload_locked()
            before = len(self._items)
            self._items = [
                item
                for item in self._items
                if not (item.get("id") == normalized_id and (role is None or item.get("role") == role))
            ]
            if len(self._items) == before:
                return False
            self._save()
            self._revoke_user_sessions_locked(normalized_id)
            return True

    def authenticate(self, raw_key: str) -> dict[str, object] | None:
        candidate = self._clean(raw_key)
        if not candidate:
            return None
        candidate_hash = _hash_key(candidate)
        with self._lock:
            self._reload_locked()
            for index, item in enumerate(self._items):
                if not bool(item.get("enabled", True)):
                    continue
                stored_hash = self._clean(item.get("key_hash"))
                if not stored_hash or not hmac.compare_digest(stored_hash, candidate_hash):
                    continue
                next_item = dict(item)
                now = _now_utc()
                next_item["last_used_at"] = now.isoformat()
                self._items[index] = next_item
                item_id = self._clean(next_item.get("id"))
                last_flush_at = self._last_used_flush_at.get(item_id)
                if last_flush_at is None or (now - last_flush_at).total_seconds() >= 60:
                    try:
                        self._save()
                        self._last_used_flush_at[item_id] = now
                    except Exception:
                        pass
                return self._public_item(next_item)
        return None


auth_service = AuthService(config.get_storage_backend())
