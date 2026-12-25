import { describe, expect, test, mock } from "bun:test";

mock.module("../lib/supabase", () => ({ admin: {} }));
const { bangkokToday, buildDigestBills, buildDigestStock, isFresh, thaiDay } = await import("./morningDigest");

const digest = {
  generated_at: "2026-12-23T13:00:00Z",
  below: [{ name: "oseltamivir susp", unit: "ขวด", qty: 1, min: 2 }],
  soon: [{ name: "Mask เด็ก (3 ชิ้น)", unit: "ซอง", qty: 25, min: 10, per_day: 3, days: 5 }],
  bills: [
    { supplier: "DKSH", invoice_no: "D1", amount: 4000, due_on: "2026-12-09", collect_on: "2026-12-25", round: true },
    { supplier: "ซิลลิคฟาร์ม่า", invoice_no: "Z1", amount: 5340.5, due_on: "2026-12-15", collect_on: "2026-12-25", round: true },
    { supplier: "ร้าน A", invoice_no: "A-11", amount: 1250, due_on: "2026-12-24", collect_on: "2026-12-24", round: false },
    { supplier: "ร้าน B", invoice_no: "", amount: 3400, due_on: "2026-12-30", collect_on: "2026-12-30", round: false },
  ],
};

describe("morning digest", () => {
  test("Bangkok day rolls over at 17:00 UTC", () => {
    expect(bangkokToday(new Date("2026-12-23T16:59:00Z"))).toBe("2026-12-23");
    expect(bangkokToday(new Date("2026-12-23T17:00:00Z"))).toBe("2026-12-24");
  });
  test("Thai day with weekday", () => expect(thaiDay("2026-12-25", true)).toBe("ศ. 25 ธ.ค."));
  test("stock sections say it is an estimate", () => {
    const t = buildDigestStock(digest)!;
    expect(t).toContain("📦 ควรสั่งซื้อ (จะถึงขั้นต่ำใน 7 วัน)");
    expect(t).toContain("• Mask เด็ก (3 ชิ้น) — เหลือ 25 / ขั้นต่ำ 10 · ใช้ ~3/วัน → อีก 5 วัน");
    expect(t).toContain("ค่าประมาณ");
    expect(t).toContain("🔴 ต่ำกว่าขั้นต่ำแล้ว\n• oseltamivir susp — เหลือ 1 / ขั้นต่ำ 2");
    expect(buildDigestStock({ ...digest, below: [], soon: [] })).toBeNull();
    expect(buildDigestStock({ ...digest, below: [], soon: [], expiring: [{ name: "Adrenaline", expiry: "2026-12-30" }] }))
      .toBe("⚠️ ยาฉุกเฉินใกล้หมดอายุ (ภายใน 7 วัน)\n• Adrenaline — หมดอายุ 30 ธ.ค. 2569");
  });
  test("bills: tomorrow and in 3 days; each round company on its own line", () => {
    const t = buildDigestBills(digest, "2026-12-23")!;
    expect(t).toBe(
      "💰 บิลครบกำหนดจ่าย\n• พรุ่งนี้ 24 ธ.ค. · ร้าน A (A-11) · 1,250.00",
    );
    const t2 = buildDigestBills(digest, "2026-12-22")!;
    expect(t2).toContain("• อีก 3 วัน ศ. 25 ธ.ค. · รอบเก็บ DKSH · 1 บิล 4,000.00\n• อีก 3 วัน ศ. 25 ธ.ค. · รอบเก็บ ซิลลิคฟาร์ม่า · 1 บิล 5,340.50");
    expect(buildDigestBills(digest, "2026-12-27")!).toContain("• อีก 3 วัน 30 ธ.ค. · ร้าน B · 3,400.00");
    expect(buildDigestBills(digest, "2026-12-10")).toBeNull();
  });
  test("EMR 0162: held items become one count line", () => {
    const t = buildDigestStock({ ...digest, ordered: 9, later: 3 })!;
    expect(t).toContain("🔴 ต่ำกว่าขั้นต่ำ (ยังไม่ได้สั่ง)");
    expect(t).toContain("🛒 สั่งแล้ว รอของ 9 รายการ · 📅 รอสั่งรอบหน้า 3 รายการ (ไม่แสดง)");
    expect(buildDigestStock({ ...digest, below: [], soon: [], ordered: 4, later: 0 })).toBeNull();
  });
  test("a digest older than 40 hours is not used", () => {
    expect(isFresh(digest, new Date("2026-12-24T01:00:00Z"))).toBe(true);
    expect(isFresh(digest, new Date("2026-12-25T06:00:00Z"))).toBe(false);
    expect(isFresh(null)).toBe(false);
  });
});
