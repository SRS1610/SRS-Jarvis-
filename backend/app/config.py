"""Runtime configuration. Every secret comes from the environment (or KMS) — never the repo."""
from __future__ import annotations

import base64
import logging
import os
from functools import lru_cache
from pathlib import Path
from typing import Any

from pydantic import AliasChoices, Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

log = logging.getLogger("jarvis.config")


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=("../.env", ".env"), extra="ignore")  # repo root, then backend/

    env: str = "dev"  # dev | test | prod
    demo_mode: bool = False
    demo_clock: str | None = None  # "08:45": DEMO only, start the clock at this local time so the day is ahead
    database_url: str = "sqlite:///./jarvis.db"
    redis_url: str | None = None

    # 32 random bytes, base64. Key-encryption-key for the token vault.
    master_key: str = ""
    kms_provider: str = "local"  # local | (extension point: aws-kms, gcp-kms)

    owner_email: str = "owner@example.com"
    owner_name: str = "Owner"
    owner_timezone: str = "Asia/Manila"

    base_url: str = "http://localhost:8000"  # public URL of this API (webhooks, OAuth redirect)
    frontend_url: str = "http://localhost:3000"

    session_days: int = 14
    magic_link_minutes: int = 15
    smtp_url: str | None = None  # smtp://user:pass@host:587 ; unset => link is logged (dev only)
    mail_from: str = "argus@localhost"

    anthropic_api_key: str | None = None
    fast_model: str = "claude-haiku-5-5"  # triage / classification
    smart_model: str = "claude-opus-5-5"  # planning / conversation
    # Named JARVIS_* before the rename to Argus; the old names still work.
    argus_effort: str = Field(default="low", validation_alias=AliasChoices("ARGUS_EFFORT", "JARVIS_EFFORT", "argus_effort"))  # voice-first: favour time-to-first-token; raise to "medium" for harder work
    argus_max_tokens: int = Field(default=32000, validation_alias=AliasChoices("ARGUS_MAX_TOKENS", "JARVIS_MAX_TOKENS", "argus_max_tokens"))  # ceiling only; thinking counts toward it
    llm_provider: str = "auto"  # auto | anthropic | scripted (offline rules, used by DEMO and tests)
    llm_triage: bool = True  # refine heuristic triage with the fast model when a key is configured
    llm_refusal_fallback: bool = True  # server-side fallback when a safety classifier declines

    google_client_id: str | None = None
    google_client_secret: str | None = None
    google_pubsub_topic: str | None = None  # projects/<p>/topics/<t>
    google_webhook_token: str | None = None  # shared secret on push endpoints

    whatsapp_verify_token: str | None = None
    whatsapp_app_secret: str | None = None
    whatsapp_graph_version: str = "v21.0"

    twilio_account_sid: str | None = None
    twilio_auth_token: str | None = None
    twilio_from_number: str | None = None

    elevenlabs_api_key: str | None = None
    elevenlabs_voice_id: str = "JBFqnCBsd6RMkjVDRZzb"
    elevenlabs_model: str = "eleven_flash_v2_5"
    deepgram_model: str = "nova-3"
    openai_api_key: str | None = None
    deepgram_api_key: str | None = None

    tts_provider: str = "auto"  # auto | elevenlabs | openai | browser
    stt_provider: str = "auto"  # auto | deepgram | openai | browser
    deepgram_ws_url: str = "wss://api.deepgram.com/v1/listen"
    openai_tts_model: str = "gpt-4o-mini-tts"
    openai_tts_voice: str = "alloy"
    openai_stt_model: str = "gpt-4o-mini-transcribe"

    weather_provider: str = "auto"  # auto (demo in DEMO_MODE, else open-meteo) | open-meteo | demo | off
    weather_url: str = "https://api.open-meteo.com/v1/forecast"
    geocoding_url: str = "https://geocoding-api.open-meteo.com/v1/search"

    run_scheduler: bool = True  # in-process scheduler when no Redis worker is configured
    trust_proxy: bool = False  # honour X-Forwarded-For (only behind a proxy you control)
    retention_days: int = 30
    redact_before_llm: bool = True
    rate_limit_per_minute: int = 240
    otel_exporter_otlp_endpoint: str | None = None

    @model_validator(mode="before")
    @classmethod
    def _a_comment_is_not_a_value(cls, data: Any) -> Any:
        """`KEY=   # note` in an env file: Docker Compose hands the note over as the value. Taken at its
        word, that would be an API key that is not one, or a webhook secret anybody can read in the
        example file. No real setting starts with "#", so such a value counts as not set."""
        if not isinstance(data, dict):
            return data
        notes = sorted(k for k, v in data.items() if isinstance(v, str) and v.lstrip().startswith("#"))
        if notes:
            log.warning("Ignored settings whose value is a comment (put comments on their own line): %s", ", ".join(n.upper() for n in notes))
        return {k: v for k, v in data.items() if k not in notes}

    @property
    def is_prod(self) -> bool:
        return self.env == "prod"

    def master_key_bytes(self) -> bytes:
        if self.master_key:
            key = base64.b64decode(self.master_key)
            if len(key) != 32:
                raise ValueError("MASTER_KEY must be 32 bytes, base64-encoded")
            return key
        if self.is_prod:
            raise RuntimeError("MASTER_KEY is required in production")
        if self.env == "test":
            return b"\x07" * 32
        # Dev convenience: a per-checkout key kept out of git.
        path = Path(".dev-master-key")
        if not path.exists():
            path.write_bytes(os.urandom(32))
            path.chmod(0o600)
        return path.read_bytes()


class _EnvironmentOnly(Settings):
    model_config = SettingsConfigDict(env_file=None, extra="ignore")


@lru_cache
def get_settings() -> Settings:
    # Test runs are configured by their environment alone. A developer's own .env (real keys, another
    # owner, a mail server) must not change what the tests check or let them reach a real service.
    if os.environ.get("ENV") == "test" or os.environ.get("ARGUS_NO_ENV_FILE") or os.environ.get("JARVIS_NO_ENV_FILE"):
        return _EnvironmentOnly()
    return Settings()
