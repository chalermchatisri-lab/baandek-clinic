import { Hono } from "hono";
import { env } from "../lib/env";
import { readDocument } from "../services/docOcr";

// POST /prereg/ocr — แบบ ค (Dr. Yai 10 Dec 2026): the EMR's public pre-registration form
// sends one resized photo; the answer fills the form for the parent to check. Nothing is
// stored and the picture is never logged.

export const prereg = new Hono();

const MAX_B64 = 6 * 1024 * 1024; // ~4.5 MB picture; the page sends ~1600 px JPEG
const PER_HOUR = 30;
const hits = new Map<string, number[]>();

function allowed(ip: string): boolean {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < 3_600_000);
  if (recent.length >= PER_HOUR) return false;
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) hits.clear();
  return true;
}

function cors(origin: string | undefined): Record<string, string> {
  const ok = origin === env.emrPublicUrl || origin?.startsWith("http://localhost") ? origin : env.emrPublicUrl;
  return {
    "Access-Control-Allow-Origin": ok ?? env.emrPublicUrl,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type",
    Vary: "Origin",
  };
}

prereg.options("/prereg/ocr", (c) => new Response(null, { status: 204, headers: cors(c.req.header("origin")) }));

prereg.post("/prereg/ocr", async (c) => {
  const headers = cors(c.req.header("origin"));
  const ip = c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ?? "?";
  if (!allowed(ip)) return c.json({ error: "อ่านรูปหลายครั้งแล้ว กรุณากรอกเอง หรือลองใหม่ภายหลัง" }, 429, headers);
  let body: { image?: string; mime?: string };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "รูปไม่ถูกต้อง" }, 400, headers);
  }
  const image = typeof body.image === "string" ? body.image.replace(/^data:[^,]+,/, "") : "";
  const mime = body.mime === "image/png" || body.mime === "image/webp" ? body.mime : "image/jpeg";
  if (!image || image.length > MAX_B64 || !/^[A-Za-z0-9+/=]+$/.test(image.slice(0, 200))) {
    return c.json({ error: "รูปใหญ่เกินไปหรือไม่ถูกต้อง" }, 400, headers);
  }
  try {
    const fields = await readDocument(image, mime);
    return c.json({ fields }, 200, headers);
  } catch (e) {
    console.error("prereg ocr failed:", (e as Error).message); // the message only, never the picture
    return c.json({ error: "อ่านรูปไม่สำเร็จ กรุณากรอกเอง" }, 502, headers);
  }
});
