from __future__ import annotations

import hashlib
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api import accounts, support, system
from services.auth_service import AuthService
from services.config import ConfigStore
from services.storage.database_storage import DatabaseStorageBackend
from services.storage.json_storage import JSONStorageBackend

BOOT_ADMIN_KEY = "boot-super-admin-key-123"


def _build_test_app(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    *,
    use_sqlite: bool = False,
):
    monkeypatch.setenv("CHATGPT2API_AUTH_KEY", BOOT_ADMIN_KEY)
    cfg_path = tmp_path / "config.json"
    cfg_path.write_text('{"auth-key": "' + BOOT_ADMIN_KEY + '"}', encoding="utf-8")
    test_config = ConfigStore(cfg_path)
    storage = (
        DatabaseStorageBackend(f"sqlite:///{(tmp_path / 'auth.db').as_posix()}")
        if use_sqlite
        else JSONStorageBackend(tmp_path / "accounts.json")
    )
    service = AuthService(storage)
    monkeypatch.setattr(accounts, "auth_service", service)
    monkeypatch.setattr(accounts, "config", test_config)
    monkeypatch.setattr(support, "auth_service", service)
    monkeypatch.setattr(support, "config", test_config)
    monkeypatch.setattr(system, "config", test_config)
    import services.auth_service as auth_module
    monkeypatch.setattr(auth_module, "config", test_config)

    app = FastAPI()
    app.include_router(accounts.create_router())
    app.include_router(system.create_router("1.16.50-test"))
    return app, service, storage, test_config


