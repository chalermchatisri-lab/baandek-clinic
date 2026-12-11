import { admin } from "../lib/supabase";
import { env } from "../lib/env";

// ถามคิวผ่าน LINE (approved by Dr. Yai 11 Dec 2026). The QR on the EMR register screen opens
// this OA chat with "📱 ติดตามคิว #<token>" typed in; the parent sends it and gets the queue
// status at once as a Reply (free — no Push quota). A quick-reply button sends
// "เช็คคิว #<token>" to ask again. The token rides in the message, so nothing about the parent
// is stored. "🔔 เปิดหน้าคิว" opens Safari/Chrome (openExternalBrowser=1): web push needs a real
// browser, not LINE's. Read-only: emr.phone_queue_status — queue number, station, how many ahead; no
// names (PDPA). Not on the rich menu; anyone else never sees it.

export const QUEUE_CMD = /^\s*(?:📱\s*)?(?:ติดตามคิว|เช็คคิว)\s*#\s*([0-9a-z]{8,64})\s*$/i;

export type QueueStatus =
  | { found: false }
  | { found: true; n: number; station: string; ahead: number | null; updated_at: string | null };

const SOON_SCREENING = 3;
const SOON_EXAM = 2;
const STALE_MS = 3 * 60_000;

// Mirrors baandek-emr apps/web/src/lib/phoneQueue.ts phoneView() so the chat and the page agree.
export function queueLines(s: QueueStatus): { head: string; detail: string[]; done: boolean } {
  if (!s.found) return { head: "ไม่พบคิวนี้ หรือคิวนี้หมดอายุแล้ว", detail: ["ใช้ได้เฉพาะวันที่ออกคิว · สอบถามเจ้าหน้าที่ที่จุดลงทะเบียนได้เลยค่ะ"], done: true };
  const a = s.ahead;
  const aheadLine = a !== null && a > 0 ? [`ก่อนหน้าอีก ${a} คิว`] : [];
  switch (s.station) {
    case "registered":
      if (a === 0) return { head: "🟥 ถึงคิวคัดกรองแล้ว", detail: ["กรุณาพาน้องมาที่จุดคัดกรอง (ชั่งน้ำหนัก วัดไข้)"], done: false };
      if (a !== null && a <= SOON_SCREENING) return { head: "🟧 ใกล้ถึงคิวแล้ว", detail: ["กรุณาพาน้องกลับมาที่คลินิก", ...aheadLine], done: false };
      return { head: "รอคัดกรอง", detail: aheadLine, done: false };
    case "screening":
      return { head: "กำลังคัดกรอง", detail: ["จุดคัดกรอง"], done: false };
    case "waiting_exam":
      if (a !== null && a <= SOON_EXAM) return { head: "🟧 ใกล้ถึงคิวพบแพทย์", detail: ["กรุณากลับเข้าคลินิก", ...aheadLine], done: false };
      return { head: "รอพบแพทย์", detail: aheadLine, done: false };
    case "in_exam":
      return { head: "🟥 ถึงคิวพบแพทย์แล้ว", detail: ["เชิญที่ห้องตรวจค่ะ"], done: false };
    case "waiting_cashier":
      return { head: "รับยาและชำระเงิน", detail: ["ที่เคาน์เตอร์ค่ะ"], done: false };
    case "done":
      return { head: "เสร็จสิ้นแล้ว", detail: ["ขอบคุณที่ใช้บริการคลินิกบ้านเด็กค่ะ 🙏"], done: true };
    default:
      return { head: "กำลังรอ", detail: aheadLine, done: false };
  }
}

export function buildQueueReply(token: string, s: QueueStatus, now = Date.now()) {
  const v = queueLines(s);
  const stale = s.found && (!s.updated_at || now - new Date(s.updated_at).getTime() > STALE_MS);
  const text = [
    s.found ? `คิวของคุณ: ${s.n}` : "",
    v.head,
    ...v.detail,
    stale && !v.done ? "⚠️ ข้อมูลอาจไม่เป็นปัจจุบัน (สัญญาณจากคลินิกขัดข้อง) — โปรดสอบถามเจ้าหน้าที่" : "",
    !v.done ? "กดปุ่มด้านล่างเพื่อเช็คคิวล่าสุดได้ตลอดค่ะ" : "",
  ].filter(Boolean).join("\n");
  if (v.done) return { type: "text" as const, text };
  return {
    type: "text" as const,
    text,
    quickReply: {
      items: [
        { type: "action", action: { type: "message", label: "🔄 เช็คคิวอีกครั้ง", text: `เช็คคิว #${token}` } },
        { type: "action", action: { type: "uri", label: "🔔 เปิดหน้าคิว", uri: `${env.emrPublicUrl}/q/${token}?openExternalBrowser=1` } },
      ],
    },
  };
}

export async function buildQueueStatusReply(token: string) {
  try {
    const { data, error } = await admin.schema("emr").rpc("phone_queue_status", { p_token: token });
    if (error) throw error;
    return buildQueueReply(token, (data ?? { found: false }) as QueueStatus);
  } catch (err) {
    console.error("buildQueueStatusReply failed", err);
    return { type: "text" as const, text: "ขออภัยค่ะ ตอนนี้เช็คคิวไม่ได้ชั่วคราว กรุณาสอบถามเจ้าหน้าที่ที่จุดลงทะเบียนค่ะ" };
  }
}
