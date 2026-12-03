from __future__ import annotations

import io
import re
import sqlite3
from contextlib import closing
from datetime import UTC, datetime
from html.parser import HTMLParser
from pathlib import Path
from typing import Literal
from uuid import uuid4
from xml.etree.ElementTree import ParseError, XMLPullParser
from zipfile import BadZipFile, ZipFile


MAX_DOCUMENT_BYTES = 20 * 1024 * 1024
MAX_TEXT_EDIT_BYTES = 2 * 1024 * 1024
DOCUMENT_TYPES = {
    ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
}
TEXT_CONTENT_TYPES = (DOCUMENT_TYPES[".txt"], DOCUMENT_TYPES[".md"])
PREVIEW_MAX_CHARS = 12_000
SEARCH_MAX_DOCS = 500
SEARCH_MAX_BYTES = 128 * 1024
SEARCH_SNIPPET_CHARS = 800

DOCUMENT_FIELDS = """id, owner, filename, title, description, tags, is_public, content_type,
size, created_at, updated_at"""


class DocumentTooLargeError(ValueError):
    """Raised when a text document exceeds the inline read/edit size limit."""


def validate_text_body(text: str) -> bytes:
    """Validate inline text/markdown body and return UTF-8 bytes."""
    if "\0" in text:
        raise ValueError("文本文档包含无效字符")
    encoded = text.encode("utf-8")
    if not encoded:
        raise ValueError("文档正文不能为空")
    if len(encoded) > MAX_TEXT_EDIT_BYTES:
        raise DocumentTooLargeError("在线编辑仅支持 2 MB 以内的文本文档，请下载后本地修改并替换原文件")
    return encoded


def build_text_filename(title: str, ext: Literal[".md", ".txt"], raw_filename: str = "") -> str:
    """Build a safe .md or .txt filename from an explicit filename or document title."""
    candidate = raw_filename.replace("\\", "/").rsplit("/", 1)[-1].strip()
    candidate = "".join(ch for ch in candidate if ord(ch) >= 32 and ord(ch) != 127)
    if candidate:
        suffix = Path(candidate).suffix.lower()
        if suffix not in {".md", ".txt"}:
            candidate = f"{candidate}{ext}"
        if len(candidate) <= 180:
            return candidate
        stem = Path(candidate).stem[: 180 - len(Path(candidate).suffix)]
        return f"{stem or '文档'}{Path(candidate).suffix.lower()}"

    safe_stem = "".join(
        ch for ch in title.strip() if ord(ch) >= 32 and ord(ch) != 127 and ch not in '<>:"/\\|?*'
    ).strip(". ")
    safe_stem = safe_stem[:100].strip() or "文档"
    return f"{safe_stem}{ext}"


def _docx_xml_root(archive: ZipFile, filename: str) -> str:
    with archive.open(filename) as source:
        prefix = source.read(32 * 1024)
    parser = XMLPullParser(events=("start",))
    parser.feed(prefix)
    return next((element.tag for _, element in parser.read_events()), "")


def validate_document(filename: str, content: bytes) -> tuple[str, str]:
    name = filename.replace("\\", "/").rsplit("/", 1)[-1].strip()
    suffix = Path(name).suffix.lower()
    if not name or len(name) > 180 or any(ord(char) < 32 or ord(char) == 127 for char in name):
        raise ValueError("文件名无效或超过 180 字符")
    if suffix not in DOCUMENT_TYPES:
        raise ValueError("请选择 PDF、DOCX、TXT 或 Markdown 文档")
    if not content or len(content) > MAX_DOCUMENT_BYTES:
        raise ValueError("文件须大于 0 B 且不超过 20 MB")
    if suffix == ".pdf" and (
        not re.match(rb"%PDF-[12]\.\d(?:\r|\n)", content) or not content.rstrip().endswith(b"%%EOF")
    ):
        raise ValueError("文件内容不是有效的 PDF")
    if suffix == ".docx":
        try:
            with ZipFile(io.BytesIO(content)) as archive:
                package = _docx_xml_root(archive, "[Content_Types].xml")
                document = _docx_xml_root(archive, "word/document.xml")
                if package != "{http://schemas.openxmlformats.org/package/2006/content-types}Types" or document not in {
                    "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}document",
                    "{http://purl.oclc.org/ooxml/wordprocessingml/main}document",
                }:
                    raise ValueError("文件内容不是有效的 DOCX")
        except (BadZipFile, KeyError, ParseError, RuntimeError, NotImplementedError) as exc:
            raise ValueError("文件内容不是有效的 DOCX") from exc
    if suffix in {".txt", ".md"}:
        try:
            decoded = content.decode("utf-8-sig")
        except UnicodeDecodeError as exc:
            raise ValueError("请使用 UTF-8 编码的文本文档") from exc
        if "\0" in decoded:
            raise ValueError("文本文档包含无效字符")
    return name, DOCUMENT_TYPES[suffix]


