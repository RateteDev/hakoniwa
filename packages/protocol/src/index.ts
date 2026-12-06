export const PROTOCOL_VERSION = "1";
export const PROTOCOL_HEADER = "x-hakoniwa-protocol";
export const TRANSFER_KIND_HEADER = "x-hakoniwa-kind";
export const TRANSFER_LIMIT_BYTES = 64 * 1024 * 1024;

export type TransferKind = "file" | "dir";

export type ServerInfo = {
  protocol: string;
  domain: string;
  trial_days: number;
  shell_limit_seconds: number;
  default_port: number;
  reserved_name: string;
  transfer_limit_bytes: number;
};

export type HakoniwaInstance = {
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

export type PushResult = {
  kind: TransferKind;
  remote_path: string;
  bytes: number;
};

export type ApiErrorBody = {
  error: string;
};

export function normalizeRemotePath(raw: string): string {
  if (raw === "" || raw.includes("\0") || !raw.startsWith("/")) {
    throw new Error("remote_path must be an absolute path starting with /");
  }
  const normalized = raw.replace(/\/+$/, "");
  return normalized === "" ? "/" : normalized;
}
