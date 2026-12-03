from __future__ import annotations

from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, Query, Response, UploadFile
from pydantic import BaseModel, ConfigDict, Field, field_validator

from api.support import require_admin
from services.config import DATA_DIR
from services.knowledge_service import (
    MAX_DOCUMENT_BYTES,
    SEARCH_MAX_DOCS,
    DocumentTooLargeError,
    KnowledgeService,
    build_text_filename,
    validate_text_body,
)


Visibility = Literal["public", "private"]
TextFormat = Literal["md", "txt"]
PRIVATE_RESPONSE = {"Cache-Control": "private, no-store"}


def _parse_tags(raw_tags: str) -> list[str]:
    tags = list(dict.fromkeys(tag.strip() for tag in raw_tags.replace("，", ",").split(",") if tag.strip()))
    if len(tags) > 8 or any(len(tag) > 32 or "\n" in tag or "\r" in tag for tag in tags):
        raise HTTPException(422, detail={"error": "最多填写 8 个标签，每个标签最多 32 字符"})
    return tags


class DocumentFields(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    title: str = Field(min_length=1, max_length=120)
    description: str = Field(default="", max_length=1000)
    tags: str = Field(default="", max_length=300)
    visibility: Visibility = "private"

    def values(self) -> dict:
        return {
            "title": self.title,
            "description": self.description,
            "tags": _parse_tags(self.tags),
            "is_public": self.visibility == "public",
        }


class CreateTextDocument(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    description: str = Field(default="", max_length=1000)
    tags: str = Field(default="", max_length=300)
    visibility: Visibility = "private"
    format: TextFormat = "md"
    filename: str = Field(default="", max_length=180)
    content: str

    @field_validator("title", "description", "tags", "filename", mode="before")
    @classmethod
    def _strip_metadata_strings(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value

    def metadata_values(self) -> dict:
        return {
            "title": self.title,
            "description": self.description,
            "tags": _parse_tags(self.tags),
            "is_public": self.visibility == "public",
        }


class DocumentContentUpdate(BaseModel):
    content: str


class SearchQuery(BaseModel):
    model_config = ConfigDict(extra="forbid")

    q: str = Field(min_length=1, max_length=120)
    limit: int = Field(default=5, ge=1, le=20)
    offset: int = Field(default=0, ge=0, le=SEARCH_MAX_DOCS)


def _owner(authorization: str | None = Header(default=None)) -> str:
    identity = require_admin(authorization)
    return str(identity.get("owner_key") or f"user:{identity['id']}")


Owner = Annotated[str, Depends(_owner)]


def _missing() -> HTTPException:
    return HTTPException(404, detail={"error": "文档不存在或你无权访问"}, headers=PRIVATE_RESPONSE)


def create_router(path: Path | None = None) -> APIRouter:
    store = KnowledgeService(path or DATA_DIR / "knowledge.db")
    router = APIRouter(prefix="/api/knowledge")

    @router.get("")
    def list_documents(
        owner: Owner,
        response: Response,
        scope: Literal["public", "mine"] = "public",
        q: Annotated[str, Query(max_length=120)] = "",
        limit: Annotated[int, Query(ge=1, le=50)] = 20,
        offset: Annotated[int, Query(ge=0)] = 0,
    ):
        response.headers.update(PRIVATE_RESPONSE)
        return store.list(owner, mine=scope == "mine", query=q.strip(), limit=limit, offset=offset)

    @router.post("", status_code=201)
    def upload_document(
        owner: Owner,
        response: Response,
        file: Annotated[UploadFile, File()],
        title: Annotated[str, Form(min_length=1, max_length=120)],
        description: Annotated[str, Form(max_length=1000)] = "",
        tags: Annotated[str, Form(max_length=300)] = "",
        visibility: Annotated[Visibility, Form()] = "private",
    ):
        response.headers.update(PRIVATE_RESPONSE)
        if not title.strip():
            raise HTTPException(422, detail={"error": "请输入文档标题"})
        fields = DocumentFields(title=title, description=description, tags=tags, visibility=visibility)
        content = file.file.read(MAX_DOCUMENT_BYTES + 1)
        if len(content) > MAX_DOCUMENT_BYTES:
            raise HTTPException(413, detail={"error": "文档不能超过 20 MB"})
        try:
            return store.create(owner, filename=file.filename or "", content=content, **fields.values())
        except ValueError as exc:
            raise HTTPException(422, detail={"error": str(exc)}) from exc

    @router.post("/text", status_code=201)
    def create_text_document(owner: Owner, payload: CreateTextDocument, response: Response):
        response.headers.update(PRIVATE_RESPONSE)
        try:
            encoded = validate_text_body(payload.content)
            ext = ".md" if payload.format == "md" else ".txt"
            filename = build_text_filename(payload.title, ext, payload.filename)
            return store.create(owner, filename=filename, content=encoded, **payload.metadata_values())
        except DocumentTooLargeError as exc:
            raise HTTPException(413, detail={"error": str(exc)}) from exc
        except ValueError as exc:
            raise HTTPException(422, detail={"error": str(exc)}) from exc

    @router.get("/search")
    def search_documents(
        owner: Owner,
        response: Response,
        params: Annotated[SearchQuery, Query()],
    ):
        query = " ".join(params.q.split())
        if not query:
            raise HTTPException(422, detail={"error": "请输入检索关键词"})
        response.headers.update(PRIVATE_RESPONSE)
        return store.search(owner, query=query, limit=params.limit, offset=params.offset)

    @router.get("/{document_id}")
    def get_document(document_id: str, owner: Owner, response: Response):
        doc = store.get(owner, document_id)
        if doc is None:
            raise _missing()
        response.headers.update(PRIVATE_RESPONSE)
        return doc

    @router.get("/{document_id}/preview")
    def preview_document(document_id: str, owner: Owner, response: Response):
        preview = store.preview(owner, document_id)
        if preview is None:
            raise _missing()
        response.headers.update(PRIVATE_RESPONSE)
        return preview

    @router.get("/{document_id}/content")
    def read_document_content(document_id: str, owner: Owner, response: Response):
        try:
            payload = store.read_text_content(owner, document_id)
        except DocumentTooLargeError as exc:
            raise HTTPException(413, detail={"error": str(exc)}, headers=PRIVATE_RESPONSE) from exc
        except ValueError as exc:
            raise HTTPException(422, detail={"error": str(exc)}, headers=PRIVATE_RESPONSE) from exc
        if payload is None:
            raise _missing()
        response.headers.update(PRIVATE_RESPONSE)
        return payload

    @router.put("/{document_id}/content")
    def update_document_content(
        document_id: str, owner: Owner, payload: DocumentContentUpdate, response: Response
    ):
        try:
            doc = store.update_content(owner, document_id, text=payload.content)
        except DocumentTooLargeError as exc:
            raise HTTPException(413, detail={"error": str(exc)}, headers=PRIVATE_RESPONSE) from exc
        except ValueError as exc:
            raise HTTPException(422, detail={"error": str(exc)}, headers=PRIVATE_RESPONSE) from exc
        if doc is None:
            raise _missing()
        response.headers.update(PRIVATE_RESPONSE)
        return doc

    @router.get("/{document_id}/file")
    def download_document(document_id: str, owner: Owner) -> Response:
        doc = store.download(owner, document_id)
        if doc is None:
            raise _missing()
        filename, content_type, content = doc
        return Response(
            content,
            media_type=content_type,
            headers={
                **PRIVATE_RESPONSE,
                "Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename, safe='')}",
                "X-Content-Type-Options": "nosniff",
            },
        )

    @router.put("/{document_id}/file")
    def replace_document_file(
        document_id: str,
        owner: Owner,
        response: Response,
        file: Annotated[UploadFile, File()],
    ):
        response.headers.update(PRIVATE_RESPONSE)
        content = file.file.read(MAX_DOCUMENT_BYTES + 1)
        if len(content) > MAX_DOCUMENT_BYTES:
            raise HTTPException(413, detail={"error": "文档不能超过 20 MB"}, headers=PRIVATE_RESPONSE)
        try:
            doc = store.replace_file(owner, document_id, filename=file.filename or "", content=content)
        except ValueError as exc:
            raise HTTPException(422, detail={"error": str(exc)}, headers=PRIVATE_RESPONSE) from exc
        if doc is None:
            raise _missing()
        return doc

    @router.patch("/{document_id}")
    def update_document(document_id: str, owner: Owner, fields: DocumentFields, response: Response):
        doc = store.update(owner, document_id, **fields.values())
        if doc is None:
            raise _missing()
        response.headers.update(PRIVATE_RESPONSE)
        return doc

    @router.delete("/{document_id}", status_code=204)
    def delete_document(document_id: str, owner: Owner) -> Response:
        if not store.delete(owner, document_id):
            raise _missing()
        return Response(status_code=204, headers=PRIVATE_RESPONSE)

    return router
