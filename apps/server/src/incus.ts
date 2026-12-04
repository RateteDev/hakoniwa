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
};

export class IncusError extends Error {}

export async function run(args: string[]): Promise<RunResult> {
  const proc = Bun.spawn(["incus", ...args], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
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

export async function exec(name: string, argv: string[]): Promise<RunResult> {
  return run(["exec", name, "--", ...argv]);
}

export async function createSnapshot(name: string, snapshot: string): Promise<void> {
  await must(["snapshot", "create", name, snapshot]);
}

export async function restoreSnapshot(name: string, snapshot: string): Promise<void> {
  await must(["snapshot", "restore", name, snapshot]);
}
