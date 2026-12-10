import { describe, it, expect, vi } from "vitest";
vi.mock("../lib/env", () => ({ env: { geminiKey: "", geminiModel: "x" } }));
const { cleanFields, validThaiId } = await import("./docOcr");

describe("docOcr (แบบ ค)", () => {
  it("Thai ID checksum", () => {
    expect(validThaiId("1101700203450")).toBe(true);
    expect(validThaiId("1101700203452")).toBe(false);
    expect(validThaiId("12345")).toBe(false);
  });
  it("keeps good values, drops doubtful ones", () => {
    const f = cleanFields({ prefix: "ด.ญ.", first_name: " ใจดี ", last_name: "มีสุข", sex: "F", date_of_birth: "2567-03-12", national_id: "1-1017-00203-45-2" });
    expect(f.first_name).toBe("ใจดี");
    expect(f.date_of_birth).toBe("2024-03-12"); // Buddhist year corrected
    expect(f.national_id).toBe(""); // bad checksum
    expect(cleanFields({ date_of_birth: "2099-01-01", sex: "X" })).toMatchObject({ date_of_birth: "", sex: "" });
    expect(cleanFields({ national_id: "1 1017 00203 45 0" }).national_id).toBe("1101700203450");
  });
});
