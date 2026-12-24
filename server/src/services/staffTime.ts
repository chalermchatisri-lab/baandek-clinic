import { admin } from "../lib/supabase";
import { BRAND_GREEN, BRAND_CREAM, TEXT_DARK, TEXT_MUTED } from "./vaccine";
import { PUBLIC_BASE_URL } from "./calendar";

// ลงเวลา + แจ้งลา จนท. (approved by Dr. Yai 24 Dec 2026 — EMR migration 0164, แบบ ค.).
// Only for LINE accounts tied to a staff member (ต้น / มี / ฝน) with a one-time code from
// หมอกัลยา; everyone else falls through to the bot as before. Every answer is a Reply (free).
//   🕘 ลงเวลา #code        — from the QR on the EMR's ลงเวลา page
//   ลงทะเบียน จนท. 123456  — ties this LINE account to the person the code was made for
//   ลา อังคาร บ่าย          — a leave, recorded at once; unclear → tap to choose / the tick form
//   ยกเลิกลา …              — cancel (asks to confirm), until the period starts
// The data lives in the cloud's emr.bridge_time_* tables; Doctor01 copies it down every minute.

export const CHECKIN_CMD = /^\s*(?:🕘\s*)?ลงเวลา\s*#\s*([0-9a-z]{6,12})\s*$/i;
// "ลงทะเบียน จนท. 123456" — also จท / จ.น.ท. / เจ้าหน้าที่, Thai digits, spaces or dashes inside the code
// (24 Dec 2026: staff typed "ลงทะเบียน จท7645432"). A code that is not 6 digits gets a hint, not a try.
export const LINK_CMD = /^\s*ลงทะเบียน\s*(?:จ\.?\s*น\.?\s*ท|จ\.?\s*ท|เจ้าหน้าที่)\.?\s*([0-9๐-๙][0-9๐-๙\s-]*)\s*$/;
export const linkDigits = (raw: string): string =>
  raw.replace(/[๐-๙]/g, (c) => String(c.charCodeAt(0) - 0x0e50)).replace(/[\s-]/g, "");
const CONFIRM_CANCEL = /^\s*ยืนยันยกเลิก(?:วัน)?ลา\s*(.*)$/s;
const KEEP_LEAVE = /^\s*ไม่ยกเลิก(?:วัน)?ลา\s*$/;
const CANCEL = /^\s*ยกเลิก(?:วัน)?ลา(?!ออก)\s*(.*)$/s;
const LEAVE = /^\s*(?:ขอ\s*|แจ้ง\s*)?ลา(?!ก่อน|ออก|ภาพ)\s*(.*)$/s;
const FORM = /^\s*(?:📝\s*)?(?:เลือกวัน(?:\/คาบ)?ที่จะลา|แบบฟอร์มลา|ฟอร์มลา|ดูวันลา)\s*$/;

export type Period = "am" | "pm";
export type Slot = { work_date: string; period: Period; label: string; start_at: string };
export type Leave = { id: string; work_date: string; period: Period; label: string; reported_at: string; can_cancel: boolean };
export type Ctx = { ok: true; nickname: string; full_name: string; today: string; slots: Slot[]; leaves: Leave[] };
type Msg = { type: "text"; text: string; quickReply?: unknown } | { type: "flex"; altText: string; contents: Record<string, unknown>; quickReply?: unknown };

