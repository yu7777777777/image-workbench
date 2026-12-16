"""Draft source-image smoke. Requires an authorized local Docker engine and Python 3.12+."""
from __future__ import annotations

import argparse
import ast
import io
import json
import os
import pathlib
import re
import secrets
import shutil
import subprocess
import tarfile
import tempfile
import uuid

ADAPTER_DOCKERFILE = '''ARG SOURCE_IMAGE
FROM ${SOURCE_IMAGE}
COPY fixture_adapter.py /app/iw_fixture_adapter.py
CMD ["/app/.venv/bin/python", "-m", "iw_fixture_adapter"]
'''
ADAPTER = r'''
import base64
import http.client as real_http
import io
import json
import os
import pathlib
import ssl
import tempfile
from types import SimpleNamespace

import uvicorn
from PIL import Image

# No production mock option: this module only exists in the separate smoke image.
from api import official_images

fixture_key = "sk-docker-smoke-fixture-not-live"
prompt = "Smoke fixture: a blue cube on a white table."
data = io.BytesIO()
Image.new("RGB", (1024, 1024), (90, 112, 144)).save(data, "PNG")
body = json.dumps({"data": [{"b64_json": base64.b64encode(data.getvalue()).decode("ascii")}]}).encode()
calls = 0

class FixtureConnection:
    def __init__(self, host, *, port, timeout, context):
        global calls
        assert host == "api.openai.com" and port == 443
        assert context.verify_mode == ssl.CERT_REQUIRED and context.check_hostname
        assert 0 < timeout <= 120
        calls += 1
        assert calls == 1, "only one synthetic provider call is expected"

    def request(self, method, path, *, body, headers):
        assert method == "POST" and path == "/v1/images/generations"
        assert headers["Authorization"] == "Bearer " + fixture_key
        assert os.environ["CHATGPT2API_AUTH_KEY"] not in repr((headers, body))
        payload = json.loads(body)
        assert payload["prompt"] == prompt and payload["n"] == 1
        assert payload["size"] == "1024x1024" and payload["output_format"] == "png"

    def getresponse(self):
        return SimpleNamespace(status=200, read=lambda count: body[:count])

    def close(self):
        pass

# Replace only the transport namespace seen by this route, never global clients.
official_images.http = SimpleNamespace(client=SimpleNamespace(
    HTTPSConnection=FixtureConnection, HTTPException=real_http.HTTPException,
))
with tempfile.TemporaryDirectory(prefix="iw-inert-provider-") as directory:
    key_path = pathlib.Path(directory) / "inert-fixture"
    key_path.write_text(fixture_key + "\n", encoding="ascii")
    official_images.SECRET_FILE = key_path
    os.environ["WORKBENCH_OFFICIAL_IMAGE_DEMO"] = "true"
    uvicorn.run("main:app", host="127.0.0.1", port=8000, proxy_headers=False, access_log=False)
'''
PROBE = r'''
import http.client
import io
import json
import os
import pathlib
import sys
import time
from PIL import Image

mode = sys.argv[1]
origin = "http://127.0.0.1:3000"
prompt = "Smoke fixture: a blue cube on a white table."
api = "/api/official-images"

def request(method, path, *, token=None, payload=None, origin_header=None):
    conn = http.client.HTTPConnection("127.0.0.1", 8000, timeout=15)
    headers = {"Host": "127.0.0.1:3000"}
    if token:
        headers["Authorization"] = "Bearer " + token
    if payload is not None:
        payload = json.dumps(payload).encode()
        headers["Content-Type"] = "application/json"
    if origin_header:
        headers["Origin"] = origin_header
    try:
        conn.request(method, path, body=payload, headers=headers)
        result = conn.getresponse()
        return result.status, dict(result.getheaders()), result.read(8 * 1024 * 1024)
    finally:
        conn.close()

deadline = time.monotonic() + 75
while True:
    try:
        code, _, data = request("GET", "/version")
        if code == 200:
            assert json.loads(data)["version"] == pathlib.Path("/app/VERSION").read_text().strip()
            break
    except OSError:
        pass
    if time.monotonic() > deadline:
        raise RuntimeError("image did not serve its version on isolated loopback")
    time.sleep(1)

for path, mounted in {
    "/": "/app/web_dist/index.html",
    "/image/": "/app/web_dist/image/index.html",
    "/playground/": "/app/playground_dist/index.html",
    "/fonts/Inter-LICENSE.txt": "/app/web_dist/fonts/Inter-LICENSE.txt",
    "/playground/assets/JetBrainsMono-LICENSE.txt": "/app/playground_dist/assets/JetBrainsMono-LICENSE.txt",
}.items():
    code, _, data = request("GET", path)
    assert code == 200 and data and data == pathlib.Path(mounted).read_bytes(), (path, code)

bootstrap = os.environ["CHATGPT2API_AUTH_KEY"]
setup, _, data = request("POST", "/auth/setup-admin", payload={
    "admin_key": bootstrap, "username": "smoke_fixture_admin",
    "password": "OnlyForDisposableSmoke!23",
})
assert setup == 200, ("synthetic initialization", setup)
token = json.loads(data)["token"]
assert token and token != bootstrap
code, _, _ = request("GET", api + "/capability", token=bootstrap)
assert code == 401, ("bootstrap must not qualify for the demo", code)
code, _, data = request("GET", api + "/capability", token=token)
assert code == 200 and json.loads(data) == {"enabled": mode == "fixture"}, ("capability", code)

code, headers, data = request("POST", api + "/generations", token=token,
                              payload={"prompt": prompt}, origin_header=origin)
if mode == "normal":
    assert code == 503, ("normal image must not enable generation", code)
else:
    assert code == 200, ("fixture must return a successful image", code)
    normalized = {key.lower(): value for key, value in headers.items()}
    assert normalized["content-type"] == "image/png"
    assert "no-store" in normalized["cache-control"]
    with Image.open(io.BytesIO(data), formats=["PNG"]) as im:
        assert im.size == (1024, 1024) and im.getpixel((0, 0)) == (90, 112, 144)
    code2, _, _ = request("POST", api + "/generations", token=token,
                          payload={"prompt": prompt}, origin_header=origin)
    assert code2 == 429, ("rate limit", code2)
print(mode + ": version, static shell, image route, standalone and notices, issued-session guard passed"
      + ("; mock transport returned deterministic PNG" if mode == "fixture" else "; provider disabled"))
'''

