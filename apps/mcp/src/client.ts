import { randomBytes } from "node:crypto";
import { mkdir, rename, stat, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  type ApiErrorBody,
  type HakoniwaInstance,
  normalizeRemotePath,
  PROTOCOL_HEADER,
  PROTOCOL_VERSION,
  type PushResult,
  type ServerInfo,
  type ShellResult,
  TRANSFER_KIND_HEADER,
  type TransferKind,
} from "@hakoniwa/protocol";
import { type McpConfig, resolveApiKey } from "./config.ts";

export type LocalPushResult = {
  kind: TransferKind;
  local_path: string;
  remote_path: string;
  bytes: number;
};

export type LocalPullResult = {
  kind: TransferKind;
  remote_path: string;
  local_path: string;
  bytes: number;
};

async function readErrorMessage(response: Response): Promise<string> {
  const text = await response.text().catch(() => "");
  try {
    const parsed = JSON.parse(text) as Partial<ApiErrorBody>;
    if (typeof parsed.error === "string" && parsed.error !== "") {
      return parsed.error;
    }
  } catch {}
  return text.trim() || `HTTP ${response.status}`;
}

export class HakoniwaClient {
  constructor(private config: McpConfig) {}

  private async baseHeaders(): Promise<Record<string, string>> {
    const key = await resolveApiKey(this.config);
    return {
      authorization: `Bearer ${key}`,
      [PROTOCOL_HEADER]: PROTOCOL_VERSION,
    };
  }

  private async requestJson<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = await this.baseHeaders();
    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      headers["content-type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    const response = await fetch(`${this.config.url}${path}`, init);
    if (!response.ok) {
      throw new Error(await readErrorMessage(response));
    }
    return (await response.json()) as T;
  }

  info(): Promise<ServerInfo> {
    return this.requestJson<ServerInfo>("GET", "/api/info");
  }

  list(): Promise<HakoniwaInstance[]> {
    return this.requestJson<HakoniwaInstance[]>("POST", "/api/list");
  }

  create(input: {
    name: string;
    permanent: boolean;
    gate: boolean;
    port: number;
  }): Promise<HakoniwaInstance> {
    return this.requestJson<HakoniwaInstance>("POST", "/api/create", input);
  }

  destroy(name: string): Promise<{ destroyed: string }> {
    return this.requestJson<{ destroyed: string }>("POST", "/api/destroy", { name });
  }

  shell(name: string, command: string, timeoutSeconds: number): Promise<ShellResult> {
    return this.requestJson<ShellResult>("POST", "/api/shell", {
      name,
      command,
      timeout_seconds: timeoutSeconds,
    });
  }

  snapshot(name: string, snapshot: string): Promise<{ name: string; snapshot: string }> {
    return this.requestJson<{ name: string; snapshot: string }>("POST", "/api/snapshot", {
      name,
      snapshot,
    });
  }

  restore(name: string, snapshot: string): Promise<HakoniwaInstance> {
    return this.requestJson<HakoniwaInstance>("POST", "/api/restore", { name, snapshot });
  }