// ── dates ──
const TH_MONTHS = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
const TH_DAYS = ["อา.", "จ.", "อ.", "พ.", "พฤ.", "ศ.", "ส."];
const MONTH_WORDS: [RegExp, number][] = [
  [/^(?:ม\.?ค\.?|มกรา(?:คม)?)$/, 1], [/^(?:ก\.?พ\.?|กุมภา(?:พันธ์)?)$/, 2], [/^(?:มี\.?ค\.?|มีนา(?:คม)?)$/, 3],
  [/^(?:เม\.?ย\.?|เมษา(?:ยน)?)$/, 4], [/^(?:พ\.?ค\.?|พฤษภา(?:คม)?)$/, 5], [/^(?:มิ\.?ย\.?|มิถุนา(?:ยน)?)$/, 6],
  [/^(?:ก\.?ค\.?|กรกฎา(?:คม)?)$/, 7], [/^(?:ส\.?ค\.?|สิงหา(?:คม)?)$/, 8], [/^(?:ก\.?ย\.?|กันยา(?:ยน)?)$/, 9],
  [/^(?:ต\.?ค\.?|ตุลา(?:คม)?)$/, 10], [/^(?:พ\.?ย\.?|พฤศจิกา(?:ยน)?)$/, 11], [/^(?:ธ\.?ค\.?|ธันวา(?:คม)?)$/, 12],
];
const MONTH_RE = "ม\\.?ค\\.?|มกรา(?:คม)?|ก\\.?พ\\.?|กุมภา(?:พันธ์)?|มี\\.?ค\\.?|มีนา(?:คม)?|เม\\.?ย\\.?|เมษา(?:ยน)?|พ\\.?ค\\.?|พฤษภา(?:คม)?|มิ\\.?ย\\.?|มิถุนา(?:ยน)?|ก\\.?ค\\.?|กรกฎา(?:คม)?|ส\\.?ค\\.?|สิงหา(?:คม)?|ก\\.?ย\\.?|กันยา(?:ยน)?|ต\\.?ค\\.?|ตุลา(?:คม)?|พ\\.?ย\\.?|พฤศจิกา(?:ยน)?|ธ\\.?ค\\.?|ธันวา(?:คม)?";
const WEEKDAYS: [string, number][] = [["อาทิตย์", 0], ["จันทร์", 1], ["อังคาร", 2], ["พุธ", 3], ["พฤหัสบดี", 4], ["พฤหัส", 4], ["ศุกร์", 5], ["เสาร์", 6]];

const iso = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const parts = (s: string) => s.split("-").map(Number) as [number, number, number];
const toUtc = (s: string) => { const [y, m, d] = parts(s); return Date.UTC(y, m - 1, d); };
export const addDays = (s: string, n: number) => new Date(toUtc(s) + n * 86_400_000).toISOString().slice(0, 10);
const dow = (s: string) => new Date(toUtc(s)).getUTCDay();
const validDate = (y: number, m: number, d: number) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};
const fixYear = (y: number) => (y > 2400 ? y - 543 : y < 100 ? (y >= 60 ? 2500 + y - 543 : 2000 + y) : y);

/** "2027-01-05" → "อ. 5 ม.ค. 2570" (or without the year). */
export function thaiDay(s: string, withYear = true): string {
  const [y, m, d] = parts(s);
  return `${TH_DAYS[dow(s)]} ${d} ${TH_MONTHS[m - 1]}${withYear ? ` ${y + 543}` : ""}`;
}
/** The form the buttons send back: "5/1/2570". */
export const shortDay = (s: string) => { const [y, m, d] = parts(s); return `${d}/${m}/${y + 543}`; };
const periodWord = (p: Period) => (p === "am" ? "เช้า" : "บ่าย");

export type DateHit = { date: string; weekday?: number };
export type Parsed = { dates: DateHit[]; period: Period | "both" | null; fromTime: string | null; all: boolean; pairs: { date: string; period: Period }[] };

