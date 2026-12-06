import {
  PROTOCOL_HEADER,
  PROTOCOL_VERSION,
  type ServerInfo,
  TRANSFER_KIND_HEADER,
  TRANSFER_LIMIT_BYTES,
  type TransferKind,
} from "@hakoniwa/protocol";
import {
  BoxError,
  type Boxes,
  DEFAULT_APP_PORT,
  MCP_LABEL,
  NotFoundError,
  SHELL_LIMIT_SECONDS,
  TRIAL_DAYS,
  TransferLimitError,
} from "./boxes.ts";
import type { Config } from "./config.ts";
import { verifyKey } from "./keys.ts";

class BadRequestError extends Error {}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function errorResponse(message: string, status: number): Response {
  return jsonResponse({ error: message }, status);
}

async function readJsonObject(request: Request): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new BadRequestError("request body must be valid JSON");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new BadRequestError("request body must be a JSON object");
  }
  return body as Record<string, unknown>;
}

function requireString(obj: Record<string, unknown>, key: string): string {
  const value = obj[key];
  if (typeof value !== "string" || value === "") {
    throw new BadRequestError(`${key} must be a non-empty string`);
  }
  return value;
}

function optionalBoolean(obj: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const value = obj[key];
  if (value === undefined) {
    return fallback;
  }
  if (typeof value !== "boolean") {
    throw new BadRequestError(`${key} must be a boolean`);
  }
  return value;
}

function optionalInt(
  obj: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
  fallback: number,
): number {
  const value = obj[key];
  if (value === undefined) {
    return fallback;
  }
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new BadRequestError(`${key} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function requireKind(raw: string | null): TransferKind {
  if (raw === "file" || raw === "dir") {
    return raw;
  }
  throw new BadRequestError('kind query parameter must be "file" or "dir"');
}

function serverInfo(config: Config): ServerInfo {
  return {
    protocol: PROTOCOL_VERSION,
    domain: config.domain,
    trial_days: TRIAL_DAYS,
    shell_limit_seconds: SHELL_LIMIT_SECONDS,
    default_port: DEFAULT_APP_PORT,
    reserved_name: MCP_LABEL,
    transfer_limit_bytes: TRANSFER_LIMIT_BYTES,
  };
}

export async function handleApi(request: Request, config: Config, boxes: Boxes): Promise<Response> {
  const authorization = request.headers.get("authorization") ?? "";
  const key = authorization.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : null;
  if (key === null || !verifyKey(key, config.apiKeyHash)) {
    return new Response(JSON.stringify({ error: "hakoniwa: a valid API key is required" }), {
      status: 401,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "www-authenticate": "Bearer",
      },
    });
  }

  const clientProtocol = request.headers.get(PROTOCOL_HEADER);
  if (clientProtocol !== PROTOCOL_VERSION) {
    return errorResponse(
      `hakoniwa: protocol version mismatch (server=${PROTOCOL_VERSION}, client=${clientProtocol ?? "none"}); update your local hakoniwa repository`,
      426,
    );
  }

  const url = new URL(request.url);
  try {
    if (request.method === "GET" && url.pathname === "/api/info") {
      return jsonResponse(serverInfo(config));
    }
    if (request.method === "POST" && url.pathname === "/api/list") {
      return jsonResponse(await boxes.list());
    }
    if (request.method === "POST" && url.pathname === "/api/create") {
      const body = await readJsonObject(request);
      const result = await boxes.create({
        name: requireString(body, "name"),
        permanent: optionalBoolean(body, "permanent", false),
        gate: optionalBoolean(body, "gate", true),
        port: optionalInt(body, "port", 1, 65535, DEFAULT_APP_PORT),
      });
      return jsonResponse(result);
    }
    if (request.method === "POST" && url.pathname === "/api/destroy") {
      const body = await readJsonObject(request);
      const name = requireString(body, "name");
      await boxes.destroy(name);
      return jsonResponse({ destroyed: name });
    }
    if (request.method === "POST" && url.pathname === "/api/shell") {
      const body = await readJsonObject(request);
      const result = await boxes.shell(
        requireString(body, "name"),
        requireString(body, "command"),
        optionalInt(body, "timeout_seconds", 1, SHELL_LIMIT_SECONDS, SHELL_LIMIT_SECONDS),
      );
      return jsonResponse(result);
    }
    if (request.method === "POST" && url.pathname === "/api/snapshot") {
      const body = await readJsonObject(request);
      const name = requireString(body, "name");
      const snapshot = requireString(body, "snapshot");
      await boxes.snapshot(name, snapshot);
      return jsonResponse({ name, snapshot });
    }
    if (request.method === "POST" && url.pathname === "/api/restore") {
      const body = await readJsonObject(request);
      const result = await boxes.restore(
        requireString(body, "name"),
        requireString(body, "snapshot"),
      );
      return jsonResponse(result);
    }
    if (request.method === "POST" && url.pathname === "/api/push") {
      const name = url.searchParams.get("name");
      const remotePath = url.searchParams.get("path");
      if (name === null || name === "") {
        throw new BadRequestError("name query parameter is required");
      }
      if (remotePath === null || remotePath === "") {
        throw new BadRequestError("path query parameter is required");
      }
      const kind = requireKind(url.searchParams.get("kind"));
      const result = await boxes.push(name, remotePath, kind, request.body);
      return jsonResponse(result);
    }
    if (request.method === "GET" && url.pathname === "/api/pull") {
      const name = url.searchParams.get("name");
      const remotePath = url.searchParams.get("path");
      if (name === null || name === "") {
        throw new BadRequestError("name query parameter is required");
      }
      if (remotePath === null || remotePath === "") {
        throw new BadRequestError("path query parameter is required");
      }
      const pulled = await boxes.pull(name, remotePath);
      return new Response(pulled.stream, {
        status: 200,
        headers: {
          "content-type": pulled.kind === "dir" ? "application/gzip" : "application/octet-stream",
          [TRANSFER_KIND_HEADER]: pulled.kind,
          "cache-control": "no-store",
        },
      });
    }
    return errorResponse("not found", 404);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof BadRequestError || error instanceof BoxError) {
      return errorResponse(message, 400);
    }
    if (error instanceof NotFoundError) {
      return errorResponse(message, 404);
    }
    if (error instanceof TransferLimitError) {
      return errorResponse(message, 413);
    }
    return errorResponse(message, 500);
  }
}
