import { describe, it, expect, vi } from "vitest";

// H3 เบิกนม (2026-12-10): only an approved staff LINE account gets the milk link;
// everyone else typing "เบิกนม" is answered as before. Same mocks as reply.test.ts.
const rpc = vi.fn();
vi.mock("../lib/supabase", () => {
  function makeQuery(result: unknown) {
    const q: any = {
      select: () => q, eq: () => q, in: () => q, or: () => q, gte: () => q, lte: () => q,
      order: () => q, limit: () => q,
      maybeSingle: () => Promise.resolve(result),
      then: (resolve: (v: unknown) => void) => resolve(result),
    };
    return q;
  }
  return { admin: { from: () => makeQuery({ data: null }), schema: () => ({ rpc }) } };
});
vi.mock("../lib/env", () => ({
  env: { supabaseUrl: "https://example.supabase.co", liffId: "", emrPublicUrl: "https://emr.example" },
}));
vi.mock("./vaccine", () => ({
  buildVaccineAdvice: vi.fn(), DOCTOR_REFERRAL: "DOCTOR_REFERRAL",
  buildAgeGroupVaccineList: vi.fn().mockResolvedValue(""), buildAgeCardFlex: vi.fn(),
  BRAND_GREEN: "#000", BRAND_GREEN_DARK: "#000", BRAND_CREAM: "#fff", TEXT_DARK: "#000", TEXT_MUTED: "#666",
}));
vi.mock("./clinicStatus", () => ({ getClinicStatus: vi.fn() }));
vi.mock("./stock", () => ({
  findSpecificStockMatches: vi.fn(), getPriorityStockOverview: vi.fn(),
  buildSpecificStockReply: vi.fn(), buildOverviewStockReply: vi.fn(),
}));
vi.mock("../lib/symptomContext", () => ({
  markSymptomContext: vi.fn(), hasSymptomContext: () => false, clearSymptomContext: vi.fn(),
}));

const { buildReplyMessages } = await import("./reply");

describe("เบิกนม", () => {
  it("approved staff: a card with the balance and the 30-minute link", async () => {
    rpc.mockResolvedValueOnce({ data: { ok: true, token: "tok-1", buyer_name: "มณีรัตน์", balance: 675 }, error: null });
    const msgs = await buildReplyMessages("เบิกนม", "line", "U1");
    expect(rpc).toHaveBeenCalledWith("bridge_milk_token", { p_line_user_id: "U1" });
    const json = JSON.stringify(msgs);
    expect(json).toContain("มณีรัตน์");
    expect(json).toContain("675");
    expect(json).toContain("https://emr.example/m?t=tok-1");
  });
  it("anyone else: no milk link, answered as usual", async () => {
    rpc.mockResolvedValueOnce({ data: { ok: false }, error: null });
    const msgs = await buildReplyMessages("เบิกนม", "line", "U2");
    expect(JSON.stringify(msgs)).not.toContain("/m?t=");
    expect(msgs.length).toBeGreaterThan(0);
  });
  it("never on Messenger", async () => {
    rpc.mockClear();
    await buildReplyMessages("เบิกนม", "messenger", "fb1");
    expect(rpc).not.toHaveBeenCalled();
  });
});
