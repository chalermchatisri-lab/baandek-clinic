import { admin } from "../lib/supabase";
import { PUBLIC_BASE_URL } from "./calendar";
import { bangkokToday, buildDigestBills, buildDigestStock, getDigest, isFresh, thaiDay } from "./morningDigest";

// คำสั่ง "สรุป" ใน LINE OA (Dr. Yai อนุมัติ 24 Dec 2026, ข้อ 7). Only หมอใหญ่ + หมอกัลยา:
// accounts in public.summary_viewers, or clinic_config STOCK_ALERT_LINE_USERID (Kallaya).
// The EMR (Doctor01) uploads one row of numbers per day with its 20:00 stock sync
// (public.emr_daily_summary — no names/HN). Everything here is a Reply: no LINE quota.
//   "สรุป"            → ภาพรวม card + quick-reply topics
//   "สรุป <หัวข้อ>"    → that topic: yesterday (or the last open day), vs a week before, this month
//   "ดูละเอียด" button → /summary?t=… (30-minute link) with tabs and 7/30-day graphs
//   "ลงทะเบียนสรุป 123456" → links this LINE account (code from summary_link_code_new)

export type DaySummary = {
  day: string;
  patients: { total: number; by_type: Record<string, number>; new: number; line: number };
  revenue: { total: number; cash: number; transfer: number; bills: number; shop: number; refunds: number; vaccine: number };
  vaccines: { total: number; by_name: Record<string, number> };
  appts: { total: number; came: number; missed: number; missed_vaccines: Record<string, number> };
  staff: { who: string; period: string; status: string }[];
};

export const TOPICS = [
  { key: "overview", label: "📊 ภาพรวม", words: ["ภาพรวม", "ทั้งหมด"] },
  { key: "patients", label: "👶 คนไข้", words: ["คนไข้", "ผู้ป่วย"] },
  { key: "revenue", label: "💰 รายได้", words: ["รายได้", "รายรับ", "เงิน"] },
  { key: "vaccines", label: "💉 วัคซีน", words: ["วัคซีน"] },
  { key: "appts", label: "📅 นัดไม่มา", words: ["นัด", "นัดไม่มา", "นัดที่ไม่มา"] },
  { key: "staff", label: "🧑‍⚕️ จนท.ลา", words: ["จนท", "จนท.", "ลา", "จนท.ลา", "เจ้าหน้าที่"] },
  { key: "stock", label: "📦 สต็อก", words: ["สต็อก", "สต๊อก", "stock"] },
] as const;
export type TopicKey = (typeof TOPICS)[number]["key"];

export const SUMMARY_CMD = /^\s*(?:📊\s*)?สรุป\s*(.*)$/;
const LINK_CMD = /^\s*ลงทะเบียน\s*สรุป\s*([0-9๐-๙][0-9๐-๙\s-]*)\s*$/;

const VISIT_LABEL: Record<string, string> = {
  vaccine: "วัคซีน", sick_visit: "ตรวจป่วย", wellness_checkup: "ตรวจสุขภาพ/พัฒนาการ", certificate_checkup: "ใบรับรองแพทย์",
  follow_up: "นัดติดตามอาการ", refill: "รับยาต่อเนื่อง", other: "อื่น ๆ",
};
const STAFF_LABEL: Record<string, string> = { leave: "ลา", absent: "ไม่ได้มา", missing: "ไม่ได้ลงเวลา", conflict: "ลงเวลาแต่แจ้งลาไว้" };

const GREEN = "#1f7a6d";
const baht = (n: number) => `${Math.round(n).toLocaleString("en-US")} ฿`;
const thaiDate = (iso: string) => `${thaiDay(iso, true)} ${Number(iso.slice(0, 4)) + 543}`;

export function topicFromText(rest: string): TopicKey | null {
  const t = rest.replace(/^[^\p{L}\p{N}]+/u, "").trim().toLowerCase();
  if (!t) return "overview";
  for (const topic of TOPICS) {
    if (topic.words.some((w) => t === w || t.startsWith(w))) return topic.key;
  }
  return null;
}

