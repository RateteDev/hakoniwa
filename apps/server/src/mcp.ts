import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import {
  BoxError,
  type Boxes,
  DEFAULT_APP_PORT,
  MCP_LABEL,
  SHELL_LIMIT_SECONDS,
  TRIAL_DAYS,
} from "./boxes.ts";
import type { Config } from "./config.ts";
import { verifyKey } from "./keys.ts";

function instructions(config: Config): string {
  return `<overview>
hakoniwa gives you boxes on the owner's host. A box is a Debian system container (Incus) with its own systemd, in which you are root. You cannot touch the host itself.
A box named NAME is published at https://NAME.${config.domain} as soon as something inside it listens on 0.0.0.0 at the box's port. Run long-lived processes as enabled systemd unit files (systemctl enable --now), so that they come back when the box restarts; restore restarts the box.
</overview>
<lifetime>
A box is a trial unless created with permanent: it is deleted ${TRIAL_DAYS} days after creation, with everything in it, and the time cannot be extended. Keep code and setup steps in a Git repository, not only in the box. To make a trial permanent, create a new permanent box and set it up again from the repository.
</lifetime>
<gate>
By default the proxy asks a browser for the owner's passphrase before letting it reach a box. Create a box with gate false only when it has its own authentication or must be reached by non-browser clients. When the gate is on, you cannot open the public URL yourself: verify the app inside the box (for example with curl http://127.0.0.1:PORT) and give the URL to the owner to open.
</gate>
<shell>
A shell call is stopped after at most ${SHELL_LIMIT_SECONDS} seconds. Start longer work in the background, for example with systemd-run --unit NAME COMMAND, and read its result later with journalctl -u NAME.
</shell>
<files>
Transfer files directly over HTTPS with the same Bearer API key without going through tool context:
- Upload: curl -fsSL -H "Authorization: Bearer $KEY" -T local.bin "https://${MCP_LABEL}.${config.domain}/boxes/NAME/files?path=/abs/path"
- Download: curl -fsSL -H "Authorization: Bearer $KEY" "https://${MCP_LABEL}.${config.domain}/boxes/NAME/files?path=/abs/path" -o local.bin
</files>`;
}

function text(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}

async function guarded(action: () => Promise<unknown>) {
  try {
    return text(await action());
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { content: [{ type: "text" as const, text: message }], isError: true };
  }
}

function buildServer(config: Config, boxes: Boxes): McpServer {
  const server = new McpServer(
    { name: "hakoniwa", version: "0.0.0" },
    { instructions: instructions(config) },
  );
  const name = z.string().describe("The box's name.");

  server.registerTool(
    "list",
    {
      description:
        "List the boxes: name, URL, lifetime (trial or permanent), expires_at for a trial, whether the gate is on, the port the proxy forwards to, status, address and snapshot names.",
      inputSchema: {},
    },
    () => guarded(() => boxes.list()),
  );

  server.registerTool(
    "create",
    {
      description: `Create and start a box. Its name becomes its hostname under ${config.domain}. Returns the box once it has booted.`,
      inputSchema: {
        name: z
          .string()
          .describe(
            `Lowercase letters, digits and hyphens, starting with a letter, at most 40 characters, not "${MCP_LABEL}".`,
          ),
        permanent: z
          .boolean()
          .default(false)
          .describe(
            `false (default): a trial, deleted ${TRIAL_DAYS} days after creation. true: kept until destroyed; only for a service the owner asked to keep.`,
          ),
        gate: z
          .boolean()
          .default(true)
          .describe(
            "true (default): the proxy asks for the owner's passphrase. false: anyone on the internet reaches the box.",
          ),
        port: z
          .number()
          .int()
          .min(1)
          .max(65535)
          .default(DEFAULT_APP_PORT)
          .describe("The port inside the box that the proxy forwards to."),
      },
    },
    (input) => guarded(() => boxes.create(input)),
  );

  server.registerTool(
    "destroy",
    {
      description: "Delete a box with its data and snapshots. This cannot be undone.",
      inputSchema: { name },
    },
    (input) =>
      guarded(async () => {
        await boxes.destroy(input.name);
        return { destroyed: input.name };
      }),
  );

  server.registerTool(
    "shell",
    {
      description: `Run a command in a box as root with bash -lc and return its exit code, stdout and stderr (the last 30000 characters of each). The command is stopped after timeout_seconds, at most ${SHELL_LIMIT_SECONDS}.`,
      inputSchema: {
        name,
        command: z.string().min(1),
        timeout_seconds: z
          .number()
          .int()
          .min(1)
          .max(SHELL_LIMIT_SECONDS)
          .default(SHELL_LIMIT_SECONDS),
      },
    },
    (input) => guarded(() => boxes.shell(input.name, input.command, input.timeout_seconds)),
  );

  server.registerTool(
    "snapshot",
    {
      description:
        "Save the box's whole disk under a snapshot name, to go back to with restore. Snapshots live on the same host and are deleted with the box.",
      inputSchema: {
        name,
        snapshot: z
          .string()
          .describe("Lowercase letters, digits and hyphens, for example before-upgrade."),
      },
    },
    (input) =>
      guarded(async () => {
        await boxes.snapshot(input.name, input.snapshot);
        return { name: input.name, snapshot: input.snapshot };
      }),
  );

  server.registerTool(
    "restore",
    {
      description:
        "Put the box's disk back to a snapshot. Everything changed in the box since that snapshot is lost, and the box restarts. The deletion time of a trial does not change.",
      inputSchema: { name, snapshot: z.string() },
    },
    (input) => guarded(() => boxes.restore(input.name, input.snapshot)),
  );

  return server;
}

const MAX_FILE_BYTES = 64 * 1024 * 1024;

function requireApiKey(request: Request, config: Config): Response | null {
  const authorization = request.headers.get("authorization") ?? "";
  const key = authorization.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : null;
  if (key === null || !verifyKey(key, config.apiKeyHash)) {
    return new Response("hakoniwa: a valid API key is required\n", {
      status: 401,
      headers: { "www-authenticate": "Bearer" },
    });
  }
  return null;
}

export async function handleMcp(request: Request, config: Config, boxes: Boxes): Promise<Response> {
  const denied = requireApiKey(request, config);
  if (denied !== null) {
    return denied;
  }
  const server = buildServer(config, boxes);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport.handleRequest(request);
}

export async function handleBoxFiles(
  request: Request,
  config: Config,
  boxes: Boxes,
  boxName: string,
): Promise<Response> {
  const denied = requireApiKey(request, config);
  if (denied !== null) {
    return denied;
  }
  const boxPath = new URL(request.url).searchParams.get("path") ?? "";
  try {
    if (request.method === "PUT") {
      const contentLength = Number(request.headers.get("content-length") ?? "0");
      if (contentLength > MAX_FILE_BYTES) {
        return Response.json({ error: "file too large" }, { status: 413 });
      }
      const data = await request.arrayBuffer();
      if (data.byteLength > MAX_FILE_BYTES) {
        return Response.json({ error: "file too large" }, { status: 413 });
      }
      const bytes = await boxes.pushFile(boxName, boxPath, data);
      return Response.json({ ok: true, name: boxName, path: boxPath, bytes });
    }
    if (request.method === "GET") {
      const data = await boxes.pullFile(boxName, boxPath);
      return new Response(new Uint8Array(data), {
        headers: {
          "content-type": "application/octet-stream",
          "cache-control": "no-store",
        },
      });
    }
    return new Response("method not allowed\n", { status: 405 });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const status = error instanceof BoxError ? 400 : 404;
    return Response.json({ error: message }, { status });
  }
}
