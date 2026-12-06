import { expect, test } from "bun:test";
import {
  createGateSecret,
  isOpen,
  issueGateToken,
  safeNext,
  stripGateCookie,
} from "../../src/gate.ts";

function request(cookie: string): Request {
  return new Request("http://demo.example.com/", { headers: { cookie } });
}

test("合言葉のCookieだけを取り除き箱庭のアプリのCookieは残す", () => {
  expect(stripGateCookie("a=1; hakoniwa_gate=secret; b=2")).toBe("a=1; b=2");
});

test("合言葉のCookieしか無いときはCookieヘッダーごと無くす", () => {
  expect(stripGateCookie("hakoniwa_gate=secret")).toBeNull();
});

test("有効期限内の正しい署名トークンだけがゲートを通る", () => {
  const secret = createGateSecret();
  const issuedAt = new Date("2026-01-01T00:00:00Z");
  const token = issueGateToken(secret, issuedAt);
  const tampered = `${token.slice(0, -1)}${token.endsWith("0") ? "1" : "0"}`;
  const otherToken = issueGateToken(createGateSecret(), issuedAt);

  expect(isOpen(request(`hakoniwa_gate=${token}`), secret, new Date("2026-01-14T23:59:59Z"))).toBe(
    true,
  );
  expect(isOpen(request(`hakoniwa_gate=${token}`), secret, new Date("2026-01-15T00:00:00Z"))).toBe(
    false,
  );
  expect(isOpen(request(`hakoniwa_gate=${tampered}`), secret, issuedAt)).toBe(false);
  expect(isOpen(request(`hakoniwa_gate=${otherToken}`), secret, issuedAt)).toBe(false);
  expect(isOpen(request(`other=${token}`), secret, issuedAt)).toBe(false);
});

test("合言葉を通した後の戻り先は同じ箱庭の中のパスに限る", () => {
  expect(safeNext("/page?x=1")).toBe("/page?x=1");
  expect(["//evil.example", "https://evil.example", "/\\evil.example", null].map(safeNext)).toEqual(
    ["/", "/", "/", "/"],
  );
});
