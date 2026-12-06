export type McpConfig = {
  url: string;
  apiKey?: string;
  apiKeyCmd?: string;
};

export function loadMcpConfig(env: Record<string, string | undefined>): McpConfig {
  const rawUrl = env.HAKONIWA_URL?.trim() ?? "";
  if (rawUrl === "") {
    throw new Error("HAKONIWA_URL is not set");
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("HAKONIWA_URL must be a valid URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("HAKONIWA_URL must use http or https");
  }
  const url = rawUrl.replace(/\/+$/, "");

  const apiKey = env.HAKONIWA_API_KEY?.trim() || undefined;
  const apiKeyCmd = env.HAKONIWA_API_KEY_CMD?.trim() || undefined;
  if (apiKey !== undefined && apiKeyCmd !== undefined) {
    throw new Error("set only one of HAKONIWA_API_KEY or HAKONIWA_API_KEY_CMD");
  }
  if (apiKey === undefined && apiKeyCmd === undefined) {
    throw new Error("HAKONIWA_API_KEY or HAKONIWA_API_KEY_CMD must be set");
  }
  return { url, apiKey, apiKeyCmd };
}

export async function resolveApiKey(config: McpConfig): Promise<string> {
  if (config.apiKey !== undefined) {
    return config.apiKey;
  }
  if (config.apiKeyCmd === undefined) {
    throw new Error("HAKONIWA_API_KEY or HAKONIWA_API_KEY_CMD must be set");
  }
  const proc = Bun.spawn(["bash", "-lc", config.apiKeyCmd], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (exitCode !== 0) {
    throw new Error(
      `HAKONIWA_API_KEY_CMD failed (exit ${exitCode}): ${stderr.trim() || "no stderr"}`,
    );
  }
  const key = stdout.trim();
  if (key === "") {
    throw new Error("HAKONIWA_API_KEY_CMD returned an empty key");
  }
  return key;
}
