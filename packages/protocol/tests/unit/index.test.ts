import { expect, test } from "bun:test";
import { normalizeRemotePath } from "../../src/index.ts";

test("絶対パスの末尾スラッシュを取り除きルートだけは残す", () => {
  expect(normalizeRemotePath("/opt/app/")).toBe("/opt/app");
  expect(normalizeRemotePath("/opt/app///")).toBe("/opt/app");
  expect(normalizeRemotePath("/")).toBe("/");
});

test("相対パス・空文字・NUL文字を含むパスは拒否する", () => {
  expect(() => normalizeRemotePath("opt/app")).toThrow();
  expect(() => normalizeRemotePath("")).toThrow();
  expect(() => normalizeRemotePath("/opt/\0app")).toThrow();
});
