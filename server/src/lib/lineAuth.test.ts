import { describe, expect, test } from "vitest";
import { bangkokToday, liffChannelId, lineUserFromAccessToken } from "./lineAuth";

const TOKEN = "eyJhbGciOiJIUzI1NiJ9.fake-access-token";
const fake =
  (verify: object | null, profile: object | null) =>
  async (url: string): Promise<Response> => {
    if (url.startsWith("https://api.line.me/oauth2/v2.1/verify"))
      return verify ? new Response(JSON.stringify(verify)) : new Response("{}", { status: 400 });
    if (url === "https://api.line.me/v2/profile")
      return profile ? new Response(JSON.stringify(profile)) : new Response("{}", { status: 401 });
    throw new Error(url);
  };

describe("ยกเลิกจองของฉัน — whose LINE token is this", () => {
  test("channel id is the LIFF id before the dash", () => {
    expect(liffChannelId("2001234567-AbCdEfGh")).toBe("2001234567");
  });
  test("a valid token of our channel gives the userId", async () => {
    const f = fake({ client_id: "2001234567", expires_in: 100 }, { userId: "Uabc123" });
    expect(await lineUserFromAccessToken(TOKEN, "2001234567", f)).toBe("Uabc123");
  });
  test("another channel's token, an expired or rejected token, or no token → null", async () => {
    expect(await lineUserFromAccessToken(TOKEN, "2001234567", fake({ client_id: "999", expires_in: 100 }, { userId: "Uabc" }))).toBeNull();
    expect(await lineUserFromAccessToken(TOKEN, "2001234567", fake({ client_id: "2001234567", expires_in: 0 }, { userId: "Uabc" }))).toBeNull();
    expect(await lineUserFromAccessToken(TOKEN, "2001234567", fake(null, { userId: "Uabc" }))).toBeNull();
    expect(await lineUserFromAccessToken(TOKEN, "2001234567", fake({ client_id: "2001234567", expires_in: 9 }, null))).toBeNull();
    expect(await lineUserFromAccessToken(undefined, "2001234567", fake(null, null))).toBeNull();
    expect(await lineUserFromAccessToken(TOKEN, "", fake({ client_id: "", expires_in: 9 }, { userId: "Uabc" }))).toBeNull();
  });
  test("Bangkok date, not UTC", () => {
    expect(bangkokToday(new Date("2026-12-13T18:30:00Z"))).toBe("2026-12-14");
    expect(bangkokToday(new Date("2026-12-13T16:59:00Z"))).toBe("2026-12-13");
  });
});
