#!/usr/bin/env node
// stdio transport entry point. Run via `npx @restorehub/mcp` or
// installed as a binary `restorehub-mcp`.
//
// Configuration via env:
//   RESTOREHUB_API_KEY      (required)   Your rh_... key.
//   RESTOREHUB_API_BASE     (optional)   Override the API base URL.
//   RESTOREHUB_SPEC_URL     (optional)   Override the OpenAPI spec URL.
//   RESTOREHUB_USE_SNAPSHOT (optional)   Skip live fetch, use bundled snapshot.

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { buildServer } from "./server.js";

const DEFAULT_API_BASE = "https://api.restorehub.net";

async function main() {
  const apiKey = process.env.RESTOREHUB_API_KEY;
  if (!apiKey) {
    process.stderr.write(
      "[mcp] RESTOREHUB_API_KEY env var is required.\n" +
        "      Get one at https://restorehub.net/dashboard/api-keys\n",
    );
    process.exit(1);
  }
  if (!apiKey.startsWith("rh_")) {
    process.stderr.write(
      "[mcp] RESTOREHUB_API_KEY does not look like a Restore Hub key (expected `rh_...` prefix).\n",
    );
  }

  const apiBase =
    process.env.RESTOREHUB_API_BASE?.replace(/\/+$/, "") ?? DEFAULT_API_BASE;
  const specUrl = process.env.RESTOREHUB_SPEC_URL;
  const preferSnapshot = process.env.RESTOREHUB_USE_SNAPSHOT === "1";

  const { server, tools, loadedSpec } = await buildServer(
    () => ({
      getApiKey: () => apiKey,
      apiBase,
    }),
    { specUrl, preferSnapshot },
  );

  process.stderr.write(
    `[mcp] restorehub-mcp ready — ${tools.length} tools (spec: ${loadedSpec.source}, base: ${apiBase})\n`,
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  const msg = err instanceof Error ? err.stack ?? err.message : String(err);
  process.stderr.write(`[mcp] fatal: ${msg}\n`);
  process.exit(1);
});
