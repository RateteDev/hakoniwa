import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { verifyKey } from "./keys.ts";

export const GATE_COOKIE = "hakoniwa_gate";
export const GATE_PATH = "/__hakoniwa/gate";
const GATE_DAYS = 14;
const EXPIRY_PATTERN = /^\d+$/;
const SIGNATURE_PATTERN = /^[0-9a-f]{64}$/;

export function createGateSecret(): Buffer {
  return randomBytes(32);
}

function signExpiry(expiresAtMs: string, secret: Buffer): Buffer {
  return createHmac("sha256", secret).update(expiresAtMs).digest();
}

export function issueGateToken(secret: Buffer, now = new Date()): string {
  const expiresAtMs = String(now.getTime() + GATE_DAYS * 24 * 60 * 60 * 1000);
  const signature = signExpiry(expiresAtMs, secret).toString("hex");
  return `${expiresAtMs}.${signature}`;
}

export function verifyGateToken(token: string, secret: Buffer, now = new Date()): boolean {
  const parts = token.split(".");
  if (parts.length !== 2) {
    return false;
  }
  const [rawExpiry, rawSignature] = parts;
  if (
    rawExpiry === undefined ||
    rawSignature === undefined ||
    !EXPIRY_PATTERN.test(rawExpiry) ||
    !SIGNATURE_PATTERN.test(rawSignature)
  ) {
    return false;
  }
  if (Number(rawExpiry) <= now.getTime()) {
    return false;
  }
  const expected = signExpiry(rawExpiry, secret);
  const actual = Buffer.from(rawSignature, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function cookiePairs(header: string | null): string[] {
  if (header === null) {
    return [];
  }
  return header
    .split(";")
    .map((pair) => pair.trim())
    .filter((pair) => pair !== "");
}

function isGatePair(pair: string): boolean {
  return pair.startsWith(`${GATE_COOKIE}=`);
}

export function readGateCookie(header: string | null): string | null {
  const pair = cookiePairs(header).find(isGatePair);
  return pair === undefined ? null : pair.slice(GATE_COOKIE.length + 1);
}

export function stripGateCookie(header: string | null): string | null {
  const rest = cookiePairs(header).filter((pair) => !isGatePair(pair));
  return rest.length === 0 ? null : rest.join("; ");
}

export function isOpen(request: Request, gateSecret: Buffer, now = new Date()): boolean {
  const token = readGateCookie(request.headers.get("cookie"));
  return token !== null && verifyGateToken(token, gateSecret, now);
}

export function safeNext(next: string | null): string {
  if (next === null || !next.startsWith("/") || next.startsWith("//") || next.includes("\\")) {
    return "/";
  }
  return next;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function page(next: string, failed: boolean): string {
  const error = failed ? '<p class="gate-error" role="alert">合言葉が違います。</p>' : "";
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>hakoniwa</title>
<style>
@layer tokens, structure, design;
@layer tokens {
  :root {
    color-scheme: light dark;
    --color-line: color-mix(in srgb, currentColor 30%, transparent);
    --color-input-bg: transparent;
    --color-action-bg: CanvasText;
    --color-action-fg: Canvas;
    --color-error: light-dark(#c62828, #ff6b6b);
  }
}
@layer structure {
  * { box-sizing: border-box; }
  .gate-page { margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 24px; font-family: system-ui, sans-serif; word-break: auto-phrase; }
  .gate { width: 100%; max-width: 320px; }
  .gate-title { display: flex; align-items: center; gap: 8px; margin: 0 0 24px; font-size: 20px; }
  .gate-icon { width: 24px; height: 24px; }
  .gate-label { display: block; margin-bottom: 8px; font-size: 14px; }
  .gate-input, .gate-button { width: 100%; height: 44px; font: inherit; }
  .gate-input { padding: 0 12px; border-width: 1px; border-style: solid; }
  .gate-button { margin-top: 16px; border-width: 0; cursor: pointer; }
  .gate-error { margin: 8px 0 0; font-size: 14px; }
  .gate-user { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
}
@layer design {
  .gate-input, .gate-button { border-radius: 8px; }
  .gate-input { border-color: var(--color-line); background: var(--color-input-bg); color: inherit; }
  .gate-button { background: var(--color-action-bg); color: var(--color-action-fg); }
  .gate-error { color: var(--color-error); }
}
</style>
</head>
<body class="gate-page">
<main class="gate">
<h1 class="gate-title"><svg class="gate-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 3 7.5v9L12 21l9-4.5v-9L12 3Z"/><path d="M3 7.5 12 12l9-4.5M12 12v9"/></svg>hakoniwa</h1>
<form method="post" action="${GATE_PATH}">
<input type="hidden" name="next" value="${escapeHtml(next)}">
<input class="gate-user" name="username" type="text" autocomplete="username" value="hakoniwa" readonly tabindex="-1" aria-hidden="true">
<label class="gate-label" for="key">合言葉</label>
<input class="gate-input" id="key" name="key" type="password" autocomplete="current-password" required autofocus>
${error}
<button class="gate-button" type="submit">開く</button>
</form>
</main>
</body>
</html>`;
}

function pageResponse(next: string, failed: boolean): Response {
  return new Response(page(next, failed), {
    status: 401,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}

export function challenge(request: Request): Response {
  const accept = request.headers.get("accept") ?? "";
  if (request.method !== "GET" || !accept.includes("text/html")) {
    return new Response("hakoniwa gate: sign in from a browser first\n", {
      status: 401,
      headers: { "cache-control": "no-store" },
    });
  }
  const url = new URL(request.url);
  return pageResponse(safeNext(url.pathname + url.search), false);
}

export async function signIn(
  request: Request,
  gateKeyHash: string,
  gateSecret: Buffer,
  domain: string,
  now = new Date(),
): Promise<Response> {
  if (request.method !== "POST") {
    return new Response(null, { status: 303, headers: { location: "/" } });
  }
  const form = await request.formData().catch(() => null);
  if (form === null) {
    return new Response("hakoniwa gate: form body is required\n", {
      status: 400,
      headers: { "cache-control": "no-store" },
    });
  }
  const key = form.get("key");
  const nextValue = form.get("next");
  const next = safeNext(typeof nextValue === "string" ? nextValue : null);
  if (typeof key !== "string" || !verifyKey(key, gateKeyHash)) {
    return pageResponse(next, true);
  }
  const token = issueGateToken(gateSecret, now);
  const cookie = [
    `${GATE_COOKIE}=${token}`,
    `Domain=${domain}`,
    "Path=/",
    `Max-Age=${GATE_DAYS * 24 * 60 * 60}`,
    "HttpOnly",
    "Secure",
    "SameSite=Lax",
  ].join("; ");
  return new Response(null, {
    status: 303,
    headers: { location: next, "set-cookie": cookie, "cache-control": "no-store" },
  });
}
