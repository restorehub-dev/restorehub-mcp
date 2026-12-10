// HTTP/SSE transport entry point. Hosts the MCP server at /mcp using the
// StreamableHTTPServerTransport. Each connection has its own API key context,
// derived from the Authorization header. Sessions are managed in-memory.
//
// Routes:
//   POST   /mcp     JSON-RPC requests (initialize + subsequent calls).
//   GET    /mcp     Server-to-client SSE stream (replays + notifications).
//   DELETE /mcp     Terminate session.
//   GET    /health  Liveness probe (no auth).

import express, { type Request, type Response } from "express";
import cors from "cors";
import { randomUUID } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { buildServer, buildServerFromTools, VERSION } from "./server.js";
import type { Tool } from "./openapi-to-tools.js";
import type { LoadedSpec } from "./spec-loader.js";

const DEFAULT_API_BASE = "https://api.restorehub.net";
const SESSION_HEADER = "mcp-session-id";

// Pre-build a tools list at startup so /health can report tool count without
// re-reading the spec on every request.
type Session = {
  transport: StreamableHTTPServerTransport;
  apiKey: string;
  createdAt: number;
};

export type AppOptions = {
  tools: Tool[];
  loadedSpec: LoadedSpec;
  apiBase: string;
  corsOrigins?: string;
  fetch?: typeof fetch;
};

/** Build the Express app. Exported for tests and for embedding. */
export function createApp({ tools, loadedSpec, apiBase, corsOrigins, fetch: fetchImpl }: AppOptions) {
  const sessions = new Map<string, Session>();

  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "4mb" }));

  const allowOrigins = (
    corsOrigins ??
    "https://claude.ai,https://chat.openai.com,https://chatgpt.com,https://cursor.sh,https://restorehub.net"
  )
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  app.use(
    cors({
      origin: allowOrigins,
      credentials: false,
      exposedHeaders: [SESSION_HEADER],
      allowedHeaders: [
        "Authorization",
        "Content-Type",
        "Accept",
        SESSION_HEADER,
        "mcp-protocol-version",
      ],
      methods: ["GET", "POST", "DELETE", "OPTIONS"],
    }),
  );

  app.get("/health", (_req, res) => {
    res.json({
      status: "ok",
      version: VERSION,
      tools: tools.length,
      spec: loadedSpec.source,
      activeSessions: sessions.size,
      uptimeSeconds: Math.round(process.uptime()),
    });
  });

  app.get("/", (_req, res) => {
    res.json({
      name: "restorehub-mcp",
      version: VERSION,
      tools: tools.length,
      docs: "https://github.com/restorehub-dev/restorehub-mcp",
      endpoint: "/mcp",
    });
  });

  function extractApiKey(req: Request): string | null {
    const auth = req.header("authorization") ?? req.header("Authorization");
    if (!auth) return null;
    const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
    return m?.[1] ?? null;
  }

  async function handleRequest(req: Request, res: Response) {
    const apiKey = extractApiKey(req);
    if (!apiKey) {
      res.status(401).json({
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32001,
          message:
            "Missing or invalid Authorization header. Send `Authorization: Bearer rh_<your key>`.",
        },
      });
      return;
    }

    const sessionId = req.header(SESSION_HEADER);
    const session = sessionId ? sessions.get(sessionId) : undefined;

    // Reject calls that reference an unknown session — except the initialize
    // request, which is allowed to start a new one.
    const body = req.body as unknown;
    const isInit = req.method === "POST" && isInitializeRequest(body);

    if (!session) {
      if (req.method !== "POST" || !isInit) {
        res.status(404).json({
          jsonrpc: "2.0",
          id: null,
          error: {
            code: -32004,
            message: sessionId
              ? `Unknown or expired session: ${sessionId}`
              : "Missing mcp-session-id header (only the initialize request may omit it).",
          },
        });
        return;
      }

      // One server instance per session keeps API-key context isolated.
      const sessionApiKey = apiKey;
      const sessionServer = buildServerFromTools(tools, () => ({
        getApiKey: () => sessionApiKey,
        apiBase,
        fetch: fetchImpl,
      }));

      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (id) => {
          sessions.set(id, {
            transport,
            apiKey: sessionApiKey,
            createdAt: Date.now(),
          });
          process.stderr.write(
            JSON.stringify({
              level: "info",
              msg: "session_init",
              sessionId: id,
              keyPrefix: sessionApiKey.slice(0, 6),
            }) + "\n",
          );
        },
      });

      transport.onclose = () => {
        if (transport.sessionId) sessions.delete(transport.sessionId);
      };

      await sessionServer.connect(transport);
      await transport.handleRequest(req, res, body);
      return;
    }

    // Existing session — verify the same key is being used. Defence in depth
    // against a stolen session id being reused with a different bearer token.
    if (session.apiKey !== apiKey) {
      res.status(403).json({
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32002,
          message:
            "API key does not match the one used to initialize this session. Start a new session.",
        },
      });
      return;
    }

    await session.transport.handleRequest(req, res, body);
  }

  app.post("/mcp", (req, res) => {
    handleRequest(req, res).catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`[mcp] POST /mcp error: ${msg}\n`);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32603, message: `Internal error: ${msg}` },
        });
      }
    });
  });
  app.get("/mcp", (req, res) => {
    handleRequest(req, res).catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`[mcp] GET /mcp error: ${msg}\n`);
    });
  });
  app.delete("/mcp", (req, res) => {
    handleRequest(req, res).catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`[mcp] DELETE /mcp error: ${msg}\n`);
    });
  });

  // Prune sessions older than 1h.
  const TTL_MS = 60 * 60 * 1000;
  const pruneTimer = setInterval(() => {
    const cutoff = Date.now() - TTL_MS;
    for (const [id, s] of sessions) {
      if (s.createdAt < cutoff) {
        s.transport.close().catch(() => {});
        sessions.delete(id);
      }
    }
  }, 5 * 60 * 1000);
  pruneTimer.unref();

  return { app, sessions };
}

export async function main() {
  const port = Number(process.env.PORT ?? 3030);
  const host = process.env.HOST ?? "0.0.0.0";
  const apiBase = process.env.RESTOREHUB_API_BASE?.replace(/\/+$/, "") ?? DEFAULT_API_BASE;

  // Load the spec once. Each session gets its own Server bound to its own key.
  const { tools, loadedSpec } = await buildServer(
    () => ({
      getApiKey: () => {
        throw new Error("primary build server is never called for HTTP");
      },
      apiBase,
    }),
    { specUrl: process.env.RESTOREHUB_SPEC_URL, preferSnapshot: process.env.RESTOREHUB_USE_SNAPSHOT === "1" },
  );

  const { app } = createApp({ tools, loadedSpec, apiBase, corsOrigins: process.env.MCP_CORS_ORIGINS });
  app.listen(port, host, () => {
    process.stderr.write(
      `[mcp] HTTP server listening on ${host}:${port} — ${tools.length} tools (spec: ${loadedSpec.source}, base: ${apiBase})\n`,
    );
  });
}
