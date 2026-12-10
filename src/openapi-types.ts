// Minimal OpenAPI 3.x typings — we only consume a subset.

export type OpenApiSchema = {
  type?: string;
  description?: string;
  enum?: unknown[];
  default?: unknown;
  format?: string;
  items?: OpenApiSchema;
  properties?: Record<string, OpenApiSchema>;
  required?: string[];
  additionalProperties?: boolean | OpenApiSchema;
  oneOf?: OpenApiSchema[];
  anyOf?: OpenApiSchema[];
  allOf?: OpenApiSchema[];
  nullable?: boolean;
  example?: unknown;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
};

export type OpenApiParameter = {
  name: string;
  in: "path" | "query" | "header" | "cookie";
  description?: string;
  required?: boolean;
  schema?: OpenApiSchema;
};

export type OpenApiRequestBody = {
  required?: boolean;
  description?: string;
  content?: Record<
    string,
    {
      schema?: OpenApiSchema;
    }
  >;
};

export type OpenApiOperation = {
  summary?: string;
  description?: string;
  tags?: string[];
  parameters?: OpenApiParameter[];
  requestBody?: OpenApiRequestBody;
  responses?: Record<string, unknown>;
  security?: unknown[];
  ["x-scopes"]?: string[];
};

export type OpenApiPathItem = Partial<Record<
  "get" | "post" | "put" | "patch" | "delete" | "options" | "head",
  OpenApiOperation
>>;

export type OpenApiSpec = {
  openapi: string;
  info: { title: string; version: string; description?: string };
  servers?: { url: string; description?: string }[];
  paths: Record<string, OpenApiPathItem>;
  components?: {
    schemas?: Record<string, OpenApiSchema>;
    securitySchemes?: Record<string, unknown>;
  };
};
