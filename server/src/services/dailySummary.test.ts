import { describe, it, expect, vi, beforeEach } from "vitest";

// A tiny fake of the Supabase client: per-table answers + rpc.
const tables: Record<string, unknown> = {};
const rpc = vi.fn();
const inserted: unknown[] = [];
function query(table: string) {
  const q: Record<string, unknown> = {};
  const self = () => q;
  Object.assign(q, {
    select: self, eq: self, gte: self, order: self, limit: self,
    maybeSingle: async () => ({ data: (tables[table] as unknown[] | undefined)?.[0] ?? null, error: null }),
    single: async () => ({ data: (tables[table] as unknown[] | undefined)?.[0] ?? null, error: null }),
    insert: (row: unknown) => { inserted.push(row); return q; },
    then: (res: (v: unknown) => void) => res({ data: tables[table] ?? [], error: null }),
  });
  return q;
}
vi.mock("../lib/supabase", () => ({ admin: { from: (t: string) => query(t), rpc: (...a: unknown[]) => rpc(...a) } }));
vi.mock("./calendar", () => ({ PUBLIC_BASE_URL: "https://bot.example" }));

const { topicFromText, pickDay, topicSections, buildSummaryReply, morningFlex, SUMMARY_CMD } = await import("./dailySummary");
type Day = import("./dailySummary").DaySummary;

const day = (d: string, patients: number, revenue: number, extra: Partial<Day> = {}): Day => ({
  day: d,
  patients: { total: patients, by_type: patients ? { vaccine: 1, sick_visit: patients - 1 } : {}, new: 1, line: 2 },
  revenue: { total: revenue, cash: revenue / 2, transfer: revenue / 2, bills: revenue, shop: 0, refunds: 0, vaccine: 1450 },
  vaccines: { total: patients ? 3 : 0, by_name: patients ? { PCV13: 2, Rota: 1 } : {} },
  appts: { total: 4, came: 3, missed: 1, missed_vaccines: { PCV13: 1 } },
  staff: [],
  ...extra,
});
const NOW = new Date("2026-12-22T01:30:00Z"); // Tue 22 Dec 08:30 Bangkok; Monday 21 closed
const ROWS = [day("2026-12-13", 18, 9000), day("2026-12-19", 25, 14000), day("2026-12-20", 15, 8000), day("2026-12-21", 0, 0)];

beforeEach(() => {
  for (const k of Object.keys(tables)) delete tables[k];
  rpc.mockReset();
  inserted.length = 0;
});

describe("reading the command", () => {
  it("bare สรุป is the overview; topics by word, with or without emoji", () => {
    expect(topicFromText("")).toBe("overview");
    expect(topicFromText(" รายได้")).toBe("revenue");
    expect(topicFromText("💉 วัคซีน")).toBe("vaccines");
    expect(topicFromText("จนท.ลา")).toBe("staff");
    expect(topicFromText("สต็อก")).toBe("stock");
    expect(topicFromText("งานปีใหม่")).toBeNull();
    expect("📊 สรุป".match(SUMMARY_CMD)).not.toBeNull();
  });
});

describe("which day", () => {
  it("skips the closed Monday and reports Sunday", () => {
    expect(pickDay(ROWS, "2026-12-22")?.day).toBe("2026-12-20");
  });
  it("never reports today", () => {
    expect(pickDay([...ROWS, day("2026-12-22", 5, 100)], "2026-12-22")?.day).toBe("2026-12-20");
  });
});

describe("topic cards", () => {
  it("patients compares with the same weekday a week before and adds up the month", () => {
    const [s] = topicSections("patients", ROWS, ROWS[2]!);
    expect(s!.lines[0]).toMatchObject({ v: "15 คน", sub: "▼ 3 จาก อา. 13 ธ.ค." });
    expect(s!.lines.at(-1)).toMatchObject({ k: "รวมเดือนนี้", v: "58 คน" });
  });
  it("staff: everyone came, or who was away", () => {
    expect(topicSections("staff", ROWS, ROWS[2]!)[0]!.lines[0]!.k).toBe("มาครบทุกคน");
    const d = day("2026-12-20", 5, 10, { staff: [{ who: "ฝน", period: "เช้า 9–12", status: "leave" }] });
    expect(topicSections("staff", [d], d)[0]!.lines[0]).toEqual({ k: "ฝน · เช้า 9–12", v: "ลา" });
  });
});

describe("buildSummaryReply", () => {
  it("someone not linked falls through to the normal bot", async () => {
    tables.clinic_config = [{ value: "Ukallaya" }];
    expect(await buildSummaryReply("สรุป", "Ustranger", NOW)).toBeNull();
  });

  it("Kallaya gets the overview card with the detail link and topic buttons", async () => {
    tables.clinic_config = [{ value: "Ukallaya" }];
    tables.emr_daily_summary = ROWS.map((payload) => ({ payload }));
    tables.summary_tokens = [{ token: "11111111-2222-4333-8444-555555555555" }];
    const [m] = (await buildSummaryReply("สรุป", "Ukallaya", NOW))!;
    expect(m!.type).toBe("flex");
    const json = JSON.stringify(m);
    expect(json).toContain("วันทำการล่าสุด · อา. 20 ธ.ค. 2569");
    expect(json).toContain("8,000 ฿");
    expect(json).toContain("https://bot.example/summary?t=11111111-2222-4333-8444-555555555555");
    expect((m as { quickReply: { items: unknown[] } }).quickReply.items).toHaveLength(6);
    expect(inserted).toEqual([{ line_user_id: "Ukallaya" }]);
  });

  it("linking with a code", async () => {
    rpc.mockResolvedValue({ data: "ok", error: null });
    const [m] = (await buildSummaryReply("ลงทะเบียนสรุป ๑๒๓ ๔๕๖", "Uyai", NOW))!;
    expect(rpc).toHaveBeenCalledWith("summary_link", { p_line_user_id: "Uyai", p_code: "123456" });
    expect((m as { text: string }).text).toContain("ผูกบัญชีนี้");
    const [short] = (await buildSummaryReply("ลงทะเบียนสรุป 1234", "Uyai", NOW))!;
    expect((short as { text: string }).text).toContain("มี 4 หลัก");
  });
});

describe("8:00 card", () => {
  it("stock + bills become sections; nothing to say → null", () => {
    expect(morningFlex(null, null, "2026-12-22")).toBeNull();
    const f = morningFlex("🔴 ต่ำกว่าขั้นต่ำแล้ว\n• Rota — เหลือ 2 / ขั้นต่ำ 5", "💰 บิลครบกำหนดจ่าย\n• พรุ่งนี้ 23 ธ.ค. · PIP · 3,136.00", "2026-12-22", "https://x/summary?t=a#stock")!;
    const json = JSON.stringify(f.contents);
    expect(json).toContain("Rota — เหลือ 2 / ขั้นต่ำ 5");
    expect(json).toContain("💰 บิลครบกำหนดจ่าย");
    expect(json).toContain("https://x/summary?t=a#stock");
    expect(json).not.toContain('"text":""');
    expect(f.quickReply.items.some((i) => i.action.text === "สรุป สต็อก")).toBe(false);
  });
});
