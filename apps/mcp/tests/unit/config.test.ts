import { expect, test } from "bun:test";
import { loadMcpConfig } from "../../src/config.ts";

test("必須URLと認証のどちらか1つがあれば設定を読める", () => {
  expect(
    loadMcpConfig({
      HAKONIWA_URL: "https://hakoniwa.example.com/",
      HAKONIWA_API_KEY: "secret",
    }),
  ).toEqual({
    url: "https://hakoniwa.example.com",
    apiKey: "secret",
    apiKeyCmd: undefined,
  });

  expect(
    loadMcpConfig({
      HAKONIWA_URL: "http://127.0.0.1:8787",
      HAKONIWA_API_KEY_CMD: "echo secret",
    }),
  ).toEqual({
    url: "http://127.0.0.1:8787",
    apiKey: undefined,
    apiKeyCmd: "echo secret",
  });
});

test("認証が欠けているか両方指定されたときはエラーにする", () => {
  expect(() => loadMcpConfig({ HAKONIWA_URL: "https://hakoniwa.example.com" })).toThrow();
  expect(() =>
    loadMcpConfig({
      HAKONIWA_URL: "https://hakoniwa.example.com",
      HAKONIWA_API_KEY: "a",
      HAKONIWA_API_KEY_CMD: "echo b",
    }),
  ).toThrow();
});
