"""Jarvis's face drawn from the owner's own picture.

The browser does the work: the owner marks their eyes and mouth on a photo, and the page lines the photo up
with the built-in portrait, draws it in Jarvis's hologram style and blends it into that portrait's scene.
Only that finished picture is sent here. It is sealed with the vault, served to the signed-in owner alone,
and removed with the account. The original photo never leaves the owner's device.
"""
from __future__ import annotations

import struct
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from .. import audit, security, vault
from ..actions import _rowcount
from ..db import get_db
from ..models import Owner, OwnerFile, uid
from .auth import owner_dict

router = APIRouter()
KIND = "face"
MAX_BYTES = 8 * 1024 * 1024
# The built-in portrait is 831 x 1233 and every landmark the animation uses is measured on it, so a face
# must keep that shape; it may be drawn at a larger or smaller size.
FRAME = 831 / 1233
TYPES = {"image/png", "image/webp"}


def image_size(data: bytes) -> tuple[str, int, int] | None:
    """(content type, width, height) of a PNG or WebP, read from its header; None for anything else."""
    if data[:8] == b"\x89PNG\r\n\x1a\n" and data[12:16] == b"IHDR" and len(data) >= 24:
        w, h = struct.unpack(">II", data[16:24])
        return "image/png", w, h
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP" and len(data) >= 30:
        chunk = data[12:16]
        if chunk == b"VP8X":
            return "image/webp", 1 + int.from_bytes(data[24:27], "little"), 1 + int.from_bytes(data[27:30], "little")
        if chunk == b"VP8L" and data[20] == 0x2F:
            b = int.from_bytes(data[21:25], "little")
            return "image/webp", (b & 0x3FFF) + 1, ((b >> 14) & 0x3FFF) + 1
        if chunk == b"VP8 " and data[23:26] == b"\x9d\x01\x2a":
            w, h = struct.unpack("<HH", data[26:30])
            return "image/webp", w & 0x3FFF, h & 0x3FFF
    return None


def _file(db: Session, owner: Owner) -> OwnerFile | None:
    return db.execute(select(OwnerFile).where(OwnerFile.owner_id == owner.id, OwnerFile.kind == KIND)).scalar()


@router.put("/settings/face")
async def save_face(request: Request, owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    data = await request.body()
    if len(data) > MAX_BYTES:
        raise HTTPException(413, "That picture is too large. It can be up to 8 MB.")
    found = image_size(data)
    if found is None or found[0] not in TYPES or request.headers.get("content-type", "").split(";")[0].strip() != found[0]:
        raise HTTPException(415, "Send the finished picture as PNG or WebP.")
    kind, w, h = found
    if not (400 <= w <= 2600) or abs(w / max(h, 1) - FRAME) > 0.01:
        raise HTTPException(422, "The picture must have the shape of Jarvis's portrait (831 by 1233, or that shape at another size).")
    row = _file(db, owner)
    if row is None:
        row = OwnerFile(id=uid(), owner_id=owner.id, kind=KIND, content_type=kind, ciphertext=b"")
        db.add(row)
    row.content_type, row.size = kind, len(data)
    row.ciphertext = vault.seal(data, aad=f"{owner.id}:{KIND}".encode())
    version = uid()[:12]
    owner.prefs = {**(owner.prefs or {}), "face": "photo", "face_version": version}
    audit.record(db, owner.id, "owner", "data", "face_saved", {"bytes": len(data), "width": w, "height": h})
    db.commit()
    return {"owner": owner_dict(owner)}


@router.get("/settings/face")
def get_face(owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> Response:
    row = _file(db, owner)
    if row is None:
        raise HTTPException(404, "No picture has been saved.")
    data = vault.unseal(row.ciphertext, aad=f"{owner.id}:{KIND}".encode())
    # The address carries the version, so a cached copy is never stale; "private" keeps it out of shared caches.
    return Response(data, media_type=row.content_type, headers={"Cache-Control": "private, max-age=31536000, immutable"})


@router.delete("/settings/face")
def delete_face(owner: Owner = Depends(security.require_owner), db: Session = Depends(get_db)) -> dict[str, Any]:
    gone = _rowcount(db.execute(delete(OwnerFile).where(OwnerFile.owner_id == owner.id, OwnerFile.kind == KIND)))
    prefs = {k: v for k, v in (owner.prefs or {}).items() if k != "face_version"}
    owner.prefs = {**prefs, "face": "builtin"}
    if gone:
        audit.record(db, owner.id, "owner", "data", "face_removed", {})
    db.commit()
    return {"owner": owner_dict(owner)}