function addDays(iso: string, n: number): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

const isOpen = (d: DaySummary) => d.patients.total > 0 || d.revenue.total !== 0;

/** The day to report: yesterday, or the last day the clinic saw patients before it (closed Monday). */
export function pickDay(rows: DaySummary[], today: string): DaySummary | null {
  const past = rows.filter((r) => r.day < today).sort((a, b) => b.day.localeCompare(a.day));
  return past.find(isOpen) ?? past[0] ?? null;
}

function sumMonth(rows: DaySummary[], day: string, f: (d: DaySummary) => number): number {
  const month = day.slice(0, 7);
  return rows.filter((r) => r.day.startsWith(month) && r.day <= day).reduce((s, r) => s + f(r), 0);
}

/** "▲ 3 จากสัปดาห์ก่อน" / "▼ 1,200 ฿" against the same weekday a week before. */
function vsWeek(rows: DaySummary[], day: string, f: (d: DaySummary) => number, fmt: (n: number) => string): string {
  const prev = rows.find((r) => r.day === addDays(day, -7));
  if (!prev) return "";
  const diff = f(rows.find((r) => r.day === day)!) - f(prev);
  if (diff === 0) return "เท่ากับสัปดาห์ก่อน";
  return `${diff > 0 ? "▲" : "▼"} ${fmt(Math.abs(diff))} จาก ${thaiDay(prev.day, true)}`;
}

type Line = { k: string; v: string; sub?: string };
type Section = { title: string; lines: Line[]; note?: string };

export function topicSections(topic: TopicKey, rows: DaySummary[], d: DaySummary): Section[] {
  const n = (x: number) => x.toLocaleString("en-US");
  switch (topic) {
    case "patients":
      return [{
        title: "👶 คนไข้",
        lines: [
          { k: "มาทั้งหมด", v: `${d.patients.total} คน`, sub: vsWeek(rows, d.day, (r) => r.patients.total, n) },
          ...Object.entries(d.patients.by_type).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ k: `· ${VISIT_LABEL[k] ?? k}`, v: `${v}` })),
          { k: "คนไข้ใหม่ (ลงทะเบียน)", v: `${d.patients.new}` },
          { k: "จองผ่าน LINE", v: `${d.patients.line}` },
          { k: "รวมเดือนนี้", v: `${n(sumMonth(rows, d.day, (r) => r.patients.total))} คน` },
        ],
      }];
    case "revenue":
      return [{
        title: "💰 รายได้",
        lines: [
          { k: "รับเงินรวม", v: baht(d.revenue.total), sub: vsWeek(rows, d.day, (r) => r.revenue.total, baht) },
          { k: "· เงินสด", v: baht(d.revenue.cash) },
          { k: "· โอน/อื่น ๆ", v: baht(d.revenue.transfer) },
          { k: "· ค่าวัคซีน (ในบิล)", v: baht(d.revenue.vaccine) },
          { k: "· หน้าร้าน", v: baht(d.revenue.shop) },
          ...(d.revenue.refunds ? [{ k: "· คืนเงิน", v: `−${baht(d.revenue.refunds)}` }] : []),
          { k: "รวมเดือนนี้", v: baht(sumMonth(rows, d.day, (r) => r.revenue.total)) },
        ],
        note: "ยอดที่รับเงินจริงวันนั้น (บิล + หน้าร้าน − คืนเงิน)",
      }];
    case "vaccines":
      return [{
        title: "💉 วัคซีน",
        lines: [
          { k: "ฉีดทั้งหมด", v: `${d.vaccines.total} เข็ม`, sub: vsWeek(rows, d.day, (r) => r.vaccines.total, n) },
          ...Object.entries(d.vaccines.by_name).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => ({ k: `· ${k}`, v: `${v}` })),
          { k: "รวมเดือนนี้", v: `${n(sumMonth(rows, d.day, (r) => r.vaccines.total))} เข็ม` },
        ],
      }];
    case "appts": {
      const missed = Object.entries(d.appts.missed_vaccines).sort((a, b) => b[1] - a[1]);
      return [{
        title: "📅 นัดหมาย",
        lines: [
          { k: "นัดไว้", v: `${d.appts.total}` },
          { k: "มาตามนัด", v: `${d.appts.came}` },
          { k: "ไม่มาตามนัด", v: `${d.appts.missed}` },
          ...missed.map(([k, v]) => ({ k: `· วัคซีนค้าง ${k}`, v: `${v}` })),
          { k: "ไม่มาตามนัด เดือนนี้", v: `${n(sumMonth(rows, d.day, (r) => r.appts.missed))}` },
        ],
        note: "รายชื่อดูใน EMR → นัดหมาย (ไม่ส่งชื่อคนไข้ทาง LINE)",
      }];
    }
    case "staff":
      return [{
        title: "🧑‍⚕️ เจ้าหน้าที่",
        lines: d.staff.length
          ? d.staff.map((s) => ({ k: `${s.who} · ${s.period}`, v: STAFF_LABEL[s.status] ?? s.status }))
          : [{ k: "มาครบทุกคน", v: "✅" }],
      }];
    default:
      return [];
  }
}

