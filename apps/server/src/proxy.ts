import type { Server, ServerWebSocket } from "bun";
import type { Box } from "./boxes.ts";
import { stripGateCookie } from "./gate.ts";

export type Tunnel = {
  target: string;
  headers: Record<string, string>;
  protocols: string[];
  upstream: WebSocket | null;
  pending: (string | Buffer)[];
};

const WEBSOCKET_OWN_HEADERS = [
  "host",
  "connection",
  "upgrade",
  "sec-websocket-key",
  "sec-websocket-version",
  "sec-websocket-extensions",
  "sec-websocket-protocol",
];

export function boxLabel(hostname: string, domain: string): string | null {
  const suffix = `.${domain}`;
  if (!hostname.endsWith(suffix)) {
    return null;
  }
  const label = hostname.slice(0, -suffix.length);
  return label === "" || label.includes(".") ? null : label;
}

export function forwardHeaders(request: Request): Headers {
  const headers = new Headers(request.headers);
  const cookie = stripGateCookie(headers.get("cookie"));
  if (cookie === null) {
    headers.delete("cookie");
  } else {
    headers.set("cookie", cookie);
  }
  return headers;
}

function unavailable(box: Box): Response {
  return new Response(`hakoniwa: box ${box.name} is not answering on port ${box.port}\n`, {
    status: 502,
  });
}

export async function forward(
  request: Request,
  server: Server<Tunnel>,
  box: Box,
): Promise<Response | undefined> {
  if (box.address === null) {
    return unavailable(box);
  }
  const url = new URL(request.url);
  const origin = `${box.address}:${box.port}`;
  const headers = forwardHeaders(request);

  if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
    const protocols = (request.headers.get("sec-websocket-protocol") ?? "")
      .split(",")
      .map((protocol) => protocol.trim())
      .filter((protocol) => protocol !== "");
    for (const name of WEBSOCKET_OWN_HEADERS) {
      headers.delete(name);
    }
    headers.set("host", url.host);
    const data: Tunnel = {
      target: `ws://${origin}${url.pathname}${url.search}`,
      headers: Object.fromEntries(headers),
      protocols,
      upstream: null,
      pending: [],
    };
    if (server.upgrade(request, { data })) {
      return undefined;
    }
    return new Response("hakoniwa: websocket upgrade failed\n", { status: 400 });
  }

  try {
    const response = await fetch(`http://${origin}${url.pathname}${url.search}`, {
      method: request.method,
      headers,
      body: request.body,
      redirect: "manual",
      decompress: false,
    });
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  } catch {
    return unavailable(box);
  }
}

function safeCloseCode(code: number): number {
  return code === 1000 || (code >= 3000 && code <= 4999) ? code : 1011;
}

export const websocket = {
  open(socket: ServerWebSocket<Tunnel>) {
    const tunnel = socket.data;
    const upstream = new WebSocket(tunnel.target, {
      headers: tunnel.headers,
      protocols: tunnel.protocols,
    });
    upstream.binaryType = "nodebuffer";
    tunnel.upstream = upstream;
    upstream.addEventListener("open", () => {
      for (const message of tunnel.pending) {
        upstream.send(message);
      }
      tunnel.pending = [];
    });
    upstream.addEventListener("message", (event) => {
      socket.send(event.data);
    });
    upstream.addEventListener("close", (event) => {
      socket.close(safeCloseCode(event.code), event.reason);
    });
    upstream.addEventListener("error", () => {
      socket.close(1011);
    });
  },
  message(socket: ServerWebSocket<Tunnel>, message: string | Buffer) {
    const tunnel = socket.data;
    if (tunnel.upstream !== null && tunnel.upstream.readyState === WebSocket.OPEN) {
      tunnel.upstream.send(message);
    } else {
      tunnel.pending.push(message);
    }
  },
  close(socket: ServerWebSocket<Tunnel>) {
    socket.data.upstream?.close();
  },
};
