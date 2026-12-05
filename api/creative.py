from __future__ import annotations

import base64
import binascii
import io
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Header, HTTPException, Response
from PIL import Image, ImageOps
from pydantic import BaseModel, Field, StringConstraints, field_validator, model_validator

from api.support import require_identity
from services.config import DATA_DIR

CreativeKind = Literal["prompt", "style", "skill", "asset"]
AssetCategory = Literal["", "model", "scene", "product", "style"]
VALID_ASSET_CATEGORIES = {"model", "scene", "product", "style"}
MAX_COVER_BYTES = 25 * 1024 * 1024
MAX_IMAGE_PIXELS = 40_000_000
TARGET_STORED_MAX_SIDE = 1280
TARGET_STORED_BYTES = 1_500_000
EXAMPLE_THUMBNAIL_MAX_SIDE = 512
THUMBNAIL_CACHE_SECONDS = 86_400
MAX_EXAMPLES = 6
MAX_TAGS = 10
MAX_TAG_LENGTH = 16
EncodedImage = Annotated[str, StringConstraints(max_length=(MAX_COVER_BYTES + 2) // 3 * 4)]
ITEM_COLUMNS = """
    creative_items.id, kind, asset_category, title, content, updated_at, creative_items.owner_id, cover IS NOT NULL AS has_cover,
    (SELECT group_concat(id) FROM (
        SELECT id FROM creative_examples WHERE item_id = creative_items.id ORDER BY position
    )) AS example_ids
"""
ITEM_WITH_FAVORITE = f"{ITEM_COLUMNS}, creative_favorites.item_id IS NOT NULL AS is_favorite"
ITEMS_BY_OWNER = """
    FROM creative_items
    LEFT JOIN creative_favorites ON creative_favorites.item_id = creative_items.id
        AND creative_favorites.owner_id = ?
"""


def _normalize_tags(raw_tags: list[str]) -> list[str]:
    normalized: list[str] = []
    seen: set[str] = set()
    for raw in raw_tags:
        tag = " ".join(raw.strip().lstrip("#").split())
        if not tag:
            continue
        if len(tag) > MAX_TAG_LENGTH:
            raise ValueError(f"单个标签最多 {MAX_TAG_LENGTH} 个字符")
        key = tag.casefold()
        if key in seen:
            continue
        seen.add(key)
        normalized.append(tag)
        if len(normalized) > MAX_TAGS:
            raise ValueError(f"每条最多添加 {MAX_TAGS} 个标签")
    return normalized


class ExampleInput(BaseModel):
    id: UUID | None = None
    data: EncodedImage | None = None

    @model_validator(mode="after")
    def validate_source(self):
        if (self.id is None) == (self.data is None):
            raise ValueError("请选择已有示例图或上传图片")
        return self


class CreativeInput(BaseModel):
    kind: CreativeKind
    asset_category: AssetCategory = ""
    title: Annotated[str, StringConstraints(strip_whitespace=True, max_length=60)] = ""
    content: Annotated[str, StringConstraints(strip_whitespace=True, max_length=16_000)] = ""
    tags: list[str] | None = None
    cover: EncodedImage | None = None
    examples: Annotated[list[ExampleInput], Field(max_length=MAX_EXAMPLES)] | None = None

    @field_validator("tags")
    @classmethod
    def validate_tags(cls, value: list[str] | None) -> list[str] | None:
        if value is None:
            return None
        return _normalize_tags(value)

    @model_validator(mode="after")
    def validate_kind_fields(self):
        if self.kind == "asset":
            if self.asset_category not in VALID_ASSET_CATEGORIES:
                raise ValueError("请选择视觉资产分类")
            if not self.content and not self.examples and not self.cover:
                raise ValueError("视觉资产至少需要上传一张参考图或填写特征描述")
        else:
            if not self.content:
                raise ValueError("请输入正文内容")
            self.asset_category = ""
        return self


class FavoriteInput(BaseModel):
    favorite: bool


class AuthContext(BaseModel):
    id: str
    is_admin: bool


def _identity(authorization: str | None = Header(default=None)) -> AuthContext:
    identity = require_identity(authorization)
    return AuthContext(id=str(identity["id"]), is_admin=identity.get("role") == "admin")


AuthUser = Annotated[AuthContext, Depends(_identity)]


def _save_webp_within_budget(image: Image.Image) -> bytes:
    has_alpha = image.mode in ("RGBA", "LA") or "transparency" in image.info
    working = image.convert("RGBA" if has_alpha else "RGB")
    working.thumbnail((TARGET_STORED_MAX_SIDE, TARGET_STORED_MAX_SIDE), Image.Resampling.LANCZOS)

    best = b""
    for scale_side in (None, 960, 720):
        candidate = working
        if scale_side is not None and max(candidate.size) > scale_side:
            candidate = working.copy()
            candidate.thumbnail((scale_side, scale_side), Image.Resampling.LANCZOS)
        qualities = (86, 76, 66, 56, 46) if scale_side is None else (72, 56)
        for quality in qualities:
            output = io.BytesIO()
            candidate.save(output, "WEBP", quality=quality, method=4)
            data = output.getvalue()
            best = data
            if len(data) <= TARGET_STORED_BYTES:
                return data
    return best


def _example_thumbnail(data: bytes) -> bytes:
    with Image.open(io.BytesIO(data), formats=["WEBP"]) as source:
        if max(source.size) <= EXAMPLE_THUMBNAIL_MAX_SIDE:
            return data
        bounds = (EXAMPLE_THUMBNAIL_MAX_SIDE, EXAMPLE_THUMBNAIL_MAX_SIDE)
        source.thumbnail(bounds, Image.Resampling.LANCZOS)
        output = io.BytesIO()
        source.save(output, "WEBP", quality=78, method=3)
        return output.getvalue()


def _image_response(data: bytes, thumbnail: bool, current_revision: bool) -> Response:
    headers = {"Cache-Control": "private, no-store"}
    if thumbnail:
        try:
            data = _example_thumbnail(data)
        except (OSError, Image.DecompressionBombError):
            pass  # Preserve the stored response for older records Pillow cannot decode.
        else:
            if current_revision:
                headers = {
                    "Cache-Control": f"private, max-age={THUMBNAIL_CACHE_SECONDS}",
                    "Vary": "Authorization",
                }
    return Response(data, media_type="image/webp", headers=headers)


def _encode_cover(value: str | None) -> bytes | None:
    if value is None:
        return None
    try:
        raw = base64.b64decode(value, validate=True)
        if len(raw) > MAX_COVER_BYTES:
            raise ValueError
        with Image.open(io.BytesIO(raw), formats=["JPEG", "PNG", "WEBP"]) as source:
            if source.width * source.height > MAX_IMAGE_PIXELS:
                raise ValueError
            image = ImageOps.exif_transpose(source)
            return _save_webp_within_budget(image)
    except (ValueError, OSError, binascii.Error, Image.DecompressionBombError) as exc:
        raise HTTPException(422, detail={"error": "请选择不超过 25 MB、4000 万像素的 JPG、PNG 或 WebP 图片"}) from exc


def _item(row: sqlite3.Row, tags: list[str] | None = None, user: AuthContext | None = None) -> dict:
    item = dict(row)
    examples = item.pop("example_ids")
    owner_id = str(item.pop("owner_id", "") or "")
    item["example_ids"] = examples.split(",") if examples else []
    item["kind"] = "prompt" if row["kind"] == "style" else row["kind"]
    item["asset_category"] = str(row["asset_category"] or "") if item["kind"] == "asset" else ""
    text = " ".join(row["content"].split())
    item["display_title"] = (
        row["title"]
        or (text[:28] + "…" if len(text) > 28 else text)
        or ("未命名资产" if item["kind"] == "asset" else "未命名条目")
    )
    item["has_cover"] = bool(row["has_cover"])
    item["is_favorite"] = bool(row["is_favorite"])
    item["is_mine"] = bool(user and owner_id and owner_id == user.id)
    item["can_manage"] = bool(user and (user.is_admin or (owner_id and owner_id == user.id)))
    item["tags"] = tags or []
    return item


def _load_tags_map(connection: sqlite3.Connection, item_ids: list[str]) -> dict[str, list[str]]:
    if not item_ids:
        return {}
    placeholders = ",".join("?" for _ in item_ids)
    rows = connection.execute(
        f"SELECT item_id, tag FROM creative_item_tags WHERE item_id IN ({placeholders}) ORDER BY position, tag",
        item_ids,
    )
    tags_map: dict[str, list[str]] = {}
    for row in rows:
        tags_map.setdefault(row["item_id"], []).append(row["tag"])
    return tags_map


def _replace_tags(connection: sqlite3.Connection, item_id: UUID, tags: list[str] | None):
    if tags is None:
        return
    identifier = str(item_id)
    connection.execute("DELETE FROM creative_item_tags WHERE item_id = ?", (identifier,))
    if tags:
        connection.executemany(
            "INSERT INTO creative_item_tags (item_id, tag, position) VALUES (?, ?, ?)",
            [(identifier, tag, index) for index, tag in enumerate(tags)],
        )


def _prepare_examples(payload: CreativeInput) -> list[tuple[str, bytes | None]] | None:
    if payload.examples is not None:
        return [
            (str(image.id), None) if image.id else (str(uuid4()), _encode_cover(image.data))
            for image in payload.examples
        ]
    if "cover" in payload.model_fields_set:
        cover = _encode_cover(payload.cover)
        return [(str(uuid4()), cover)] if cover is not None else []
    return None


def _replace_examples(connection: sqlite3.Connection, item_id: UUID, examples: list[tuple[str, bytes | None]] | None):
    if examples is None:
        return
    identifier = str(item_id)
    existing = dict(connection.execute("SELECT id, image FROM creative_examples WHERE item_id = ?", (identifier,)))
    images = [(image_id, data if data is not None else existing.get(image_id)) for image_id, data in examples]
    if any(data is None for _, data in images) or len({image_id for image_id, _ in images}) != len(images):
        raise HTTPException(422, detail={"error": "示例图不存在或重复，请重新选择"})
    connection.execute("DELETE FROM creative_examples WHERE item_id = ?", (identifier,))
    connection.executemany(
        "INSERT INTO creative_examples (id, item_id, position, image) VALUES (?, ?, ?, ?)",
        [(image_id, identifier, index, data) for index, (image_id, data) in enumerate(images)],
    )
    # Keep the cover column readable by an older build when rolling back.
    connection.execute("UPDATE creative_items SET cover = ? WHERE id = ?", (images[0][1] if images else None, identifier))


def create_router(db_path: Path = DATA_DIR / "creative.db") -> APIRouter:
    router = APIRouter(prefix="/api/creative", dependencies=[Depends(_identity)])

    @contextmanager
    def connect():
        connection = sqlite3.connect(db_path)
        connection.row_factory = sqlite3.Row
        try:
            connection.execute("PRAGMA foreign_keys = ON")
            with connection:
                connection.execute("""
                    CREATE TABLE IF NOT EXISTS creative_items (
                        id TEXT PRIMARY KEY,
                        kind TEXT NOT NULL,
                        asset_category TEXT NOT NULL DEFAULT '',
                        title TEXT NOT NULL,
                        content TEXT NOT NULL,
                        cover BLOB,
                        owner_id TEXT NOT NULL DEFAULT '',
                        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
                    )
                """)
                columns = {
                    row["name"]
                    for row in connection.execute("PRAGMA table_info(creative_items)").fetchall()
                }
                if "owner_id" not in columns:
                    connection.execute("ALTER TABLE creative_items ADD COLUMN owner_id TEXT NOT NULL DEFAULT ''")
                if "asset_category" not in columns:
                    connection.execute("ALTER TABLE creative_items ADD COLUMN asset_category TEXT NOT NULL DEFAULT ''")
                connection.execute("CREATE INDEX IF NOT EXISTS creative_items_owner ON creative_items(owner_id)")
                connection.execute(
                    "CREATE INDEX IF NOT EXISTS creative_items_kind_category ON creative_items(kind, asset_category)"
                )
                connection.execute("""
                    CREATE TABLE IF NOT EXISTS creative_favorites (
                        owner_id TEXT NOT NULL,
                        item_id TEXT NOT NULL REFERENCES creative_items(id) ON DELETE CASCADE,
                        PRIMARY KEY (owner_id, item_id)
                    )
                """)
                connection.execute("CREATE INDEX IF NOT EXISTS creative_favorites_item ON creative_favorites(item_id)")
                connection.execute("""
                    CREATE TABLE IF NOT EXISTS creative_examples (
                        id TEXT PRIMARY KEY,
                        item_id TEXT NOT NULL REFERENCES creative_items(id) ON DELETE CASCADE,
                        position INTEGER NOT NULL,
                        image BLOB NOT NULL,
                        UNIQUE (item_id, position)
                    )
                """)
                connection.execute("""
                    CREATE TABLE IF NOT EXISTS creative_item_tags (
                        item_id TEXT NOT NULL REFERENCES creative_items(id) ON DELETE CASCADE,
                        tag TEXT NOT NULL,
                        position INTEGER NOT NULL DEFAULT 0,
                        PRIMARY KEY (item_id, tag)
                    )
                """)
                connection.execute("CREATE INDEX IF NOT EXISTS creative_item_tags_tag ON creative_item_tags(tag)")
                if connection.execute("PRAGMA user_version").fetchone()[0] < 1:
                    connection.execute("BEGIN IMMEDIATE")
                    if connection.execute("PRAGMA user_version").fetchone()[0] < 1:
                        connection.execute("""
                            INSERT INTO creative_examples (id, item_id, position, image)
                            SELECT id, id, 0, cover FROM creative_items WHERE cover IS NOT NULL
                        """)
                        connection.execute("PRAGMA user_version = 1")
                    connection.commit()
                if connection.execute("PRAGMA user_version").fetchone()[0] < 3:
                    connection.execute("PRAGMA user_version = 3")
                yield connection
        finally:
            connection.close()

    def get_item(connection: sqlite3.Connection, item_id: UUID, user: AuthContext) -> dict:
        row = connection.execute(
            f"SELECT {ITEM_WITH_FAVORITE} {ITEMS_BY_OWNER} WHERE creative_items.id = ?", (user.id, str(item_id)),
        ).fetchone()
        if row is None:
            raise HTTPException(404, detail={"error": "此条目已删除或不存在"})
        tags = _load_tags_map(connection, [row["id"]]).get(row["id"], [])
        return _item(row, tags, user)

    def ensure_can_manage(connection: sqlite3.Connection, item_id: UUID, user: AuthContext, action_label: str) -> None:
        row = connection.execute("SELECT owner_id FROM creative_items WHERE id = ?", (str(item_id),)).fetchone()
        if row is None:
            raise HTTPException(404, detail={"error": "此条目已删除或不存在"})
        owner_id = str(row["owner_id"] or "")
        if not user.is_admin and (not owner_id or owner_id != user.id):
            raise HTTPException(403, detail={"error": f"只能{action_label}自己创建的条目"})

    @router.get("")
    def list_items(
        response: Response,
        user: AuthUser,
        kind: CreativeKind | None = None,
        category: str | None = None,
        favorites_only: bool = False,
        tag: str | None = None,
    ):
        response.headers["Cache-Control"] = "private, no-store"
        clean_tag = " ".join(tag.strip().lstrip("#").split()) if tag else None
        clean_category = category.strip() if category and category.strip() else None
        with connect() as connection:
            rows = connection.execute(
                f"""SELECT {ITEM_WITH_FAVORITE} {ITEMS_BY_OWNER}
                    WHERE (? IS NULL OR kind = ? OR (? = 'prompt' AND kind = 'style'))
                        AND (? IS NULL OR asset_category = ?)
                        AND (? = 0 OR creative_favorites.item_id IS NOT NULL)
                        AND (? IS NULL OR EXISTS (
                            SELECT 1 FROM creative_item_tags
                            WHERE creative_item_tags.item_id = creative_items.id
                                AND LOWER(creative_item_tags.tag) = LOWER(?)
                        ))
                    ORDER BY updated_at DESC, creative_items.id""",
                (user.id, kind, kind, kind, clean_category, clean_category, favorites_only, clean_tag, clean_tag),
            ).fetchall()
            tags_map = _load_tags_map(connection, [row["id"] for row in rows])
            return {"items": [_item(row, tags_map.get(row["id"], []), user) for row in rows]}

    @router.post("", status_code=201)
    def create_item(payload: CreativeInput, user: AuthUser):
        item_id = uuid4()
        examples = _prepare_examples(payload)
        with connect() as connection:
            connection.execute(
                "INSERT INTO creative_items (id, kind, asset_category, title, content, owner_id) VALUES (?, ?, ?, ?, ?, ?)",
                (
                    str(item_id),
                    "prompt" if payload.kind == "style" else payload.kind,
                    payload.asset_category if payload.kind == "asset" else "",
                    payload.title,
                    payload.content,
                    user.id,
                ),
            )
            _replace_examples(connection, item_id, examples)
            _replace_tags(connection, item_id, payload.tags or [])
            return get_item(connection, item_id, user)

    @router.get("/{item_id}")
    def read_item(item_id: UUID, user: AuthUser):
        with connect() as connection:
            return get_item(connection, item_id, user)

    @router.put("/{item_id}")
    def update_item(item_id: UUID, payload: CreativeInput, user: AuthUser):
        examples = _prepare_examples(payload)
        with connect() as connection:
            ensure_can_manage(connection, item_id, user, "编辑")
            connection.execute("""
                UPDATE creative_items SET kind = ?, asset_category = ?, title = ?, content = ?,
                    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?
            """, (
                "prompt" if payload.kind == "style" else payload.kind,
                payload.asset_category if payload.kind == "asset" else "",
                payload.title,
                payload.content,
                str(item_id),
            ))
            _replace_examples(connection, item_id, examples)
            if "tags" in payload.model_fields_set:
                _replace_tags(connection, item_id, payload.tags or [])
            return get_item(connection, item_id, user)

    @router.put("/{item_id}/favorite", status_code=204)
    def set_favorite(item_id: UUID, payload: FavoriteInput, user: AuthUser):
        with connect() as connection:
            if payload.favorite:
                connection.execute("""
                    INSERT INTO creative_favorites (owner_id, item_id)
                    SELECT ?, id FROM creative_items WHERE id = ?
                    ON CONFLICT (owner_id, item_id) DO NOTHING
                """, (user.id, str(item_id)))
                get_item(connection, item_id, user)
            else:
                connection.execute("DELETE FROM creative_favorites WHERE owner_id = ? AND item_id = ?", (user.id, str(item_id)))
        return Response(status_code=204)

    @router.delete("/{item_id}", status_code=204)
    def delete_item(item_id: UUID, user: AuthUser):
        with connect() as connection:
            ensure_can_manage(connection, item_id, user, "删除")
            connection.execute("DELETE FROM creative_items WHERE id = ?", (str(item_id),))
        return Response(status_code=204)

    @router.get("/{item_id}/cover")
    def read_cover(item_id: UUID, thumbnail: bool = False, revision: str = ""):
        with connect() as connection:
            row = connection.execute(
                "SELECT cover, updated_at FROM creative_items WHERE id = ?",
                (str(item_id),),
            ).fetchone()
        if row is None or row["cover"] is None:
            raise HTTPException(404, detail={"error": "此条目没有示例图"})
        return _image_response(row["cover"], thumbnail, bool(revision) and revision == row["updated_at"])

    @router.get("/{item_id}/examples/{example_id}")
    def read_example(item_id: UUID, example_id: UUID, thumbnail: bool = False, revision: str = ""):
        with connect() as connection:
            row = connection.execute(
                """SELECT creative_examples.image, creative_items.updated_at
                   FROM creative_examples
                   JOIN creative_items ON creative_items.id = creative_examples.item_id
                   WHERE creative_examples.item_id = ? AND creative_examples.id = ?""",
                (str(item_id), str(example_id)),
            ).fetchone()
        if row is None:
            raise HTTPException(404, detail={"error": "示例图已删除或不存在"})
        return _image_response(row["image"], thumbnail, bool(revision) and revision == row["updated_at"])

    return router