  async push(
    name: string,
    localPath: string,
    remotePath: string,
    limitBytes: number,
  ): Promise<LocalPushResult> {
    const resolvedLocal = resolve(localPath);
    const normalizedRemote = normalizeRemotePath(remotePath);
    let info: Awaited<ReturnType<typeof stat>>;
    try {
      info = await stat(resolvedLocal);
    } catch {
      throw new Error(`local_path does not exist: ${resolvedLocal}`);
    }

    const params = new URLSearchParams({ name, path: normalizedRemote });
    const headers = await this.baseHeaders();

    if (info.isFile()) {
      if (info.size > limitBytes) {
        throw new Error(`file ${resolvedLocal} is ${info.size} bytes, exceeding ${limitBytes}`);
      }
      params.set("kind", "file");
      headers["content-type"] = "application/octet-stream";
      const response = await fetch(`${this.config.url}/api/push?${params}`, {
        method: "POST",
        headers,
        body: Bun.file(resolvedLocal).stream(),
      });
      if (!response.ok) {
        throw new Error(await readErrorMessage(response));
      }
      const result = (await response.json()) as PushResult;
      return {
        kind: "file",
        local_path: resolvedLocal,
        remote_path: result.remote_path,
        bytes: result.bytes,
      };
    }

    if (!info.isDirectory()) {
      throw new Error(`local_path is neither a regular file nor a directory: ${resolvedLocal}`);
    }

    params.set("kind", "dir");
    headers["content-type"] = "application/gzip";
    const tar = Bun.spawn(["tar", "-czf", "-", "-C", resolvedLocal, "."], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const stderrPromise = new Response(tar.stderr).text();
    const reader = tar.stdout.getReader();
    let sentBytes = 0;
    let limitExceeded = false;

    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        sentBytes += value.byteLength;
        if (sentBytes > limitBytes) {
          limitExceeded = true;
          tar.kill("SIGTERM");
          await reader.cancel().catch(() => {});
          controller.error(
            new Error(
              `compressed directory exceeded limit of ${limitBytes} bytes (partial files may remain in ${normalizedRemote})`,
            ),
          );
          return;
        }
        controller.enqueue(value);
      },
      async cancel() {
        tar.kill("SIGTERM");
        await reader.cancel().catch(() => {});
      },
    });

    let response: Response;
    try {
      response = await fetch(`${this.config.url}/api/push?${params}`, {
        method: "POST",
        headers,
        body,
      });
    } catch (error) {
      tar.kill("SIGTERM");
      await tar.exited.catch(() => {});
      await stderrPromise.catch(() => {});
      if (limitExceeded) {
        throw new Error(
          `compressed directory exceeded limit of ${limitBytes} bytes (partial files may remain in ${normalizedRemote})`,
        );
      }
      throw error;
    }

    const [exitCode, stderr] = await Promise.all([tar.exited, stderrPromise]);
    if (limitExceeded) {
      throw new Error(
        `compressed directory exceeded limit of ${limitBytes} bytes (partial files may remain in ${normalizedRemote})`,
      );
    }
    if (exitCode !== 0) {
      throw new Error(
        `tar failed while archiving ${resolvedLocal}: ${stderr.trim() || `exit code ${exitCode}`}`,
      );
    }
    if (!response.ok) {
      throw new Error(await readErrorMessage(response));
    }
    const result = (await response.json()) as PushResult;
    return {
      kind: "dir",
      local_path: resolvedLocal,
      remote_path: result.remote_path,
      bytes: result.bytes,
    };
  }

  async pull(
    name: string,
    remotePath: string,
    localPath: string,
    limitBytes: number,
  ): Promise<LocalPullResult> {
    const resolvedLocal = resolve(localPath);
    const normalizedRemote = normalizeRemotePath(remotePath);
    const params = new URLSearchParams({ name, path: normalizedRemote });
    const response = await fetch(`${this.config.url}/api/pull?${params}`, {
      method: "GET",
      headers: await this.baseHeaders(),
    });
    if (!response.ok) {
      throw new Error(await readErrorMessage(response));
    }
    const kind = response.headers.get(TRANSFER_KIND_HEADER);
    if (kind !== "file" && kind !== "dir") {
      await response.body?.cancel().catch(() => {});
      throw new Error("server did not report transfer kind");
    }

    const existing = await stat(resolvedLocal).catch(() => null);
    if (kind === "file") {
      if (existing?.isDirectory()) {
        await response.body?.cancel().catch(() => {});
        throw new Error(`local_path is an existing directory: ${resolvedLocal}`);
      }
      const parent = dirname(resolvedLocal);
      await mkdir(parent, { recursive: true });
      const tmpPath = join(parent, `.hakoniwa-pull.${randomBytes(6).toString("hex")}`);
      const writer = Bun.file(tmpPath).writer();
      let bytes = 0;
      try {
        if (response.body !== null) {
          const reader = response.body.getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) {
              break;
            }
            bytes += value.byteLength;
            if (bytes > limitBytes) {
              await reader.cancel().catch(() => {});
              throw new Error(`transfer exceeded limit of ${limitBytes} bytes`);
            }
            writer.write(value);
            await writer.flush();
          }
        }
        await writer.end();
        await rename(tmpPath, resolvedLocal);
      } catch (error) {
        await Promise.resolve(writer.end()).catch(() => {});
        await unlink(tmpPath).catch(() => {});
        throw error;
      }
      return {
        kind: "file",
        remote_path: normalizedRemote,
        local_path: resolvedLocal,
        bytes,
      };
    }

    if (existing !== null && !existing.isDirectory()) {
      await response.body?.cancel().catch(() => {});
      throw new Error(`local_path is an existing file: ${resolvedLocal}`);
    }
    await mkdir(resolvedLocal, { recursive: true });
    const tar = Bun.spawn(["tar", "-xzf", "-", "--no-same-owner", "-C", resolvedLocal], {
      stdin: "pipe",
      stdout: "ignore",
      stderr: "pipe",
    });
    const stderrPromise = new Response(tar.stderr).text();
    let bytes = 0;
    try {
      if (response.body !== null) {
        const reader = response.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) {
            break;
          }
          bytes += value.byteLength;
          if (bytes > limitBytes) {
            tar.kill("SIGTERM");
            await reader.cancel().catch(() => {});
            throw new Error(
              `transfer exceeded limit of ${limitBytes} bytes (partial files may remain in ${resolvedLocal})`,
            );
          }
          tar.stdin.write(value);
          await tar.stdin.flush();
        }
      }
      await tar.stdin.end();
    } catch (error) {
      tar.kill("SIGTERM");
      await tar.exited.catch(() => {});
      await stderrPromise.catch(() => {});
      if (error instanceof Error && error.message.includes("partial files may remain")) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(
        `pull directory failed (partial files may remain in ${resolvedLocal}): ${message}`,
      );
    }
    const [exitCode, stderr] = await Promise.all([tar.exited, stderrPromise]);
    if (exitCode !== 0) {
      throw new Error(
        `pull directory failed (partial files may remain in ${resolvedLocal}): ${stderr.trim() || `tar exit code ${exitCode}`}`,
      );
    }
    return {
      kind: "dir",
      remote_path: normalizedRemote,
      local_path: resolvedLocal,
      bytes,
    };
  }
}
