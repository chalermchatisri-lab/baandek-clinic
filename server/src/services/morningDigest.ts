import { admin } from "../lib/supabase";

// สรุปเช้าให้หมอกัลยา (Dr. Yai 23 Dec 2026). The EMR on Doctor01 sends a digest with its
// 20:00 stock upload (public.emr_stock_digest); at 8:00 the alert run builds the LINE text
// from it: items reaching their minimum within 7 days (at the last-30-days rate — an
// estimate), items already under it, and supplier bills collected in 1 or 3 days.
export type Digest = {
  generated_at: string;
  below: { name: string; unit: string; qty: number; min: number }[];
  soon: { name: string; unit: string; qty: number; min: number; per_day: number; days: number }[];
  /** ยาฉุกเฉิน whose nearest lot expires within 7 days (absent in digests before 23dec-e). */
  expiring?: { name: string; expiry: string }[];
  /** How many items would alert but are 🛒 ordered / 📅 waiting for the next round (EMR 0162). */
  ordered?: number;
  later?: number;
  bills: { supplier: string; invoice_no: string; amount: number; due_on: string; collect_on: string; round: boolean }[];
};

const MAX_ITEMS = 15;
const TH_MONTHS = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
const TH_DAYS = ["อา.", "จ.", "อ.", "พ.", "พฤ.", "ศ.", "ส."];

/** Today in Bangkok as yyyy-mm-dd. */
export function bangkokToday(now = new Date()): string {
  return new Date(now.getTime() + 7 * 3_600_000).toISOString().slice(0, 10);
}

function dayDiff(day: string, today: string): number {
  return Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

export function thaiDay(iso: string, withWeekday = false): string {
  const d = new Date(`${iso}T00:00:00Z`);
  const s = `${d.getUTCDate()} ${TH_MONTHS[d.getUTCMonth()]}`;
  return withWeekday ? `${TH_DAYS[d.getUTCDay()]} ${s}` : s;
}

const num = (n: number) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10));
const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function capped(lines: string[]): string[] {
  return lines.length > MAX_ITEMS ? [...lines.slice(0, MAX_ITEMS), `… และอีก ${lines.length - MAX_ITEMS} รายการ`] : lines;
}

/** True when the digest came from last night's (or today's) upload. */
export function isFresh(d: Digest | null, now = new Date()): d is Digest {
  return !!d && now.getTime() - Date.parse(d.generated_at) < 40 * 3_600_000;
}

/** Stock sections (📦 soon, 🔴 below); null when there is nothing to say. */
export function buildDigestStock(d: Digest): string | null {
  const parts: string[] = [];
  if (d.soon.length) {
    parts.push(
      "📦 ควรสั่งซื้อ (จะถึงขั้นต่ำใน 7 วัน)\n" +
        capped(d.soon.map((i) => `• ${i.name} — เหลือ ${num(i.qty)} / ขั้นต่ำ ${num(i.min)} · ใช้ ~${num(i.per_day)}/วัน → อีก ${i.days} วัน`)).join("\n") +
        "\n(คำนวณจากยอดใช้ 30 วันที่ผ่านมา เป็นค่าประมาณ)",
    );
  }
  if (d.below.length) {
    parts.push((d.ordered !== undefined ? "🔴 ต่ำกว่าขั้นต่ำ (ยังไม่ได้สั่ง)\n" : "🔴 ต่ำกว่าขั้นต่ำแล้ว\n") + capped(d.below.map((i) => `• ${i.name} — เหลือ ${num(i.qty)} / ขั้นต่ำ ${num(i.min)}`)).join("\n"));
  }
  if (d.expiring?.length) {
    parts.push("⚠️ ยาฉุกเฉินใกล้หมดอายุ (ภายใน 7 วัน)\n" + d.expiring.map((i) => `• ${i.name} — หมดอายุ ${thaiDay(i.expiry)} ${Number(i.expiry.slice(0, 4)) + 543}`).join("\n"));
  }
  const held = [d.ordered ? `🛒 สั่งแล้ว รอของ ${d.ordered} รายการ` : "", d.later ? `📅 รอสั่งรอบหน้า ${d.later} รายการ` : ""].filter(Boolean);
  if (parts.length && held.length) parts.push(`${held.join(" · ")} (ไม่แสดง)`);
  return parts.length ? parts.join("\n\n") : null;
}

/** 💰 Bills collected tomorrow or in 3 days; each supplier round (DKSH, ซิลลิคฟาร์ม่า) is its own line. */
export function buildDigestBills(d: Digest, today: string): string | null {
  const lines: string[] = [];
  for (const ahead of [1, 3]) {
    const when = ahead === 1 ? "พรุ่งนี้" : "อีก 3 วัน";
    const due = d.bills.filter((b) => dayDiff(b.collect_on, today) === ahead);
    // Each company its own line, even on the same Friday (Dr. Yai 25 Dec 2026).
    const bySupplier = new Map<string, typeof due>();
    for (const b of due.filter((x) => x.round)) {
      const k = b.supplier.trim();
      bySupplier.set(k, [...(bySupplier.get(k) ?? []), b]);
    }
    for (const [name, rounds] of [...bySupplier].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      const total = rounds.reduce((s, b) => s + b.amount, 0);
      lines.push(`• ${when} ${thaiDay(rounds[0]!.collect_on, true)} · รอบเก็บ ${name} · ${rounds.length} บิล ${money(total)}`);
    }
    for (const b of due.filter((x) => !x.round)) {
      lines.push(`• ${when} ${thaiDay(b.collect_on)} · ${b.supplier || "—"}${b.invoice_no ? ` (${b.invoice_no})` : ""} · ${money(b.amount)}`);
    }
  }
  return lines.length ? `💰 บิลครบกำหนดจ่าย\n${lines.join("\n")}` : null;
}

export async function getDigest(): Promise<Digest | null> {
  const { data, error } = await admin.from("emr_stock_digest").select("payload").eq("id", 1).maybeSingle();
  if (error) throw error;
  return (data?.payload as Digest | undefined) ?? null;
}

/** Once a day: true the first time it is called on a Bangkok day (a second cron try is a no-op). */
export async function claimToday(today: string): Promise<boolean> {
  const { data, error } = await admin.rpc("stock_alert_claim_day", { p_day: today });
  if (error) throw error;
  return data === true;
}