function overviewLines(rows: DaySummary[], d: DaySummary): Line[] {
  const n = (x: number) => x.toLocaleString("en-US");
  return [
    { k: "👶 คนไข้", v: `${d.patients.total} คน`, sub: vsWeek(rows, d.day, (r) => r.patients.total, n) },
    { k: "💰 รายได้", v: baht(d.revenue.total), sub: vsWeek(rows, d.day, (r) => r.revenue.total, baht) },
    { k: "💉 วัคซีน", v: `${d.vaccines.total} เข็ม` },
    { k: "📅 ไม่มาตามนัด", v: `${d.appts.missed} / ${d.appts.total}` },
    { k: "🧑‍⚕️ จนท. ลา/ขาด", v: d.staff.length ? `${new Set(d.staff.map((s) => s.who)).size} คน` : "ครบ" },
  ];
}

export function quickTopics(except?: TopicKey) {
  return {
    items: TOPICS.filter((t) => t.key !== except).map((t) => ({
      type: "action",
      action: { type: "message", label: t.label.slice(0, 20), text: `สรุป ${t.words[0]}` },
    })),
  };
}

function lineRow(l: Line): Record<string, unknown>[] {
  // a line with no value (stock sentences) takes the whole row
  if (!l.v) return [{ type: "text", text: l.k, size: "sm", wrap: true }];
  const row = {
    type: "box", layout: "horizontal", spacing: "sm",
    contents: [
      { type: "text", text: l.k, size: "sm", color: l.k.startsWith("·") ? "#667788" : "#1d2a33", flex: 5, wrap: true },
      { type: "text", text: l.v, size: "sm", align: "end", weight: l.k.startsWith("·") ? "regular" : "bold", flex: 3, wrap: true },
    ],
  };
  return l.sub ? [row, { type: "text", text: l.sub, size: "xs", color: l.sub.startsWith("▼") ? "#c0392b" : "#1f7a6d", align: "end" }] : [row];
}

export function summaryFlex(title: string, subtitle: string, sections: Section[], detailUrl?: string): Record<string, unknown> {
  const body: Record<string, unknown>[] = [];
  sections.forEach((s, i) => {
    if (i) body.push({ type: "separator", margin: "md" });
    body.push({ type: "text", text: s.title, weight: "bold", size: "md", margin: i ? "md" : "none" });
    for (const l of s.lines) body.push(...lineRow(l));
    if (s.note) body.push({ type: "text", text: s.note, size: "xxs", color: "#8899aa", wrap: true, margin: "sm" });
  });
  return {
    type: "bubble",
    size: "mega",
    header: {
      type: "box", layout: "vertical", backgroundColor: GREEN, paddingAll: "14px",
      contents: [
        { type: "text", text: title, color: "#ffffff", weight: "bold", size: "lg", wrap: true },
        { type: "text", text: subtitle, color: "#d7efe9", size: "xs", wrap: true },
      ],
    },
    body: { type: "box", layout: "vertical", spacing: "sm", contents: body },
    ...(detailUrl
      ? {
          footer: {
            type: "box", layout: "vertical",
            contents: [{ type: "button", style: "primary", color: GREEN, height: "sm", action: { type: "uri", label: "📈 ดูละเอียด + กราฟ", uri: detailUrl } }],
          },
        }
      : {}),
  };
}

