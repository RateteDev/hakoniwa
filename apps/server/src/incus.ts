export type IncusAddress = {
  family: string;
  address: string;
  scope: string;
};

export type IncusInstance = {
  name: string;
  status: string;
  created_at: string;
  config: Record<string, string>;
  state: { network: Record<string, { addresses: IncusAddress[] }> | null } | null;
  snapshots: { name: string; created_at: string }[] | null;
};

export type RunResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
  stdoutOmitted: number;
  stderrOmitted: number;
};

export class IncusError extends Error {}

async function readStream(
  stream: ReadableStream<Uint8Array>,
  maxChars?: number,
): Promise<{ text: string; omitted: number }> {
  if (maxChars === undefined) {
    return { text: await new Response(stream).text(), omitted: 0 };
  }
  const reader = stream.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let omitted = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    buffer += decoder.decode(value, { stream: true });
    if (buffer.length > maxChars) {
      omitted += buffer.length - maxChars;
      buffer = buffer.slice(-maxChars);
    }
  }
  buffer += decoder.decode();
  if (buffer.length > maxChars) {
    omitted += buffer.length - maxChars;
    buffer = buffer.slice(-maxChars);
  }
  return { text: buffer, omitted };
}

export async function run(args: string[], maxOutputChars?: number): Promise<RunResult> {
  const proc = Bun.spawn(["incus", ...args], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    readStream(proc.stdout, maxOutputChars),
    readStream(proc.stderr, maxOutputChars),
    proc.exited,
  ]);
  return {
    exitCode,
    stdout: stdout.text,
    stderr: stderr.text,
    stdoutOmitted: stdout.omitted,
    stderrOmitted: stderr.omitted,
  };
}

async function must(args: string[]): Promise<string> {
  const result = await run(args);
  if (result.exitCode !== 0) {
    throw new IncusError(result.stderr.trim() || `incus ${args[0]} exited with ${result.exitCode}`);
  }
  return result.stdout;
}

export async function listInstances(): Promise<IncusInstance[]> {
  return JSON.parse(await must(["list", "--format", "json"])) as IncusInstance[];
}

export async function launch(
  image: string,
  name: string,
  config: Record<string, string>,
): Promise<void> {
  const flags = Object.entries(config).flatMap(([key, value]) => ["-c", `${key}=${value}`]);
  await must(["launch", image, name, "--quiet", ...flags]);
}

export async function remove(name: string): Promise<void> {
  await must(["delete", name, "--force"]);
}

export async function exec(
  name: string,
  argv: string[],
  maxOutputChars?: number,
): Promise<RunResult> {
  return run(["exec", name, "--", ...argv], maxOutputChars);
}

export async function createSnapshot(name: string, snapshot: string): Promise<void> {
  await must(["snapshot", "create", name, snapshot]);
}

export async function restoreSnapshot(name: string, snapshot: string): Promise<void> {
  await must(["snapshot", "restore", name, snapshot]);
}

export async function pushFile(name: string, localPath: string, boxPath: string): Promise<void> {
  await must(["file", "push", "-p", localPath, `${name}${boxPath}`]);
}

export async function pullFile(name: string, boxPath: string, localPath: string): Promise<void> {
  await must(["file", "pull", `${name}${boxPath}`, localPath]);
}

export async function execBytes(
  name: string,
  argv: string[],
  stdinBytes?: Uint8Array,
): Promise<Uint8Array> {
  const proc = Bun.spawn(["incus", "exec", name, "--", ...argv], {
    stdin: stdinBytes ? new Blob([new Uint8Array(stdinBytes)]) : "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdoutBuf, stderrText, exitCode] = await Promise.all([
    new Response(proc.stdout).arrayBuffer(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (exitCode !== 0) {
    throw new IncusError(stderrText.trim() || `incus exec exited with ${exitCode}`);
  }
  return new Uint8Array(stdoutBuf);
}
