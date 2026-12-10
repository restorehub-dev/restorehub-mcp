import { describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { generateToolsFromSpec } from "../src/openapi-to-tools.js";
import { loadSnapshot } from "../src/spec-loader.js";
import { callTool } from "../src/api-client.js";
import { buildServerFromTools } from "../src/server.js";
import { createApp } from "../src/http.js";

const tools = generateToolsFromSpec(loadSnapshot());
const byName = (n: string) => tools.find((t) => t.name === n)!;

function mockFetch(body: unknown = { data: { ok: true } }, status = 200) {
  const calls: { url: URL; init: RequestInit }[] = [];
  const f = (async (url: string | URL, init: RequestInit = {}) => {
    calls.push({ url: new URL(String(url)), init });
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return { f, calls };
}

describe("tool generation", () => {
  it("makes one uniquely named tool per operation", () => {
    expect(tools).toHaveLength(182);
    expect(new Set(tools.map((t) => t.name)).size).toBe(182);
    for (const t of tools) expect(t.name).toMatch(/^[a-z0-9_]{1,64}$/);
  });

  it("carries scope and destructive hints", () => {
    const restore = tools.find((t) => t.path.endsWith("/restore"))!;
    expect(restore.scope).toBe("backups:restore");
    expect(restore.description).toMatch(/DESTRUCTIVE/);
    expect(byName("list_servers").scope).toBe("servers:read");
  });

  it("merges path, query and body params into one input schema", () => {
    const t = tools.find((x) => x.method === "post" && x.path === "/api/v1/servers/{id}/pull")!;
    expect(t.inputSchema.required).toEqual(expect.arrayContaining(["id", "targetGuildId"]));
  });
});

describe("callTool", () => {
  it("builds the URL from an origin (and from a legacy /api/v1 base) without doubling the prefix", async () => {
    const m = mockFetch();
    const t = tools.find((x) => x.method === "get" && x.path === "/api/v1/servers/{id}/members")!;
    await callTool(t, { id: "s 1", page: 2 }, { apiKey: "rh_k", apiBase: "https://api.restorehub.net", fetch: m.f });
    await callTool(t, { id: "s1" }, { apiKey: "rh_k", apiBase: "https://api.restorehub.net/api/v1/", fetch: m.f });
    expect(m.calls[0]!.url.toString()).toBe("https://api.restorehub.net/api/v1/servers/s%201/members?page=2");
    expect(m.calls[1]!.url.pathname).toBe("/api/v1/servers/s1/members");
    expect((m.calls[0]!.init.headers as Record<string, string>).Authorization).toBe("Bearer rh_k");
  });

  it("sends non-path/query args as the JSON body", async () => {
    const m = mockFetch();
    const t = tools.find((x) => x.method === "post" && x.path === "/api/v1/servers/{id}/pull")!;
    await callTool(t, { id: "s1", targetGuildId: "123" }, { apiKey: "rh_k", apiBase: "https://api.restorehub.net", fetch: m.f });
    expect(JSON.parse(String(m.calls[0]!.init.body))).toEqual({ targetGuildId: "123" });
  });

  it("reports API errors and missing path params", async () => {
    const m = mockFetch({ error: "Missing scope", requiredScope: "servers:read" }, 403);
    const r = await callTool(byName("list_servers"), {}, { apiKey: "rh_k", apiBase: "https://x.test", fetch: m.f });
    expect(r).toMatchObject({ ok: false, status: 403, errorText: "HTTP 403: Missing scope" });
    const t = tools.find((x) => x.method === "get" && x.path === "/api/v1/servers/{id}")!;
    expect((await callTool(t, {}, { apiKey: "rh_k", apiBase: "https://x.test", fetch: m.f })).errorText).toMatch(/id/);
  });
});

describe("MCP protocol", () => {
  it("lists and calls tools over an in-memory transport", async () => {
    const m = mockFetch({ data: [{ id: "s1" }] });
    const server = buildServerFromTools(tools, () => ({ getApiKey: () => "rh_k", apiBase: "https://api.restorehub.net", fetch: m.f }));
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "1" });
    await Promise.all([server.connect(a), client.connect(b)]);
    const list = await client.listTools();
    expect(list.tools.length).toBe(182);
    const res = await client.callTool({ name: "list_servers", arguments: { limit: 5 } });
    expect(res.isError).toBeFalsy();
    expect((res.content as { text: string }[])[0]!.text).toContain("s1");
    expect(m.calls[0]!.url.searchParams.get("limit")).toBe("5");
    const bad = await client.callTool({ name: "nope", arguments: {} });
    expect(bad.isError).toBe(true);
    await client.close();
  });
});

describe("HTTP transport", () => {
  async function start() {
    const m = mockFetch({ data: { id: "k" } });
    const { app } = createApp({ tools, loadedSpec: { spec: loadSnapshot(), source: "snapshot", fetchedAt: "" }, apiBase: "https://api.restorehub.net", fetch: m.f });
    const srv = app.listen(0, "127.0.0.1");
    await new Promise((r) => srv.once("listening", r));
    const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    return { base, srv, m };
  }

  it("serves /health and rejects unauthenticated MCP calls", async () => {
    const { base, srv } = await start();
    try {
      expect(await (await fetch(`${base}/health`)).json()).toMatchObject({ status: "ok", tools: 182 });
      const r = await fetch(`${base}/mcp`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      expect(r.status).toBe(401);
    } finally {
      srv.close();
    }
  });

  it("runs a full session with a bearer key, and binds the key to the session", async () => {
    const { base, srv, m } = await start();
    try {
      const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: "Bearer rh_session" } } });
      const client = new Client({ name: "test", version: "1" });
      await client.connect(transport);
      const res = await client.callTool({ name: "list_api_keys_me", arguments: {} });
      expect(res.isError).toBeFalsy();
      expect((m.calls.at(-1)!.init.headers as Record<string, string>).Authorization).toBe("Bearer rh_session");

      const hijack = await fetch(`${base}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: "Bearer rh_other", "mcp-session-id": transport.sessionId! },
        body: JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/list" }),
      });
      expect(hijack.status).toBe(403);
      await client.close();
    } finally {
      srv.close();
    }
  });
});