def _metadata(row: sqlite3.Row, owner: str) -> dict[str, object]:
    return {
        "id": row["id"],
        "title": row["title"],
        "description": row["description"],
        "tags": row["tags"].split("\n") if row["tags"] else [],
        "visibility": "public" if row["is_public"] else "private",
        "is_mine": row["owner"] == owner,
        "filename": row["filename"],
        "size": row["size"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


class _TextExtractor(HTMLParser):
    _hidden = frozenset({"script", "style", "template"})
    _blocks = frozenset({"br", "div", "li", "p", "pre", "table", "td", "tr", "h1", "h2", "h3", "h4", "h5", "h6"})

    def __init__(self) -> None:
        super().__init__(convert_charrefs=False)
        self.parts: list[str] = []
        self.hidden: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in self._hidden:
            self.hidden.append(tag)
        elif tag in self._blocks:
            self.handle_data(" ")

    def handle_endtag(self, tag: str) -> None:
        if self.hidden and self.hidden[-1] == tag:
            self.hidden.pop()
        elif tag in self._blocks:
            self.handle_data(" ")

    def handle_data(self, data: str) -> None:
        if not self.hidden:
            self.parts.append(data)

    def handle_entityref(self, name: str) -> None:
        self.handle_data(f"&{name};")

    def handle_charref(self, name: str) -> None:
        self.handle_data(f"&#{name};")


def _search_text(text: str) -> str:
    extractor = _TextExtractor()
    try:
        extractor.feed(text)
        extractor.close()
    except AssertionError:
        # Keep text parsed before a malformed HTML declaration.
        pass
    return " ".join("".join(extractor.parts).split())


def _read_text(db: sqlite3.Connection, rowid: int, limit: int) -> tuple[str, bool]:
    with db.blobopen("knowledge_documents", "content", rowid, readonly=True) as blob:
        return blob.read(limit).decode("utf-8-sig", errors="ignore"), len(blob) > limit


def _snippet(text: str, center: int) -> str:
    start = max(0, center - 180)
    prefix = "…" if start else ""
    end = start + SEARCH_SNIPPET_CHARS - len(prefix)
    if end < len(text):
        return prefix + text[start:end - 1] + "…"
    return prefix + text[start:end]


class KnowledgeService:
    def __init__(self, path: Path) -> None:
        self.path = path

    def _connect(self) -> sqlite3.Connection:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        db = sqlite3.connect(self.path, timeout=15)
        db.row_factory = sqlite3.Row
        try:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS knowledge_documents (
                    id TEXT PRIMARY KEY,
                    owner TEXT NOT NULL,
                    filename TEXT NOT NULL,
                    title TEXT NOT NULL,
                    description TEXT NOT NULL,
                    tags TEXT NOT NULL,
                    is_public INTEGER NOT NULL CHECK(is_public IN (0, 1)),
                    content_type TEXT NOT NULL,
                    size INTEGER NOT NULL,
                    content BLOB NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS knowledge_public_created
                    ON knowledge_documents (is_public, created_at DESC, id DESC);
                CREATE INDEX IF NOT EXISTS knowledge_owner_created
                    ON knowledge_documents (owner, created_at DESC, id DESC);
            """)
        except sqlite3.Error:
            db.close()
            raise
        return db

    def list(self, owner: str, *, mine: bool, query: str, limit: int, offset: int) -> dict[str, object]:
        with closing(self._connect()) as db:
            rows = db.execute(
                f"""SELECT {DOCUMENT_FIELDS} FROM knowledge_documents
                    WHERE ((? = 1 AND owner = ?) OR (? = 0 AND is_public = 1))
                    AND (? = '' OR instr(lower(title), lower(?)) > 0 OR instr(lower(tags), lower(?)) > 0)
                    ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?""",
                (mine, owner, mine, query, query, query, limit + 1, offset),
            ).fetchall()
        return {"items": [_metadata(row, owner) for row in rows[:limit]], "has_more": len(rows) > limit}

    def create(
        self,
        owner: str,
        *,
        filename: str,
        title: str,
        description: str,
        tags: list[str],
        is_public: bool,
        content: bytes,
    ) -> dict[str, object]:
        filename, content_type = validate_document(filename, content)
        document_id = uuid4().hex
        now = datetime.now(UTC).isoformat()
        with closing(self._connect()) as db, db:
            db.execute(
                """INSERT INTO knowledge_documents
                   (id, owner, filename, title, description, tags, is_public, content_type, size, content,
                    created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (document_id, owner, filename, title, description, "\n".join(tags), is_public, content_type,
                 len(content), content, now, now),
            )
            row = db.execute(f"SELECT {DOCUMENT_FIELDS} FROM knowledge_documents WHERE id = ?", (document_id,)).fetchone()
            return _metadata(row, owner)

    def get(self, owner: str, document_id: str) -> dict[str, object] | None:
        with closing(self._connect()) as db:
            row = db.execute(
                f"SELECT {DOCUMENT_FIELDS} FROM knowledge_documents WHERE id = ? AND (owner = ? OR is_public = 1)",
                (document_id, owner),
            ).fetchone()
        return _metadata(row, owner) if row else None

    def preview(self, owner: str, document_id: str) -> dict[str, object] | None:
        with closing(self._connect()) as db:
            db.execute("BEGIN")
            row = db.execute(
                """SELECT rowid, content_type FROM knowledge_documents
                   WHERE id = ? AND (owner = ? OR is_public = 1)""",
                (document_id, owner),
            ).fetchone()
            if row is None:
                return None
            if row["content_type"] not in TEXT_CONTENT_TYPES:
                return {"kind": "download"}
            text, truncated = _read_text(db, row["rowid"], PREVIEW_MAX_CHARS * 4 + 3)
            return {"kind": "text", "text": text[:PREVIEW_MAX_CHARS], "truncated": truncated or len(text) > PREVIEW_MAX_CHARS}

    def search(self, owner: str, *, query: str, limit: int, offset: int) -> dict[str, object]:
        matcher = re.compile(re.escape(query), re.IGNORECASE)
        items: list[dict[str, str]] = []
        skipped = 0
        with closing(self._connect()) as db:
            db.execute("BEGIN")
            candidates = db.execute(
                """SELECT rowid, id, title, filename, tags FROM knowledge_documents
                   WHERE (owner = ? OR is_public = 1) AND content_type IN (?, ?)
                   ORDER BY created_at DESC, id DESC LIMIT ?""",
                (owner, *TEXT_CONTENT_TYPES, SEARCH_MAX_DOCS),
            )
            for row in candidates:
                text, _ = _read_text(db, row["rowid"], SEARCH_MAX_BYTES)
                text = _search_text(text)
                hit = matcher.search(text)
                if hit is None and not any(
                    matcher.search(row[field]) for field in ("title", "filename", "tags")
                ):
                    continue
                if skipped < offset:
                    skipped += 1
                    continue
                if len(items) == limit:
                    return {"items": items, "has_more": True}
                items.append({
                    "id": row["id"],
                    "title": row["title"],
                    "filename": row["filename"],
                    "snippet": _snippet(text, hit.start() if hit else 0),
                })
        return {"items": items, "has_more": False}

    def download(self, owner: str, document_id: str) -> tuple[str, str, bytes] | None:
        with closing(self._connect()) as db:
            row = db.execute(
                "SELECT filename, content_type, content FROM knowledge_documents WHERE id = ? AND (owner = ? OR is_public = 1)",
                (document_id, owner),
            ).fetchone()
        return (row["filename"], row["content_type"], row["content"]) if row else None

    def update(
        self, owner: str, document_id: str, *, title: str, description: str, tags: list[str], is_public: bool
    ) -> dict[str, object] | None:
        with closing(self._connect()) as db, db:
            result = db.execute(
                """UPDATE knowledge_documents SET title = ?, description = ?, tags = ?, is_public = ?, updated_at = ?
                   WHERE id = ? AND owner = ?""",
                (title, description, "\n".join(tags), is_public, datetime.now(UTC).isoformat(), document_id, owner),
            )
            if result.rowcount == 0:
                return None
            row = db.execute(f"SELECT {DOCUMENT_FIELDS} FROM knowledge_documents WHERE id = ?", (document_id,)).fetchone()
            return _metadata(row, owner)

    def delete(self, owner: str, document_id: str) -> bool:
        with closing(self._connect()) as db, db:
            return db.execute("DELETE FROM knowledge_documents WHERE id = ? AND owner = ?", (document_id, owner)).rowcount > 0

    def read_text_content(self, owner: str, document_id: str) -> dict[str, object] | None:
        """Read full text content for an accessible TXT or Markdown document within inline limit."""
        with closing(self._connect()) as db:
            db.execute("BEGIN")
            row = db.execute(
                """SELECT rowid, filename, content_type, size, updated_at FROM knowledge_documents
                   WHERE id = ? AND (owner = ? OR is_public = 1)""",
                (document_id, owner),
            ).fetchone()
            if row is None:
                return None
            if row["content_type"] not in TEXT_CONTENT_TYPES:
                raise ValueError("仅支持在线读取 TXT 或 Markdown 文档内容")
            if int(row["size"]) > MAX_TEXT_EDIT_BYTES:
                raise DocumentTooLargeError("文档超过 2 MB，请下载后查看或替换文件")
            with db.blobopen("knowledge_documents", "content", row["rowid"], readonly=True) as blob:
                if len(blob) > MAX_TEXT_EDIT_BYTES:
                    raise DocumentTooLargeError("文档超过 2 MB，请下载后查看或替换文件")
                text = blob.read().decode("utf-8-sig", errors="replace")
            return {
                "text": text,
                "format": "markdown" if row["content_type"] == DOCUMENT_TYPES[".md"] else "text",
                "filename": row["filename"],
                "size": row["size"],
                "updated_at": row["updated_at"],
            }

    def update_content(self, owner: str, document_id: str, *, text: str) -> dict[str, object] | None:
        """Update inline text content for an owner's TXT or Markdown document."""
        with closing(self._connect()) as db, db:
            existing = db.execute(
                "SELECT content_type FROM knowledge_documents WHERE id = ? AND owner = ?",
                (document_id, owner),
            ).fetchone()
            if existing is None:
                return None
            if existing["content_type"] not in TEXT_CONTENT_TYPES:
                raise ValueError("仅支持在线修改 TXT 或 Markdown 文档正文")
            encoded = validate_text_body(text)
            now = datetime.now(UTC).isoformat()
            db.execute(
                """UPDATE knowledge_documents SET content = ?, size = ?, updated_at = ?
                   WHERE id = ? AND owner = ?""",
                (encoded, len(encoded), now, document_id, owner),
            )
            row = db.execute(f"SELECT {DOCUMENT_FIELDS} FROM knowledge_documents WHERE id = ?", (document_id,)).fetchone()
            return _metadata(row, owner)

    def replace_file(
        self, owner: str, document_id: str, *, filename: str, content: bytes
    ) -> dict[str, object] | None:
        """Replace the underlying file bytes and filename for an owner's document."""
        with closing(self._connect()) as db, db:
            existing = db.execute(
                "SELECT id FROM knowledge_documents WHERE id = ? AND owner = ?",
                (document_id, owner),
            ).fetchone()
            if existing is None:
                return None
            clean_name, content_type = validate_document(filename, content)
            now = datetime.now(UTC).isoformat()
            db.execute(
                """UPDATE knowledge_documents
                   SET filename = ?, content_type = ?, size = ?, content = ?, updated_at = ?
                   WHERE id = ? AND owner = ?""",
                (clean_name, content_type, len(content), content, now, document_id, owner),
            )
            row = db.execute(f"SELECT {DOCUMENT_FIELDS} FROM knowledge_documents WHERE id = ?", (document_id,)).fetchone()
            return _metadata(row, owner)
