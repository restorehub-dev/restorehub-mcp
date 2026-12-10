// Restore Hub v1 API HTTP client used by all MCP tools.
// One concern: substitute path params, build query string, attach Bearer auth.

import type { Tool } from "./openapi-to-tools.js";

export type CallResult = {
  status: number;
  ok: boolean;
  body: unknown;
  /** Surface a short error string when the server returned 4xx/5xx. */
  errorText?: string;
};

const TIMEOUT_MS = 30_000;

export async function callTool(
  tool: Tool,
  args: Record<string, unknown>,
  ctx: { apiKey: string; apiBase: string; fetch?: typeof fetch },
): Promise<CallResult> {
  // Substitute path params.
  let pathname = tool.path;
  for (const p of tool.pathParams) {
    const v = args[p];
    if (v === undefined || v === null) {
      return {
        status: 400,
        ok: false,
        body: { error: `Missing required path parameter: ${p}` },
        errorText: `Missing required path parameter: ${p}`,
      };
    }
    pathname = pathname.replace(
      `{${p}}`,
      encodeURIComponent(String(v)),
    );
  }

  // Build query string.
  // Spec paths already start with /api/...; accept a base that (wrongly) ends in /api/v1 too.
  const origin = ctx.apiBase.replace(/\/+$/, "").replace(/\/api\/v1$/, "");
  const url = new URL(origin + pathname);
  for (const q of tool.queryParams) {
    const v = args[q.name];
    if (v === undefined || v === null) continue;
    if (Array.isArray(v)) {
      for (const item of v) url.searchParams.append(q.name, String(item));
    } else {
      url.searchParams.set(q.name, String(v));
    }
  }

  // Build body.
  const consumed = new Set([
    ...tool.pathParams,
    ...tool.queryParams.map((q) => q.name),
  ]);
  let body: string | undefined;
  let contentType: string | undefined;
  if (tool.hasBody && tool.method !== "get") {
    if (args.body !== undefined && tool.bodyParams.includes("body") && tool.bodyParams.length === 1) {
      // Wrapped non-object body
      body = JSON.stringify(args.body);
    } else {
      const payload: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(args)) {
        if (consumed.has(k)) continue;
        if (v === undefined) continue;
        payload[k] = v;
      }
      // Even if bodyParams is empty the operation may still expect a body —
      // pass through anything unconsumed. If nothing remains, send {}.
      body = JSON.stringify(payload);
    }
    contentType = "application/json";
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await (ctx.fetch ?? fetch)(url.toString(), {
      method: tool.method.toUpperCase(),
      headers: {
        Authorization: `Bearer ${ctx.apiKey}`,
        "User-Agent": "restorehub-mcp/1.0.0",
        ...(contentType ? { "Content-Type": contentType } : {}),
        Accept: "application/json",
      },
      ...(body !== undefined ? { body } : {}),
      signal: ctrl.signal,
    });

    let parsed: unknown = null;
    const text = await res.text();
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }

    if (!res.ok) {
      let errorText = `HTTP ${res.status}`;
      if (parsed && typeof parsed === "object" && parsed !== null) {
        const e = parsed as Record<string, unknown>;
        if (typeof e.error === "string") errorText = `HTTP ${res.status}: ${e.error}`;
        else if (typeof e.message === "string") errorText = `HTTP ${res.status}: ${e.message}`;
      } else if (typeof parsed === "string" && parsed.length < 500) {
        errorText = `HTTP ${res.status}: ${parsed}`;
      }
      return { status: res.status, ok: false, body: parsed, errorText };
    }

    return { status: res.status, ok: true, body: parsed };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const aborted = err instanceof Error && err.name === "AbortError";
    return {
      status: 0,
      ok: false,
      body: null,
      errorText: aborted ? `Request timed out after ${TIMEOUT_MS}ms` : `Network error: ${msg}`,
    };
  } finally {
    clearTimeout(timer);
  }
}