/** Stock text (from the 20:00 digest) as card sections: one section per paragraph. */
export function stockSections(stockText: string | null, billsText: string | null): Section[] {
  const out: Section[] = [];
  for (const para of [stockText, billsText].filter((p): p is string => !!p).flatMap((p) => p.split("\n\n"))) {
    const [head, ...rest] = para.split("\n");
    const note = rest.find((r) => r.startsWith("("));
    const items = rest.filter((r) => !r.startsWith("("));
    out.push({
      title: head ?? "",
      lines: items.map((r) => ({ k: r.replace(/^• /, "• ").slice(0, 300), v: "" })),
      ...(note ? { note } : {}),
    });
  }
  return out;
}

/** The 8:00 message for Kallaya as a Flex card + topic quick replies; null when nothing to say. */
export function morningFlex(stockText: string | null, billsText: string | null, today: string, detailUrl?: string) {
  const sections = stockSections(stockText, billsText);
  if (!sections.length) return null;
  const alt = `🦕 สรุปเช้านี้ — ${[stockText, billsText].filter(Boolean).join(" ").slice(0, 300)}`;
  return {
    type: "flex" as const,
    altText: alt.slice(0, 400),
    contents: summaryFlex(`🦕 สรุปเช้านี้`, `${thaiDate(today)} · สต็อก + บิล`, sections, detailUrl),
    quickReply: quickTopics("stock"),
  };
}

// ---------- data access ----------

export async function isViewer(userId: string): Promise<boolean> {
  const [{ data: cfg }, { data: row }] = await Promise.all([
    admin.from("clinic_config").select("value").eq("key", "STOCK_ALERT_LINE_USERID").maybeSingle(),
    admin.from("summary_viewers").select("line_user_id").eq("line_user_id", userId).maybeSingle(),
  ]);
  return (!!cfg?.value && cfg.value.trim() === userId) || !!row;
}

export async function getDays(fromDay: string): Promise<DaySummary[]> {
  const { data, error } = await admin.from("emr_daily_summary").select("payload").gte("day", fromDay).order("day").limit(400);
  if (error) throw error;
  return (data ?? []).map((r) => r.payload as DaySummary);
}

export async function newDetailToken(userId: string): Promise<string | null> {
  const { data, error } = await admin.from("summary_tokens").insert({ line_user_id: userId }).select("token").single();
  if (error) {
    console.error("summary token failed", error.message);
    return null;
  }
  return String(data.token);
}

export async function tokenUser(token: unknown): Promise<string | null> {
  if (typeof token !== "string" || !/^[0-9a-f-]{36}$/i.test(token)) return null;
  const { data } = await admin.from("summary_tokens").select("line_user_id, expires_at").eq("token", token).maybeSingle();
  if (!data || Date.parse(data.expires_at as string) < Date.now()) return null;
  return String(data.line_user_id);
}

export const detailUrl = (token: string | null, topic?: TopicKey) =>
  token ? `${PUBLIC_BASE_URL}/summary?t=${token}${topic && topic !== "overview" ? `#${topic}` : ""}` : undefined;

type Msg = { type: "text"; text: string; quickReply?: unknown } | { type: "flex"; altText: string; contents: Record<string, unknown>; quickReply?: unknown };

