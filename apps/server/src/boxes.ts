import {
  type HakoniwaInstance,
  normalizeRemotePath,
  type PushResult,
  type ShellResult,
  TRANSFER_LIMIT_BYTES,
  type TransferKind,
} from "@hakoniwa/protocol";
import type { Config } from "./config.ts";
import type { IncusInstance } from "./incus.ts";
import * as incus from "./incus.ts";
import { TransferLimitError } from "./incus.ts";

export const TRIAL_DAYS = 7;
export const SHELL_LIMIT_SECONDS = 120;
export const DEFAULT_APP_PORT = 8080;
export const MCP_LABEL = "hakoniwa";

const KEY_LIFETIME = "user.hakoniwa.lifetime";
const KEY_GATE = "user.hakoniwa.gate";
const KEY_PORT = "user.hakoniwa.port";
const NAME_PATTERN = /^[a-z]([a-z0-9-]{0,38}[a-z0-9])?$/;
const SNAPSHOT_PATTERN = /^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/;
const OUTPUT_LIMIT = 30000;
const ROUTE_CACHE_MS = 5000;
const READY_WAIT_MS = 30000;

const PUSH_FILE_SCRIPT = [
  "set -euo pipefail",
  'target="$1"',
  'if [ -d "$target" ]; then echo "target is an existing directory" >&2; exit 21; fi',
  'parent=$(dirname -- "$target")',
  'mkdir -p -- "$parent"',
  'tmp=$(mktemp -- "$parent/.hakoniwa-push.XXXXXX")',
  'cleanup() { rm -f -- "$tmp"; }',
  "trap cleanup EXIT INT TERM",
  'cat > "$tmp"',
  'mv -f -- "$tmp" "$target"',
  "trap - EXIT INT TERM",
].join("\n");

const PUSH_DIR_SCRIPT = [
  "set -euo pipefail",
  'target="$1"',
  'if [ -e "$target" ] && [ ! -d "$target" ]; then echo "target is an existing file" >&2; exit 22; fi',
  'mkdir -p -- "$target"',
  'tar -xzf - --no-same-owner -C "$target"',
].join("\n");

const STAT_SCRIPT = [
  'target="$1"',
  'if [ ! -e "$target" ]; then echo "not_found"',
  'elif [ -d "$target" ]; then echo "dir"',
  'elif [ -f "$target" ]; then printf "file %s\\n" "$(stat -c %s -- "$target")"',
  'else echo "unsupported"; fi',
].join("\n");

export type Box = HakoniwaInstance;
export type { ShellResult };

export class BoxError extends Error {}
export class NotFoundError extends Error {}
export { TransferLimitError };

export function isBoxName(name: string): boolean {
  return NAME_PATTERN.test(name) && name !== MCP_LABEL;
}

export function expiresAt(createdAt: string): Date {
  return new Date(new Date(createdAt).getTime() + TRIAL_DAYS * 24 * 60 * 60 * 1000);
}

function configValue(instance: IncusInstance, key: string): string {
  const value = instance.config[key];
  if (value === undefined) {
    throw new BoxError(`hakoniwa ${instance.name} has no ${key}`);
  }
  return value;
}

function oneOf<T extends string>(instance: IncusInstance, key: string, choices: readonly T[]): T {
  const value = configValue(instance, key);
  const found = choices.find((choice) => choice === value);
  if (found === undefined) {
    throw new BoxError(`hakoniwa ${instance.name} has an unknown ${key}: ${value}`);
  }
  return found;
}

export function toBox(instance: IncusInstance, domain: string): Box {
  const lifetime = oneOf(instance, KEY_LIFETIME, ["trial", "permanent"] as const);
  const gate = oneOf(instance, KEY_GATE, ["on", "off"] as const);
  const rawPort = configValue(instance, KEY_PORT);
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new BoxError(`hakoniwa ${instance.name} has an invalid ${KEY_PORT}: ${rawPort}`);
  }
  const addresses = instance.state?.network?.eth0?.addresses ?? [];
  const address = addresses.find((a) => a.family === "inet" && a.scope === "global");
  return {
    name: instance.name,
    url: `https://${instance.name}.${domain}`,
    lifetime,
    expires_at: lifetime === "trial" ? expiresAt(instance.created_at).toISOString() : null,
    gate: gate === "on",
    port,
    status: instance.status,
    address: address?.address ?? null,
    snapshots: (instance.snapshots ?? []).map((snapshot) => snapshot.name),
  };
}

