import { describe, it, expect, vi } from "vitest";
const envMock = { geminiKey: "", geminiModel: "x", geminiOcrModels: ["m1", "m2", "m3"] };
vi.mock("../lib/env", () => ({ env: envMock }));
const { cleanFields, validThaiId, readDocument } = await import("./docOcr");

describe("model fallback (Yai 11 Dec 2026)", () => {
  const ok = (json: object) =>
    new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(json) }] } }] }), { status: 200 });
  it("a shut-down or busy model hands over to the next", async () => {
    envMock.geminiKey = "k";
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      calls.push(url.split("/models/")[1]!.split(":")[0]!);
      if (calls.length === 1) return new Response("gone", { status: 404 });
      if (calls.length === 2) return new Response("busy", { status: 429 });
      return ok({ first_name: "ใจดี", last_name: "มีสุข" });
    }));
    const f = await readDocument("AAAA", "image/jpeg");
    expect(calls).toEqual(["m1", "m2", "m3"]);
    expect(f.first_name).toBe("ใจดี");
  });
  it("a bad key stops at once; the key never goes in the URL", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      urls.push(url);
      expect((init.headers as Record<string, string>)["x-goog-api-key"]).toBe("k");
      return new Response("denied", { status: 403 });
    }));
    await expect(readDocument("AAAA", "image/jpeg")).rejects.toThrow("gemini_403:m1");
    expect(urls).toHaveLength(1);
    expect(urls[0]).not.toContain("key=");
    vi.unstubAllGlobals();
    envMock.geminiKey = "";
  });
});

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
