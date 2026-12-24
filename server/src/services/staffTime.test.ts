import { describe, it, expect, vi, beforeEach } from "vitest";

const rpc = vi.fn();
vi.mock("../lib/supabase", () => ({ admin: { schema: () => ({ rpc }) } }));
vi.mock("./calendar", () => ({ PUBLIC_BASE_URL: "https://bot.example" }));
vi.mock("./vaccine", () => ({ BRAND_GREEN: "#0f0", BRAND_CREAM: "#fff", TEXT_DARK: "#000", TEXT_MUTED: "#888" }));

const { parseLeaveText, resolveLeave, pickLeaves, buildStaffTimeReply, thaiDay, sendStaffPay, CHECKIN_CMD } = await import("./staffTime");
type Slot = { work_date: string; period: "am" | "pm"; label: string; start_at: string };

const TODAY = "2026-12-24"; // Thursday
// Open periods ahead: closed 28 Dec – 1 Jan (Monday + New Year).
const SLOTS: Slot[] = [];
const add = (d: string, ps: ("am" | "pm")[], sat = false) =>
  ps.forEach((p) => SLOTS.push({ work_date: d, period: p, label: p === "am" ? "เช้า 9–12" : sat ? "บ่าย 12–15" : "บ่าย 16–19", start_at: `${d}T02:00:00Z` }));
add("2026-12-25", ["am", "pm"]); add("2026-12-26", ["am", "pm"], true); add("2026-12-27", ["am"]);
add("2027-01-02", ["am", "pm"], true); add("2027-01-03", ["am"]);
add("2027-01-05", ["am", "pm"]); add("2027-01-06", ["am", "pm"]); add("2027-01-07", ["am", "pm"]);
const ctx = { slots: SLOTS, today: TODAY };

describe("reading a leave message", () => {
  it("an exact date with its weekday and period", () => {
    const p = parseLeaveText("อังคาร 5 ม.ค. บ่าย", TODAY);
    expect(p.dates.map((d) => d.date)).toEqual(["2027-01-05"]);
    expect(resolveLeave(p, ctx).items).toEqual([{ work_date: "2027-01-05", period: "pm" }]);
  });

  it("วันพุธทั้งวัน on a closed Wednesday moves to the next open one and says so", () => {
    const r = resolveLeave(parseLeaveText("วันพุธทั้งวัน", TODAY), ctx);
    expect(r.items).toEqual([{ work_date: "2027-01-06", period: "am" }, { work_date: "2027-01-06", period: "pm" }]);
    expect(r.notes[0]).toContain("คลินิกปิด → ใช้ พ. 6 ม.ค. 2570");
  });

  it("a day with two periods and none named: ask which", () => {
    const r = resolveLeave(parseLeaveText("วันอังคารนะคะ", TODAY), ctx);
    expect(r.ask?.date).toBe("2027-01-05");
    expect(r.items).toEqual([]);
  });

  it("Sunday has one period, so no question", () => {
    expect(resolveLeave(parseLeaveText("วันอาทิตย์", TODAY), ctx).items).toEqual([{ work_date: "2026-12-27", period: "am" }]);
  });

  it("a clock time picks the period; no day → the form", () => {
    const p = parseLeaveText("10 โมงถึง 11 โมง", TODAY);
    expect(p.period).toBe("am");
    expect(p.fromTime).toBe("10 โมง");
    expect(resolveLeave(p, ctx).needForm).toBe(true);
  });

  it("d/m, พรุ่งนี้, and the exact pairs the buttons send", () => {
    expect(resolveLeave(parseLeaveText("26/12 บ่าย", TODAY), ctx).items).toEqual([{ work_date: "2026-12-26", period: "pm" }]);
    expect(resolveLeave(parseLeaveText("พรุ่งนี้", TODAY), ctx).ask?.date).toBe("2026-12-25");
    expect(parseLeaveText("5/1/2570 เช้า · 6/1/2570 บ่าย", TODAY).pairs).toEqual([
      { date: "2027-01-05", period: "am" }, { date: "2027-01-06", period: "pm" },
    ]);
    expect(parseLeaveText("3/1", TODAY).dates[0]?.date).toBe("2027-01-03");
  });

  it("a closed day is said to be closed", () => {
    const r = resolveLeave(parseLeaveText("30 ธ.ค. เช้า", TODAY), ctx);
    expect(r.items).toEqual([]);
    expect(r.notes[0]).toContain("คลินิกปิด");
  });

  it("cancel: all, one pair, or a whole day", () => {
    const leaves = [
      { id: "1", work_date: "2027-01-05", period: "am" as const, label: "เช้า 9–12", reported_at: "", can_cancel: true },
      { id: "2", work_date: "2027-01-06", period: "pm" as const, label: "บ่าย 16–19", reported_at: "", can_cancel: true },
    ];
    expect(pickLeaves(parseLeaveText("ทั้งหมด", TODAY), leaves).length).toBe(2);
    expect(pickLeaves(parseLeaveText("6/1/2570 บ่าย", TODAY), leaves).map((l) => l.id)).toEqual(["2"]);
    expect(pickLeaves(parseLeaveText("5 ม.ค.", TODAY), leaves).map((l) => l.id)).toEqual(["1"]);
  });

  it("Thai day text", () => {
    expect(thaiDay("2027-01-05")).toBe("อ. 5 ม.ค. 2570");
    expect("🕘 ลงเวลา #ab12cd34".match(CHECKIN_CMD)?.[1]).toBe("ab12cd34");
  });
});

