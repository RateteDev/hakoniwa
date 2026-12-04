import { expect, test } from "bun:test";
import { isOpen, safeNext, stripGateCookie } from "../../src/gate.ts";
import { hashKey } from "../../src/keys.ts";

function request(cookie: string): Request {
  return new Request("http://demo.example.com/", { headers: { cookie } });
}

test("合言葉のCookieだけを取り除き箱のアプリのCookieは残す", () => {
  expect(stripGateCookie("a=1; hakoniwa_gate=secret; b=2")).toBe("a=1; b=2");
});

test("合言葉のCookieしか無いときはCookieヘッダーごと無くす", () => {
  expect(stripGateCookie("hakoniwa_gate=secret")).toBeNull();
});

test("正しい合言葉のCookieだけがゲートを通る", () => {
  const hash = hashKey("secret");
  expect(isOpen(request("hakoniwa_gate=secret"), hash)).toBe(true);
  expect(isOpen(request("hakoniwa_gate=wrong"), hash)).toBe(false);
  expect(isOpen(request("other=secret"), hash)).toBe(false);
});

test("合言葉を通した後の戻り先は同じ箱の中のパスに限る", () => {
  expect(safeNext("/page?x=1")).toBe("/page?x=1");
  expect(["//evil.example", "https://evil.example", "/\\evil.example", null].map(safeNext)).toEqual(
    ["/", "/", "/", "/"],
  );
});
