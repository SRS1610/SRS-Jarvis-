"""Envelope encryption for OAuth tokens and message bodies.

Each record gets a fresh 256-bit data key (DEK). The DEK encrypts the payload with AES-256-GCM
and is itself wrapped by a key-encryption-key (KEK) held by a KeyProvider. The local provider
keeps the KEK in MASTER_KEY; a KMS provider only has to implement wrap/unwrap.

Blob layout: b"JV1" | u16 len(wrapped) | wrapped DEK | 12-byte nonce | ciphertext+tag
"""
from __future__ import annotations

import json
import os
import struct
from typing import Any, Protocol

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from .config import get_settings

_MAGIC = b"JV1"


class KeyProvider(Protocol):
    def wrap(self, dek: bytes) -> bytes: ...
    def unwrap(self, wrapped: bytes) -> bytes: ...


class LocalKeyProvider:
    def __init__(self, kek: bytes):
        self._aead = AESGCM(kek)

    def wrap(self, dek: bytes) -> bytes:
        nonce = os.urandom(12)
        return nonce + self._aead.encrypt(nonce, dek, b"jarvis-dek")

    def unwrap(self, wrapped: bytes) -> bytes:
        return self._aead.decrypt(wrapped[:12], wrapped[12:], b"jarvis-dek")


_provider: KeyProvider | None = None


def provider() -> KeyProvider:
    global _provider
    if _provider is None:
        _provider = LocalKeyProvider(get_settings().master_key_bytes())
    return _provider


def set_provider(p: KeyProvider | None) -> None:
    global _provider
    _provider = p


def seal(plaintext: bytes, aad: bytes = b"") -> bytes:
    dek = AESGCM.generate_key(bit_length=256)
    nonce = os.urandom(12)
    ct = AESGCM(dek).encrypt(nonce, plaintext, aad)
    wrapped = provider().wrap(dek)
    return _MAGIC + struct.pack(">H", len(wrapped)) + wrapped + nonce + ct


def unseal(blob: bytes, aad: bytes = b"") -> bytes:
    if blob[:3] != _MAGIC:
        raise ValueError("not a vault blob")
    (n,) = struct.unpack(">H", blob[3:5])
    wrapped, rest = blob[5 : 5 + n], blob[5 + n :]
    dek = provider().unwrap(wrapped)
    return AESGCM(dek).decrypt(rest[:12], rest[12:], aad)


def seal_json(obj: Any, aad: bytes = b"") -> bytes:
    return seal(json.dumps(obj).encode(), aad)


def unseal_json(blob: bytes, aad: bytes = b"") -> Any:
    return json.loads(unseal(blob, aad))
