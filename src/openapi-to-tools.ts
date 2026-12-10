// apps/mcp/src/openapi-to-tools.ts
// Convert an OpenAPI 3.x spec into an array of MCP tool descriptors.
// Tool names are stable (deterministic) so caches and audit logs work.

import type { OpenApiSpec, OpenApiOperation, OpenApiSchema } from "./openapi-types.js";

export type Tool = {
  /** Stable, snake_case tool name. e.g. `list_servers`, `create_template`. */
  name: string;
  /** HTTP method (lowercase). */
  method: string;
  /** OpenAPI path with `{param}` placeholders. */
  path: string;
  /** Human description: summary + description + scope hint. */
  description: string;
  /** Required scope, or null for public endpoints. */
  scope: string | null;
  /** OpenAPI tags, used for grouping. */
  tags: string[];
  /** JSON Schema (object) describing the union of path/query/body params. */
  inputSchema: Record<string, unknown>;
  /** Pass-through info we need at execution time. */
  pathParams: string[];
  queryParams: { name: string; required: boolean }[];
  bodyParams: string[]; // top-level body field names
  hasBody: boolean;
};

const VERB_FROM_METHOD: Record<string, string> = {
  get: "get",
  post: "create",
  put: "update",
  patch: "update",
  delete: "delete",
};

function toSnake(s: string): string {
  return s
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
}

function baseName(method: string, path: string): {
  name: string;
  lastIsParam: boolean;
  segs: string[];
} {
  const trimmed = path.replace(/^\/api\/v1\/?/, "");
  const segs = trimmed.split("/").filter(Boolean);
  const lastIsParam = segs.length > 0 && segs[segs.length - 1].startsWith("{");
  const verb =
    method === "get"
      ? lastIsParam
        ? "get"
        : "list"
      : VERB_FROM_METHOD[method] ?? method;
  const resource = segs
    .filter((s) => !s.startsWith("{"))
    .join("_")
    .replace(/-/g, "_");
  return {
    name: toSnake(`${verb}_${resource}`),
    lastIsParam,
    segs,
  };
}

/**
 * Convert an OpenAPI parameter or schema into a clean JSON Schema fragment.
 * We strip OpenAPI extensions, keep types, descriptions, enums, examples.
 */
function cleanSchema(s: OpenApiSchema | undefined): Record<string, unknown> {
  if (!s || typeof s !== "object") return { type: "string" };
  const out: Record<string, unknown> = {};
  // Standard JSON Schema fields we care about
  for (const k of [
    "type",
    "description",
    "enum",
    "default",
    "format",
    "minimum",
    "maximum",
    "minLength",
    "maxLength",
    "pattern",
    "items",
    "properties",
    "required",
    "additionalProperties",
    "oneOf",
    "anyOf",
    "allOf",
    "nullable",
    "example",
  ] as const) {
    if ((s as Record<string, unknown>)[k] !== undefined) {
      const val = (s as Record<string, unknown>)[k];
      if (k === "items") {
        out[k] = cleanSchema(val as OpenApiSchema);
      } else if (k === "properties" && val && typeof val === "object") {
        const props: Record<string, unknown> = {};
        for (const [pk, pv] of Object.entries(val as Record<string, OpenApiSchema>)) {
          props[pk] = cleanSchema(pv);
        }
        out[k] = props;
      } else {
        out[k] = val;
      }
    }
  }
  if (out.type === undefined && (out.properties || out.items)) {
    out.type = out.properties ? "object" : "array";
  }
  if (out.type === undefined) out.type = "string";
  return out;
}

/**
 * Build a single tool descriptor for one OpenAPI operation.
 */
