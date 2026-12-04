import { verifyKey } from "./keys.ts";

export const GATE_COOKIE = "hakoniwa_gate";
export const GATE_PATH = "/__hakoniwa/gate";
const GATE_DAYS = 14;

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

export function isOpen(request: Request, gateKeyHash: string): boolean {
  const key = readGateCookie(request.headers.get("cookie"));
  return key !== null && verifyKey(key, gateKeyHash);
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
  const error = failed ? '<p class="error" role="alert">合言葉が違います。</p>' : "";
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>hakoniwa</title>
<style>
:root { color-scheme: light dark; --line: color-mix(in srgb, currentColor 30%, transparent); }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 24px; font-family: system-ui, sans-serif; word-break: auto-phrase; }
main { width: 100%; max-width: 320px; }
h1 { display: flex; align-items: center; gap: 8px; margin: 0 0 24px; font-size: 20px; }
h1 svg { width: 24px; height: 24px; }
label { display: block; margin-bottom: 8px; font-size: 14px; }
input, button { width: 100%; height: 44px; border-radius: 8px; font: inherit; }
input { padding: 0 12px; border: 1px solid var(--line); background: transparent; color: inherit; }
button { margin-top: 16px; border: 0; background: CanvasText; color: Canvas; cursor: pointer; }
.error { margin: 8px 0 0; font-size: 14px; color: #d33; }
</style>
</head>
<body>
<main>
<h1><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 3 7.5v9L12 21l9-4.5v-9L12 3Z"/><path d="M3 7.5 12 12l9-4.5M12 12v9"/></svg>hakoniwa</h1>
<form method="post" action="${GATE_PATH}">
<input type="hidden" name="next" value="${escapeHtml(next)}">
<label for="key">合言葉</label>
<input id="key" name="key" type="password" autocomplete="current-password" required autofocus>
${error}
<button type="submit">開く</button>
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
  domain: string,
): Promise<Response> {
  if (request.method !== "POST") {
    return new Response(null, { status: 303, headers: { location: "/" } });
  }
  const form = await request.formData();
  const key = form.get("key");
  const nextValue = form.get("next");
  const next = safeNext(typeof nextValue === "string" ? nextValue : null);
  if (typeof key !== "string" || !verifyKey(key, gateKeyHash)) {
    return pageResponse(next, true);
  }
  const cookie = [
    `${GATE_COOKIE}=${key}`,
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