export function isExpired(box: Box, now: Date): boolean {
  return box.expires_at !== null && new Date(box.expires_at).getTime() <= now.getTime();
}

function formatOutput(text: string, omitted: number): string {
  if (omitted === 0) {
    return text;
  }
  return `[first ${omitted} characters omitted]\n${text}`;
}

export class RouteCache {
  private snapshot: { boxes: Map<string, Box>; at: number } | null = null;
  private pending: Promise<Map<string, Box>> | null = null;
  private generation = 0;

  constructor(
    private load: () => Promise<Box[]>,
    private ttlMs: number,
  ) {}

  async get(name: string, now = Date.now()): Promise<Box | null> {
    if (this.snapshot !== null && now - this.snapshot.at < this.ttlMs) {
      return this.snapshot.boxes.get(name) ?? null;
    }
    if (this.pending === null) {
      const gen = this.generation;
      this.pending = this.load()
        .then((list) => {
          const boxes = new Map(list.map((box) => [box.name, box]));
          if (this.generation === gen) {
            this.snapshot = { boxes, at: now };
          }
          return boxes;
        })
        .finally(() => {
          if (this.generation === gen) {
            this.pending = null;
          }
        });
    }
    const boxes = await this.pending;
    return boxes.get(name) ?? null;
  }

  clear(): void {
    this.generation += 1;
    this.snapshot = null;
    this.pending = null;
  }

  get size(): number {
    return this.snapshot?.boxes.size ?? 0;
  }
}

export class Boxes {
  private routes: RouteCache;

  constructor(private config: Config) {
    this.routes = new RouteCache(() => this.list(), ROUTE_CACHE_MS);
  }

  async list(): Promise<Box[]> {
    const instances = await incus.listInstances();
    return instances
      .filter((instance) => instance.config[KEY_LIFETIME] !== undefined)
      .map((instance) => toBox(instance, this.config.domain));
  }

  async find(name: string): Promise<Box | null> {
    const boxes = await this.list();
    return boxes.find((box) => box.name === name) ?? null;
  }

  async get(name: string): Promise<Box> {
    const box = await this.find(name);
    if (box === null) {
      throw new NotFoundError(`no hakoniwa named ${name}`);
    }
    return box;
  }

  async route(name: string): Promise<Box | null> {
    return this.routes.get(name);
  }

  async create(input: {
    name: string;
    permanent: boolean;
    gate: boolean;
    port: number;
  }): Promise<Box> {
    if (!isBoxName(input.name)) {
      throw new BoxError(
        `invalid hakoniwa name: use lowercase letters, digits and hyphens, start with a letter, at most 40 characters, and not "${MCP_LABEL}"`,
      );
    }
    await incus.launch(this.config.image, input.name, {
      [KEY_LIFETIME]: input.permanent ? "permanent" : "trial",
      [KEY_GATE]: input.gate ? "on" : "off",
      [KEY_PORT]: String(input.port),
    });
    this.routes.clear();
    return this.waitReady(input.name);
  }

  private async waitReady(name: string): Promise<Box> {
    const deadline = Date.now() + READY_WAIT_MS;
    for (;;) {
      const box = await this.get(name);
      if (box.address !== null) {
        await incus.exec(name, ["timeout", "60", "systemctl", "is-system-running", "--wait"]);
        return box;
      }
      if (Date.now() > deadline) {
        throw new BoxError(`hakoniwa ${name} started but got no IPv4 address`);
      }
      await Bun.sleep(500);
    }
  }

  async destroy(name: string): Promise<void> {
    await this.get(name);
    await incus.remove(name);
    this.routes.clear();
  }

  async shell(name: string, command: string, timeoutSeconds: number): Promise<ShellResult> {
    await this.get(name);
    const startedAt = Date.now();
    const result = await incus.exec(
      name,
      ["timeout", "--kill-after=5", String(timeoutSeconds), "bash", "-lc", command],
      OUTPUT_LIMIT,
    );
    const elapsedMs = Date.now() - startedAt;
    return {
      exit_code: result.exitCode,
      timed_out:
        (result.exitCode === 124 || result.exitCode === 137) && elapsedMs >= timeoutSeconds * 1000,
      stdout: formatOutput(result.stdout, result.stdoutOmitted),
      stderr: formatOutput(result.stderr, result.stderrOmitted),
    };
  }