function buildTool(
  method: string,
  path: string,
  op: OpenApiOperation,
  preliminaryName: string,
): Tool {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];

  const pathParams: string[] = [];
  const queryParams: { name: string; required: boolean }[] = [];

  for (const p of op.parameters ?? []) {
    if (!p.name) continue;
    const schema = cleanSchema(p.schema);
    if (p.description) {
      (schema as Record<string, unknown>).description = p.description;
    }
    properties[p.name] = schema;
    if (p.in === "path") {
      pathParams.push(p.name);
      required.push(p.name);
    } else if (p.in === "query") {
      queryParams.push({ name: p.name, required: !!p.required });
      if (p.required) required.push(p.name);
    }
  }

  const bodyParams: string[] = [];
  let hasBody = false;
  const body =
    op.requestBody?.content?.["application/json"]?.schema ??
    op.requestBody?.content?.["multipart/form-data"]?.schema;
  if (op.requestBody && body) {
    hasBody = true;
    const cleaned = cleanSchema(body);
    if (cleaned.type === "object" && cleaned.properties && typeof cleaned.properties === "object") {
      for (const [pk, pv] of Object.entries(
        cleaned.properties as Record<string, unknown>,
      )) {
        if (properties[pk]) continue; // path/query wins on conflict
        properties[pk] = pv;
        bodyParams.push(pk);
      }
      if (Array.isArray(cleaned.required)) {
        for (const r of cleaned.required as string[]) {
          if (!required.includes(r)) required.push(r);
        }
      }
    } else {
      // Non-object body — wrap under `body`
      properties.body = cleaned;
      bodyParams.push("body");
      if (op.requestBody.required) required.push("body");
    }
  }

  const inputSchema: Record<string, unknown> = {
    type: "object",
    properties,
    additionalProperties: false,
  };
  if (required.length) inputSchema.required = required;

  // Description blends summary + description + scope hint
  const summary = op.summary ?? "";
  const apiDesc = op.description ?? "";
  const scopeRaw =
    (op["x-scopes"] as string[] | undefined)?.[0] ??
    (op.security && op.security.length === 0 ? null : null);
  // The OpenAPI spec encodes scope inside description like "Required scope: `servers:read`"
  const scopeMatch = apiDesc.match(/Required scope:\s*`?([^`\s.]+)`?/i);
  const scope = scopeRaw ?? scopeMatch?.[1] ?? null;

  const lines: string[] = [];
  if (summary) lines.push(summary);
  lines.push(`HTTP: ${method.toUpperCase()} ${path}`);
  if (scope) {
    lines.push(`Scope required: \`${scope}\`. The API key must include this scope (or \`*\`).`);
  } else {
    lines.push("Public endpoint — no authentication required.");
  }
  // Add a destructive-action heads-up for delete + a few destructive POSTs.
  const isDestructive =
    method === "delete" ||
    /\b(restore|apply|wipe|reset|massdm|mass-?verify|massverify|transfer)\b/i.test(path);
  if (isDestructive) {
    lines.push(
      "DESTRUCTIVE: confirm with the human user before invoking. Cannot always be undone.",
    );
  }
  const description = lines.join("\n");

  return {
    name: preliminaryName,
    method,
    path,
    description,
    scope,
    tags: op.tags ?? [],
    inputSchema,
    pathParams,
    queryParams,
    bodyParams,
    hasBody,
  };
}

/**
 * Generate all tools from an OpenAPI 3.x document. Resolves name collisions
 * deterministically by appending `_by_<param>` to the variant whose path
 * ends in a path parameter.
 */
export function generateToolsFromSpec(spec: OpenApiSpec): Tool[] {
  type Pending = {
    method: string;
    path: string;
    op: OpenApiOperation;
    base: ReturnType<typeof baseName>;
  };
  const pending: Pending[] = [];
  for (const [p, item] of Object.entries(spec.paths ?? {})) {
    if (!item) continue;
    for (const m of ["get", "post", "put", "patch", "delete"] as const) {
      const op = (item as Record<string, OpenApiOperation | undefined>)[m];
      if (!op) continue;
      pending.push({ method: m, path: p, op, base: baseName(m, p) });
    }
  }

  const counts = new Map<string, number>();
  for (const e of pending) {
    counts.set(e.base.name, (counts.get(e.base.name) ?? 0) + 1);
  }

  const tools: Tool[] = [];
  const seen = new Set<string>();
  for (const e of pending) {
    let name = e.base.name;
    if ((counts.get(name) ?? 0) > 1 && e.base.lastIsParam) {
      const lastParam = e.base.segs[e.base.segs.length - 1].replace(/[{}]/g, "");
      name = toSnake(`${name}_by_${lastParam}`);
    }
    // Final safety: if STILL colliding, suffix the method.
    let unique = name;
    let i = 2;
    while (seen.has(unique)) {
      unique = `${name}_${i++}`;
    }
    seen.add(unique);
    tools.push(buildTool(e.method, e.path, e.op, unique));
  }

  // Stable order: by name asc.
  tools.sort((a, b) => a.name.localeCompare(b.name));
  return tools;
}
