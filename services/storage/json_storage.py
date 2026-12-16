from __future__ import annotations

import json
import os
import tempfile
from pathlib import Path
from typing import Any

from services.storage.base import StorageBackend


class JSONStorageReadError(RuntimeError):
    """The storage file exists but cannot be safely loaded."""


class JSONStorageBackend(StorageBackend):
    """Local JSON store. Keep its parent directory private and writable.

    Temporary files are private on POSIX; Windows access follows directory ACLs.
    Same-directory replacement provides atomic visibility on supporting filesystems,
    not a power-loss durability or concurrent read/modify/write guarantee.
    Storage-file symlinks are rejected; use the intended file path directly.
    """

    def __init__(self, file_path: Path, auth_keys_path: Path | None = None, auth_sessions_path: Path | None = None):
        self.file_path = file_path
        self.auth_keys_path = auth_keys_path or file_path.with_name("auth_keys.json")
        self.auth_sessions_path = auth_sessions_path or file_path.with_name("auth_sessions.json")
        self.file_path.parent.mkdir(parents=True, exist_ok=True)
        self.auth_keys_path.parent.mkdir(parents=True, exist_ok=True)
        self.auth_sessions_path.parent.mkdir(parents=True, exist_ok=True)

    @staticmethod
    def _read_items(file_path: Path, *, wrapped: bool) -> list[dict[str, Any]] | None:
        try:
            if file_path.is_symlink():
                raise JSONStorageReadError(f"Symbolic links are not supported for {file_path.name}")
            raw = file_path.read_text(encoding="utf-8")
        except FileNotFoundError:
            return None
        except UnicodeError:
            raise JSONStorageReadError(f"Invalid UTF-8 in {file_path.name}") from None
        except OSError as exc:
            raise JSONStorageReadError(
                f"Cannot read {file_path.name} (errno {exc.errno})"
            ) from None
        try:
            data = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise JSONStorageReadError(
                f"Invalid JSON in {file_path.name} at line {exc.lineno}, column {exc.colno}"
            ) from None
        if wrapped and isinstance(data, dict):
            data = data.get("items")
        if not isinstance(data, list) or any(not isinstance(record, dict) for record in data):
            raise JSONStorageReadError(f"Expected a list of records in {file_path.name}")
        return data

    def _write_items(
        self, file_path: Path, items: list[dict[str, Any]], *, wrapped: bool
    ) -> None:
        # Never replace a damaged/unreadable store with an empty fallback from a caller.
        self._read_items(file_path, wrapped=wrapped)
        if not isinstance(items, list) or any(not isinstance(record, dict) for record in items):
            raise ValueError("Expected a list of storage records")
        content = json.dumps({"items": items} if wrapped else items, ensure_ascii=False, indent=2) + "\n"
        file_path.parent.mkdir(parents=True, exist_ok=True)
        temp_path = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="w", encoding="utf-8", newline="\n", dir=file_path.parent,
                prefix=f".{file_path.name}.", suffix=".tmp", delete=False,
            ) as temp:
                temp_path = Path(temp.name)
                temp.write(content)
                temp.flush()
                os.fsync(temp.fileno())
            os.replace(temp_path, file_path)
        finally:
            if temp_path is not None:
                temp_path.unlink(missing_ok=True)

    def load_accounts(self) -> list[dict[str, Any]]:
        return self._read_items(self.file_path, wrapped=False) or []

    def save_accounts(self, accounts: list[dict[str, Any]]) -> None:
        self._write_items(self.file_path, accounts, wrapped=False)

    def load_auth_keys(self) -> list[dict[str, Any]]:
        return self._read_items(self.auth_keys_path, wrapped=True) or []

    def save_auth_keys(self, auth_keys: list[dict[str, Any]]) -> None:
        self._write_items(self.auth_keys_path, auth_keys, wrapped=True)

    def load_auth_sessions(self) -> list[dict[str, Any]]:
        return self._read_items(self.auth_sessions_path, wrapped=True) or []

    def save_auth_sessions(self, sessions: list[dict[str, Any]]) -> None:
        self._write_items(self.auth_sessions_path, sessions, wrapped=True)

    def health_check(self) -> dict[str, Any]:
        """Check that all initialized JSON stores can actually be read."""
        try:
            accounts = self._read_items(self.file_path, wrapped=False)
            auth_keys = self._read_items(self.auth_keys_path, wrapped=True)
            self._read_items(self.auth_sessions_path, wrapped=True)
            return {
                "status": "healthy",
                "backend": "json",
                "file_exists": accounts is not None,
                "file_path": str(self.file_path),
                "auth_keys_file_exists": auth_keys is not None,
                "auth_keys_file_path": str(self.auth_keys_path),
            }
        except JSONStorageReadError as exc:
            return {
                "status": "unhealthy",
                "backend": "json",
                "error": str(exc),
            }

    def get_backend_info(self) -> dict[str, Any]:
        """获取存储后端信息"""
        return {
            "type": "json",
            "description": "本地 JSON 文件存储",
            "file_path": str(self.file_path),
            "file_exists": self.file_path.exists(),
            "auth_keys_file_path": str(self.auth_keys_path),
            "auth_keys_file_exists": self.auth_keys_path.exists(),
        }
