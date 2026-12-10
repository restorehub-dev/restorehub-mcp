// Load the Restore Hub OpenAPI spec. Tries live URL first; falls back to a
// bundled snapshot on network failure (so the MCP server still boots offline).

import type { OpenApiSpec } from "./openapi-types.js";
import { readFileSync } from "node:fs";

// Bundled copy of the spec (repo root openapi.json, shipped in the npm package).
let cached: OpenApiSpec | undefined;
export function loadSnapshot(): OpenApiSpec {
  cached ??= JSON.parse(readFileSync(new URL("../openapi.json", import.meta.url), "utf8")) as OpenApiSpec;
  return cached;
}

const DEFAULT_URL = "https://api.restorehub.net/api/v1/openapi.json";
const FETCH_TIMEOUT_MS = 8000;

export type SpecSource = "live" | "snapshot";

export type LoadedSpec = {
  spec: OpenApiSpec;
  source: SpecSource;
  url?: string;
  fetchedAt: string;
};

export async function loadSpec(opts?: {
  url?: string;
  preferSnapshot?: boolean;
}): Promise<LoadedSpec> {
  if (opts?.preferSnapshot) {
    return {
      spec: loadSnapshot(),
      source: "snapshot",
      fetchedAt: new Date().toISOString(),
    };
  }
  const url = opts?.url ?? DEFAULT_URL;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        signal: ctrl.signal,
        headers: { "User-Agent": "restorehub-mcp/1.0.0 (spec-loader)" },
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
      }
      const json = (await res.json()) as OpenApiSpec;
      if (!json.openapi || !json.paths) {
        throw new Error("Response did not look like an OpenAPI spec");
      }
      return {
        spec: json,
        source: "live",
        url,
        fetchedAt: new Date().toISOString(),
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(
      `[mcp] live spec fetch failed (${msg}), falling back to bundled snapshot\n`,
    );
    return {
      spec: loadSnapshot(),
      source: "snapshot",
      fetchedAt: new Date().toISOString(),
    };
  }
}
