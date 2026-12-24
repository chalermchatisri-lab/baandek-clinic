import { Hono } from "hono";
import { admin } from "../lib/supabase";
import { env } from "../lib/env";
import { pushMessage } from "./line";
import {
  getActiveStockItems,
  buildStockAlertMessage,
  getExpiringEmergencyItems,
  buildEmergencyExpiryMessage,
} from "../services/stock";
import { publishPendingPosts } from "../services/facebook";
import { bangkokToday, buildDigestBills, buildDigestStock, claimToday, getDigest, isFresh } from "../services/morningDigest";
import { getRichMenuStats, isYyyyMmDd, todayUtc9 } from "../services/lineInsight";
import { sendStaffPay } from "../services/staffTime";
import { detailUrl, morningFlex, newDetailToken } from "../services/dailySummary";

// Internal, non-public routes — called by scheduled infrastructure (GitHub
// Actions cron), never by a browser or LINE. Guarded by a shared secret
// (INTERNAL_CRON_SECRET), not CORS/JWT — there is no end-user session here.
export const internalApi = new Hono();

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// The 8:00 stock alert is fired by pg_cron in the same Supabase project (GitHub's scheduled
// runs arrived 4–8 hours late). pg_cron sends x-cron-token, a random value made inside the
// database (public.internal_tokens) that only the database and this backend can read — no
// person ever copies it. Only the stock alert and the staff pay messages accept it.
let cronToken: { value: string; at: number } | null = null;
async function dbCronToken(): Promise<string> {
  if (cronToken && Date.now() - cronToken.at < 600_000) return cronToken.value;
  const { data } = await admin.from("internal_tokens").select("value").eq("key", "cron").maybeSingle();
  cronToken = { value: data?.value ?? "", at: Date.now() };
  return cronToken.value;
}

internalApi.use("/internal/*", async (c, next) => {
  const token = c.req.header("x-internal-token") ?? "";
  if (env.internalCronSecret && timingSafeEqual(token, env.internalCronSecret)) return next();
  const cron = c.req.header("x-cron-token") ?? "";
  if (cron && (c.req.path === "/internal/stock-alert-run" || c.req.path === "/internal/staff-pay-send")) {
    const expected = await dbCronToken();
    if (expected && timingSafeEqual(cron, expected)) return next();
  }
  return c.json({ ok: false, error: "unauthorized" }, 401);
});

async function config(key: string): Promise<string | null> {
  const { data } = await admin.from("clinic_config").select("value").eq("key", key).maybeSingle();
  return data?.value ?? null;
}

// ---- POST /internal/stock-alert-run ----
// Called once daily (~20:10 Bangkok, after the 20:00 .mdb sync) by
// .github/workflows/stock-alert-cron.yml. Sends a LINE push ONLY when there's
// at least one red/yellow item AND the dashboard toggle is on — a quiet day
// sends nothing, per spec (no noise when everything's green).
internalApi.post("/internal/stock-alert-run", async (c) => {
  const enabled = (await config("STOCK_ALERT_ENABLED")) === "true";
  if (!enabled) return c.json({ ok: true, skipped: "disabled" });

  const userId = await config("STOCK_ALERT_LINE_USERID");
  if (!userId) return c.json({ ok: true, skipped: "no_target_userid" });

  // 8:00 สรุปเช้า (23 Dec 2026): from the EMR digest when last night's upload came in —
  // EMR minimums, "reaching the minimum within 7 days", bills due in 1/3 days; otherwise the
  // old dashboard-threshold sections. One message a day (a retried cron call sends nothing).
  const today = bangkokToday();
  const digest = await getDigest();
  const sections = (
    isFresh(digest)
      ? [buildDigestStock(digest), buildDigestBills(digest, today)] // ยาฉุกเฉิน: 0 left / 7-day expiry, from the EMR
      : [buildStockAlertMessage(await getActiveStockItems()), buildEmergencyExpiryMessage(await getExpiringEmergencyItems())]
  ).filter((s): s is string => s !== null);
  if (sections.length === 0) return c.json({ ok: true, skipped: "all_green" });
  if (!(await claimToday(today))) return c.json({ ok: true, skipped: "already_sent_today" });
  // ข้อ 7 (24 Dec 2026): from the EMR digest the same content goes as a Flex card with a
  // "ดูละเอียด" link + quick-reply topics (คนไข้ · รายได้ · …), still one push a day.
  const flex = isFresh(digest)
    ? morningFlex(buildDigestStock(digest), buildDigestBills(digest, today), today, detailUrl(await newDetailToken(userId), "stock"))
    : null;
  const header = isFresh(digest) ? [`🦕 สรุปเช้านี้ · ${today.slice(8, 10).replace(/^0/, "")}/${today.slice(5, 7)}/${Number(today.slice(0, 4)) + 543}`] : [];
  const text = [...header, ...sections].join("\n\n");

  let sent = await pushMessage(userId, [flex ?? { type: "text", text }]);
  if (!sent && flex) sent = await pushMessage(userId, [{ type: "text", text }]); // a card LINE refuses → the old text
  return c.json({ ok: sent, sent });
});

// ---- GET /internal/richmenu-insight?from=yyyyMMdd&to=yyyyMMdd ----
// Read-only: rich menu impressions + clicks per button, and this month's LINE
// push quota. Our rich menu is created via the Messaging API, so LINE OA
// Manager can't show its stats. Called manually via
// .github/workflows/richmenu-insight.yml (workflow_dispatch). Default period:
// LINE cutover to the Render backend (2026-08-30) → today. Aggregate counts
// only — no user IDs.
internalApi.get("/internal/richmenu-insight", async (c) => {
  const from = c.req.query("from") ?? "20260830";
  const to = c.req.query("to") ?? todayUtc9();
  if (!isYyyyMmDd(from) || !isYyyyMmDd(to)) {
    return c.json({ ok: false, error: "from/to must be yyyyMMdd" }, 400);
  }
  try {
    const result = await getRichMenuStats(from, to);
    return c.json(result, result.ok ? 200 : 502);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("richmenu-insight failed:", message);
    return c.json({ ok: false, error: message }, 500);
  }
});

// ---- POST /internal/facebook-post-run ----
// Called every 15 minutes by .github/workflows/facebook-auto-post.yml.
// Picks up pending rows in `social_posts` (queued by Dino after Yai approves
// them in chat) and publishes each to the BAANDEK Facebook Page.
internalApi.post("/internal/facebook-post-run", async (c) => {
  try {
    const summary = await publishPendingPosts();

    if (summary.failed > 0) {
      console.warn(`facebook-post-run: ${summary.failed} post(s) failed`, summary.results.filter((r) => !r.ok));
    }

    return c.json(summary, 200);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("facebook-post-run failed:", message);
    return c.json({ error: message }, 500);
  }
});

// ---- POST /internal/staff-pay-send ----
// ลงเวลา จนท. (Dr. Yai 24 Dec 2026, EMR 0164): when หมอกัลยา approves a person's half-month
// round in the EMR, Doctor01 puts the summary in emr.bridge_time_pay; a database trigger calls
// this at once (and pg_cron once a morning as a retry). Each goes as a Push to that person only.
internalApi.post("/internal/staff-pay-send", async (c) => {
  try {
    const r = await sendStaffPay(pushMessage);
    return c.json({ ok: true, ...r });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("staff-pay-send failed:", message);
    return c.json({ ok: false, error: message }, 500);
  }
});
