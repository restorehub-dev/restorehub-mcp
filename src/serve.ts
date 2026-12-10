#!/usr/bin/env node
// Streamable HTTP entry point: `restorehub-mcp-http` or `node dist/serve.js`.
import { main } from "./http.js";

main().catch((err) => {
  const msg = err instanceof Error ? err.stack ?? err.message : String(err);
  process.stderr.write(`[mcp] fatal: ${msg}\n`);
  process.exit(1);
});
