import errno
import json
import os
from pathlib import Path
import stat
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from services.storage.json_storage import JSONStorageBackend, JSONStorageReadError


class JSONStorageReliabilityTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.directory = Path(directory.name)
        self.accounts_path = self.directory / "accounts.json"
        self.backend = JSONStorageBackend(self.accounts_path)

    def test_missing_and_legacy_files(self):
        self.assertEqual(self.backend.load_accounts(), [])
        self.assertEqual(self.backend.load_auth_keys(), [])
        self.assertEqual(self.backend.load_auth_sessions(), [])
        self.assertEqual(self.backend.health_check()["status"], "healthy")
        records = [{"fixture": "旧格式"}]
        self.backend.auth_keys_path.write_text(json.dumps(records), encoding="utf-8")
        self.backend.auth_sessions_path.write_text(json.dumps(records), encoding="utf-8")
        self.assertEqual(self.backend.load_auth_keys(), records)
        self.assertEqual(self.backend.load_auth_sessions(), records)

    def test_invalid_json_cannot_be_silently_read_or_overwritten(self):
        for path, load, save, invalid in (
            (self.accounts_path, self.backend.load_accounts, self.backend.save_accounts, b"{}"),
            (self.backend.auth_keys_path, self.backend.load_auth_keys, self.backend.save_auth_keys, b"{"),
            (self.backend.auth_sessions_path, self.backend.load_auth_sessions, self.backend.save_auth_sessions, bytes([255])),
        ):
            with self.subTest(path=path.name):
                path.write_bytes(invalid)
                with self.assertRaisesRegex(JSONStorageReadError, path.name):
                    load()
                self.assertEqual(self.backend.health_check()["status"], "unhealthy")
                with self.assertRaises(JSONStorageReadError):
                    save([])
                self.assertEqual(path.read_bytes(), invalid)
                path.unlink()

    def test_non_object_records_are_rejected_without_overwrite(self):
        self.backend.auth_keys_path.write_text('{"items": [42]}', encoding="utf-8")
        self.accounts_path.write_text('[{"fixture": "valid"}, null]', encoding="utf-8")
        for path, load, save in (
            (self.backend.auth_keys_path, self.backend.load_auth_keys, self.backend.save_auth_keys),
            (self.accounts_path, self.backend.load_accounts, self.backend.save_accounts),
        ):
            with self.subTest(path=path.name):
                old = path.read_bytes()
                with self.assertRaises(JSONStorageReadError):
                    load()
                self.assertEqual(self.backend.health_check()["status"], "unhealthy")
                with self.assertRaises(JSONStorageReadError):
                    save([])
                self.assertEqual(path.read_bytes(), old)

    def test_dangling_or_existing_symlink_is_never_replaced(self):
        target = self.directory / "target.json"
        try:
            self.accounts_path.symlink_to(target)
        except (NotImplementedError, OSError) as exc:
            self.skipTest(f"Symlink unavailable: {exc}")
        for has_target in (False, True):
            with self.subTest(has_target=has_target):
                if has_target:
                    target.write_text("[]", encoding="utf-8")
                with self.assertRaisesRegex(JSONStorageReadError, "Symbolic"):
                    self.backend.load_accounts()
                with self.assertRaisesRegex(JSONStorageReadError, "Symbolic"):
                    self.backend.save_accounts([{"fixture": "new"}])
                self.assertTrue(self.accounts_path.is_symlink())
                if has_target:
                    self.assertEqual(target.read_text(encoding="utf-8"), "[]")
                else:
                    self.assertFalse(target.exists())

    def test_invalid_write_is_rejected(self):
        with self.assertRaises(ValueError):
            self.backend.save_accounts([None])
        self.assertFalse(self.accounts_path.exists())

    def test_permission_error_is_not_absence(self):
        with patch.object(Path, "read_text", side_effect=PermissionError(errno.EACCES, "denied")):
            with self.assertRaisesRegex(JSONStorageReadError, "Cannot read accounts.json"):
                self.backend.load_accounts()
            self.assertEqual(self.backend.health_check()["status"], "unhealthy")

    def test_failed_replace_preserves_old_data_and_cleans_temp(self):
        old = [{"fixture": "old"}]
        self.backend.save_accounts(old)
        with patch("services.storage.json_storage.os.replace", side_effect=OSError("failed replace")):
            with self.assertRaises(OSError):
                self.backend.save_accounts([{"fixture": "new"}])
        self.assertEqual(self.backend.load_accounts(), old)
        self.assertEqual(list(self.directory.iterdir()), [self.accounts_path])

    def test_flush_failure_preserves_old_data(self):
        self.backend.save_accounts([{"fixture": "old"}])
        with patch("services.storage.json_storage.os.fsync", side_effect=OSError("failed flush")):
            with self.assertRaises(OSError):
                self.backend.save_accounts([])
        self.assertEqual(self.backend.load_accounts(), [{"fixture": "old"}])
        self.assertEqual(list(self.directory.iterdir()), [self.accounts_path])

    def test_round_trip_keeps_formats_and_private_file_mode(self):
        records = [{"fixture": "示例"}]
        self.backend.save_accounts(records)
        self.backend.save_auth_keys(records)
        self.backend.save_auth_sessions(records)
        for path, expected in (
            (self.accounts_path, records),
            (self.backend.auth_keys_path, {"items": records}),
            (self.backend.auth_sessions_path, {"items": records}),
        ):
            self.assertEqual(json.loads(path.read_text(encoding="utf-8")), expected)
            if os.name == "posix":
                self.assertEqual(stat.S_IMODE(path.stat().st_mode) & 0o077, 0)