/** Read days and periods out of a staff message. today = Bangkok "YYYY-MM-DD". */
export function parseLeaveText(raw: string, today: string): Parsed {
  const text = raw.replace(/\s+/g, " ").trim();
  const [ty, tm] = parts(today);
  const hits: { at: number; hit: DateHit }[] = [];
  const add = (at: number, hit: DateHit) => { if (!hits.some((h) => h.hit.date === hit.date && h.hit.weekday === hit.weekday)) hits.push({ at, hit }); };

  // Exact pairs the buttons send: "5/1/2570 เช้า · 6/1/2570 บ่าย"
  const pairs: { date: string; period: Period }[] = [];
  for (const m of text.matchAll(/(\d{1,2})\/(\d{1,2})\/(\d{4})\s*(เช้า|บ่าย)/g)) {
    const y = fixYear(Number(m[3]));
    if (validDate(y, Number(m[2]), Number(m[1]))) pairs.push({ date: iso(y, Number(m[2]), Number(m[1])), period: m[4] === "เช้า" ? "am" : "pm" });
  }

  for (const m of text.matchAll(/(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/g)) {
    const d = Number(m[1]), mo = Number(m[2]);
    let y = m[3] ? fixYear(Number(m[3])) : ty;
    if (!validDate(y, mo, d)) continue;
    if (!m[3] && iso(y, mo, d) < today) y += 1;
    add(m.index ?? 0, { date: iso(y, mo, d) });
  }
  for (const m of text.matchAll(new RegExp(`(\\d{1,2})\\s*(${MONTH_RE})(?:\\s*(\\d{4}|\\d{2}(?!\\d)))?`, "g"))) {
    const word = (m[2] ?? "").replace(/\s/g, "");
    const mo = MONTH_WORDS.find(([re]) => re.test(word))?.[1];
    if (!mo) continue;
    const d = Number(m[1]);
    let y = m[3] ? fixYear(Number(m[3])) : ty;
    if (!validDate(y, mo, d)) continue;
    if (!m[3] && iso(y, mo, d) < today) y += 1;
    add(m.index ?? 0, { date: iso(y, mo, d) });
  }
  // "วันที่ 5" with no month: this month, or next month once it has passed.
  for (const m of text.matchAll(/วันที่\s*(\d{1,2})(?!\s*\/|\s*\d|\s*(?:ม\.|ก\.|มี\.|เม\.|พ\.|มิ\.|ส\.|ต\.|ธ\.))/g)) {
    if (hits.some((h) => Math.abs(h.at - (m.index ?? 0)) < 12)) continue;
    const d = Number(m[1]);
    let y = ty, mo = tm;
    if (!validDate(y, mo, d) || iso(y, mo, d) < today) { mo += 1; if (mo === 13) { mo = 1; y += 1; } }
    if (validDate(y, mo, d)) add(m.index ?? 0, { date: iso(y, mo, d) });
  }
  for (const [word, n] of [["วันนี้", 0], ["พรุ่งนี้", 1], ["มะรืน", 2]] as const) {
    const at = text.indexOf(word);
    if (at >= 0) add(at, { date: addDays(today, n) });
  }
  for (const [word, wd] of WEEKDAYS) {
    let at = text.indexOf(word);
    if (word === "พฤหัส" && text.includes("พฤหัสบดี")) continue;
    if (word === "อาทิตย์" && /(?<!วัน)อาทิตย์\s*(?:หน้า|นี้)/.test(text) && !/วันอาทิตย์/.test(text)) at = -1; // "อาทิตย์หน้า" = next week
    if (at < 0) continue;
    const next = /^\s*หน้า/.test(text.slice(at + word.length));
    // The nearest such day from tomorrow on; "หน้า" = the one in next week (weeks start Monday).
    let d = today;
    do d = addDays(d, 1); while (dow(d) !== wd);
    if (next) {
      const mon = (s: string) => addDays(s, -((dow(s) + 6) % 7));
      if (mon(d) === mon(today)) d = addDays(d, 7);
    }
    if (dow(today) === wd && /นี้/.test(text.slice(at + word.length, at + word.length + 3))) d = today;
    add(at, { date: d, weekday: next ? undefined : wd });
  }
  hits.sort((a, b) => a.at - b.at);
  // "อังคาร 5 ม.ค." — an exact date wins; the weekday word is only how it was said.
  if (hits.some((h) => h.hit.weekday === undefined)) {
    for (let i = hits.length - 1; i >= 0; i--) if (hits[i]!.hit.weekday !== undefined) hits.splice(i, 1);
  }

  let period: Parsed["period"] = null;
  let fromTime: string | null = null;
  if (/ทั้งวัน|เต็มวัน|เช้า\s*(?:และ|กับ|[,+-]|ถึง)?\s*บ่าย|เช้า\s*(?:และ|กับ|[,+-])?\s*เย็น/.test(text)) period = "both";
  else if (/เช้า/.test(text)) period = "am";
  else if (/บ่าย|เย็น|กลางวัน/.test(text)) period = "pm";
  const t = text.match(/(\d{1,2})(?:[:.](\d{2}))?\s*(?:น\.|นาฬิกา|โมง)/) ?? text.match(/(\d{1,2})[:.](\d{2})/);
  if (t) {
    const h = Number(t[1]);
    const tp: Period = h >= 12 || /บ่าย|เย็น/.test(text) ? "pm" : "am";
    fromTime = t[0];
    if (!period) period = tp;
  }
  const all = /ทั้งหมด/.test(text);
  return { dates: hits.map((h) => h.hit), period, fromTime, all, pairs };
}

// ── Flex ──
function card(title: string, lines: { text: string; bold?: boolean; color?: string }[], buttons: { label: string; text?: string; uri?: string; primary?: boolean; danger?: boolean }[] = [], altText = title): Msg {
  const contents: Record<string, unknown> = {
    type: "bubble",
    header: { type: "box", layout: "vertical", backgroundColor: "#1F7A6D", paddingAll: "12px",
      contents: [{ type: "text", text: title, color: "#FFFFFF", weight: "bold", size: "md", wrap: true }] },
    body: { type: "box", layout: "vertical", backgroundColor: BRAND_CREAM, paddingAll: "14px", spacing: "sm",
      contents: lines.map((l) => ({ type: "text", text: l.text, wrap: true, size: "sm", weight: l.bold ? "bold" : "regular", color: l.color ?? (l.bold ? TEXT_DARK : TEXT_MUTED) })) },
  };
  if (buttons.length) {
    contents.footer = { type: "box", layout: "vertical", spacing: "sm", paddingAll: "10px",
      contents: buttons.map((b) => ({
        type: "button", height: "sm", style: b.primary ? "primary" : "secondary",
        color: b.primary ? BRAND_GREEN : b.danger ? "#FDECEA" : undefined,
        action: b.uri ? { type: "uri", label: b.label.slice(0, 40), uri: b.uri } : { type: "message", label: b.label.slice(0, 40), text: b.text ?? b.label },
      })) };
  }
  return { type: "flex", altText: altText.slice(0, 390), contents };
}
const text = (t: string, quickReply?: unknown): Msg => (quickReply ? { type: "text", text: t, quickReply } : { type: "text", text: t });
const quick = (items: { label: string; text: string }[]) => ({
  items: items.slice(0, 13).map((i) => ({ type: "action", action: { type: "message", label: i.label.slice(0, 20), text: i.text.slice(0, 300) } })),
});
const who = (c: { nickname: string; full_name: string }) => `คุณ${c.nickname} (${c.full_name})`;
const pairText = (items: { work_date: string; period: Period }[]) => items.map((i) => `${shortDay(i.work_date)} ${periodWord(i.period)}`).join(" · ");
const slotLabel = (slots: Slot[], d: string, p: Period) => slots.find((s) => s.work_date === d && s.period === p)?.label ?? periodWord(p);

async function formLink(userId: string): Promise<string | null> {
  const { data, error } = await admin.schema("emr").rpc("bridge_time_form_token", { p_line_user_id: userId });
  if (error || !data) return null;
  return `${PUBLIC_BASE_URL}/staff/leave?t=${data}`;
}
const formButton = (url: string | null) => (url ? [{ label: "📝 เลือกวัน/คาบที่จะลา", uri: url, primary: true }] : []);

// ── handlers ──
async function checkin(userId: string, code: string): Promise<Msg[]> {
  const { data, error } = await admin.schema("emr").rpc("bridge_time_checkin", { p_line_user_id: userId, p_code: code.toLowerCase() });
  if (error) throw error;
  const r = data as { ok: boolean; reason?: string; already?: boolean; nickname?: string; full_name?: string; work_date?: string; label?: string; at?: string };
  if (!r.ok) {
    if (r.reason === "not_linked")
      return [text("บัญชี LINE นี้ยังไม่ได้ผูกกับรายชื่อเจ้าหน้าที่ค่ะ\nขอรหัสผูกจากหมอกัลยา แล้วพิมพ์: ลงทะเบียน จนท. ตามด้วยรหัส 6 หลัก")];
    if (r.reason === "no_period") return [text("⏰ ตอนนี้ไม่อยู่ในเวลาคาบค่ะ\nลงเวลาได้ตั้งแต่ 30 นาทีก่อนเริ่มคาบจนจบคาบ")];
    return [text("QR นี้หมดอายุแล้วค่ะ — สแกน QR ใหม่บนหน้าจอ 🕘 ลงเวลา ของ EMR อีกครั้ง")];
  }
  const at = new Date(r.at!).toLocaleTimeString("th-TH", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit", hour12: false });
  return [card(r.already ? "ลงเวลาไว้แล้วค่ะ" : "✅ ลงเวลาแล้ว", [
    { text: `${r.full_name} · คาบ${r.label} ${thaiDay(r.work_date!)}`, bold: true },
    { text: r.already ? `ลงไว้ตั้งแต่ ${at} น.` : `เวลา ${at} น.` },
  ], [], `ลงเวลาแล้ว ${at} น.`)];
}

async function link(userId: string, code: string): Promise<Msg[]> {
  const { data, error } = await admin.schema("emr").rpc("bridge_time_link", { p_line_user_id: userId, p_code: code });
  if (error) throw error;
  const r = data as { ok: boolean; reason?: string; nickname?: string; full_name?: string };
  if (!r.ok) {
    return [text(r.reason === "too_many"
      ? "ใส่รหัสผิดหลายครั้งแล้วค่ะ ลองใหม่พรุ่งนี้ หรือขอรหัสใหม่จากหมอกัลยา"
      : "รหัสไม่ถูกต้อง หรือหมดอายุแล้วค่ะ (ใช้ได้ 24 ชั่วโมง ครั้งเดียว) — ขอรหัสใหม่จากหมอกัลยาได้เลย")];
  }
  return [card("✅ ผูก LINE เรียบร้อย", [
    { text: `สวัสดีค่ะ ${who(r as { nickname: string; full_name: string })}`, bold: true },
    { text: "ต่อไปนี้ลงเวลาด้วยการสแกน QR บนหน้าจอ 🕘 ลงเวลา ของ EMR แล้วกดส่งข้อความ" },
    { text: "แจ้งลาล่วงหน้า: พิมพ์ เช่น \"ลา อังคาร บ่าย\" หรือ \"ลา 5/1 ทั้งวัน\"" },
    { text: "ยกเลิกวันลา: พิมพ์ \"ยกเลิกลา\"" },
  ])];
}

async function ctxFor(userId: string): Promise<Ctx | null> {
  const { data, error } = await admin.schema("emr").rpc("bridge_time_leave_ctx", { p_line_user_id: userId });
  if (error) throw error;
  return (data as { ok: boolean })?.ok ? (data as Ctx) : null;
}

type Resolved = { items: { work_date: string; period: Period }[]; notes: string[]; ask: { date: string; slots: Slot[] } | null; needForm: boolean };

/** Turn what was typed into periods to take as leave, against the open periods ahead. */
export function resolveLeave(p: Parsed, ctx: Pick<Ctx, "slots" | "today">): Resolved {
  const notes: string[] = [];
  if (p.pairs.length) {
    return { items: p.pairs.map((x) => ({ work_date: x.date, period: x.period })), notes, ask: null, needForm: false };
  }
  if (!p.dates.length) return { items: [], notes, ask: null, needForm: true };
  const items: Resolved["items"] = [];
  const unsure: { date: string; slots: Slot[] }[] = [];
  for (const h of p.dates) {
    let date = h.date;
    let open = ctx.slots.filter((s) => s.work_date === date);
    if (h.weekday !== undefined && open.length === 0) {
      // "วันพุธ" on a closed Wednesday: the next Wednesday the clinic is open.
      const later = ctx.slots.find((s) => s.work_date > date && dow(s.work_date) === h.weekday);
      if (later) {
        notes.push(`${thaiDay(date, false)} คลินิกปิด → ใช้ ${thaiDay(later.work_date)}`);
        date = later.work_date;
        open = ctx.slots.filter((s) => s.work_date === date);
      }
    }
    if (open.length === 0) {
      notes.push(`${thaiDay(date)} — คลินิกปิด หรือเลยเวลาแล้ว`);
      continue;
    }
    if (p.period === "both") items.push(...open.map((s) => ({ work_date: date, period: s.period })));
    else if (p.period) {
      if (open.some((s) => s.period === p.period)) items.push({ work_date: date, period: p.period });
      else notes.push(`${thaiDay(date)} ไม่มีคาบ${periodWord(p.period)} (หรือเริ่มไปแล้ว)`);
    } else if (open.length === 1) items.push({ work_date: date, period: open[0]!.period });
    else unsure.push({ date, slots: open });
  }
  if (unsure.length === 1 && items.length === 0) return { items, notes, ask: unsure[0]!, needForm: false };
  return { items, notes, ask: null, needForm: unsure.length > 0 };
}

async function leave(userId: string, rest: string, ctx: Ctx): Promise<Msg[]> {
  const p = parseLeaveText(rest, ctx.today);
  const r = resolveLeave(p, ctx);
  const timeNote = p.fromTime && p.period && p.period !== "both" ? `${p.fromTime} อยู่ใน คาบ${periodWord(p.period)} · ` : "";
  if (r.ask) {
    return [text(`${timeNote}${thaiDay(r.ask.date)} ลาคาบไหนคะ?`, quick([
      ...r.ask.slots.map((s) => ({ label: `☐ ${s.label}`, text: `ลา ${shortDay(s.work_date)} ${periodWord(s.period)}` })),
      { label: "☐ ทั้งวัน", text: `ลา ${r.ask.slots.map((s) => `${shortDay(s.work_date)} ${periodWord(s.period)}`).join(" · ")}` },
    ]))];
  }
  if (!r.items.length) {
    const url = await formLink(userId);
    const why = r.needForm && p.dates.length ? "เลือกคาบที่จะลาในแบบฟอร์มค่ะ" : p.dates.length ? "" : "ระบุวันลาไม่ได้ กรุณาเลือกในแบบฟอร์มค่ะ";
    return [card("📝 แจ้งลา", [
      ...(timeNote ? [{ text: `${timeNote}ไม่ได้ระบุวัน` }] : []),
      ...r.notes.map((n) => ({ text: n })),
      ...(why ? [{ text: why }] : []),
    ], formButton(url), "แจ้งลา — เลือกวันในแบบฟอร์ม")];
  }
  const { data, error } = await admin.schema("emr").rpc("bridge_time_leave_set", { p_line_user_id: userId, p_add: r.items, p_cancel: [], p_note: "" });
  if (error) throw error;
  const res = data as { ok: boolean; added: (Slot & { label: string })[]; skipped: { work_date: string; period: Period; label?: string; reason: string }[] };
  const why = (s: string) => (s === "already" ? "แจ้งลาไว้แล้ว" : s === "started" ? "เริ่มคาบไปแล้ว" : "คลินิกปิด");
  const lines = [
    { text: who(ctx) },
    ...res.added.map((a) => ({ text: `${thaiDay(a.work_date)} · ${a.label}`, bold: true })),
    ...r.notes.map((n) => ({ text: n })),
    ...res.skipped.map((s) => ({ text: `${s.work_date ? thaiDay(s.work_date) : ""} ${s.label ?? ""} — ${why(s.reason)}`.trim() })),
    ...(res.added.length ? [{ text: "หมอกัลยาจะเห็นในตารางลงเวลา" }] : []),
  ];
  if (!res.added.length) return [card("ไม่ได้บันทึกวันลาใหม่", lines)];
  return [card("✅ บันทึกวันลาแล้ว", lines, [
    { label: res.added.length === 1 ? "ยกเลิกวันลานี้" : `ยกเลิกวันลาเหล่านี้ (${res.added.length} คาบ)`, text: `ยกเลิกลา ${pairText(res.added)}`, danger: true },
  ], `บันทึกวันลาแล้ว ${res.added.length} คาบ`)];
}

/** Which told leaves a cancel message means. */
export function pickLeaves(p: Parsed, leaves: Leave[]): Leave[] {
  if (p.all) return leaves;
  if (p.pairs.length) return leaves.filter((l) => p.pairs.some((x) => x.date === l.work_date && x.period === l.period));
  if (!p.dates.length) return [];
  return leaves.filter((l) => p.dates.some((d) => d.date === l.work_date) && (!p.period || p.period === "both" || p.period === l.period));
}

async function cancel(userId: string, rest: string, ctx: Ctx, confirmed: boolean): Promise<Msg[]> {
  if (!rest.trim()) {
    if (!ctx.leaves.length) return [text("ยังไม่มีวันลาที่แจ้งไว้ค่ะ")];
    const open = ctx.leaves.filter((l) => l.can_cancel);
    return [card(`วันลาที่แจ้งไว้ · คุณ${ctx.nickname}`, [
      { text: open.length ? "แตะคาบที่จะยกเลิก" : "ทุกคาบเริ่มไปแล้ว ยกเลิกเองไม่ได้ — แจ้งหมอกัลยาค่ะ" },
      ...ctx.leaves.filter((l) => !l.can_cancel).map((l) => ({ text: `${thaiDay(l.work_date, false)} · ${l.label} (เริ่มแล้ว)` })),
    ], [
      ...open.slice(0, 8).map((l) => ({ label: `${thaiDay(l.work_date, false)} · ${l.label}`, text: `ยกเลิกลา ${pairText([l])}`, danger: true })),
      ...(open.length > 1 ? [{ label: `ยกเลิกทั้งหมด (${open.length} คาบ)`, text: "ยกเลิกลา ทั้งหมด" }] : []),
    ], "วันลาที่แจ้งไว้")];
  }
  const p = parseLeaveText(rest, ctx.today);
  const picked = pickLeaves(p, ctx.leaves);
  if (!picked.length) return [text("ไม่พบวันลานี้ค่ะ — พิมพ์ \"ยกเลิกลา\" เพื่อดูวันลาที่แจ้งไว้")];
  const started = picked.filter((l) => !l.can_cancel);
  const open = picked.filter((l) => l.can_cancel);
  const startedText = started.length
    ? `⏰ ${started.map((l) => `${thaiDay(l.work_date, false)} ${l.label}`).join(", ")} เริ่มไปแล้ว ยกเลิกเองไม่ได้ค่ะ\nถ้ามาทำงาน ลงเวลาตามปกติได้เลย ระบบจะให้หมอกัลยาตรวจ`
    : "";
  if (!open.length) return [text(startedText)];
  if (!confirmed) {
    return [text(`${startedText ? `${startedText}\n\n` : ""}ยกเลิกวันลา ${open.map((l) => `${thaiDay(l.work_date)} คาบ${periodWord(l.period)}`).join(", ")} ใช่ไหมคะ?`,
      quick([{ label: "✅ ใช่ ยกเลิก", text: `ยืนยันยกเลิกลา ${pairText(open)}` }, { label: "ไม่ยกเลิก", text: "ไม่ยกเลิกลา" }]))];
  }
  const { data, error } = await admin.schema("emr").rpc("bridge_time_leave_set", {
    p_line_user_id: userId, p_add: [], p_cancel: open.map((l) => ({ work_date: l.work_date, period: l.period })), p_note: "",
  });
  if (error) throw error;
  const res = data as { cancelled: { work_date: string; period: Period; label: string }[]; skipped: { work_date: string; label?: string; reason: string }[] };
  const left = ctx.leaves.filter((l) => !res.cancelled.some((c) => c.work_date === l.work_date && c.period === l.period));
  return [card("↩️ ยกเลิกวันลาแล้ว", [
    { text: who(ctx) },
    ...res.cancelled.map((c) => ({ text: `${thaiDay(c.work_date)} · ${c.label} → กลับเป็นวันทำงานปกติ`, bold: true })),
    ...res.skipped.map((s) => ({ text: `${thaiDay(s.work_date)} ${s.label ?? ""} — ${s.reason === "started" ? "เริ่มคาบไปแล้ว" : "ไม่พบวันลานี้"}` })),
    { text: left.length ? `วันลาที่เหลือ: ${left.map((l) => `${thaiDay(l.work_date, false)} ${periodWord(l.period)}`).join(", ")}` : "ไม่มีวันลาที่เหลือ" },
  ], [], "ยกเลิกวันลาแล้ว")];
}

/** null = not a staff message (or not a staff account): the bot answers as usual. */
export async function buildStaffTimeReply(input: string, userId: string): Promise<Msg[] | null> {
  const t = input.trim();
  try {
    const ck = t.match(CHECKIN_CMD);
    if (ck?.[1]) return await checkin(userId, ck[1]);
    const ln = t.match(LINK_CMD);
    if (ln?.[1]) {
      const code = linkDigits(ln[1]);
      if (code.length !== 6)
        return [text(`รหัสผูก LINE ต้องเป็นตัวเลข 6 หลักค่ะ (ที่พิมพ์มามี ${code.length} หลัก)\nดูรหัสจากหมอกัลยาอีกครั้ง แล้วพิมพ์เช่น\nลงทะเบียน จนท. 123456`)];
      return await link(userId, code);
    }
    const isConfirm = CONFIRM_CANCEL.exec(t);
    const isKeep = KEEP_LEAVE.test(t);
    const isCancel = !isConfirm && CANCEL.exec(t);
    const isForm = FORM.test(t);
    const isLeave = !isConfirm && !isCancel && !isKeep && !isForm && LEAVE.exec(t);
    if (!isConfirm && !isKeep && !isCancel && !isForm && !isLeave) return null;
    // Who is asking: if the cloud cannot say, answer as the usual bot — a parent who types
    // "ลา…" must never get a staff-system error.
    const ctx = await ctxFor(userId).catch((err) => {
      console.error("staff ctx failed", err);
      return null;
    });
    if (!ctx) return null; // not a staff account: "ลาก่อนนะคะ" and the like go to the bot as before
    if (isKeep) return [text("ไม่ยกเลิกค่ะ วันลายังอยู่ตามเดิม")];
    if (isForm) return [card("📝 แจ้งลา / ดูวันลา", [{ text: "ติ๊กวันและคาบที่จะลา หรือเอาติ๊กออกเพื่อยกเลิก (ลิงก์ใช้ได้ 30 นาที)" }], formButton(await formLink(userId)))];
    if (isConfirm) return await cancel(userId, isConfirm[1] || "", ctx, true);
    if (isCancel) return await cancel(userId, isCancel[1] || "", ctx, false);
    return await leave(userId, (isLeave as RegExpExecArray)[1] ?? "", ctx);
  } catch (err) {
    console.error("buildStaffTimeReply failed", err);
    return [text("ขออภัยค่ะ ระบบลงเวลา/แจ้งลาขัดข้องชั่วคราว ลองใหม่อีกครั้ง หรือแจ้งหมอกัลยาค่ะ")];
  }
}

/** Pay summaries หมอกัลยา approved in the EMR: push each to its person (6 a month). */
export async function sendStaffPay(push: (to: string, messages: unknown[]) => Promise<boolean>): Promise<{ sent: number; failed: number }> {
  const { data, error } = await admin.schema("emr").rpc("bridge_time_pay_due");
  if (error) throw error;
  let sent = 0, failed = 0;
  for (const p of (data ?? []) as { id: string; line_user_id: string; text: string }[]) {
    const ok = await push(p.line_user_id, [{ type: "text", text: p.text }]);
    await admin.schema("emr").rpc("bridge_time_pay_done", { p_id: p.id, p_error: ok ? "" : "LINE push ไม่สำเร็จ" });
    if (ok) sent++; else failed++;
  }
  return { sent, failed };
}
