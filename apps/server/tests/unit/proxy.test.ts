import { expect, test } from "bun:test";
import { boxLabel } from "../../src/proxy.ts";

test("ドメイン直下のサブドメインだけを箱庭の名前として読む", () => {
  expect(boxLabel("demo.example.com", "example.com")).toBe("demo");
  expect(
    ["example.com", "a.b.example.com", "demo.example.org", "demoexample.com"].map((host) =>
      boxLabel(host, "example.com"),
    ),
  ).toEqual([null, null, null, null]);
});
