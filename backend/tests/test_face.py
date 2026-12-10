"""Jarvis's face from the owner's own picture: stored sealed, shown to the owner alone, removed with the account."""
from __future__ import annotations

import struct
import zlib

from sqlalchemy import select

from app import vault
from app.models import AuditLog, OwnerFile
from app.routes.face import image_size


def png(width: int, height: int) -> bytes:
    """A real, tiny PNG of the given size (one grey row repeated)."""
    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    raw = b"".join(b"\x00" + b"\x80" * width for _ in range(height))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 0, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))


def webp_vp8x(width: int, height: int) -> bytes:
    body = b"WEBP" + b"VP8X" + struct.pack("<I", 10) + b"\x00\x00\x00\x00" + (width - 1).to_bytes(3, "little") + (height - 1).to_bytes(3, "little")
    return b"RIFF" + struct.pack("<I", len(body)) + body


def test_image_size_reads_png_and_webp_headers():
    assert image_size(png(831, 1233)) == ("image/png", 831, 1233)
    assert image_size(webp_vp8x(1246, 1849)) == ("image/webp", 1246, 1849)
    assert image_size(b"GIF89a....") is None and image_size(b"") is None


def test_the_owner_saves_sees_and_removes_their_face(api, db, owner):
    pic = png(831, 1233)
    r = api.put("/settings/face", content=pic, headers={"content-type": "image/png"})
    assert r.status_code == 200
    prefs = r.json()["owner"]["prefs"]
    assert prefs["face"] == "photo" and prefs["face_version"]

    row = db.execute(select(OwnerFile).where(OwnerFile.owner_id == owner.id)).scalar_one()
    assert pic not in row.ciphertext and vault.unseal(row.ciphertext, aad=f"{owner.id}:face".encode()) == pic  # sealed at rest

    got = api.get("/settings/face")
    assert got.status_code == 200 and got.content == pic and got.headers["content-type"] == "image/png"
    assert "private" in got.headers["cache-control"]

    # Switching back and forth is a preference; the picture stays until it is removed.
    assert api.patch("/settings", json={"prefs": {"face": "builtin"}}).json()["owner"]["prefs"]["face"] == "builtin"
    assert api.patch("/settings", json={"prefs": {"face": "photo"}}).json()["owner"]["prefs"]["face"] == "photo"

    # A second picture replaces the first.
    again = api.put("/settings/face", content=png(1662, 2466), headers={"content-type": "image/png"}).json()["owner"]["prefs"]
    assert again["face_version"] != prefs["face_version"] and len(db.execute(select(OwnerFile)).all()) == 1

    gone = api.delete("/settings/face").json()["owner"]["prefs"]
    assert gone["face"] == "builtin" and "face_version" not in gone
    assert api.get("/settings/face").status_code == 404
    assert api.patch("/settings", json={"prefs": {"face": "photo"}}).status_code == 409  # nothing to show
    names = [a.name for a in db.execute(select(AuditLog).where(AuditLog.kind == "data")).scalars()]
    assert "face_saved" in names and "face_removed" in names


def test_only_a_finished_portrait_is_accepted(api):
    put = lambda data, kind="image/png": api.put("/settings/face", content=data, headers={"content-type": kind}).status_code  # noqa: E731
    assert put(b"\xff\xd8\xff\xe0 jpeg", "image/jpeg") == 415  # the browser sends its own rendering, not the photo
    assert put(png(831, 1233), "image/webp") == 415  # the declared type must match the bytes
    assert put(png(1000, 1000)) == 422  # wrong shape: the landmarks would not line up
    assert put(png(200, 297)) == 422  # too small to be worth drawing
    assert put(b"\x89PNG\r\n\x1a\n" + b"\x00" * (8 * 1024 * 1024)) == 413


def test_the_face_belongs_to_the_signed_in_owner_alone(anon):
    assert anon.get("/settings/face").status_code == 401
    assert anon.put("/settings/face", content=png(831, 1233), headers={"content-type": "image/png"}).status_code in (401, 403)


def test_deleting_the_account_deletes_the_face(api, db, owner):
    api.put("/settings/face", content=png(831, 1233), headers={"content-type": "image/png"})
    assert api.request("DELETE", "/settings/account", json={"confirm": "DELETE"}).json() == {"deleted": True}
    assert db.execute(select(OwnerFile)).first() is None
