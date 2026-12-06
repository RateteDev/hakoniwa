import { expect, test } from "bun:test";
import {
  expiresAt,
  isBoxName,
  isExpired,
  RouteCache,
  toBox,
  validateBoxDirPath,
  validateBoxFilePath,
} from "../../src/boxes.ts";
import type { IncusInstance } from "../../src/incus.ts";

function instance(config: Record<string, string>): IncusInstance {
  return {
    name: "demo",
    status: "Running",
    created_at: "2026-01-01T00:00:00Z",
    config,
    state: {
      network: {
        eth0: {
          addresses: [
            { family: "inet6", address: "fe80::1", scope: "link" },
            { family: "inet", address: "10.0.0.5", scope: "global" },
          ],
        },
      },
    },
    snapshots: [{ name: "before", created_at: "2026-01-02T00:00:00Z" }],
  };
}

const trial = {
  "user.hakoniwa.lifetime": "trial",
  "user.hakoniwa.gate": "on",
  "user.hakoniwa.port": "8080",
};

test("お試しの箱は作成の7日後に期限が切れる", () => {
  expect(expiresAt("2026-01-01T00:00:00Z").toISOString()).toBe("2026-01-08T00:00:00.000Z");
});

test("お試しの箱は期限を過ぎると掃除の対象になる", () => {
  const box = toBox(instance(trial), "example.com");
  expect(isExpired(box, new Date("2026-01-07T23:59:59Z"))).toBe(false);
  expect(isExpired(box, new Date("2026-01-08T00:00:00Z"))).toBe(true);
});

test("永続の箱は期限を持たず掃除の対象にならない", () => {
  const box = toBox(instance({ ...trial, "user.hakoniwa.lifetime": "permanent" }), "example.com");
  expect(box.expires_at).toBeNull();
  expect(isExpired(box, new Date("2099-01-01T00:00:00Z"))).toBe(false);
});

test("箱の転送先はIPv4のグローバルアドレスと設定のポートになる", () => {
  const box = toBox(instance(trial), "example.com");
  expect([box.address, box.port, box.url]).toEqual(["10.0.0.5", 8080, "https://demo.example.com"]);
});

test("設定の欠けた箱は既定値で補わずエラーにする", () => {
  expect(() => toBox(instance({ "user.hakoniwa.lifetime": "trial" }), "example.com")).toThrow();
});

test("ホスト名にできない名前とMCPの名前は箱の名前にできない", () => {
  expect(["demo", "my-app2"].map(isBoxName)).toEqual([true, true]);
  expect(["hakoniwa", "a.b", "Demo", "-a", "a-", "1a", ""].map(isBoxName)).toEqual(
    Array(7).fill(false),
  );
});

test("経路キャッシュは存在しない名前を溜めず同時要求の読み込みを共有する", async () => {
  let loads = 0;
  const demo = toBox(instance(trial), "example.com");
  const cache = new RouteCache(async () => {
    loads += 1;
    await Bun.sleep(10);
    return [demo];
  }, 5000);

  const [found, missing1, missing2] = await Promise.all([
    cache.get("demo", 1000),
    cache.get("unknown-a", 1000),
    cache.get("unknown-b", 1000),
  ]);
  expect(found?.name).toBe("demo");
  expect([missing1, missing2]).toEqual([null, null]);
  expect(loads).toBe(1);
  expect(cache.size).toBe(1);
});

test("箱のファイル転送パスは絶対パスのみ許可し不正なセグメントを拒否する", () => {
  expect(validateBoxFilePath("/opt/app/data.bin")).toBe("/opt/app/data.bin");
  for (const bad of ["", "/", "rel/path", "/dir/", "/a//b", "/a/../b", "/a/./b", "/a\0b"]) {
    expect(() => validateBoxFilePath(bad)).toThrow();
  }
});

test("箱のディレクトリ転送パスはルート以外の絶対パスのみ許可する", () => {
  expect(validateBoxDirPath("/opt/app")).toBe("/opt/app");
  expect(validateBoxDirPath("/opt/app/")).toBe("/opt/app");
  for (const bad of ["", "/", "rel/dir", "/a//b", "/a/../b", "/a/./b", "/a\0b"]) {
    expect(() => validateBoxDirPath(bad)).toThrow();
  }
});