def command(*args: str, input_data: bytes | None = None, capture: bool = False,
            extra_env: dict[str, str] | None = None) -> bytes:
    env = None if extra_env is None else {**os.environ, **extra_env}
    result = subprocess.run(args, input=input_data, stdout=subprocess.PIPE if capture else None,
                            env=env, check=False)
    if result.returncode:
        # Do not echo command arguments, subprocess data or env on GitHub Actions.
        raise RuntimeError(f"{pathlib.Path(args[0]).name} exited with status {result.returncode}")
    return result.stdout if capture else b""

def extract_exact(repo: pathlib.Path, target: pathlib.Path, expected: str) -> None:
    if not re.fullmatch("[0-9a-f]{40}", expected):
        raise RuntimeError("a full Git commit ID is required")
    actual = command("git", "-C", str(repo), "rev-parse", "--verify", "HEAD^{commit}",
                     capture=True).decode().strip()
    if actual != expected:
        raise RuntimeError("checked-out Git HEAD does not match the explicitly selected commit")
    blob = command("git", "-C", str(repo), "archive", "--format=tar", expected, capture=True)
    with tarfile.open(fileobj=io.BytesIO(blob), mode="r:") as archive:
        items = archive.getmembers()
        if any(not (x.isfile() or x.isdir() or x.type == tarfile.XGLTYPE) for x in items):
            raise RuntimeError("source archive contains a non-regular member")
        archive.extractall(target, members=items, filter="data")
    for relative in ("Dockerfile.source", "Dockerfile.source.dockerignore", "api/official_images.py"):
        if not (target / relative).is_file():
            raise RuntimeError("pinned archive is missing source build inputs")

def self_check() -> None:
    ast.parse(ADAPTER)
    ast.parse(PROBE)
    assert ADAPTER_DOCKERFILE.count("FROM ") == 1
    print("Local syntax check passed; no Docker build or runtime was executed.")

def local_docker_host() -> str:
    # Reject externally selected builders rather than accidentally changing a remote daemon.
    unexpected = ("DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_TLS_VERIFY", "DOCKER_CERT_PATH",
                  "BUILDX_BUILDER", "BUILDKIT_HOST")
    if any(os.environ.get(name) for name in unexpected):
        raise RuntimeError("clear daemon/builder overrides before using the local smoke harness")
    encoded = command("docker", "context", "inspect", "--format", "{{json .Endpoints.docker.Host}}", capture=True)
    host = json.loads(encoded)
    if not isinstance(host, str) or not host.startswith(("unix:///", "npipe:////./pipe/")):
        raise RuntimeError("only an explicitly authorized local Docker socket is supported")
    return host