  async push(
    name: string,
    rawRemotePath: string,
    kind: TransferKind,
    body: ReadableStream<Uint8Array> | null,
    maxBytes = TRANSFER_LIMIT_BYTES,
  ): Promise<PushResult> {
    await this.get(name);
    let remotePath: string;
    try {
      remotePath = normalizeRemotePath(rawRemotePath);
    } catch (error) {
      throw new BoxError(error instanceof Error ? error.message : String(error));
    }
    if (kind === "file") {
      if (remotePath === "/") {
        throw new BoxError("cannot write a file to /");
      }
      const result = await incus.execStreamIn(
        name,
        ["bash", "-c", PUSH_FILE_SCRIPT, "_", remotePath],
        body,
        maxBytes,
      );
      if (result.exitCode !== 0) {
        throw new BoxError(result.stderr || `push file failed with exit code ${result.exitCode}`);
      }
      return { kind: "file", remote_path: remotePath, bytes: result.bytes };
    }

    try {
      const result = await incus.execStreamIn(
        name,
        ["bash", "-c", PUSH_DIR_SCRIPT, "_", remotePath],
        body,
        maxBytes,
      );
      if (result.exitCode === 22) {
        throw new BoxError(result.stderr || "target is an existing file");
      }
      if (result.exitCode !== 0) {
        throw new BoxError(
          `push directory failed (partial files may remain in ${remotePath}): ${result.stderr || `exit code ${result.exitCode}`}`,
        );
      }
      return { kind: "dir", remote_path: remotePath, bytes: result.bytes };
    } catch (error) {
      if (error instanceof TransferLimitError) {
        throw new TransferLimitError(
          `${error.message} (partial files may remain in ${remotePath})`,
        );
      }
      throw error;
    }
  }

  async pull(
    name: string,
    rawRemotePath: string,
    maxBytes = TRANSFER_LIMIT_BYTES,
  ): Promise<{ kind: TransferKind; remotePath: string; stream: ReadableStream<Uint8Array> }> {
    await this.get(name);
    let remotePath: string;
    try {
      remotePath = normalizeRemotePath(rawRemotePath);
    } catch (error) {
      throw new BoxError(error instanceof Error ? error.message : String(error));
    }
    const check = await incus.exec(name, ["bash", "-c", STAT_SCRIPT, "_", remotePath]);
    if (check.exitCode !== 0) {
      throw new BoxError(check.stderr.trim() || `failed to inspect ${remotePath}`);
    }
    const line = check.stdout.trim();
    if (line === "not_found") {
      throw new NotFoundError(`no file or directory at ${remotePath} in hakoniwa ${name}`);
    }
    if (line === "dir") {
      return {
        kind: "dir",
        remotePath,
        stream: incus.execStreamOut(name, ["tar", "-czf", "-", "-C", remotePath, "."], maxBytes),
      };
    }
    if (line.startsWith("file ")) {
      const size = Number(line.slice("file ".length));
      if (!Number.isFinite(size) || size < 0) {
        throw new BoxError(`failed to read size of ${remotePath}`);
      }
      if (size > maxBytes) {
        throw new TransferLimitError(`file ${remotePath} is ${size} bytes, exceeding ${maxBytes}`);
      }
      return {
        kind: "file",
        remotePath,
        stream: incus.execStreamOut(name, ["cat", "--", remotePath], maxBytes),
      };
    }
    throw new BoxError(`${remotePath} is neither a regular file nor a directory`);
  }

  async snapshot(name: string, snapshot: string): Promise<void> {
    if (!SNAPSHOT_PATTERN.test(snapshot)) {
      throw new BoxError("invalid snapshot name: use lowercase letters, digits and hyphens");
    }
    await this.get(name);
    await incus.createSnapshot(name, snapshot);
  }

  async restore(name: string, snapshot: string): Promise<Box> {
    const box = await this.get(name);
    if (!box.snapshots.includes(snapshot)) {
      throw new NotFoundError(`hakoniwa ${name} has no snapshot named ${snapshot}`);
    }
    await incus.restoreSnapshot(name, snapshot);
    this.routes.clear();
    return this.waitReady(name);
  }

  async sweep(now: Date): Promise<string[]> {
    const expired = (await this.list()).filter((box) => isExpired(box, now));
    for (const box of expired) {
      await incus.remove(box.name);
    }
    if (expired.length > 0) {
      this.routes.clear();
    }
    return expired.map((box) => box.name);
  }
}
