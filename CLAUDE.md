# CLAUDE.md — BAANDEK Vaccine Bot

> Migration of บ้านเด็กคลินิก LINE+Messenger vaccine bot from Google Apps Script + Sheets
> to **Supabase + Hono (Bun) + React**. This file is the single source of truth for Claude Code.

## 🔩 Iron Rules
1. **MVP first.** Ship the smallest working slice. No speculative features.
2. **Data over code.** Vaccine logic lives in `vaccine_rules` / `vaccines` rows — never hardcode per-vaccine builders (the #1 bloat in the old system).
3. **Secrets in env only.** Never commit tokens. `SUPABASE_SERVICE_ROLE_KEY` is backend-only.
4. **RLS is not optional.** PII tables (`patients`, `appointments`, `leads`) have no anon policy. Backend uses service role; dashboard uses authenticated; landing uses anon read.
5. **Reply fast.** Webhook handlers must ack within LINE's window. Do heavy work after ack; never block the reply.
6. **One helper, one place.** No `mb`/`vr` prefixed duplicates. Shared utils go in `server/src/lib`.
7. **Tests separate.** No `testXxx()` functions in production modules. Use Vitest under `*.test.ts`.
8. **ETL never drops silently.** `on conflict do nothing` can hide data loss when merging sheets (config keys, vaccine dose rows). Conflicting values MUST be preserved under a suffixed key and logged in `dq_report.txt`. Known collapses: config PHONE/ADDRESS/WEBSITE (→ `*_LINKS`), vaccines TETRA/PCV14 (per-dose Recommendation/Warning — dose 1 kept). Re-check dq_report after every re-seed.
9. **Checkpoint every green step** (see below).

## 🧱 Stack
- **DB:** Supabase (Postgres 15 + RLS + Storage)
- **Backend:** Bun + Hono → Render (Docker)
- **Dashboard:** React + Vite + TypeScript → Vercel
- **Bot channels:** LINE Messaging API, Facebook Messenger
- **AI:** Gemini (`GEMINI_MODEL`) — intent fallback only

## 📁 Structure
```
db/        schema.sql, seed.sql  (source of truth for DB)
server/    Hono API + webhooks + services
web/       React dashboard (CRUD)
etl/       one-off Sheets->Supabase importer
```

## 🤖 Sub-agents (call in order)
- `pm` — break requirement into tasks, update TASKS.md
- `backend` — Hono routes, Supabase queries, webhook logic
- `frontend` — React dashboard components
- `reviewer` — RLS check, no leaked secrets, DoD pass
> Preferred prompt: "[requirement] เอาแค่ MVP / ให้ pm วางแผนและเรียก sub agent ตามลำดับงาน"

## ✅ Definition of Done
- [ ] Types check (`bun run typecheck`), no `any` in new code
- [ ] RLS verified for any new table (anon cannot read PII)
- [ ] No secret in diff
- [ ] Webhook path replies < 1s locally
- [ ] Vitest green for changed logic
- [ ] TASKS.md updated + function inventory updated

## 🔁 Checkpoint commands
```bash
git add -A && git commit -m "checkpoint: <what changed>"   # after each green step
git push
```

## 🗂️ Function Inventory (living — update as you go)
### server/src/services/intent.ts
- `detectIntent(text)` — alias-table lookup + keyword fast-path, Gemini fallback
### server/src/services/vaccine.ts
- `buildVaccineAdvice(group, ageMonths)` — data-driven from vaccine_rules (replaces 14 Demo builders)
### server/src/lib/supabase.ts
- `admin` — service-role client (backend)
### server/src/lib/humanHandoff.ts
- `markHumanHandling(channel, userId)` / `isHumanHandling(channel, userId)` — 30-min mute
  when Messenger `message_echoes` shows a staff member typing via Page Inbox (no app_id)
### server/src/services/lineInsight.ts
- `getRichMenuStats(from, to)` — read-only: rich menu impressions + clicks per button
  (Messaging API rich menus don't show in OA Manager) + monthly push quota/usage
### server/src/services/calendar.ts
- `buildCalendarFlex(appts)` — "📅 เพิ่มลงปฏิทินมือถือ" card appended to LINE phone-lookup
  replies (free Reply, no Push quota); `buildIcs()` (reminders −2d/−1d), `googleCalendarUrl()`
### server/src/services/facebook.ts
- `publishPendingPosts()` — `social_posts` queue → FB. `image_urls` (2+) = one multi-photo post
  (photos uploaded unpublished, then /feed with attached_media); `image_url` = single photo
### assets/social/
- Public images for FB posts, served via raw.githubusercontent.com (repo is public)
### server/src/services/reply.ts — LINE OA ↔ EMR (2026-12-10, approved by Yai 24 Nov: 3 points only)
- `buildMilkLinkReply(userId)` — "เบิกนม" from an approved staff LINE account → card with balance +
  30-min link `${EMR_PUBLIC_URL}/m?t=…` (emr.bridge_milk_token); anyone else falls through as before
- News carousel: fixed card "📝 ผู้ป่วยใหม่ · ลงทะเบียนผู้ป่วยใหม่ล่วงหน้า" → `${EMR_PUBLIC_URL}/r` (hero = assets/menu/menu_hero_news_prereg.jpg via raw.githubusercontent.com)
- BOOKING_MENU card: 3rd button "📝 ลงทะเบียนผู้ป่วยใหม่" → `${EMR_PUBLIC_URL}/r`
- routes/booking.ts confirmation Flex: footer button "มาครั้งแรก? ลงทะเบียนล่วงหน้า" → `${EMR_PUBLIC_URL}/r`
- `EMR_PUBLIC_URL` env (default https://baandek-emr.pages.dev)
### server/src/routes/prereg.ts + services/docOcr.ts (2026-12-10, แบบ ค approved by Yai)
- POST /prereg/ocr — photo of birth certificate / ID card / house registration (base64 JPEG ≤6 MB) from
  the EMR pre-registration form → Gemini (`readDocument`) → JSON fields for the parent to check.
  Never stored or logged; CORS = EMR_PUBLIC_URL; 30/hour per IP. `validThaiId`, `cleanFields`
  Models in order (GEMINI_MODELS, default gemini-3.5-flash-lite,gemini-3.5-flash,gemini-3.8-flash): 404/429/5xx/timeout → next.
  Key in x-goog-api-key header. Chat intent fallback to Gemini only with GEMINI_INTENT=on (11 Dec 2026)
### server/src/services/phoneQueue.ts — ถามคิวผ่าน LINE (2026-12-11, approved by Yai)
- "📱 ติดตามคิว #<token>" (prefilled by the EMR register QR, line.me/R/oaMessage) / "เช็คคิว #<token>"
  (quick reply) → `buildQueueStatusReply` → emr.phone_queue_status (read-only, no names; grant 0115).
  Reply only = free, no Push quota. LINE only; not on the rich menu. Quick reply: ask again + /q page
### server/src/lib/childKey.ts — กันจองซ้ำ LINE (2026-12-13, approved by Yai)
- `childKey(name)` — name+surname without prefix/nickname; POST /liff/api/book returns 409 `already_booked`
  when the same LINE account already has a confirmed booking for that child that day (siblings still OK)
### server/src/lib/lineAuth.ts + routes/booking.ts — ยกเลิกจองของฉัน (2026-12-13, approved by Yai)
- LIFF /liff/book shows "📋 การจองของฉัน" (own coming confirmed bookings) with "ยกเลิก" → status 'cancelled'
  (frees the slot; EMR desk list hides it, EMR 0125). POST /liff/api/my-bookings, /liff/api/cancel take the LIFF
  access token, never a bare userId: `lineUserFromAccessToken` (LINE verify, client_id = LIFF_ID before "-").
  already_booked message now says: cancel the old one first, then book again (like KWH dental)
### server/src/services/lineChildren.ts + routes/booking.ts — แบบ ข (2026-12-20, approved by Yai)
- LIFF form asks เคยมาแล้ว / มาครั้งแรก (required), HN (optional), ข้อความถึงคลินิก → bookings.visit_type/hn/note
  (db/2026-12-20_bookings_visit_hn_note.sql; written only when sent, so old cached pages still book)
- "🔎 จำ HN ไม่ได้?" → POST /liff/api/my-children (LIFF token verified) → emr.bridge_line_children_for:
  only children the desk linked to this LINE account (Doctor01 sends them up). Sheet over the form:
  ใช้เลขนี้ (fills names + HN) · 📇 บัตร QR (`cardQrSvg`, same "bdk"+token as the printed card) · ✕ ปิด
- มาครั้งแรก: after booking a green "📝 ลงทะเบียนประวัติล่วงหน้าเลย" → `preregUrl` = /r?fn=&ln=&nn= (names prefilled);
  Flex footer the same; เคยมาแล้ว → no prereg button. Web page only, no LINE quota
### server/src/services/morningDigest.ts — สรุปเช้า 8:00 ถึงหมอกัลยา (2026-12-23, approved by Yai)
- EMR (Doctor01) uploads `public.emr_stock_digest` with its 20:00 stock sync (`sync_emr_digest`, service role).
  `/internal/stock-alert-run` builds 📦 จะถึงขั้นต่ำใน 7 วัน (30-day rate, an estimate) · 🔴 ต่ำกว่าขั้นต่ำ ·
  💰 บิล 1/3 วันก่อนรอบเก็บ (DKSH/ซิลลิคฟาร์ม่า = ศุกร์สุดท้ายของเดือน, one line) + ยา Emergency; falls back to the
  old dashboard sections when the digest is >40 h old. Once per Bangkok day (`stock_alert_claim_day`).
- Fired by Supabase pg_cron 01:00 + 01:10 UTC (x-cron-token from `public.internal_tokens`, made in the DB); the
  GitHub schedule (4–8 h late) was removed — workflow_dispatch kept for manual runs
- `public.appointment_search_rows(p_token)` — jsonb array for the Apps Script "BAANDEK Appointment Search"
  (token in its Script Properties, only the SHA-256 here)
### server/src/services/staffTime.ts + routes/staffLeave.ts — ลงเวลา + แจ้งลา จนท. (2026-12-24, approved by Yai)
- Only LINE accounts tied to a staff member (EMR 0164, cloud emr.bridge_time_*); others fall through.
  "🕘 ลงเวลา #code" (QR on the EMR ลงเวลา page, 5-min codes) → `bridge_time_checkin` · "ลงทะเบียน จนท. 123456" (also จท/เจ้าหน้าที่, Thai digits; not 6 digits → hint, no try) →
  `bridge_time_link` · "ลา …" → `parseLeaveText`/`resolveLeave` → `bridge_time_leave_set` (unclear → quick reply /
  tick form) · "ยกเลิกลา …" → confirm → cancel (until the period starts). All Reply = free.
- GET /staff/leave?t= (30-min token, `bridge_time_form_token`) + POST /staff/api/leave-ctx, /staff/api/leave-set
- POST /internal/staff-pay-send (x-cron-token): approved pay summaries → Push to that person (6/month).
  Fired by a trigger on emr.bridge_time_pay + pg_cron 'staff-pay-retry' 01:20 UTC (db/2026-12-24_staff_pay.sql)
### server/src/services/dailySummary.ts + routes/summary.ts — คำสั่ง "สรุป" (2026-12-25, approved by Yai 24 Dec, ข้อ 7)
- Only หมอใหญ่ + หมอกัลยา (`isViewer`: public.summary_viewers or clinic_config STOCK_ALERT_LINE_USERID); others fall through.
  "สรุป" → ภาพรวม Flex · "สรุป คนไข้/รายได้/วัคซีน/นัด/จนท/สต็อก" → topic card (yesterday or last open day, vs same weekday
  last week, month-to-date) + quick-reply topics + "ดูละเอียด" → /summary?t= (30-min public.summary_tokens; tabs, 7/30-day SVG bars)
- "ลงทะเบียนสรุป 123456" → `summary_link` (code from `select public.summary_link_code_new('label')` in the SQL Editor; 5 tries/day)
- EMR sends `public.sync_emr_daily` (35 days, numbers only) with its 20:00 stock sync; db/2026-12-25_daily_summary.sql
- 8:00 stock message for Kallaya is now a Flex card (`morningFlex`) + quick replies; LINE refuses it → old text. All else Reply = free
### server/src/routes/
- `public.ts` — GET /public/appointment-ics/:id (iPhone .ics) + /public/appointment-gcal/:id
  (302 → Google Calendar; exists because LINE caps URIs at 1000 chars). UUID-only, future appts only
- `internal.ts` — GET /internal/richmenu-insight (manual via `.github/workflows/richmenu-insight.yml`)
- `line.ts` — POST /webhook/line
- `messenger.ts` — GET+POST /webhook/messenger
- `health.ts` — GET /health
