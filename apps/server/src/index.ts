import { TRANSFER_LIMIT_BYTES } from "@hakoniwa/protocol";
import pino from "pino";
import { handleApi } from "./api.ts";
import { Boxes, MCP_LABEL } from "./boxes.ts";
import { loadConfig } from "./config.ts";
import { challenge, createGateSecret, GATE_PATH, isOpen, signIn } from "./gate.ts";
import { boxLabel, forward, type Tunnel, websocket } from "./proxy.ts";

const SWEEP_INTERVAL_MS = 60 * 60 * 1000;

const log = pino();
const config = loadConfig(process.env);
const gateSecret = createGateSecret();
const boxes = new Boxes(config);

async function sweep(): Promise<void> {
  try {
    const removed = await boxes.sweep(new Date());
    if (removed.length > 0) {
      log.info({ removed }, "expired trial hakoniwa deleted");
    }
  } catch (error) {
    log.error({ err: error }, "sweep failed");
  }
}

const server = Bun.serve<Tunnel>({
  hostname: "127.0.0.1",
  port: config.port,
  idleTimeout: 0,
  maxRequestBodySize: TRANSFER_LIMIT_BYTES + 1024 * 1024,
  websocket,
  async fetch(request, server) {
    const url = new URL(request.url);
    const label = boxLabel(url.hostname.toLowerCase(), config.domain);
    if (label === null) {
      return new Response("not found\n", { status: 404 });
    }
    if (label === MCP_LABEL) {
      if (!url.pathname.startsWith("/api/")) {
        return new Response("not found\n", { status: 404 });
      }
      return handleApi(request, config, boxes);
    }
    const box = await boxes.route(label);
    if (box === null) {
      return new Response("not found\n", { status: 404 });
    }
    if (box.gate) {
      if (url.pathname === GATE_PATH) {
        return signIn(request, config.gateKeyHash, gateSecret, config.domain);
      }
      if (!isOpen(request, gateSecret)) {
        return challenge(request);
      }
    }
    return forward(request, server, box);
  },
  error(error) {
    log.error({ err: error }, "request failed");
    return new Response("hakoniwa: internal error\n", { status: 500 });
  },
});

log.info({ port: server.port, domain: config.domain }, "hakoniwa is listening");
await sweep();
setInterval(sweep, SWEEP_INTERVAL_MS);
