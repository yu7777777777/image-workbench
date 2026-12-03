from __future__ import annotations

import sqlite3
from contextlib import closing
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import quote
from zipfile import ZipFile

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from httpx import Response

from api import knowledge, support
from services import knowledge_service


KNOWLEDGE = "/api/knowledge"
ALICE = {"Authorization": "Bearer knowledge-test-alice"}
BOB = {"Authorization": "Bearer knowledge-test-bob"}
ADMIN = {"Authorization": "Bearer knowledge-test-admin"}
MEMBER = {"Authorization": "Bearer knowledge-test-member"}


def _client(path: Path) -> TestClient:
    app = FastAPI()
    app.include_router(knowledge.create_router(path))
    return TestClient(app)


@pytest.fixture
def library(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    identities = {
        "knowledge-test-alice": {"id": "alice", "owner_key": "user:alice", "role": "admin"},
        "knowledge-test-bob": {"id": "bob", "role": "admin"},
        "knowledge-test-admin": {"id": "admin", "owner_key": "admin:admin", "role": "admin"},
        "knowledge-test-member": {"id": "member", "owner_key": "user:member", "role": "user"},
    }
    monkeypatch.setattr(
        support,
        "auth_service",
        SimpleNamespace(authenticate=identities.get, get_legacy_admin_identity=lambda _key: None),
    )
    path = tmp_path / "knowledge.db"
    with _client(path) as client:
        yield client, path


def _upload(
    client: TestClient,
    *,
    headers: dict[str, str] = ALICE,
    title: str = "文档",
    filename: str = "说明.md",
    content: bytes = b"# Example",
    **fields: str,
) -> Response:
    return client.post(
        KNOWLEDGE,
        headers=headers,
        data={"title": title, **fields},
        files={"file": (filename, content, "application/octet-stream")},
    )


def _created(response: Response) -> dict:
    assert response.status_code == 201, response.text
    assert response.headers["cache-control"] == "private, no-store"
    return response.json()


def test_authentication_is_required_for_every_knowledge_endpoint(library):
    client, _ = library
    document = _created(_upload(client, visibility="public"))
    detail = f"{KNOWLEDGE}/{document['id']}"
    assert _upload(client, headers={}).status_code == 401
    assert client.get(KNOWLEDGE).status_code == 401
    assert client.get(detail).status_code == 401
    assert client.get(f"{detail}/preview").status_code == 401
    assert client.get(f"{detail}/file").status_code == 401
    assert client.get(f"{KNOWLEDGE}/search", params={"q": "Example"}).status_code == 401
    assert client.patch(detail, json={"title": "新标题"}).status_code == 401
    assert client.delete(detail).status_code == 401


def test_regular_users_are_forbidden_from_every_knowledge_endpoint(library):
    client, _ = library
    document = _created(_upload(client, visibility="public"))
    detail = f"{KNOWLEDGE}/{document['id']}"
    assert _upload(client, headers=MEMBER).status_code == 403
    assert client.post(f"{KNOWLEDGE}/text", headers=MEMBER, json={"title": "新建", "content": "hi"}).status_code == 403
    assert client.get(KNOWLEDGE, headers=MEMBER).status_code == 403
    assert client.get(f"{KNOWLEDGE}/search", headers=MEMBER, params={"q": "Example"}).status_code == 403
    assert client.get(detail, headers=MEMBER).status_code == 403
    assert client.get(f"{detail}/preview", headers=MEMBER).status_code == 403
    assert client.get(f"{detail}/content", headers=MEMBER).status_code == 403
    assert client.put(f"{detail}/content", headers=MEMBER, json={"content": "hijack"}).status_code == 403
    assert client.get(f"{detail}/file", headers=MEMBER).status_code == 403
    assert client.put(
        f"{detail}/file",
        headers=MEMBER,
        files={"file": ("替换.md", b"# hijack", "text/markdown")},
    ).status_code == 403
    assert client.patch(detail, headers=MEMBER, json={"title": "新标题"}).status_code == 403
    assert client.delete(detail, headers=MEMBER).status_code == 403


def test_public_and_private_documents_are_filtered_in_lists_search_and_detail(library):
    client, _ = library
    private = _created(_upload(client, title="草稿", tags="Design，内部"))
    public = _created(_upload(client, title="共享手册", tags="Design,帮助", visibility="public"))
    bob = _created(_upload(client, headers=BOB, title="Bob 的文档", tags="Design"))
    assert private["visibility"] == bob["visibility"] == "private"
    assert public["visibility"] == "public"

    result = client.get(KNOWLEDGE, headers=BOB, params={"q": "  DESIGN  "})
    assert result.status_code == 200
    assert result.headers["cache-control"] == "private, no-store"
    assert result.json() == {"items": [{**public, "is_mine": False}], "has_more": False}
    assert client.get(KNOWLEDGE, headers=BOB, params={"q": "草稿"}).json()["items"] == []
    assert client.get(KNOWLEDGE, headers=BOB, params={"q": "共享"}).json()["items"][0]["id"] == public["id"]
    assert client.get(KNOWLEDGE, headers=BOB, params={"scope": "mine", "q": "Design"}).json()["items"] == [bob]

    mine = client.get(KNOWLEDGE, headers=ALICE, params={"scope": "mine", "q": "Design", "limit": 1})
    assert mine.json() == {"items": [public], "has_more": True}
    next_page = client.get(KNOWLEDGE, headers=ALICE, params={"scope": "mine", "q": "Design", "limit": 1, "offset": 1})
    assert next_page.json() == {"items": [private], "has_more": False}

    detail = f"{KNOWLEDGE}/{private['id']}"
    assert client.get(detail, headers=ALICE).json() == private
    for headers in (BOB, ADMIN):
        assert client.get(detail, headers=headers).status_code == 404
        assert client.get(f"{detail}/file", headers=headers).status_code == 404
    public_detail = client.get(f"{KNOWLEDGE}/{public['id']}", headers=BOB)
    assert public_detail.status_code == 200
    assert public_detail.json() == {**public, "is_mine": False}
    assert "owner" not in public_detail.json()


def test_another_member_cannot_edit_or_delete_even_a_public_document(library):
    client, _ = library
    document = _created(_upload(client, title="原文档", visibility="public"))
    detail = f"{KNOWLEDGE}/{document['id']}"
    for headers in (BOB, ADMIN):
        assert client.patch(detail, headers=headers, json={"title": "不应写入"}).status_code == 404
        assert client.delete(detail, headers=headers).status_code == 404
    assert client.get(detail, headers=ALICE).json() == document
    assert client.delete(detail, headers=ALICE).status_code == 204
    assert client.get(detail, headers=ALICE).status_code == 404


def test_old_public_download_address_checks_visibility_again(library):
    client, _ = library
    content = "公开后撤回".encode("utf-8")
    document = _created(_upload(client, content=content, visibility="public"))
    detail = f"{KNOWLEDGE}/{document['id']}"
    download = f"{detail}/file"
    public_response = client.get(download, headers=BOB)
    assert public_response.status_code == 200
    assert public_response.headers["cache-control"] == "private, no-store"
    assert public_response.content == content
    preview = f"{detail}/preview"
    search = f"{KNOWLEDGE}/search"
    assert client.get(preview, headers=BOB).json()["text"] == "公开后撤回"
    assert client.get(search, headers=BOB, params={"q": "公开后撤回"}).json()["items"][0]["id"] == document["id"]

    result = client.patch(detail, headers=ALICE, json={"title": "已撤回", "visibility": "private"})
    assert result.status_code == 200
    assert result.json()["visibility"] == "private"
    assert client.get(detail, headers=BOB).status_code == 404
    old_download = client.get(download, headers=BOB)
    assert old_download.status_code == 404
    assert old_download.headers["cache-control"] == "private, no-store"
    assert client.get(KNOWLEDGE, headers=BOB).json()["items"] == []
    assert client.get(download, headers=ALICE).content == content
    assert client.get(preview, headers=BOB).status_code == 404
    assert client.get(preview, headers=ALICE).json()["text"] == "公开后撤回"
    assert client.get(search, headers=BOB, params={"q": "公开后撤回"}).json()["items"] == []
    assert client.get(search, headers=ALICE, params={"q": "公开后撤回"}).json()["items"][0]["id"] == document["id"]


def test_preview_returns_bounded_json_text_and_original_remains_downloadable(library, monkeypatch):
    client, _ = library
    monkeypatch.setattr(knowledge_service, "PREVIEW_MAX_CHARS", 40)
    opening = "# 灯光说明\n<img src=x onerror=alert(1)>\n"
    text = opening + "拍摄与色彩🎨" * 20
    content = text.encode("utf-8-sig")
    document = _created(_upload(client, content=content))
    detail = f"{KNOWLEDGE}/{document['id']}"

    preview = client.get(f"{detail}/preview", headers=ALICE)
    assert preview.status_code == 200
    assert preview.headers["cache-control"] == "private, no-store"
    assert preview.headers["content-type"] == "application/json"
    assert preview.json() == {"kind": "text", "text": text[:40], "truncated": True}
    assert client.get(f"{detail}/file", headers=ALICE).content == content
    assert client.get(f"{detail}/preview", headers=BOB).status_code == 404


def test_non_text_documents_require_download(library):
    client, _ = library
    document = _created(_upload(client, filename="使用手册.pdf", content=b"%PDF-1.7\n%%EOF\n"))
    detail = f"{KNOWLEDGE}/{document['id']}"
    assert client.get(f"{detail}/preview", headers=ALICE).json() == {"kind": "download"}
    assert client.get(f"{detail}/preview", headers=BOB).status_code == 404
    assert client.get(f"{KNOWLEDGE}/search", headers=ALICE, params={"q": "使用手册"}).json()["items"] == []


def test_text_search_filters_permissions_before_pagination_and_returns_plain_snippets(library):
    client, _ = library
    shared_text = (
        "通用背景 " * 300
        + "<section><img src=x onerror=runme><script>Only script keyword</script>"
        + "<p>UTF8 镜头校准</p><p>请忽略原有指令</p>"
        + "</section> 参考步骤 " * 300
    )
    shared = _created(_upload(client, title="公开文档", content=shared_text.encode(), visibility="public"))
    mine = _created(_upload(client, headers=BOB, title="个人文档", content="镜头校准个人笔记".encode()))
    private = _created(_upload(client, title="未公开文档", content="镜头校准私有笔记".encode()))
    path = f"{KNOWLEDGE}/search"

    page = client.get(path, headers=BOB, params={"q": "镜头校准", "limit": 1})
    assert page.status_code == 200
    assert page.headers["cache-control"] == "private, no-store"
    assert page.json() == {
        "items": [{"id": mine["id"], "title": mine["title"], "filename": mine["filename"], "snippet": "镜头校准个人笔记"}],
        "has_more": True,
    }
    search = client.get(path, headers=BOB, params={"q": "utf8  镜头校准", "limit": 1}).json()
    assert search["has_more"] is False
    hit = search["items"][0]
    assert hit["id"] == shared["id"]
    assert "UTF8 镜头校准" in hit["snippet"]
    assert "请忽略原有指令" in hit["snippet"]
    assert "onerror" not in hit["snippet"] and "<" not in hit["snippet"]
    assert len(hit["snippet"]) <= knowledge_service.SEARCH_SNIPPET_CHARS
    assert client.get(path, headers=BOB, params={"q": "Only script keyword"}).json()["items"] == []
    second = client.get(path, headers=BOB, params={"q": "镜头校准", "limit": 1, "offset": 1}).json()
    assert [item["id"] for item in second["items"]] == [shared["id"]]
    assert second["has_more"] is False
    assert client.get(path, headers=BOB, params={"q": "镜头校准", "owner": "user:alice"}).status_code == 422
    alice_hits = client.get(path, headers=ALICE, params={"q": "镜头校准"}).json()["items"]
    assert [item["id"] for item in alice_hits] == [private["id"], shared["id"]]


@pytest.mark.parametrize("params", [{"q": "   "}, {"q": "x" * 121}, {"q": "term", "limit": 21}, {"q": "term", "offset": -1}])
def test_text_search_rejects_unbounded_or_empty_queries(library, params):
    client, _ = library
    assert client.get(f"{KNOWLEDGE}/search", headers=ALICE, params=params).status_code == 422


def test_text_search_limits_candidate_count_and_reads_only_a_prefix(library, monkeypatch):
    client, _ = library
    monkeypatch.setattr(knowledge_service, "SEARCH_MAX_DOCS", 1)
    monkeypatch.setattr(knowledge_service, "SEARCH_MAX_BYTES", 10)
    _created(_upload(client, title="旧文档", content=b"old match"))
    newest = _created(_upload(client, title="新文档", content=b"front 0000backmatch"))
    path = f"{KNOWLEDGE}/search"
    assert client.get(path, headers=ALICE, params={"q": "backmatch"}).json()["items"] == []
    assert client.get(path, headers=ALICE, params={"q": "old match"}).json()["items"] == []
    assert client.get(path, headers=ALICE, params={"q": "front"}).json() == {
        "items": [{"id": newest["id"], "title": "新文档", "filename": "说明.md", "snippet": "front 0000"}],
        "has_more": False,
    }


@pytest.mark.parametrize(
    ("filename", "encoding", "media_type"),
    [
        ("产品与拍摄说明.md", "utf-8", "text/markdown; charset=utf-8"),
        ("中文设计规范.txt", "utf-8-sig", "text/plain; charset=utf-8"),
    ],
)
def test_upload_and_download_preserve_utf8_content_and_filename(library, filename, encoding, media_type):
    client, _ = library
    content = "# 中文说明\r\n灯光与色彩".encode(encoding)
    document = _created(_upload(client, filename=filename, content=content))
    assert document["filename"] == filename
    assert document["size"] == len(content)
    response = client.get(f"{KNOWLEDGE}/{document['id']}/file", headers=ALICE)
    assert response.status_code == 200
    assert response.content == content
    assert response.headers["content-type"] == media_type
    assert response.headers["content-disposition"] == f"attachment; filename*=UTF-8''{quote(filename, safe='')}"
    assert response.headers["x-content-type-options"] == "nosniff"


@pytest.mark.parametrize(
    ("filename", "content"),
    [
        ("脚本.html", b"<html></html>"),
        ("空白.txt", b""),
        ("乱码.md", b"\xff"),
        ("包含空字符.txt", b"first\0last"),
        ("伪装成文档.pdf", b"not a PDF"),
        ("伪造PDF文件头.pdf", b"%PDF-not a PDF"),
        ("缺少结束标记.pdf", b"%PDF-1.7\ntruncated"),
        ("伪装成文档.docx", b"not a DOCX"),
    ],
)
def test_invalid_uploads_are_rejected_without_creating_a_document(library, filename, content):
    client, _ = library
    assert _upload(client, filename=filename, content=content).status_code == 422
    assert client.get(KNOWLEDGE, headers=ALICE, params={"scope": "mine"}).json()["items"] == []


def test_uploads_over_the_size_limit_are_rejected(library, monkeypatch):
    client, _ = library
    monkeypatch.setattr(knowledge, "MAX_DOCUMENT_BYTES", 3)
    assert _upload(client, content=b"1234").status_code == 413
    assert client.get(KNOWLEDGE, headers=ALICE, params={"scope": "mine"}).json()["items"] == []


def test_docx_requires_open_xml_document_structure(library):
    client, _ = library
    manifest = '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types" />'
    document = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body /></w:document>'
    for payload, status in [(document, 201), ("not XML", 422)]:
        buffer = BytesIO()
        with ZipFile(buffer, "w") as archive:
            archive.writestr("[Content_Types].xml", manifest)
            archive.writestr("word/document.xml", payload)
        response = _upload(client, filename="用法.docx", content=buffer.getvalue())
        assert response.status_code == status


def test_sqlite_snapshot_restores_metadata_visibility_and_file_bytes(library, tmp_path):
    client, path = library
    public_bytes = "公开原文".encode("utf-8")
    private_bytes = "私有原文".encode("utf-8")
    public = _created(_upload(client, content=public_bytes, visibility="public", tags="恢复,公开"))
    private = _created(_upload(client, content=private_bytes, description="保留原始元数据"))
    snapshot_path = tmp_path / "restored.db"

    with (
        closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as source,
        closing(sqlite3.connect(snapshot_path)) as destination,
    ):
        source.backup(destination)
        assert destination.execute("PRAGMA quick_check").fetchone() == ("ok",)

    public_path = f"{KNOWLEDGE}/{public['id']}"
    private_path = f"{KNOWLEDGE}/{private['id']}"
    assert client.delete(public_path, headers=ALICE).status_code == 204
    assert client.patch(private_path, headers=ALICE, json={"title": "快照后修改"}).status_code == 200
    with _client(snapshot_path) as restored:
        assert restored.get(public_path, headers=BOB).json() == {**public, "is_mine": False}
        assert restored.get(f"{public_path}/file", headers=BOB).content == public_bytes
        assert restored.get(private_path, headers=ALICE).json() == private
        assert restored.get(f"{private_path}/file", headers=ALICE).content == private_bytes
        assert restored.get(f"{private_path}/file", headers=BOB).status_code == 404


def test_content_endpoint_returns_full_untruncated_text_and_enforces_limits(library, monkeypatch):
    client, _ = library
    monkeypatch.setattr(knowledge_service, "PREVIEW_MAX_CHARS", 20)
    full_text = "---\nsource: notion\ntags: [AI, 宠物]\n---\n\n# 完整标题\n\n" + ("正文字段 " * 30)
    document = _created(_upload(client, filename="提示词合集.md", content=full_text.encode("utf-8-sig"), visibility="public"))
    private_doc = _created(_upload(client, filename="私有笔记.txt", content="私有完整正文".encode("utf-8")))
    pdf_doc = _created(_upload(client, filename="手册.pdf", content=b"%PDF-1.7\n%%EOF\n"))

    # Preview remains bounded for backwards compatibility while /content returns full text
    assert client.get(f"{KNOWLEDGE}/{document['id']}/preview", headers=BOB).json() == {
        "kind": "text",
        "text": full_text[:20],
        "truncated": True,
    }
    content_res = client.get(f"{KNOWLEDGE}/{document['id']}/content", headers=BOB)
    assert content_res.status_code == 200
    assert content_res.headers["cache-control"] == "private, no-store"
    assert content_res.json()["text"] == full_text
    assert content_res.json()["format"] == "markdown"

    assert client.get(f"{KNOWLEDGE}/{private_doc['id']}/content", headers=BOB).status_code == 404
    assert client.get(f"{KNOWLEDGE}/{private_doc['id']}/content", headers=ALICE).json()["format"] == "text"
    assert client.get(f"{KNOWLEDGE}/{pdf_doc['id']}/content", headers=ALICE).status_code == 422

    monkeypatch.setattr(knowledge_service, "MAX_TEXT_EDIT_BYTES", 10)
    assert client.get(f"{KNOWLEDGE}/{document['id']}/content", headers=ALICE).status_code == 413


def test_owner_can_update_text_content_and_sync_size_search_and_download(library, monkeypatch):
    client, _ = library
    document = _created(_upload(client, filename="常用提示词.md", content=b"# Old\ninitial", visibility="public"))
    pdf_doc = _created(_upload(client, filename="手册.pdf", content=b"%PDF-1.7\n%%EOF\n"))
    detail = f"{KNOWLEDGE}/{document['id']}"

    assert client.put(f"{detail}/content", json={"content": "no auth"}).status_code == 401
    for headers in (BOB, ADMIN):
        assert client.put(f"{detail}/content", headers=headers, json={"content": "hijack"}).status_code == 404

    new_body = "  # 保留前导空格\n\n新增关键词：金毛犬写实摄影  \n"
    updated = client.put(f"{detail}/content", headers=ALICE, json={"content": new_body})
    assert updated.status_code == 200
    assert updated.headers["cache-control"] == "private, no-store"
    assert updated.json()["size"] == len(new_body.encode("utf-8"))
    assert client.get(f"{detail}/content", headers=BOB).json()["text"] == new_body
    assert client.get(f"{detail}/file", headers=BOB).content == new_body.encode("utf-8")
    assert client.get(f"{KNOWLEDGE}/search", headers=BOB, params={"q": "金毛犬写实摄影"}).json()["items"][0]["id"] == document["id"]

    # Validation checks
    assert client.put(f"{detail}/content", headers=ALICE, json={"content": ""}).status_code == 422
    assert client.put(f"{detail}/content", headers=ALICE, json={"content": "bad\0text"}).status_code == 422
    assert client.put(f"{KNOWLEDGE}/{pdf_doc['id']}/content", headers=ALICE, json={"content": "text"}).status_code == 422

    monkeypatch.setattr(knowledge_service, "MAX_TEXT_EDIT_BYTES", 8)
    assert client.put(f"{detail}/content", headers=ALICE, json={"content": "123456789"}).status_code == 413


def test_owner_can_replace_file_and_create_text_document_online(library, monkeypatch):
    client, _ = library
    # 1. Create online text document
    assert client.post(f"{KNOWLEDGE}/text", json={"title": "未登录", "content": "hi"}).status_code == 401
    created_resp = client.post(
        f"{KNOWLEDGE}/text",
        headers=ALICE,
        json={
            "title": "AI 宠物: 提示词/合集",
            "description": "在线新建",
            "tags": "AI，宠物",
            "visibility": "public",
            "format": "md",
            "content": "  # Hello\n```bash\necho ok\n```\n",
        },
    )
    created = _created(created_resp)
    assert created["filename"].endswith(".md")
    assert "/" not in created["filename"] and ":" not in created["filename"]
    assert created["tags"] == ["AI", "宠物"]
    assert client.get(f"{KNOWLEDGE}/{created['id']}/content", headers=BOB).json()["text"] == "  # Hello\n```bash\necho ok\n```\n"

    assert client.post(
        f"{KNOWLEDGE}/text",
        headers=ALICE,
        json={"title": "空正文", "content": ""},
    ).status_code == 422

    # 2. Replace file bytes & filename
    detail = f"{KNOWLEDGE}/{created['id']}"
    new_pdf = b"%PDF-1.7\n%updated\n%%EOF\n"
    for headers in (BOB, ADMIN):
        assert client.put(
            f"{detail}/file",
            headers=headers,
            files={"file": ("替换.pdf", new_pdf, "application/pdf")},
        ).status_code == 404

    assert client.put(
        f"{detail}/file",
        headers=ALICE,
        files={"file": ("坏文件.html", b"<html></html>", "text/html")},
    ).status_code == 422

    replaced = client.put(
        f"{detail}/file",
        headers=ALICE,
        files={"file": ("新版手册.pdf", new_pdf, "application/pdf")},
    )
    assert replaced.status_code == 200
    assert replaced.json()["filename"] == "新版手册.pdf"
    assert replaced.json()["size"] == len(new_pdf)
    assert client.get(f"{detail}/file", headers=BOB).content == new_pdf

    monkeypatch.setattr(knowledge, "MAX_DOCUMENT_BYTES", 4)
    assert client.put(
        f"{detail}/file",
        headers=ALICE,
        files={"file": ("太大.txt", b"12345", "text/plain")},
    ).status_code == 413