function linkDigits(s: string): string {
  return s.replace(/[๐-๙]/g, (c) => String(c.charCodeAt(0) - 0x0e50)).replace(/[\s-]/g, "");
}

/** Reply for "สรุป…" / "ลงทะเบียนสรุป …"; null = not ours (falls through to the normal bot). */
export async function buildSummaryReply(text: string, userId: string, now = new Date()): Promise<Msg[] | null> {
  const link = text.match(LINK_CMD);
  if (link?.[1]) {
    const code = linkDigits(link[1]);
    if (!/^\d{6}$/.test(code)) return [{ type: "text", text: `รหัสต้องเป็นตัวเลข 6 หลักค่ะ (ที่พิมพ์มามี ${code.length} หลัก)` }];
    const { data, error } = await admin.rpc("summary_link", { p_line_user_id: userId, p_code: code });
    if (error) return [{ type: "text", text: "ระบบขัดข้องชั่วคราว ลองใหม่อีกครั้งนะคะ" }];
    if (data === "ok") return [{ type: "text", text: "✅ ผูกบัญชีนี้กับคำสั่ง \"สรุป\" แล้วค่ะ ลองพิมพ์ สรุป ได้เลย", quickReply: quickTopics() }];
    if (data === "too_many") return [{ type: "text", text: "ลองรหัสผิดหลายครั้งแล้ว ลองใหม่พรุ่งนี้นะคะ" }];
    return [{ type: "text", text: "รหัสไม่ถูกต้องหรือหมดอายุแล้ว (รหัสใช้ได้ 30 นาที ครั้งเดียว)" }];
  }

  const m = text.match(SUMMARY_CMD);
  if (!m) return null;
  const topic = topicFromText(m[1] ?? "");
  if (!topic) return null;
  if (!(await isViewer(userId))) return null;

  const today = bangkokToday(now);
  const token = await newDetailToken(userId);
  const url = detailUrl(token, topic);

  if (topic === "stock") {
    const digest = await getDigest();
    if (!isFresh(digest, now)) return [{ type: "text", text: "ยังไม่มีข้อมูลสต็อกล่าสุดจาก EMR (ส่งขึ้นทุกวัน 20:00) ค่ะ", quickReply: quickTopics("stock") }];
    const sections = stockSections(buildDigestStock(digest), buildDigestBills(digest, today));
    const card = summaryFlex("📦 สต็อก + บิล", `ข้อมูลจาก EMR ${thaiDate(digest.generated_at.slice(0, 10))} 20:00`,
      sections.length ? sections : [{ title: "✅ ไม่มีรายการต้องสั่ง", lines: [{ k: "ไม่มีบิลครบกำหนดใน 3 วัน", v: "" }] }], url);
    return [{ type: "flex", altText: "📦 สรุปสต็อก + บิล", contents: card, quickReply: quickTopics("stock") }];
  }

  const rows = await getDays(addDays(today, -62));
  const d = pickDay(rows, today);
  if (!d) {
    return [{ type: "text", text: "ยังไม่มีตัวเลขรายวันจาก EMR ค่ะ (EMR ส่งขึ้นทุกวัน 20:00 หลังติดตั้งรุ่นใหม่)", quickReply: quickTopics() }];
  }
  const when = d.day === addDays(today, -1) ? "เมื่อวาน" : "วันทำการล่าสุด";
  const subtitle = `${when} · ${thaiDate(d.day)}`;
  const card =
    topic === "overview"
      ? summaryFlex("📊 สรุปภาพรวม", subtitle, [{ title: "ตัวเลขของวัน", lines: overviewLines(rows, d), note: "กดหัวข้อด้านล่างเพื่อดูรายละเอียด" }], url)
      : summaryFlex(`${TOPICS.find((t) => t.key === topic)!.label}`, subtitle, topicSections(topic, rows, d), url);
  return [{ type: "flex", altText: `${TOPICS.find((t) => t.key === topic)!.label} ${subtitle}`, contents: card, quickReply: quickTopics(topic) }];
}
