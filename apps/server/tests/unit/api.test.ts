import { expect, test } from "bun:test";
import { PROTOCOL_HEADER, PROTOCOL_VERSION, TRANSFER_LIMIT_BYTES } from "@hakoniwa/protocol";
import { handleApi } from "../../src/api.ts";
import { Boxes } from "../../src/boxes.ts";
import type { Config } from "../../src/config.ts";
import { hashKey } from "../../src/keys.ts";

const API_KEY = "test-api-key";
const config: Config = {
  domain: "example.com",
  port: 8787,
  apiKeyHash: hashKey(API_KEY),
  gateKeyHash: hashKey("test-gate-key"),
  image: "images:debian/13",
};
const boxes = new Boxes(config);

test("APIキーが無いまたは誤った要求は401で拒否する", async () => {
  const missing = await handleApi(
    new Request("http://hakoniwa.example.com/api/info"),
    config,
    boxes,
  );
  const wrong = await handleApi(
    new Request("http://hakoniwa.example.com/api/info", {
      headers: { authorization: "Bearer wrong", [PROTOCOL_HEADER]: PROTOCOL_VERSION },
    }),
    config,
    boxes,
  );
  expect([missing.status, wrong.status]).toEqual([401, 401]);
});

test("プロトコル版が合わない要求は426で拒否する", async () => {
  const response = await handleApi(
    new Request("http://hakoniwa.example.com/api/info", {
      headers: { authorization: `Bearer ${API_KEY}`, [PROTOCOL_HEADER]: "0" },
    }),
    config,
    boxes,
  );
  expect(response.status).toBe(426);
  const body = (await response.json()) as { error: string };
  expect(body.error).toContain("protocol version mismatch");
});

test("正しい認証とプロトコル版で/api/infoがサーバー設定を返す", async () => {
  const response = await handleApi(
    new Request("http://hakoniwa.example.com/api/info", {
      headers: { authorization: `Bearer ${API_KEY}`, [PROTOCOL_HEADER]: PROTOCOL_VERSION },
    }),
    config,
    boxes,
  );
  expect(response.status).toBe(200);
  const info = (await response.json()) as Record<string, unknown>;
  expect(info).toEqual({
    protocol: PROTOCOL_VERSION,
    domain: "example.com",
    trial_days: 7,
    shell_limit_seconds: 120,
    default_port: 8080,
    reserved_name: "hakoniwa",
    transfer_limit_bytes: TRANSFER_LIMIT_BYTES,
  });
});