def _auth_header(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


@pytest.mark.parametrize("use_sqlite", [False, True])
def test_super_admin_setup_login_logout_and_persistence(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, use_sqlite: bool):
    app, _, storage, _ = _build_test_app(tmp_path, monkeypatch, use_sqlite=use_sqlite)
    with TestClient(app) as client:
        cfg = client.get("/auth/config")
        assert cfg.status_code == 200
        assert cfg.json() == {"registration_enabled": False, "needs_admin_setup": True}

        # Wrong original admin key rejected
        bad_setup = client.post("/auth/setup-admin", json={
            "admin_key": "wrong-key",
            "username": "rootadmin",
            "password": "Password123!",
        })
        assert bad_setup.status_code == 400

        # Valid setup succeeds
        setup = client.post("/auth/setup-admin", json={
            "admin_key": BOOT_ADMIN_KEY,
            "username": "rootadmin",
            "password": "Password123!",
            "name": "主超管",
        })
        assert setup.status_code == 200
        data = setup.json()
        assert data["token"].startswith("sess-")
        assert data["role"] == "admin"
        assert data["is_super_admin"] is True
        assert data["subject_id"] == "admin"
        assert data["owner_key"] == "admin:admin"
        assert data["username"] == "rootadmin"
        assert data["name"] == "主超管"

        # Cannot re-run setup
        dup = client.post("/auth/setup-admin", json={
            "admin_key": BOOT_ADMIN_KEY,
            "username": "another",
            "password": "Password123!",
        })
        assert dup.status_code == 400
        assert client.get("/auth/config").json()["needs_admin_setup"] is False

        # Session survives restart (new AuthService reading same storage)
        fresh_service = AuthService(storage)
        monkeypatch.setattr(support, "auth_service", fresh_service)
        monkeypatch.setattr(accounts, "auth_service", fresh_service)

        me = client.get("/auth/me", headers=_auth_header(data["token"]))
        assert me.status_code == 200
        assert me.json()["username"] == "rootadmin"
        assert me.json()["is_super_admin"] is True

        # Logout revokes session immediately
        out = client.post("/auth/logout", headers=_auth_header(data["token"]))
        assert out.status_code == 200
        assert client.get("/auth/me", headers=_auth_header(data["token"])).status_code == 401

        # Password login (case-insensitive username) issues fresh session
        assert client.post("/auth/login", json={"username": "rootadmin", "password": "wrong"}).status_code == 401
        rel = client.post("/auth/login", json={"username": "RootAdmin", "password": "Password123!"})
        assert rel.status_code == 200
        assert rel.json()["token"].startswith("sess-")
        assert rel.json()["is_super_admin"] is True


@pytest.mark.parametrize("use_sqlite", [False, True])
def test_registration_requires_admin_review(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, use_sqlite: bool):
    app, _, storage, _ = _build_test_app(tmp_path, monkeypatch, use_sqlite=use_sqlite)
    with TestClient(app) as client:
        super_token = client.post("/auth/setup-admin", json={
            "admin_key": BOOT_ADMIN_KEY,
            "username": "superone",
            "password": "SuperPassword1!",
        }).json()["token"]
        super_headers = _auth_header(super_token)
        alice_login = {"username": "alice", "password": "UserPass123"}
        short_login = {"username": "1", "password": "1"}
        assert client.post("/auth/register", json=alice_login).status_code == 403

        for username, role in [("reviewer", "admin"), ("member", "user")]:
            created = client.post("/api/auth/users", headers=super_headers, json={
                "username": username, "password": "UserPass123", "role": role,
            })
            assert created.json()["item"]["review_status"] == "approved"
        reviewer = client.post("/auth/login", json={"username": "reviewer", "password": "UserPass123"})
        member = client.post("/auth/login", json={"username": "member", "password": "UserPass123"})
        reviewer_headers = _auth_header(reviewer.json()["token"])
        member_headers = _auth_header(member.json()["token"])

        assert client.post("/api/auth/settings", headers=super_headers, json={"registration_enabled": True}).status_code == 200
        assert client.get("/auth/config").json()["registration_enabled"] is True
        saved_session_count = len(storage.load_auth_sessions())
        for credentials in (alice_login, short_login):
            submitted = client.post("/auth/register", json={**credentials, "review_status": "approved", "role": "admin"})
            assert submitted.status_code == 202
            assert submitted.json() == {
                "status": "pending", "message": "注册申请已提交，管理员审核通过后即可登录。",
            }
        assert len(storage.load_auth_sessions()) == saved_session_count
        assert client.post("/auth/register", json={**alice_login, "username": "Alice"}).status_code == 400

        fresh_service = AuthService(storage)
        monkeypatch.setattr(accounts, "auth_service", fresh_service)
        monkeypatch.setattr(support, "auth_service", fresh_service)
        items = client.get("/api/auth/users", headers=reviewer_headers).json()["items"]
        by_username = {item["username"]: item for item in items}
        alice, short_user = by_username["alice"], by_username["1"]
        assert alice["review_status"] == "pending"
        assert alice["role"] == "user"
        assert alice["enabled"] is False
        assert alice["has_api_key"] is False
        assert alice["last_login_at"] is None
        alice_url = f"/api/auth/users/{alice['id']}"
        review_url = f"{alice_url}/registration-review"
        decision = {"decision": "approved"}
        assert client.post(review_url, json=decision).status_code == 401
        assert client.post(review_url, headers=member_headers, json=decision).status_code == 403
        assert client.post(alice_url, headers=reviewer_headers, json={"enabled": True}).status_code == 409
        assert client.post(f"{alice_url}/api-key", headers=reviewer_headers).status_code == 409
        assert client.post("/auth/login", json={**alice_login, "password": "wrong"}).status_code == 401
        pending = client.post("/auth/login", json=alice_login)
        assert pending.status_code == 403
        assert "等待管理员审核" in pending.json()["detail"]["error"]
        assert len(storage.load_auth_sessions()) == saved_session_count

        assert client.post("/api/auth/settings", headers=super_headers, json={"registration_enabled": False}).status_code == 200
        assert client.post("/auth/register", json={**alice_login, "username": "bob"}).status_code == 403
        approved = client.post(review_url, headers=reviewer_headers, json=decision)
        assert approved.status_code == 200
        assert approved.json()["item"]["review_status"] == "approved"
        assert approved.json()["item"]["enabled"] is True
        assert client.post(review_url, headers=super_headers, json={"decision": "rejected"}).status_code == 409

        logged_in = client.post("/auth/login", json=alice_login)
        assert logged_in.status_code == 200
        identity = logged_in.json()
        assert identity["owner_key"] == f"user:{alice['id']}"
        alice_headers = _auth_header(identity["token"])
        assert client.get("/auth/me", headers=alice_headers).status_code == 200
        assert client.post("/api/auth/self/api-key", headers=alice_headers).status_code == 200

        short_url = f"/api/auth/users/{short_user['id']}"
        refused = client.post(f"{short_url}/registration-review", headers=super_headers, json={"decision": "rejected"})
        assert refused.status_code == 200
        assert refused.json()["item"]["review_status"] == "rejected"
        assert refused.json()["item"]["enabled"] is False
        assert client.post(short_url, headers=super_headers, json={"enabled": True}).status_code == 409
        assert client.post(f"{short_url}/registration-review", headers=super_headers, json=decision).status_code == 409
        rejected = client.post("/auth/login", json=short_login)
        assert rejected.status_code == 403
        assert "未通过审核" in rejected.json()["detail"]["error"]


def test_role_hierarchy_and_owner_key_stability_on_promotion(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    app, _, _, _ = _build_test_app(tmp_path, monkeypatch, use_sqlite=True)
    with TestClient(app) as client:
        super_token = client.post("/auth/setup-admin", json={
            "admin_key": BOOT_ADMIN_KEY,
            "username": "superboss",
            "password": "SuperPassword1!",
        }).json()["token"]

        # Create two regular users
        u1 = client.post("/api/auth/users", headers=_auth_header(super_token), json={
            "username": "member1",
            "password": "UserPass123",
            "name": "成员一",
        }).json()["item"]
        u2 = client.post("/api/auth/users", headers=_auth_header(super_token), json={
            "username": "member2",
            "password": "UserPass123",
            "name": "成员二",
        }).json()["item"]
        u3 = client.post("/api/auth/users", headers=_auth_header(super_token), json={
            "username": "member3",
            "password": "UserPass123",
            "name": "成员三",
        }).json()["item"]

        orig_owner_key = u1["owner_key"]
        assert orig_owner_key == f"user:{u1['id']}"

        # Super admin promotes member1 & member3 to admin
        promoted = client.post(f"/api/auth/users/{u1['id']}", headers=_auth_header(super_token), json={"role": "admin"})
        assert promoted.status_code == 200
        assert promoted.json()["item"]["role"] == "admin"
        assert promoted.json()["item"]["is_super_admin"] is False
        assert promoted.json()["item"]["owner_key"] == orig_owner_key

        assert client.post(f"/api/auth/users/{u3['id']}", headers=_auth_header(super_token), json={"role": "admin"}).status_code == 200

        # Login as promoted admin member1
        m1_login = client.post("/auth/login", json={"username": "member1", "password": "UserPass123"}).json()
        assert m1_login["role"] == "admin"
        assert m1_login["is_super_admin"] is False
        assert m1_login["owner_key"] == orig_owner_key
        m1_headers = _auth_header(m1_login["token"])

        # Regular admin CAN manage regular user member2
        assert client.post(f"/api/auth/users/{u2['id']}", headers=m1_headers, json={"name": "成员二改名"}).status_code == 200

        # Regular admin CANNOT toggle registration settings
        assert client.post("/api/auth/settings", headers=m1_headers, json={"registration_enabled": True}).status_code == 403
        # Regular admin CANNOT sneak auth_registration_enabled into /api/settings
        settings_res = client.post("/api/settings", headers=m1_headers, json={"auth_registration_enabled": True})
        assert settings_res.status_code == 200
        assert settings_res.json()["config"]["auth_registration_enabled"] is False

        # Regular admin CANNOT promote regular user, create admin, or touch super admin / another admin
        assert client.post(f"/api/auth/users/{u2['id']}", headers=m1_headers, json={"role": "admin"}).status_code == 403
        assert client.post("/api/auth/users", headers=m1_headers, json={"username": "badadmin", "password": "UserPass123", "role": "admin"}).status_code == 403
        assert client.post("/api/auth/users/admin", headers=m1_headers, json={"enabled": False}).status_code == 403
        assert client.delete("/api/auth/users/admin", headers=m1_headers).status_code == 403
        assert client.post(f"/api/auth/users/{u3['id']}", headers=m1_headers, json={"enabled": False}).status_code == 403
        assert client.delete(f"/api/auth/users/{u3['id']}", headers=m1_headers).status_code == 403

        # Super admin CANNOT disable, demote, or delete self
        assert client.post("/api/auth/users/admin", headers=_auth_header(super_token), json={"enabled": False}).status_code == 403
        assert client.post("/api/auth/users/admin", headers=_auth_header(super_token), json={"role": "user"}).status_code == 403
        assert client.delete("/api/auth/users/admin", headers=_auth_header(super_token)).status_code == 403

        # Super admin can demote member1 back to user; owner_key stays identical
        demoted = client.post(f"/api/auth/users/{u1['id']}", headers=_auth_header(super_token), json={"role": "user"})
        assert demoted.status_code == 200
        assert demoted.json()["item"]["role"] == "user"
        assert demoted.json()["item"]["owner_key"] == orig_owner_key
        assert client.get("/api/auth/users", headers=m1_headers).status_code == 403


def test_password_change_reset_disable_and_personal_api_key_lifecycle(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    app, _, _, _ = _build_test_app(tmp_path, monkeypatch, use_sqlite=True)
    with TestClient(app) as client:
        super_token = client.post("/auth/setup-admin", json={
            "admin_key": BOOT_ADMIN_KEY,
            "username": "superboss",
            "password": "SuperPassword1!",
        }).json()["token"]

        created = client.post("/api/auth/users", headers=_auth_header(super_token), json={
            "username": "designer",
            "password": "InitialPass1!",
            "name": "设计师",
        }).json()["item"]

        # Two concurrent browser sessions
        sess1 = client.post("/auth/login", json={"username": "designer", "password": "InitialPass1!"}).json()["token"]
        sess2 = client.post("/auth/login", json={"username": "designer", "password": "InitialPass1!"}).json()["token"]

        # Wrong old password rejected
        assert client.post("/api/auth/self/profile", headers=_auth_header(sess1), json={
            "old_password": "wrong",
            "new_password": "NewPassword2!",
        }).status_code == 400

        # Self password change keeps current session, revokes other session
        changed = client.post("/api/auth/self/profile", headers=_auth_header(sess1), json={
            "old_password": "InitialPass1!",
            "new_password": "NewPassword2!",
        })
        assert changed.status_code == 200
        assert client.get("/auth/me", headers=_auth_header(sess1)).status_code == 200
        assert client.get("/auth/me", headers=_auth_header(sess2)).status_code == 401

        # Self generate & reset & revoke personal API key
        gen1 = client.post("/api/auth/self/api-key", headers=_auth_header(sess1))
        assert gen1.status_code == 200
        key1 = gen1.json()["key"]
        assert key1.startswith("sk-")
        assert client.get("/auth/me", headers=_auth_header(key1)).json()["subject_id"] == created["id"]

        gen2 = client.post("/api/auth/self/api-key", headers=_auth_header(sess1))
        key2 = gen2.json()["key"]
        assert key2 != key1
        assert client.get("/auth/me", headers=_auth_header(key1)).status_code == 401
        assert client.get("/auth/me", headers=_auth_header(key2)).status_code == 200

        rev = client.delete("/api/auth/self/api-key", headers=_auth_header(sess1))
        assert rev.status_code == 200
        assert rev.json()["item"]["has_api_key"] is False
        assert client.get("/auth/me", headers=_auth_header(key2)).status_code == 401
        # Web session still alive after revoking personal API key
        assert client.get("/auth/me", headers=_auth_header(sess1)).status_code == 200

        # Super admin rotates own personal API key -> legacy static BOOT_ADMIN_KEY disabled
        assert client.get("/auth/me", headers=_auth_header(BOOT_ADMIN_KEY)).status_code == 200
        super_api_key = client.post("/api/auth/self/api-key", headers=_auth_header(super_token)).json()["key"]
        assert client.get("/auth/me", headers=_auth_header(super_api_key)).json()["is_super_admin"] is True
        assert client.get("/auth/me", headers=_auth_header(BOOT_ADMIN_KEY)).status_code == 401

        # Admin resets user password -> revokes sess1
        reset = client.post(f"/api/auth/users/{created['id']}", headers=_auth_header(super_token), json={
            "password": "AdminReset3!",
        })
        assert reset.status_code == 200
        assert client.get("/auth/me", headers=_auth_header(sess1)).status_code == 401
        sess3 = client.post("/auth/login", json={"username": "designer", "password": "AdminReset3!"}).json()["token"]

        # Admin disables user -> revokes sess3 & blocks login with 403
        dis = client.post(f"/api/auth/users/{created['id']}", headers=_auth_header(super_token), json={"enabled": False})
        assert dis.status_code == 200
        assert client.get("/auth/me", headers=_auth_header(sess3)).status_code == 401
        assert client.post("/auth/login", json={"username": "designer", "password": "AdminReset3!"}).status_code == 403


def test_legacy_user_migration_and_register_rate_limit(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    app, _, storage, _ = _build_test_app(tmp_path, monkeypatch, use_sqlite=False)
    legacy_key = "sk-legacy-user-ascii-123"
    storage.save_auth_keys([{
        "id": "olduser01",
        "name": "老用户",
        "role": "user",
        "enabled": True,
        "key_hash": hashlib.sha256(legacy_key.encode("utf-8")).hexdigest(),
    }])
    with TestClient(app) as client:
        super_token = client.post("/auth/setup-admin", json={
            "admin_key": BOOT_ADMIN_KEY,
            "username": "superboss",
            "password": "SuperPassword1!",
        }).json()["token"]

        # Legacy API key still works
        assert client.get("/auth/me", headers=_auth_header(legacy_key)).json()["subject_id"] == "olduser01"

        # Admin assigns username & password to legacy user while preserving ID & owner_key
        migrated = client.post("/api/auth/users/olduser01", headers=_auth_header(super_token), json={
            "username": "old_user_01",
            "password": "MigratedPass1!",
        })
        assert migrated.status_code == 200
        item = migrated.json()["item"]
        assert item["id"] == "olduser01"
        assert item["owner_key"] == "user:olduser01"
        assert item["has_password"] is True
        assert item["has_api_key"] is True

        # Both new password login and existing API key work
        login_res = client.post("/auth/login", json={"username": "old_user_01", "password": "MigratedPass1!"})
        assert login_res.status_code == 200
        assert login_res.json()["subject_id"] == "olduser01"
        assert client.get("/auth/me", headers=_auth_header(legacy_key)).status_code == 200

        # Registration IP rate limit triggers 429 after 10 attempts
        assert client.post("/api/auth/settings", headers=_auth_header(super_token), json={"registration_enabled": True}).status_code == 200
        statuses = [
            client.post("/auth/register", json={"username": f"rateuser{i}", "password": "UserPass123"}).status_code
            for i in range(11)
        ]
        assert statuses[:10] == [202] * 10
        assert statuses[10] == 429
