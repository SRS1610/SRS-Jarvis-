"""Redaction applied before any external text reaches the LLM (and before audit storage)."""
from __future__ import annotations

import re
from typing import Any

_CARD = re.compile(r"\b(?:\d[ -]?){13,19}\b")
_SSN = re.compile(r"\b\d{3}-\d{2}-\d{4}\b")
# Philippine IDs: SSS 12-3456789-0, TIN 123-456-789(-000), PhilSys 1234-5678-9012-3456 (caught by card rule too)
_PH_SSS = re.compile(r"\b\d{2}-\d{7}-\d\b")
_PH_TIN = re.compile(r"\b\d{3}-\d{3}-\d{3}(?:-\d{3,5})?\b")
_NATIONAL_LABELLED = re.compile(
    r"(?i)\b(passport|national id|ssn|sss|tin|philsys|nric|aadhaar|driver'?s licen[cs]e)\s*(no\.?|number|#)?\s*[:=]?\s*([A-Z0-9][A-Z0-9 -]{4,20}[A-Z0-9])"
)
_PASSWORD = re.compile(r"(?i)\b(password|passcode|passwd|pwd|pin)\b(\s*(?:is\b\s*[:=]?|[:=])\s*)(\S+)")
_OTP = re.compile(
    r"(?i)\b((?:otp|one[- ]time (?:pass)?code|verification code|security code|auth(?:entication)? code|login code|code)\b[^\d\n]{0,25})(\d{4,8})\b"
)
_OTP_REV = re.compile(r"(?i)\b(\d{4,8})(\s+is your\s+(?:[\w ]{0,30})?(?:code|otp|pin))")


def _luhn(digits: str) -> bool:
    total, alt = 0, False
    for ch in reversed(digits):
        d = int(ch)
        if alt:
            d *= 2
            if d > 9:
                d -= 9
        total += d
        alt = not alt
    return total % 10 == 0


def redact(text: str) -> str:
    if not text:
        return text

    def card(m: re.Match[str]) -> str:
        digits = re.sub(r"\D", "", m.group(0))
        return "[REDACTED_CARD]" if 13 <= len(digits) <= 19 and _luhn(digits) else m.group(0)

    text = _CARD.sub(card, text)
    text = _SSN.sub("[REDACTED_ID]", text)
    text = _PH_SSS.sub("[REDACTED_ID]", text)
    text = _PH_TIN.sub("[REDACTED_ID]", text)
    text = _NATIONAL_LABELLED.sub(lambda m: f"{m.group(1)}: [REDACTED_ID]", text)
    text = _PASSWORD.sub(lambda m: f"{m.group(1)}{m.group(2)}[REDACTED_PASSWORD]", text)
    text = _OTP.sub(lambda m: f"{m.group(1)}[REDACTED_CODE]", text)
    text = _OTP_REV.sub(lambda m: f"[REDACTED_CODE]{m.group(2)}", text)
    return text


def redact_obj(obj: Any) -> Any:
    if isinstance(obj, str):
        return redact(obj)
    if isinstance(obj, dict):
        return {k: redact_obj(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [redact_obj(v) for v in obj]
    return obj
