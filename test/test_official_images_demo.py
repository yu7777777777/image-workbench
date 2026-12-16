from __future__ import annotations

import base64
import io
import json
import os
import ssl
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from fastapi.testclient import TestClient
from PIL import Image

from api import official_images, support
from api.app import create_app
from services.auth_service import AuthService
from services.storage.json_storage import JSONStorageBackend

ORIGIN = "http://127.0.0.1:3000"
PROVIDER_FIXTURE = "sk-test-fake-not-a-credential-0000"
SITE_FIXTURE = "fixture-site-bootstrap-not-live"
UI_SESSION_FIXTURE = "sess-fixture-browser-not-live"
API_PATH = "/api/official-images"


def _fixture_png() -> bytes:
    handle = io.BytesIO()
    Image.new("RGB", (1024, 1024), (90, 112, 144)).save(handle, "PNG")
    return handle.getvalue()


FIXTURE_PNG = _fixture_png()


class FakeProvider:
    def __init__(self, *, status: int = 200, payload: object = None):
        self.calls: list[dict] = []
        self.status = status
        self.payload = payload if payload is not None else {
            "data": [{"b64_json": base64.b64encode(FIXTURE_PNG).decode("ascii")}]
        }

    def __call__(self, host, *, port, timeout, context):
        fake = self
        call = {"host": host, "port": port, "timeout": timeout, "context": context, "closed": False}
        self.calls.append(call)

        class Connection:
            def request(self, method, path, *, body, headers):
                call.update(method=method, path=path, body=json.loads(body), headers=headers)

            def getresponse(self):
                encoded = json.dumps(fake.payload).encode()
                return SimpleNamespace(status=fake.status, read=lambda size: encoded[:size])

            def close(self):
                call["closed"] = True

        return Connection()