describe("the bot", () => {
  beforeEach(() => rpc.mockReset());
  const CTX = { ok: true, nickname: "มี", full_name: "มณีรัตน์", today: TODAY, slots: SLOTS, leaves: [] };

  it("ordinary chat never touches the database", async () => {
    expect(await buildStaffTimeReply("สวัสดีค่ะ", "U1")).toBeNull();
    expect(await buildStaffTimeReply("ลาก่อนนะคะ", "U1")).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("'ลา…' from someone who is not staff goes back to the usual bot", async () => {
    rpc.mockResolvedValueOnce({ data: { ok: false, reason: "not_linked" }, error: null });
    expect(await buildStaffTimeReply("ลาพรุ่งนี้", "Uparent")).toBeNull();
  });

  it("if the cloud cannot answer, a 'ลา…' message goes to the usual bot", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: "relation does not exist" } });
    expect(await buildStaffTimeReply("ลาพรุ่งนี้", "Uparent")).toBeNull();
  });

  it("check-in: not linked, then done", async () => {
    rpc.mockResolvedValueOnce({ data: { ok: false, reason: "not_linked" }, error: null });
    const a = await buildStaffTimeReply("🕘 ลงเวลา #ab12cd34", "U1");
    expect(JSON.stringify(a)).toContain("ลงทะเบียน จนท.");
    rpc.mockResolvedValueOnce({ data: { ok: true, already: false, nickname: "มี", full_name: "มณีรัตน์", work_date: "2026-12-24", label: "เช้า 9–12", at: "2026-12-24T01:47:00Z" }, error: null });
    const b = await buildStaffTimeReply("🕘 ลงเวลา #ab12cd34", "U1");
    expect(JSON.stringify(b)).toContain("เวลา 08:47 น.");
    expect(rpc).toHaveBeenLastCalledWith("bridge_time_checkin", { p_line_user_id: "U1", p_code: "ab12cd34" });
  });

  it("link: จท / จนท / เจ้าหน้าที่, Thai digits and spaces; a wrong length gets a hint, not a try", async () => {
    for (const msg of ["ลงทะเบียน จนท. 123456", "ลงทะเบียน จท123456", "ลงทะเบียนจนท 123 456", "ลงทะเบียน เจ้าหน้าที่ ๑๒๓๔๕๖", "ลงทะเบียน จ.น.ท. 123-456"]) {
      rpc.mockClear();
      rpc.mockResolvedValueOnce({ data: { ok: true, nickname: "ต้น", full_name: "มงคล" }, error: null });
      await buildStaffTimeReply(msg, "U9");
      expect(rpc, msg).toHaveBeenCalledWith("bridge_time_link", expect.objectContaining({ p_code: "123456" }));
    }
    rpc.mockClear();
    const r = JSON.stringify(await buildStaffTimeReply("ลงทะเบียน จท7645432", "U9"));
    expect(r).toContain("ต้องเป็นตัวเลข 6 หลัก");
    expect(r).toContain("มี 7 หลัก");
    expect(rpc).not.toHaveBeenCalled();
    expect(await buildStaffTimeReply("ลงทะเบียน", "U9")).toBeNull();
  });

  it("leave: records at once and offers to cancel", async () => {
    rpc.mockResolvedValueOnce({ data: CTX, error: null });
    rpc.mockResolvedValueOnce({ data: { ok: true, added: [{ work_date: "2027-01-05", period: "pm", label: "บ่าย 16–19" }], skipped: [] }, error: null });
    const r = await buildStaffTimeReply("ลา อังคาร 5 ม.ค. บ่าย", "U1");
    expect(rpc).toHaveBeenLastCalledWith("bridge_time_leave_set", { p_line_user_id: "U1", p_add: [{ work_date: "2027-01-05", period: "pm" }], p_cancel: [], p_note: "" });
    const s = JSON.stringify(r);
    expect(s).toContain("บันทึกวันลาแล้ว");
    expect(s).toContain("ยกเลิกลา 5/1/2570 บ่าย");
  });

  it("leave without a period: quick replies to tap", async () => {
    rpc.mockResolvedValueOnce({ data: CTX, error: null });
    const r = (await buildStaffTimeReply("ขอลาวันอังคารนะคะ", "U1")) as { text: string; quickReply: { items: { action: { label: string; text: string } }[] } }[];
    expect(r[0]!.text).toBe("อ. 5 ม.ค. 2570 ลาคาบไหนคะ?");
    expect(r[0]!.quickReply.items.map((i) => i.action.text)).toEqual(["ลา 5/1/2570 เช้า", "ลา 5/1/2570 บ่าย", "ลา 5/1/2570 เช้า · 5/1/2570 บ่าย"]);
  });

  it("cancel asks first, then cancels", async () => {
    const leaves = [{ id: "1", work_date: "2027-01-05", period: "am", label: "เช้า 9–12", reported_at: "", can_cancel: true }];
    rpc.mockResolvedValueOnce({ data: { ...CTX, leaves }, error: null });
    const ask = (await buildStaffTimeReply("ยกเลิกลา 5/1/2570 เช้า", "U1")) as { text: string; quickReply: { items: { action: { text: string } }[] } }[];
    expect(ask[0]!.text).toContain("ใช่ไหมคะ");
    expect(ask[0]!.quickReply.items[0]!.action.text).toBe("ยืนยันยกเลิกลา 5/1/2570 เช้า");
    rpc.mockResolvedValueOnce({ data: { ...CTX, leaves }, error: null });
    rpc.mockResolvedValueOnce({ data: { cancelled: [{ work_date: "2027-01-05", period: "am", label: "เช้า 9–12" }], skipped: [] }, error: null });
    const done = await buildStaffTimeReply("ยืนยันยกเลิกลา 5/1/2570 เช้า", "U1");
    expect(rpc).toHaveBeenLastCalledWith("bridge_time_leave_set", { p_line_user_id: "U1", p_add: [], p_cancel: [{ work_date: "2027-01-05", period: "am" }], p_note: "" });
    expect(JSON.stringify(done)).toContain("ยกเลิกวันลาแล้ว");
  });

  it("a started period cannot be cancelled by the staff member", async () => {
    const leaves = [{ id: "1", work_date: "2026-12-24", period: "am", label: "เช้า 9–12", reported_at: "", can_cancel: false }];
    rpc.mockResolvedValueOnce({ data: { ...CTX, leaves }, error: null });
    const r = (await buildStaffTimeReply("ยกเลิกลาวันนี้เช้า", "U1")) as { text: string }[];
    expect(r[0]!.text).toContain("เริ่มไปแล้ว ยกเลิกเองไม่ได้");
  });

  it("pay: each approved summary is pushed and marked", async () => {
    rpc.mockResolvedValueOnce({ data: [{ id: "p1", line_user_id: "U1", text: "💰 แจ้งค่าตอบแทน" }, { id: "p2", line_user_id: "U2", text: "x" }], error: null });
    rpc.mockResolvedValue({ data: null, error: null });
    const push = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await sendStaffPay(push)).toEqual({ sent: 1, failed: 1 });
    expect(push).toHaveBeenCalledWith("U1", [{ type: "text", text: "💰 แจ้งค่าตอบแทน" }]);
    expect(rpc).toHaveBeenCalledWith("bridge_time_pay_done", { p_id: "p2", p_error: "LINE push ไม่สำเร็จ" });
  });
});
