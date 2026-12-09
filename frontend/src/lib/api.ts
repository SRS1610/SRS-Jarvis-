// The one way the browser talks to the Jarvis API: same origin, cookie session, CSRF header.

import type { StreamEvent } from "./types";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
    readonly data?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

let csrfToken = "";

/** Remember the CSRF token the API issued at sign-in (it is also set as a readable cookie). */
export function setCsrfToken(token: string | undefined): void {
  if (token) csrfToken = token;
}

function csrf(): string {
  if (csrfToken) return csrfToken;
  const cookie = document.cookie.split("; ").find((c) => c.startsWith("jarvis_csrf="));
  return cookie ? decodeURIComponent(cookie.slice("jarvis_csrf=".length)) : "";
}

interface Options {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Sent as JSON. */
  body?: unknown;
  /** Sent as is (for audio uploads). */
  raw?: { data: Blob; type: string };
  signal?: AbortSignal;
}

async function fail(res: Response, path: string): Promise<never> {
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  const detail = data?.detail;
  const message =
    typeof detail === "string" ? detail
    : Array.isArray(detail) ? "Some of the values were not accepted."
    : res.status === 429 ? "Too many requests. Give it a moment."
    : `The request failed (${res.status}).`;
  if (res.status === 401 && !path.startsWith("/auth/")) window.dispatchEvent(new Event("jarvis:signed-out"));
  throw new ApiError(res.status, message, typeof data?.code === "string" ? data.code : undefined, data ?? undefined);
}

export async function api<T>(path: string, options: Options = {}): Promise<T> {
  const method = options.method ?? (options.body !== undefined || options.raw ? "POST" : "GET");
  const headers: Record<string, string> = { accept: "application/json" };
  if (method !== "GET") headers["x-csrf-token"] = csrf();
  let body: BodyInit | undefined;
  if (options.raw) {
    headers["content-type"] = options.raw.type;
    body = options.raw.data;
  } else if (options.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  const res = await fetch(`/api${path}`, { method, headers, body, signal: options.signal, credentials: "same-origin", cache: "no-store" });
  if (!res.ok) return fail(res, path);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/** One conversation turn as a stream of events (text deltas, tool calls, cards). */
export async function* streamChat(text: string, conversationId: string | null, signal: AbortSignal): AsyncGenerator<StreamEvent> {
  const res = await fetch("/api/chat/stream", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "text/event-stream", "x-csrf-token": csrf() },
    body: JSON.stringify({ text, conversation_id: conversationId }),
    credentials: "same-origin",
    signal,
  });
  if (!res.ok || !res.body) return fail(res, "/chat/stream");
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += value;
    let end: number;
    while ((end = buffer.indexOf("\n\n")) >= 0) {
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      for (const line of frame.split("\n")) {
        if (line.startsWith("data: ")) yield JSON.parse(line.slice(6)) as StreamEvent;
      }
    }
  }
}