class OfficialImageDemoTests(unittest.TestCase):
    def setUp(self):
        tmp = self.enterContext(tempfile.TemporaryDirectory())
        root = Path(tmp)
        self.secret = root / "inert_provider_key"
        self.secret.write_text(PROVIDER_FIXTURE + chr(10), encoding="ascii")
        self.enterContext(mock.patch.object(official_images, "SECRET_FILE", self.secret))
        self.enterContext(mock.patch.dict(os.environ, {
            "CHATGPT2API_AUTH_KEY": SITE_FIXTURE, "WORKBENCH_OFFICIAL_IMAGE_DEMO": "true",
        }))
        self.fake = FakeProvider()
        self.enterContext(mock.patch.object(official_images.http.client, "HTTPSConnection", self.fake))
        self.auth = AuthService(JSONStorageBackend(root / "accounts.json"))
        self.enterContext(mock.patch.object(support, "auth_service", self.auth))
        self.client = TestClient(create_app(), base_url=ORIGIN)
        setup = self.client.post("/auth/setup-admin", json={
            "admin_key": SITE_FIXTURE, "username": "fixture_admin", "password": "LocalDummyPassword!12",
        })
        self.assertEqual(setup.status_code, 200, setup.text)
        self.token = setup.json()["token"]
        self.headers = {"Authorization": "Bearer " + self.token, "Origin": ORIGIN}

    def generate(self, payload=None, headers=None):
        return self.client.post(API_PATH + "/generations", headers=self.headers if headers is None else headers,
                                json={"prompt": "A blue cube on a white table."} if payload is None else payload)

    def test_session_and_loopback_guards_do_not_contact_provider(self):
        self.assertEqual(self.generate(headers={"Origin": ORIGIN}).status_code, 401)
        self.assertEqual(self.generate(headers={"Origin": ORIGIN, "Authorization": "Bearer " + SITE_FIXTURE}).status_code, 401)
        self.assertEqual(self.generate(headers={**self.headers, "Origin": "http://other.invalid"}).status_code, 403)
        self.assertEqual(self.generate(headers={**self.headers, "Host": "other.invalid:3000"}).status_code, 403)
        with mock.patch.object(self.auth, "authenticate_session", return_value={"role": "user", "is_super_admin": False}):
            self.assertEqual(self.generate().status_code, 403)
        self.assertEqual(self.fake.calls, [])

    def test_opt_in_and_secret_presence_are_required(self):
        with mock.patch.dict(os.environ, {"WORKBENCH_OFFICIAL_IMAGE_DEMO": "false"}):
            status = self.client.get(API_PATH + "/capability", headers=self.headers)
            self.assertEqual(status.json(), {"enabled": False})
            self.assertEqual(self.generate().status_code, 503)
        self.secret.write_text("sk-" + "a" * 540, encoding="ascii")
        self.assertEqual(self.generate().status_code, 503)
        self.assertEqual(self.fake.calls, [])

    def test_invalid_or_large_inputs_do_not_contact_provider(self):
        self.assertEqual(self.generate(payload={"prompt": "A blue cube.", "unexpected": True}).status_code, 400)
        self.assertEqual(self.generate(payload={"prompt": "   "}).status_code, 400)
        self.assertEqual(self.generate(payload={"prompt": "a" * 9000}).status_code, 413)
        self.assertEqual(self.fake.calls, [])

    def test_fixed_transport_returns_only_png_and_never_forwards_site_credentials(self):
        status = self.client.get(API_PATH + "/capability", headers=self.headers)
        self.assertEqual(status.json(), {"enabled": True})
        self.assertEqual(self.fake.calls, [])
        response = self.generate()
        self.assertEqual(response.status_code, 200, response.text[:100])
        self.assertEqual(response.headers["content-type"], "image/png")
        self.assertEqual(response.headers["cache-control"], "private, no-store")
        self.assertEqual(response.content, FIXTURE_PNG)
        self.assertEqual(len(self.fake.calls), 1)
        request = self.fake.calls[0]
        self.assertEqual((request["host"], request["port"], request["path"], request["method"]),
                         ("api.openai.com", 443, "/v1/images/generations", "POST"))
        self.assertEqual(request["context"].verify_mode, ssl.CERT_REQUIRED)
        self.assertTrue(request["context"].check_hostname)
        self.assertEqual(request["headers"]["Authorization"], "Bearer " + PROVIDER_FIXTURE)
        self.assertNotIn(self.token, repr(request))
        self.assertNotIn(PROVIDER_FIXTURE, json.dumps(request["body"]))
        self.assertEqual(request["body"]["prompt"], "A blue cube on a white table.")
        self.assertEqual(request["body"]["n"], 1)
        self.assertTrue(request["closed"])
        self.assertEqual(self.generate().status_code, 429)
        self.assertEqual(len(self.fake.calls), 1)

    def test_provider_error_is_redacted_and_not_retried(self):
        self.fake.status = 302
        self.fake.payload = {"error": PROVIDER_FIXTURE}
        response = self.generate()
        self.assertEqual(response.status_code, 502)
        self.assertNotIn(PROVIDER_FIXTURE, response.text)
        self.assertEqual(len(self.fake.calls), 1)
        self.assertTrue(self.fake.calls[0]["closed"])

    def test_provider_response_urls_are_not_followed(self):
        self.fake.payload = {"data": [{"url": "https://unused.invalid/example"}]}
        self.assertEqual(self.generate().status_code, 502)
        self.assertEqual(len(self.fake.calls), 1)


def _ui_fixture():
    # Only the Node test calls this in its own process. Production has no mock flag.
    command = json.load(sys.stdin)
    with tempfile.TemporaryDirectory() as path:
        fake_file = Path(path) / "inert_provider_key"
        fake_file.write_text(PROVIDER_FIXTURE, encoding="ascii")
        with mock.patch.object(official_images, "SECRET_FILE", fake_file), \
             mock.patch.dict(os.environ, {"WORKBENCH_OFFICIAL_IMAGE_DEMO": "true"}), \
             mock.patch.object(official_images.http.client, "HTTPSConnection", FakeProvider()), \
             mock.patch.object(support.auth_service, "authenticate_session",
                               side_effect=lambda key: {"role": "admin", "is_super_admin": True} if key == UI_SESSION_FIXTURE else None):
            client = TestClient(create_app(), base_url=ORIGIN)
            output = client.request(command["method"], command["url"], headers=command["headers"],
                                    content=command.get("body"))
    print(json.dumps({"status": output.status_code,
                      "type": output.headers.get("content-type"),
                      "body": base64.b64encode(output.content).decode("ascii")}))


if __name__ == "__main__":
    if sys.argv[1:] == ["--ui-fixture"]:
        _ui_fixture()
    else:
        unittest.main()
