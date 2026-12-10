// MCP server factory. Builds an `McpServer` instance with all tools generated
// from the OpenAPI spec. The same instance is used by stdio and HTTP transports.

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { generateToolsFromSpec, type Tool } from "./openapi-to-tools.js";
import { loadSpec, type LoadedSpec } from "./spec-loader.js";
import { callTool } from "./api-client.js";

export const VERSION = "1.0.0";

export type ServerOptions = {
  /** Where to fetch the live spec from. Optional; uses default URL. */
  specUrl?: string;
  /** If true, skip live fetch and use the bundled snapshot. */
  preferSnapshot?: boolean;
  /** Where to send v1 API calls. Defaults to the public production URL. */
  apiBase?: string;
};

export type SessionContext = {
  /** Get the API key for the current request. Throws if missing. */
  getApiKey: () => string;
  /** API base URL all calls are routed to. */
  apiBase: string;
  /** Custom fetch (tests). */
  fetch?: typeof fetch;
};

export type BuildResult = {
  server: Server;
  tools: Tool[];
  loadedSpec: LoadedSpec;
};

/**
 * Build a server bound to a pre-loaded set of tools. Used by the HTTP
 * transport, which builds one server per session but only loads the spec
 * once at startup.
 */
export function buildServerFromTools(
  tools: Tool[],
  ctxFactory: () => SessionContext,
): Server {
  const server = new Server(
    { name: "restorehub", version: VERSION },
    { capabilities: { tools: {} }, instructions: INSTRUCTIONS },
  );
  registerHandlers(server, tools, ctxFactory);
  return server;
}

const INSTRUCTIONS = `\
You are connected to the Restore Hub API via MCP. This server lets you manage a
real Discord server-management account: servers, members, backups, templates,
billing, alerts, panels, and more.

Rules:
- All tool calls hit a live production API. There is no sandbox.
- Destructive operations (delete, restore, transfer, mass-DM, mass-verify, apply
  template, wipe) MUST be confirmed by the human user before you call them.
- Each tool's description includes its required scope. If a 403 comes back the
  user's API key is missing that scope; tell them to mint a new key with the
  needed scopes — do not retry.
- Errors are returned as tool results, not exceptions. Read the \`status\` and
  \`error\` fields and surface them to the user.
- Use \`list_servers\` first when the user references a server by name; resolve
  the ID before calling server-scoped tools.
- Treat IDs as opaque strings. Do not invent IDs.
- Only invoke one mutating tool at a time when the user is iterating; batch
  read-only calls freely.`;

export async function buildServer(
  ctxFactory: () => SessionContext,
  opts: ServerOptions = {},
): Promise<BuildResult> {
  const loadedSpec = await loadSpec({
    url: opts.specUrl,
    preferSnapshot: opts.preferSnapshot,
  });
  const tools = generateToolsFromSpec(loadedSpec.spec);

  const server = new Server(
    {
      name: "restorehub",
      version: VERSION,
    },
    {
      capabilities: { tools: {} },
      instructions: INSTRUCTIONS,
    },
  );

  registerHandlers(server, tools, ctxFactory);

  return { server, tools, loadedSpec };
}

function registerHandlers(
  server: Server,
  tools: Tool[],
  ctxFactory: () => SessionContext,
): void {
  const toolMap = new Map<string, Tool>();
  for (const t of tools) toolMap.set(t.name, t);

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return {
      tools: tools.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema as {
          type: "object";
          properties?: Record<string, unknown>;
          required?: string[];
        },
      })),
    };
  });

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const name = req.params.name;
    const tool = toolMap.get(name);
    if (!tool) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: `Unknown tool: ${name}. Call list_tools to see what is available.`,
          },
        ],
      };
    }

    const ctx = ctxFactory();
    let apiKey: string;
    try {
      apiKey = ctx.getApiKey();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: `Authentication required: ${msg}. Set RESTOREHUB_API_KEY (stdio) or send Authorization: Bearer rh_... (HTTP).`,
          },
        ],
      };
    }

    const args = (req.params.arguments ?? {}) as Record<string, unknown>;
    const t0 = Date.now();
    const result = await callTool(tool, args, {
      apiKey,
      apiBase: ctx.apiBase,
      fetch: ctx.fetch,
    });
    const elapsed = Date.now() - t0;

    // Structured log line — no PII, no body.
    process.stderr.write(
      JSON.stringify({
        level: result.ok ? "info" : "warn",
        msg: "tool_call",
        tool: name,
        method: tool.method,
        path: tool.path,
        status: result.status,
        ok: result.ok,
        ms: elapsed,
      }) + "\n",
    );

    if (!result.ok) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text:
              (result.errorText ?? `Request failed with status ${result.status}`) +
              (result.body
                ? `\n\nResponse body:\n${
                    typeof result.body === "string"
                      ? result.body
                      : JSON.stringify(result.body, null, 2)
                  }`
                : ""),
          },
        ],
      };
    }

    const text =
      result.body === null || result.body === undefined
        ? `OK (${result.status})`
        : typeof result.body === "string"
          ? result.body
          : JSON.stringify(result.body, null, 2);

    return {
      content: [{ type: "text", text }],
    };
  });
}
