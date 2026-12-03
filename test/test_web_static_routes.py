import os
from pathlib import Path

from fastapi.testclient import TestClient


def test_exported_pages_serve_both_route_spellings(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("CHATGPT2API_AUTH_KEY", "web-static-routes-fixture")
    from api import support
    from api.app import create_app

    monkeypatch.setattr(support, "WEB_DIST_DIR", tmp_path)
    (tmp_path / "index.html").write_text("<main>Home</main>", encoding="utf-8")
    for name in ("settings", "image"):
        directory = tmp_path / name
        directory.mkdir()
        stale_flat_page = directory / f"__next.{name}.__PAGE__.txt"
        stale_flat_flight = tmp_path / f"{name}.txt"
        stale_flat_page.write_text("Stale page segment", encoding="utf-8")
        stale_flat_flight.write_text("Stale flight data", encoding="utf-8")
        os.utime(stale_flat_page, (1_700_000_000, 1_700_000_000))
        os.utime(stale_flat_flight, (1_700_000_000, 1_700_000_000))

        (directory / "index.html").write_text(f"<main>{name}</main>", encoding="utf-8")
        (directory / "index.txt").write_text(f"Flight data for {name}", encoding="utf-8")
        segment = directory / f"__next.{name}"
        segment.mkdir()
        (segment / "__PAGE__.txt").write_text(f"Page segment for {name}", encoding="utf-8")

    client = TestClient(create_app())
    for name in ("settings", "image"):
        for route in (f"/{name}", f"/{name}/"):
            response = client.get(route)
            assert response.text == f"<main>{name}</main>"
            assert response.headers["cache-control"] == "no-cache"
            assert client.head(route).status_code == 200

        for route in (f"/{name}.txt", f"/{name}/index.txt"):
            response = client.get(route + "?_rsc=fixture")
            assert response.text == f"Flight data for {name}"
            assert response.headers["content-type"].startswith("text/plain")
            assert response.headers["cache-control"] == "no-cache"

        response = client.get(f"/{name}/__next.{name}.__PAGE__.txt")
        assert response.text == f"Page segment for {name}"
        assert response.headers["content-type"].startswith("text/plain")

    assert client.get("/image/__next._tree.txt").status_code == 404
    assert client.get("/_next/static/missing.js").status_code == 404
    assert client.get("/unknown-page").text == "<main>Home</main>"

    fonts = tmp_path / "fonts"
    fonts.mkdir()
    (fonts / "ui.woff2").write_bytes(b"wOF2fixture")
    font = client.get("/fonts/ui.woff2")
    assert font.headers["content-type"] == "font/woff2"
    assert font.content == b"wOF2fixture"


def test_linux_flat_page_segment_preferred_over_stale_nested_directory(tmp_path: Path, monkeypatch):
    """复现线上问题：Linux Release 扁平导出覆盖在旧版目录式导出之上时，单页跳转必须命中当前版本而非残留旧目录。"""
    monkeypatch.setenv("CHATGPT2API_AUTH_KEY", "web-static-routes-fixture")
    from api import support
    from api.app import create_app

    monkeypatch.setattr(support, "WEB_DIST_DIR", tmp_path)
    (tmp_path / "index.html").write_text("<main>Home v1.16.52</main>", encoding="utf-8")
    (tmp_path / "index.txt").write_text('0:{"S":true,"h":null,"b":"build-new-11652"}\n', encoding="utf-8")

    chat_dir = tmp_path / "chat"
    stale_nested_dir = chat_dir / "__next.chat"
    stale_nested_dir.mkdir(parents=True)
    stale_nested_page = stale_nested_dir / "__PAGE__.txt"
    stale_nested_page.write_text(
        '0:{"rsc":["old-chat-v1.14.0"],"isPartial":false,"buildId":"build-old-1140"}\n',
        encoding="utf-8",
    )

    # 即使人为将旧文件 mtime 设得更新，只要 buildId 与当前 index.txt 不符，也必须精准命中当前构建产物
    (chat_dir / "index.html").write_text("<main>Chat v1.16.52</main>", encoding="utf-8")
    (chat_dir / "index.txt").write_text('0:{"S":true,"h":null,"b":"build-new-11652"}\n', encoding="utf-8")
    flat_page = chat_dir / "__next.chat.__PAGE__.txt"
    flat_page.write_text(
        '0:{"rsc":["new-chat-v1.16.52"],"isPartial":false,"buildId":"build-new-11652"}\n',
        encoding="utf-8",
    )
    os.utime(flat_page, (1_700_000_100, 1_700_000_100))
    os.utime(stale_nested_page, (1_700_000_200, 1_700_000_200))

    client = TestClient(create_app())
    resp = client.get("/chat/__next.chat.__PAGE__.txt?_rsc=nav")
    assert resp.status_code == 200
    assert "new-chat-v1.16.52" in resp.text
    assert "old-chat-v1.14.0" not in resp.text
    assert resp.headers["cache-control"] == "no-cache"

    # 清理掉旧目录后，纯扁平导出同样正常命中
    stale_nested_page.unlink()
    stale_nested_dir.rmdir()
    resp_clean = client.get("/chat/__next.chat.__PAGE__.txt?_rsc=nav")
    assert resp_clean.status_code == 200
    assert "new-chat-v1.16.52" in resp_clean.text
