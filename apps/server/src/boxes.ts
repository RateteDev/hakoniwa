import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "./config.ts";
import type { IncusInstance } from "./incus.ts";
import * as incus from "./incus.ts";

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

export type Box = {
  name: string;
  url: string;
  lifetime: "trial" | "permanent";
  expires_at: string | null;
  gate: boolean;
  port: number;
  status: string;
  address: string | null;
  snapshots: string[];
};

export type ShellResult = {
  exit_code: number;
  timed_out: boolean;
  stdout: string;
  stderr: string;
};

export class BoxError extends Error {}

export function isBoxName(name: string): boolean {
  return NAME_PATTERN.test(name) && name !== MCP_LABEL;
}

export function validateBoxFilePath(raw: string): string {
  if (!raw.startsWith("/") || raw.length <= 1 || raw.endsWith("/") || raw.includes("\0")) {
    throw new BoxError("invalid box file path: must be an absolute path to a file");
  }
  const parts = raw.split("/").slice(1);
  if (parts.some((p) => p === "" || p === "." || p === "..")) {
    throw new BoxError("invalid box file path: empty, . or .. segments are not allowed");
  }
  return raw;
}

export function validateBoxDirPath(raw: string): string {
  const trimmed = raw.length > 1 && raw.endsWith("/") ? raw.slice(0, -1) : raw;
  if (!trimmed.startsWith("/") || trimmed.length <= 1 || trimmed.includes("\0")) {
    throw new BoxError("invalid box dir path: must be an absolute non-root directory path");
  }
  const parts = trimmed.split("/").slice(1);
  if (parts.some((p) => p === "" || p === "." || p === "..")) {
    throw new BoxError("invalid box dir path: empty, . or .. segments are not allowed");
  }
  return trimmed;
}

export function expiresAt(createdAt: string): Date {
  return new Date(new Date(createdAt).getTime() + TRIAL_DAYS * 24 * 60 * 60 * 1000);
}

function configValue(instance: IncusInstance, key: string): string {
  const value = instance.config[key];
  if (value === undefined) {
    throw new BoxError(`box ${instance.name} has no ${key}`);
  }
  return value;
}

function oneOf<T extends string>(instance: IncusInstance, key: string, choices: readonly T[]): T {
  const value = configValue(instance, key);
  const found = choices.find((choice) => choice === value);
  if (found === undefined) {
    throw new BoxError(`box ${instance.name} has an unknown ${key}: ${value}`);
  }
  return found;
}

export function toBox(instance: IncusInstance, domain: string): Box {
  const lifetime = oneOf(instance, KEY_LIFETIME, ["trial", "permanent"] as const);
  const gate = oneOf(instance, KEY_GATE, ["on", "off"] as const);
  const rawPort = configValue(instance, KEY_PORT);
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new BoxError(`box ${instance.name} has an invalid ${KEY_PORT}: ${rawPort}`);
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
      throw new BoxError(`no box named ${name}`);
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
        `invalid box name: use lowercase letters, digits and hyphens, start with a letter, at most 40 characters, and not "${MCP_LABEL}"`,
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
        throw new BoxError(`box ${name} started but got no IPv4 address`);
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
      throw new BoxError(`box ${name} has no snapshot named ${snapshot}`);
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

  async pushFile(name: string, boxPath: string, data: Uint8Array): Promise<number> {
    const validPath = validateBoxFilePath(boxPath);
    await this.get(name);
    const dir = await mkdtemp(join(tmpdir(), "hakoniwa-file-"));
    try {
      const localPath = join(dir, "payload");
      const bytes = await Bun.write(localPath, data);
      await incus.pushFile(name, localPath, validPath);
      return bytes;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  async pullFile(name: string, boxPath: string): Promise<Uint8Array> {
    const validPath = validateBoxFilePath(boxPath);
    await this.get(name);
    const dir = await mkdtemp(join(tmpdir(), "hakoniwa-file-"));
    try {
      const localPath = join(dir, "payload");
      await incus.pullFile(name, validPath, localPath);
      return await Bun.file(localPath).bytes();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  async pushDir(name: string, boxDir: string, archiveBytes: Uint8Array): Promise<void> {
    const validDir = validateBoxDirPath(boxDir);
    await this.get(name);
    await incus.execBytes(
      name,
      ["sh", "-c", 'mkdir -p "$1" && tar -xzf - -C "$1"', "_", validDir],
      archiveBytes,
    );
  }

  async pullDir(name: string, boxDir: string): Promise<Uint8Array> {
    const validDir = validateBoxDirPath(boxDir);
    await this.get(name);
    return incus.execBytes(name, ["tar", "-czf", "-", "-C", validDir, "."]);
  }
}
