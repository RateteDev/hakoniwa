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
export class TransferLimitError extends Error {}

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

export async function execStreamIn(
  name: string,
  argv: string[],
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<{ exitCode: number; stderr: string; bytes: number }> {
  const proc = Bun.spawn(["incus", "exec", name, "--", ...argv], {
    stdin: "pipe",
    stdout: "ignore",
    stderr: "pipe",
  });
  const stderrPromise = readStream(proc.stderr, 4000);
  let bytes = 0;
  let aborted = false;
  try {
    if (body !== null) {
      const reader = body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        bytes += value.byteLength;
        if (bytes > maxBytes) {
          aborted = true;
          proc.kill("SIGTERM");
          await reader.cancel().catch(() => {});
          throw new TransferLimitError(`transfer exceeded limit of ${maxBytes} bytes`);
        }
        proc.stdin.write(value);
        await proc.stdin.flush();
      }
    }
    await proc.stdin.end();
  } catch (error) {
    if (!aborted) {
      proc.kill("SIGTERM");
    }
    await proc.exited.catch(() => {});
    await stderrPromise.catch(() => {});
    throw error;
  }
  const [stderr, exitCode] = await Promise.all([stderrPromise, proc.exited]);
  return { exitCode, stderr: stderr.text.trim(), bytes };
}

export function execStreamOut(
  name: string,
  argv: string[],
  maxBytes: number,
): ReadableStream<Uint8Array> {
  const proc = Bun.spawn(["incus", "exec", name, "--", ...argv], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const stderrPromise = readStream(proc.stderr, 4000);
  const reader = proc.stdout.getReader();
  let bytes = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        const [stderr, exitCode] = await Promise.all([stderrPromise, proc.exited]);
        if (exitCode !== 0) {
          controller.error(
            new IncusError(stderr.text.trim() || `incus exec exited with ${exitCode}`),
          );
          return;
        }
        controller.close();
        return;
      }
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        proc.kill("SIGTERM");
        await reader.cancel().catch(() => {});
        await proc.exited.catch(() => {});
        controller.error(new TransferLimitError(`transfer exceeded limit of ${maxBytes} bytes`));
        return;
      }
      controller.enqueue(value);
    },
    async cancel() {
      proc.kill("SIGTERM");
      await reader.cancel().catch(() => {});
      await proc.exited.catch(() => {});
      await stderrPromise.catch(() => {});
    },
  });
}

export async function createSnapshot(name: string, snapshot: string): Promise<void> {
  await must(["snapshot", "create", name, snapshot]);
}

export async function restoreSnapshot(name: string, snapshot: string): Promise<void> {
  await must(["snapshot", "restore", name, snapshot]);
}
