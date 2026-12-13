import { describe, expect, test } from "vitest";
import { childKey } from "./childKey";

describe("childKey — same child, same key", () => {
  test("ignores nickname, prefix and spacing", () => {
    const k = childKey("ต้นกล้า ใจดี");
    expect(childKey("ต้นกล้า  ใจดี น้องกล้า")).toBe(k);
    expect(childKey("ด.ช. ต้นกล้า ใจดี")).toBe(k);
    expect(childKey(" ต้นกล้า ใจดี (กล้า) ")).toBe(k);
  });
  test("siblings stay different", () => {
    expect(childKey("ต้นกล้า ใจดี น้องกล้า")).not.toBe(childKey("น้ำฝน ใจดี น้องฝน"));
  });
});
