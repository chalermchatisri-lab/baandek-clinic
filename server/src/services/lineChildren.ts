// แบบ ข (Yai อนุมัติ 20 Dec 2026): the LIFF booking form asks เคยมาแล้ว / มาครั้งแรก, takes the HN,
// and shows a parent the HN + QR card of the children the clinic already linked to their LINE
// account (emr.bridge_line_children, sent up by Doctor01). Web page only — no LINE message, no quota.
import qrcode from "qrcode-generator";
import { admin } from "../lib/supabase";

export type LinkedChild = {
  hn: string;
  prefix: string;
  first_name: string;
  last_name: string;
  nickname: string;
  card: string; // "bdk" + token — what the clinic's scanner reads
};

/** The QR as inline SVG (same payload the printed patient card carries). */
export function cardQrSvg(payload: string, cell = 6): string {
  const qr = qrcode(0, "M");
  qr.addData(payload);
  qr.make();
  return qr.createSvgTag({ cellSize: cell, margin: 2, scalable: true });
}

/** This LINE account's linked children; [] when none or the cloud side is not there yet. */
export async function childrenFor(lineUserId: string): Promise<LinkedChild[]> {
  const { data, error } = await admin.schema("emr").rpc("bridge_line_children_for", { p_line_user_id: lineUserId });
  if (error || !Array.isArray(data)) return [];
  return data as LinkedChild[];
}

export type BookingExtras = { visit_type: "returning" | "new" | null; hn: string | null; note: string | null };

/** What the form sent beyond the old fields; an old cached page sends none of it. */
export function parseBookingExtras(body: Record<string, unknown>): BookingExtras | { error: string; message: string } {
  const vt = body.visitType;
  const visit_type = vt === "returning" || vt === "new" ? vt : null;
  if (vt !== undefined && vt !== null && visit_type === null) return { error: "invalid_visit_type", message: "กรุณาเลือก เคยมาแล้ว หรือ มาครั้งแรก ค่ะ" };
  const rawHn = typeof body.hn === "string" ? body.hn.trim().toUpperCase() : "";
  if (rawHn && !/^[A-Z0-9-]{1,20}$/.test(rawHn)) return { error: "invalid_hn", message: "เลข HN ใส่ได้เฉพาะตัวเลขค่ะ" };
  const hn = visit_type === "new" ? null : rawHn || null;
  const rawNote = typeof body.note === "string" ? body.note.trim().replace(/\s+/g, " ") : "";
  return { visit_type, hn, note: rawNote ? rawNote.slice(0, 300) : null };
}

/** /r with the names as booked, so the pre-registration matches the booking at the desk. */
export function preregUrl(base: string, first: string, last: string, nick: string): string {
  const q = new URLSearchParams();
  if (first.trim()) q.set("fn", first.trim().slice(0, 60));
  if (last.trim()) q.set("ln", last.trim().slice(0, 60));
  if (nick.trim()) q.set("nn", nick.trim().replace(/^น้อง\s*/, "").slice(0, 30));
  const s = q.toString();
  return `${base.replace(/\/$/, "")}/r${s ? `?${s}` : ""}`;
}
