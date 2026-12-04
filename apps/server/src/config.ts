export type Config = {
  domain: string;
  port: number;
  apiKeyHash: string;
  gateKeyHash: string;
  image: string;
};

const HASH_PATTERN = /^[0-9a-f]{64}$/;

function required(env: Record<string, string | undefined>, name: string): string {
  const value = env[name];
  if (value === undefined || value === "") {
    throw new Error(`${name} is not set`);
  }
  return value;
}

function requiredHash(env: Record<string, string | undefined>, name: string): string {
  const value = required(env, name);
  if (!HASH_PATTERN.test(value)) {
    throw new Error(`${name} must be a SHA-256 hash in lowercase hex`);
  }
  return value;
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const domain = required(env, "HAKONIWA_DOMAIN").toLowerCase();
  const port = Number(required(env, "HAKONIWA_PORT"));
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("HAKONIWA_PORT must be a port number");
  }
  return {
    domain,
    port,
    apiKeyHash: requiredHash(env, "HAKONIWA_API_KEY_HASH"),
    gateKeyHash: requiredHash(env, "HAKONIWA_GATE_KEY_HASH"),
    image: env.HAKONIWA_IMAGE ?? "images:debian/13",
  };
}
