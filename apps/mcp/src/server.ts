import type { ServerInfo } from "@hakoniwa/protocol";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { HakoniwaClient } from "./client.ts";

function formatLimitMiB(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MiB`;
}

export function buildInstructions(info: ServerInfo): string {
  const limit = formatLimitMiB(info.transfer_limit_bytes);
  return `<overview>
hakoniwa gives you isolated Debian system containers (called hakoniwa instances, powered by Incus) on the owner's host, with their own systemd and root access. You cannot touch the host itself.
An instance named NAME is published at https://NAME.${info.domain} as soon as something inside it listens on 0.0.0.0 at the instance's port. Run long-lived processes as enabled systemd unit files (systemctl enable --now), so that they come back when the instance restarts; restore restarts the instance.
</overview>
<lifetime>
An instance is a trial unless created with permanent: it is deleted ${info.trial_days} days after creation, with everything in it, and the time cannot be extended. Keep code and setup steps in a Git repository, not only in the instance. To make a trial permanent, create a new permanent instance and set it up again from the repository.
</lifetime>
<gate>
By default the proxy asks a browser for the owner's passphrase before letting it reach an instance. Create an instance with gate false only when it has its own authentication or must be reached by non-browser clients. When the gate is on, you cannot open the public URL yourself: verify the app inside the instance (for example with curl http://127.0.0.1:PORT) and give the URL to the owner to open.
</gate>
<shell>
A shell call is stopped after at most ${info.shell_limit_seconds} seconds. Start longer work in the background, for example with systemd-run --unit NAME COMMAND, and read its result later with journalctl -u NAME.
</shell>
<transfer>
Use push and pull to copy files or directories directly between your local workspace and an instance without passing file contents through prompts. Both local_path and remote_path always refer to the final path of the file or directory itself (trailing slashes never mean "copy inside"). Transfers are limited to ${limit} on the wire (after gzip compression for directories); use external storage such as R2 or S3 for larger files.
</transfer>`;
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

export function buildMcpServer(info: ServerInfo, client: HakoniwaClient): McpServer {
  const limit = formatLimitMiB(info.transfer_limit_bytes);
  const server = new McpServer(
    { name: "hakoniwa", version: "0.0.0" },
    { instructions: buildInstructions(info) },
  );
  const name = z.string().min(1).describe("The hakoniwa instance name.");

  server.registerTool(
    "list",
    {
      description:
        "List hakoniwa instances: name, URL, lifetime (trial or permanent), expires_at for a trial, whether the gate is on, the port the proxy forwards to, status, address and snapshot names.",
      inputSchema: {},
    },
    () => guarded(() => client.list()),
  );

  server.registerTool(
    "create",
    {
      description: `Create and start a hakoniwa instance. Its name becomes its hostname under ${info.domain}. Returns the instance once it has booted.`,
      inputSchema: {
        name: z
          .string()
          .min(1)
          .describe(
            `Lowercase letters, digits and hyphens, starting with a letter, at most 40 characters, not "${info.reserved_name}".`,
          ),
        permanent: z
          .boolean()
          .default(false)
          .describe(
            `false (default): a trial, deleted ${info.trial_days} days after creation. true: kept until destroyed; only for a service the owner asked to keep.`,
          ),
        gate: z
          .boolean()
          .default(true)
          .describe(
            "true (default): the proxy asks for the owner's passphrase. false: anyone on the internet reaches the instance.",
          ),
        port: z
          .number()
          .int()
          .min(1)
          .max(65535)
          .default(info.default_port)
          .describe("The port inside the instance that the proxy forwards to."),
      },
    },
    (input) => guarded(() => client.create(input)),
  );

  server.registerTool(
    "destroy",
    {
      description: "Delete a hakoniwa instance with its data and snapshots. This cannot be undone.",
      inputSchema: { name },
    },
    (input) => guarded(() => client.destroy(input.name)),
  );

  server.registerTool(
    "shell",
    {
      description: `Run a command in a hakoniwa instance as root with bash -lc and return its exit code, stdout and stderr (the last 30000 characters of each). The command is stopped after timeout_seconds, at most ${info.shell_limit_seconds}.`,
      inputSchema: {
        name,
        command: z.string().min(1),
        timeout_seconds: z
          .number()
          .int()
          .min(1)
          .max(info.shell_limit_seconds)
          .default(info.shell_limit_seconds),
      },
    },
    (input) => guarded(() => client.shell(input.name, input.command, input.timeout_seconds)),
  );

  server.registerTool(
    "push",
    {
      description: `Copy a local file or directory to an absolute path inside a hakoniwa instance (auto-detected). Both paths refer to the final target path itself; pushing a file onto an existing directory or vice versa fails. Files are replaced atomically. Directories are overlaid without deleting extra files already at remote_path, and partial files may remain if a directory transfer fails mid-way. Limit: ${limit} on the wire.`,
      inputSchema: {
        name,
        local_path: z
          .string()
          .min(1)
          .describe("Path to the local file or directory on this machine."),
        remote_path: z
          .string()
          .min(1)
          .describe("Final absolute path inside the hakoniwa instance (must start with /)."),
      },
    },
    (input) =>
      guarded(() =>
        client.push(input.name, input.local_path, input.remote_path, info.transfer_limit_bytes),
      ),
  );

  server.registerTool(
    "pull",
    {
      description: `Copy a file or directory from an absolute path inside a hakoniwa instance to a local path (auto-detected). Both paths refer to the final target path itself; pulling a file onto an existing directory or vice versa fails. Files are replaced atomically. Directories are overlaid without deleting extra files already at local_path, and partial files may remain if a directory transfer fails mid-way. Limit: ${limit} on the wire.`,
      inputSchema: {
        name,
        remote_path: z
          .string()
          .min(1)
          .describe("Absolute path of the file or directory inside the hakoniwa instance."),
        local_path: z
          .string()
          .min(1)
          .describe("Final path on this machine where the file or directory will be written."),
      },
    },
    (input) =>
      guarded(() =>
        client.pull(input.name, input.remote_path, input.local_path, info.transfer_limit_bytes),
      ),
  );

  server.registerTool(
    "snapshot",
    {
      description:
        "Save the hakoniwa instance's whole disk under a snapshot name, to go back to with restore. Snapshots live on the same host and are deleted with the instance.",
      inputSchema: {
        name,
        snapshot: z
          .string()
          .min(1)
          .describe("Lowercase letters, digits and hyphens, for example before-upgrade."),
      },
    },
    (input) => guarded(() => client.snapshot(input.name, input.snapshot)),
  );

  server.registerTool(
    "restore",
    {
      description:
        "Put the hakoniwa instance's disk back to a snapshot. Everything changed since that snapshot is lost, and the instance restarts. The deletion time of a trial does not change.",
      inputSchema: { name, snapshot: z.string().min(1) },
    },
    (input) => guarded(() => client.restore(input.name, input.snapshot)),
  );

  return server;
}
