import { describe, expect, it, vi } from "vitest";

vi.mock("../lib/supabase", () => ({
  admin: {
    schema: () => ({
      rpc: async (_fn: string, args: { p_line_user_id: string }) =>
        args.p_line_user_id === "Ubroken"
          ? { data: null, error: { message: "function does not exist" } }
          : { data: [{ hn: "690123", prefix: "ด.ช.", first_name: "ภูผา", last_name: "ใจดี", nickname: "ภู", card: "bdkabcdefghij" }], error: null },
    }),
  },
}));
const { cardQrSvg, childrenFor, parseBookingExtras, preregUrl } = await import("./lineChildren");

describe("แบบ ข", () => {
  it("children for a LINE account; [] when the cloud side is missing", async () => {
    expect((await childrenFor("Uparent"))[0]?.hn).toBe("690123");
    expect(await childrenFor("Ubroken")).toEqual([]);
  });
  it("QR card is an SVG", () => {
    expect(cardQrSvg("bdkabcdefghij")).toMatch(/^<svg[\s\S]*<\/svg>$/);
  });
  it("extras: visit type, HN (not for a first visit), note", () => {
    expect(parseBookingExtras({})).toEqual({ visit_type: null, hn: null, note: null });
    expect(parseBookingExtras({ visitType: "returning", hn: " 690123 ", note: "ไอ  3 วัน" })).toEqual({ visit_type: "returning", hn: "690123", note: "ไอ 3 วัน" });
    expect(parseBookingExtras({ visitType: "new", hn: "690123" })).toEqual({ visit_type: "new", hn: null, note: null });
    expect(parseBookingExtras({ visitType: "x" })).toMatchObject({ error: "invalid_visit_type" });
    expect(parseBookingExtras({ visitType: "returning", hn: "69<0" })).toMatchObject({ error: "invalid_hn" });
  });
  it("pre-registration link carries the booked names", () => {
    const u = new URL(preregUrl("https://baandek-emr.pages.dev/", "ภูผา", "ใจดี", "น้องภู"));
    expect(u.pathname).toBe("/r");
    expect([u.searchParams.get("fn"), u.searchParams.get("ln"), u.searchParams.get("nn")]).toEqual(["ภูผา", "ใจดี", "ภู"]);
    expect(preregUrl("https://x.dev", "", "", "")).toBe("https://x.dev/r");
  });
});
