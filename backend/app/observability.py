"""Structured JSON logs and OpenTelemetry traces."""
from __future__ import annotations

import json
import logging
import sys
import time
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

from .config import get_settings

_configured = False


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        out: dict[str, Any] = {
            "ts": self.formatTime(record, "%Y-%m-%dT%H:%M:%S%z"), "level": record.levelname,
            "logger": record.name, "msg": record.getMessage(),
        }
        for key in ("request_id", "method", "path", "status", "ms"):
            if hasattr(record, key):
                out[key] = getattr(record, key)
        if record.exc_info:
            out["exc"] = self.formatException(record.exc_info)
        return json.dumps(out, default=str)


def setup_logging() -> None:
    global _configured
    if _configured:
        return
    _configured = True
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter())
    root = logging.getLogger()
    root.handlers[:] = [handler]
    root.setLevel(logging.INFO)
    for noisy in ("uvicorn.access", "httpx", "httpcore"):
        logging.getLogger(noisy).setLevel(logging.WARNING)


def setup_tracing(app: Any) -> None:
    """Traces go to OTEL_EXPORTER_OTLP_ENDPOINT when set; otherwise spans are created but not exported."""
    s = get_settings()
    try:
        from opentelemetry import trace
        from opentelemetry.instrumentation.fastapi import FastAPIInstrumentor
        from opentelemetry.sdk.resources import Resource
        from opentelemetry.sdk.trace import TracerProvider
    except ImportError:  # pragma: no cover - optional at runtime
        return
    if s.otel_exporter_otlp_endpoint and s.env != "test":
        from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
        from opentelemetry.sdk.trace.export import BatchSpanProcessor

        provider = TracerProvider(resource=Resource.create({"service.name": "jarvis-api"}))
        provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter(endpoint=f"{s.otel_exporter_otlp_endpoint.rstrip('/')}/v1/traces")))
        trace.set_tracer_provider(provider)
    FastAPIInstrumentor.instrument_app(app, excluded_urls="health")


@contextmanager
def span(name: str, *, current: bool = True, **attrs: Any) -> Iterator[Any]:
    """A trace span that is a no-op when OpenTelemetry is not installed.

    Around the body of a streamed response pass current=False. Each step of such a generator runs in
    its own copy of the context, so a span made "current" on the first step cannot be un-set on the
    last one: OpenTelemetry then logs "Failed to detach context" for every turn."""
    try:
        from opentelemetry import trace
    except ImportError:  # pragma: no cover
        yield None
        return
    tracer = trace.get_tracer("jarvis")
    if current:
        with tracer.start_as_current_span(name) as sp:
            for k, v in attrs.items():
                sp.set_attribute(k, v)
            yield sp
        return
    sp = tracer.start_span(name)
    try:
        for k, v in attrs.items():
            sp.set_attribute(k, v)
        yield sp
    finally:
        sp.end()


class RequestLogMiddleware:
    """One structured line per request, with a request id echoed in the response."""

    def __init__(self, app: Any) -> None:
        self.app = app
        self.log = logging.getLogger("jarvis.http")

    async def __call__(self, scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        rid, started, status = uuid.uuid4().hex[:12], time.perf_counter(), 500

        async def send_wrapper(message: dict[str, Any]) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
                message = {**message, "headers": [*message.get("headers", []), (b"x-request-id", rid.encode())]}
            await send(message)

        try:
            await self.app(scope, receive, send_wrapper)
        finally:
            if scope.get("path") != "/health":
                self.log.info("request", extra={"request_id": rid, "method": scope.get("method"), "path": scope.get("path"),
                                                "status": status, "ms": round((time.perf_counter() - started) * 1000, 1)})