def run(repo: pathlib.Path, expected: str) -> None:
    if shutil.which("docker") is None:
        raise RuntimeError("authorized Docker CLI/engine is needed")
    host = local_docker_host()
    suffix = uuid.uuid4().hex[:14]
    source_image = f"iw-smoke-{suffix}:base"
    fixture_image = f"iw-smoke-{suffix}:fixture"
    created_images: list[str] = []
    owned_containers: list[str] = []
    with tempfile.TemporaryDirectory(prefix="iw-docker-private-smoke-") as temporary:
        root = pathlib.Path(temporary)
        cli_config = root / "docker-config"
        cli_config.mkdir()
        # Fresh CLI config: no user Docker registry credentials or extensions forwarded.
        docker = ("docker", "--config", str(cli_config), "--host", host)
        command(*docker, "version", capture=True)
        source = root / "source"
        source.mkdir()
        extract_exact(repo, source, expected)
        try:
            command(*docker, "build", "--file", str(source / "Dockerfile.source"),
                    "--tag", source_image, str(source))
            created_images.append(source_image)
            bootstrap = secrets.token_hex(32)
            for mode in ("normal", "fixture"):
                image = source_image
                if mode == "fixture":
                    fixture = root / "fixture"
                    fixture.mkdir()
                    (fixture / "Dockerfile").write_text(ADAPTER_DOCKERFILE, encoding="utf-8")
                    (fixture / "fixture_adapter.py").write_text(ADAPTER, encoding="utf-8")
                    command(*docker, "build", "--pull=false", "--network", "none",
                            "--build-arg", "SOURCE_IMAGE=" + source_image, "--tag", fixture_image, str(fixture))
                    created_images.append(fixture_image)
                    image = fixture_image
                container_name = f"iw-smoke-{suffix}-{mode}"
                container_id = command(
                    *docker, "run", "--detach", "--network", "none", "--cap-drop", "ALL",
                    "--security-opt", "no-new-privileges", "--name", container_name,
                    "--env", "ACCOUNT_WATCHER_ENABLED=false", "--env", "STORAGE_BACKEND=json",
                    "--env", "CHATGPT2API_AUTH_KEY", image, capture=True,
                    extra_env={"CHATGPT2API_AUTH_KEY": bootstrap},
                ).decode().strip()
                if not re.fullmatch("[0-9a-f]{12,64}", container_id):
                    raise RuntimeError("could not identify the newly created disposable container")
                owned_containers.append(container_id)
                state = json.loads(command(*docker, "inspect", container_id, capture=True))[0]
                if (state["HostConfig"]["NetworkMode"] != "none"
                        or state["HostConfig"]["PortBindings"] or state["Mounts"]):
                    raise RuntimeError("runtime isolation validation failed")
                command(*docker, "exec", "-i", container_id, "/app/.venv/bin/python", "-", mode,
                        input_data=PROBE.encode("utf-8"))
                command(*docker, "rm", "--force", container_id)
                owned_containers.remove(container_id)
        finally:
            for container_id in reversed(owned_containers):
                subprocess.run([*docker, "rm", "--force", container_id], check=False)
            for image in reversed(created_images):
                subprocess.run([*docker, "image", "rm", image], check=False)
    print("Container smoke passed. The only image-generation transport was synthetic.")

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo", type=pathlib.Path, default=pathlib.Path.cwd())
    parser.add_argument("--expected-head", help="expected full commit hash for the archive, required to build")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--self-check", action="store_true", help="syntax only; never calls Docker")
    mode.add_argument("--verify-source", action="store_true", help="verify pinned Git archive only; never calls Docker")
    mode.add_argument("--run", action="store_true", help="execute Docker; only on explicitly authorized computer")
    args = parser.parse_args()
    if args.self_check:
        self_check()
    elif args.expected_head is None:
        parser.error("--run and --verify-source require --expected-head")
    elif args.verify_source:
        self_check()
        with tempfile.TemporaryDirectory(prefix="iw-smoke-verify-") as temp:
            extract_exact(args.repo, pathlib.Path(temp), args.expected_head)
        print("Pinned Git archive and source build inputs verified; no Docker build or runtime was executed.")
    else:
        run(args.repo, args.expected_head)
