import pytest
from cryptography.exceptions import InvalidTag

from app import vault
from app.redact import redact, redact_obj


def test_envelope_roundtrip_and_fresh_keys():
    a, b = vault.seal(b"refresh-token-123", aad=b"conn1"), vault.seal(b"refresh-token-123", aad=b"conn1")
    assert a != b and b"refresh-token-123" not in a  # new data key and nonce every time
    assert vault.unseal(a, aad=b"conn1") == b"refresh-token-123"
    assert vault.unseal_json(vault.seal_json({"k": [1, 2]}, aad=b"x"), aad=b"x") == {"k": [1, 2]}


def test_tampering_wrong_context_and_wrong_key_are_rejected():
    blob = vault.seal(b"secret", aad=b"conn1")
    with pytest.raises(InvalidTag):
        vault.unseal(blob, aad=b"conn2")  # a blob copied onto another record does not decrypt
    with pytest.raises(InvalidTag):
        vault.unseal(blob[:-1] + bytes([blob[-1] ^ 1]), aad=b"conn1")
    with pytest.raises(ValueError):
        vault.unseal(b"plain text", aad=b"conn1")
    vault.set_provider(vault.LocalKeyProvider(b"\x01" * 32))
    try:
        with pytest.raises(InvalidTag):
            vault.unseal(blob, aad=b"conn1")
    finally:
        vault.set_provider(None)


@pytest.mark.parametrize("text,gone,marker", [
    ("card on file 4111 1111 1111 1111 thanks", "4111 1111 1111 1111", "[REDACTED_CARD]"),
    ("Visa 4012-8888-8888-1881.", "4012-8888-8888-1881", "[REDACTED_CARD]"),
    ("SSN 123-45-6789", "123-45-6789", "[REDACTED_ID]"),
    ("my SSS is 34-1234567-8", "34-1234567-8", "[REDACTED_ID]"),
    ("TIN 123-456-789-000", "123-456-789", "[REDACTED_ID]"),
    ("Passport number: P1234567A", "P1234567A", "[REDACTED_ID]"),
    ("the password is: Tr4vel!2026", "Tr4vel!2026", "[REDACTED_PASSWORD]"),
    ("Your Acme verification code is 482913. Do not share it.", "482913", "[REDACTED_CODE]"),
    ("771204 is your login code", "771204", "[REDACTED_CODE]"),
    ("OTP: 9917", "9917", "[REDACTED_CODE]"),
])
def test_redaction(text, gone, marker):
    out = redact(text)
    assert gone not in out and marker in out


def test_redaction_leaves_ordinary_numbers_alone():
    text = "Invoice 1234567890123 for 2026, call +1 555 010 0123 at 14:30, order #4821."
    assert redact(text) == text  # not Luhn-valid, not labelled as a secret


def test_redact_obj_walks_nested_structures():
    out = redact_obj({"a": ["pin = 4321", {"b": "card 4111111111111111"}], "n": 5})
    assert out == {"a": ["pin = [REDACTED_PASSWORD]", {"b": "card [REDACTED_CARD]"}], "n": 5}
