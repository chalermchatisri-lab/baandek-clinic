import { Hono } from "hono";
import { childKey } from "../lib/childKey";
import { bangkokToday, liffChannelId, lineUserFromAccessToken } from "../lib/lineAuth";
import { admin } from "../lib/supabase";
import { env } from "../lib/env";

export const booking = new Hono();

// ---- Slot definitions (Sat 5 slots, Sun 3 slots — matches the old system) ----
const SLOT_TIMES: Record<number, string[]> = {
  6: ["09:15", "10:00", "11:00", "13:00", "14:00"], // Saturday
  0: ["09:15", "10:00", "11:00"], // Sunday
};
const BOOKABLE_DAYS_AHEAD = 60;

function toYMD(d: Date): string {
  return d.toISOString().slice(0, 10);
}

// ---- Thai date: "2026-08-22" -> "วันเสาร์ที่ 22 สิงหาคม 2569" ----
const TH_DAYS = ["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์"];
const TH_MONTHS = [
  "มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน",
  "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม",
];
function thaiDate(ymd: string): string {
  const d = new Date(ymd + "T00:00:00");
  return `วัน${TH_DAYS[d.getDay()]}ที่ ${d.getDate()} ${TH_MONTHS[d.getMonth()]} ${d.getFullYear() + 543}`;
}

// ---- Flex confirmation card (matches the old system's design) ----
function buildBookingFlex(p: { childName: string; date: string; time: string; reason: string }) {
  const dateThai = thaiDate(p.date);
  const row = (label: string, value: string) => ({
    type: "box",
    layout: "baseline",
    spacing: "sm",
    contents: [
      { type: "text", text: label, color: "#8C8C8C", size: "sm", flex: 2 },
      { type: "text", text: value, wrap: true, color: "#134E4A", size: "sm", weight: "bold", flex: 5 },
    ],
  });
  return {
    type: "flex",
    altText: `✅ จองคิวสำเร็จ ${p.childName} ${dateThai} ${p.time} น.`,
    contents: {
      type: "bubble",
      header: {
        type: "box",
        layout: "vertical",
        paddingAll: "16px",
        backgroundColor: "#12B886",
        contents: [
          { type: "text", text: "✅ จองคิวสำเร็จ", color: "#FFFFFF", weight: "bold", size: "lg" },
        ],
      },
      body: {
        type: "box",
        layout: "vertical",
        spacing: "md",
        contents: [
          row("ชื่อเด็ก", p.childName),
          row("วันที่", dateThai),
          row("เวลา", `${p.time} น.`),
          row("เหตุผล", p.reason),
          { type: "separator", margin: "lg" },
          {
            type: "text",
            margin: "lg",
            wrap: true,
            size: "sm",
            weight: "bold",
            color: "#C2410C",
            text: "กรุณามาถึงคลินิกก่อนนัดหมาย 15 นาที กรณีมาเกินเวลานัดหมาย ถือว่าสละสิทธิ์คิวนั้นค่ะ",
          },
          {
            type: "text",
            margin: "md",
            wrap: true,
            size: "xs",
            color: "#8C8C8C",
            text: "กรุณาบันทึกภาพหน้าจอนี้ไว้เป็นหลักฐานค่ะ",
          },
        ],
      },
      // 2026-12-10 (H1, อนุมัติ 24 พ.ย.): เด็กที่มาครั้งแรก กรอกประวัติล่วงหน้าได้เลย
      footer: {
        type: "box",
        layout: "vertical",
        contents: [
          {
            type: "button",
            style: "secondary",
            height: "sm",
            action: { type: "uri", label: "มาครั้งแรก? ลงทะเบียนล่วงหน้า", uri: `${env.emrPublicUrl}/r` },
          },
        ],
      },
    },
  };
}

// ---- GET /liff/book — serves the booking form (LIFF page) ----
booking.get("/liff/book", (c) => {
  const liffId = env.liffId;
  return c.html(`<!doctype html>
<html lang="th">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>จองคิว - บ้านเด็กคลินิก</title>
<script charset="utf-8" src="https://static.line-scdn.net/liff/edge/2/sdk.js"></script>
<style>
  body { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; background:#f0faf7; margin:0; padding:16px; color:#134e4a; }
  h1 { font-size:18px; color:#0f766e; }
  .card { background:#fff; border-radius:12px; padding:16px; margin-bottom:12px; box-shadow:0 1px 3px rgba(0,0,0,.08); }
  label { display:block; font-size:14px; margin:10px 0 4px; font-weight:600; }
  input, select { width:100%; padding:10px; border:1px solid #ccc; border-radius:8px; font-size:16px; box-sizing:border-box; }
  .dates-wrap { position:relative; }
  .dates { display:flex; flex-direction:column; gap:8px; padding:4px; max-height:264px; overflow-y:auto; border:1px solid #e0f0ec; border-radius:10px; background:#fafffe; }
  .dates-wrap.faded::after { content:""; position:absolute; left:1px; right:1px; bottom:1px; height:36px; border-radius:0 0 10px 10px; background:linear-gradient(to bottom, rgba(250,255,254,0), rgba(240,250,247,0.95)); pointer-events:none; }
  .scroll-hint { display:inline-flex; align-items:center; gap:6px; font-size:13px; font-weight:700; color:#0f766e; background:#d1faf1; border:1px solid #5eead4; border-radius:999px; padding:5px 12px; margin:2px 0 8px; }
  .scroll-hint .arrow { display:inline-block; animation:bob 1s ease-in-out infinite; }
  @keyframes bob { 0%,100%{ transform:translateY(0); } 50%{ transform:translateY(3px); } }
  @media (prefers-reduced-motion: reduce){ .scroll-hint .arrow{ animation:none; } }
  .date-btn, .time-btn { padding:10px 14px; border-radius:8px; border:1px solid #14b8a6; background:#fff; color:#0f766e; white-space:nowrap; cursor:pointer; font-size:15px; }
  .date-btn { width:100%; text-align:center; font-weight:600; }
  .date-btn.active, .time-btn.active { background:#14b8a6; color:#fff; }
  .times { display:flex; flex-wrap:wrap; gap:8px; margin-top:8px; }
  button.submit { width:100%; padding:14px; background:#0f766e; color:#fff; border:none; border-radius:10px; font-size:16px; margin-top:16px; }
  button.submit:disabled { background:#9ca3af; }
  #status { margin-top:12px; font-size:14px; }
  .mine-row { display:flex; justify-content:space-between; align-items:center; gap:8px; padding:8px 0; border-bottom:1px solid #e0f0ec; font-size:14px; }
  .mine-row:last-child { border-bottom:none; }
  .cancel-btn { padding:8px 12px; border-radius:8px; border:1px solid #dc2626; background:#fff; color:#dc2626; font-size:14px; white-space:nowrap; }
  .cancel-btn:disabled { opacity:.5; }
  .hint { font-size:12px; color:#6b7280; margin-top:6px; }
</style>
</head>
<body>
  <h1>🦕 จองคิว บ้านเด็กคลินิก</h1>
  <div class="card" id="mineCard" style="display:none">
    <label>📋 การจองของฉัน</label>
    <div id="mine"></div>
    <div class="hint">จองผิด หรืออยากเปลี่ยนเวลา: กด "ยกเลิก" อันเดิมก่อน แล้วจองใหม่ด้านล่างค่ะ</div>
  </div>
  <div class="card">
    <label>เลือกวันที่</label>
    <div class="scroll-hint" id="scrollHint"><span class="arrow">↓</span> เลื่อนดูวันที่เพิ่มเติม</div>
    <div class="dates-wrap"><div class="dates" id="dates">กำลังโหลด...</div></div>
    <label>เลือกเวลา</label>
    <div class="times" id="times"></div>
  </div>
  <div class="card">
    <label>ชื่อเด็ก (ไม่ต้องใส่ ด.ช./ด.ญ.)</label>
    <input id="firstName" placeholder="ชื่อจริง เช่น ภูผา" />
    <label>นามสกุล</label>
    <input id="lastName" placeholder="นามสกุล เช่น ใจดี" />
    <label>ชื่อเล่น (ถ้ามี)</label>
    <input id="nickName" placeholder="เช่น ภู" />
    <label>เหตุผล</label>
    <select id="reason">
      <option value="รับวัคซีน">รับวัคซีน</option>
      <option value="ไม่สบาย">ไม่สบาย</option>
    </select>
    <button class="submit" id="submitBtn" disabled>ยืนยันการจอง</button>
    <div id="status"></div>
  </div>

<script>
const LIFF_ID = ${JSON.stringify(liffId)};
let slotsData = [];
let selectedDate = null;
let selectedTime = null;

// วันที่ไทยแบบสั้น: "2026-08-22" -> "เสาร์ 22 ส.ค. 2569"
const TH_DAYS = ['อาทิตย์','จันทร์','อังคาร','พุธ','พฤหัสบดี','ศุกร์','เสาร์'];
const TH_MON = ['ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.'];
function thaiDateShort(ymd) {
  const d = new Date(ymd + 'T00:00:00');
  return TH_DAYS[d.getDay()] + ' ' + d.getDate() + ' ' + TH_MON[d.getMonth()] + ' ' + (d.getFullYear() + 543);
}

function renderDates() {
  const el = document.getElementById('dates');
  if (slotsData.length === 0) { el.textContent = 'ไม่มีวันว่างในช่วงนี้ค่ะ'; updateScrollHint(); return; }
  el.innerHTML = '';
  slotsData.forEach(d => {
    const btn = document.createElement('button');
    btn.className = 'date-btn';
    btn.textContent = thaiDateShort(d.date);
    btn.onclick = () => { selectedDate = d.date; selectedTime = null; renderDates(); renderTimes(); updateSubmit(); };
    if (d.date === selectedDate) btn.classList.add('active');
    el.appendChild(btn);
  });
  updateScrollHint();
}

// โชว์ hint + เงา เฉพาะตอนที่ยังเลื่อนลงได้
function updateScrollHint() {
  const box = document.getElementById('dates');
  const hint = document.getElementById('scrollHint');
  const wrap = box.parentElement;
  const canScroll = box.scrollHeight > box.clientHeight + 4;
  const atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 4;
  const show = canScroll && !atBottom;
  if (hint) hint.style.display = show ? 'inline-flex' : 'none';
  if (wrap) wrap.classList.toggle('faded', show);
}
document.getElementById('dates').addEventListener('scroll', updateScrollHint);

function renderTimes() {
  const el = document.getElementById('times');
  el.innerHTML = '';
  const day = slotsData.find(d => d.date === selectedDate);
  if (!day) return;
  day.times.forEach(t => {
    const btn = document.createElement('button');
    btn.className = 'time-btn';
    btn.textContent = t;
    btn.onclick = () => { selectedTime = t; renderTimes(); updateSubmit(); };
    if (t === selectedTime) btn.classList.add('active');
    el.appendChild(btn);
  });
}

// ชื่อ + นามสกุล แยกช่อง (Dr. Yai, 12 Dec 2026): the clinic finds the right child by
// name AND surname instead of every child sharing a first name.
const val = (id) => document.getElementById(id).value.trim().replace(/\\s+/g, ' ');
function childNameText() {
  const first = val('firstName').replace(/^(ด\\.ช\\.|ด\\.ญ\\.|เด็กชาย|เด็กหญิง|น้อง)\\s*/, '');
  const nick = val('nickName').replace(/^น้อง\\s*/, '');
  return first + ' ' + val('lastName') + (nick ? ' น้อง' + nick : '');
}
function updateSubmit() {
  document.getElementById('submitBtn').disabled = !(selectedDate && selectedTime && val('firstName') && val('lastName'));
}
['firstName', 'lastName', 'nickName'].forEach((id) => document.getElementById(id).addEventListener('input', updateSubmit));

// ยกเลิกจองของฉัน (Dr. Yai 13 Dec 2026): like the KWH dental system — a parent who booked the
// wrong day/time cancels the old booking here first, then books again. No chat to the clinic.
async function loadMine() {
  try {
    const res = await fetch('/liff/api/my-bookings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accessToken: liff.getAccessToken() }),
    });
    const data = await res.json();
    const list = res.ok ? (data.bookings || []) : [];
    const card = document.getElementById('mineCard');
    const el = document.getElementById('mine');
    card.style.display = list.length ? 'block' : 'none';
    el.innerHTML = '';
    list.forEach((b) => {
      const row = document.createElement('div');
      row.className = 'mine-row';
      const text = document.createElement('div');
      text.textContent = b.child_name + ' · ' + thaiDateShort(b.booking_date) + ' ' + b.booking_time + ' น. · ' + b.reason;
      const btn = document.createElement('button');
      btn.className = 'cancel-btn';
      btn.textContent = 'ยกเลิก';
      btn.onclick = () => cancelMine(b, btn);
      row.appendChild(text);
      row.appendChild(btn);
      el.appendChild(row);
    });
  } catch (e) { /* the booking form still works */ }
}

async function cancelMine(b, btn) {
  const what = b.child_name + ' ' + thaiDateShort(b.booking_date) + ' ' + b.booking_time + ' น.';
  if (!confirm('ยืนยันยกเลิกการจอง\\n' + what + ' ?')) return;
  btn.disabled = true;
  const statusEl = document.getElementById('status');
  try {
    const res = await fetch('/liff/api/cancel', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accessToken: liff.getAccessToken(), id: b.id }),
    });
    const data = await res.json();
    if (!res.ok) { alert(data.message || 'ยกเลิกไม่สำเร็จ กรุณาลองใหม่ค่ะ'); btn.disabled = false; return; }
    statusEl.textContent = '✅ ยกเลิกการจอง ' + what + ' แล้วค่ะ จองใหม่ได้ด้านล่าง';
    if (liff.isInClient()) {
      try { await liff.sendMessages([{ type: 'text', text: '❌ ยกเลิกการจอง\\n' + what }]); } catch (e) {}
    }
    await loadMine();
    await loadSlots();
  } catch (e) {
    alert('เกิดข้อผิดพลาด กรุณาลองใหม่ค่ะ');
    btn.disabled = false;
  }
}

async function loadSlots() {
  const res = await fetch('/liff/api/slots');
  const data = await res.json();
  slotsData = data.dates || [];
  renderDates();
}

async function submitBooking() {
  const btn = document.getElementById('submitBtn');
  const statusEl = document.getElementById('status');
  btn.disabled = true;
  statusEl.textContent = 'กำลังจอง...';
  try {
    const profile = await liff.getProfile();
    const res = await fetch('/liff/api/book', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        lineUserId: profile.userId,
        childName: childNameText(),
        date: selectedDate,
        time: selectedTime,
        reason: document.getElementById('reason').value,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      statusEl.textContent = data.message || 'จองไม่สำเร็จ กรุณาลองใหม่ค่ะ';
      btn.disabled = false;
      if (data.error === 'slot_taken') loadSlots();
      if (data.error === 'already_booked') loadMine();
      return;
    }
    statusEl.textContent = 'จองสำเร็จ! กำลังส่งข้อความยืนยัน...';
    if (liff.isInClient()) {
      await liff.sendMessages([data.confirmationFlex || { type: 'text', text: data.confirmationText }]);
    }
    setTimeout(() => liff.closeWindow(), 1200);
  } catch (e) {
    statusEl.textContent = 'เกิดข้อผิดพลาด กรุณาลองใหม่ค่ะ';
    btn.disabled = false;
  }
}
document.getElementById('submitBtn').addEventListener('click', submitBooking);

liff.init({ liffId: LIFF_ID }).then(() => {
  if (!liff.isLoggedIn()) { liff.login(); return; }
  loadSlots();
  loadMine();
}).catch(err => {
  document.getElementById('status').textContent = 'เปิดหน้านี้ผ่านแอป LINE ค่ะ';
});
</script>
</body>
</html>`);
});

// ---- ยกเลิกจองของฉัน (Dr. Yai 13 Dec 2026) — the parent's own coming bookings ----
async function liffUser(c: { req: { json: () => Promise<unknown> } }): Promise<{ uid: string | null; body: Record<string, unknown> }> {
  const body = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const uid = await lineUserFromAccessToken(body.accessToken, liffChannelId(env.liffId));
  return { uid, body };
}

booking.post("/liff/api/my-bookings", async (c) => {
  const { uid } = await liffUser(c);
  if (!uid) return c.json({ error: "not_line", message: "กรุณาเปิดหน้านี้ผ่านแอป LINE ค่ะ" }, 401);
  const { data, error } = await admin
    .from("bookings")
    .select("id, child_name, booking_date, booking_time, reason")
    .eq("line_user_id", uid)
    .eq("status", "confirmed")
    .gte("booking_date", bangkokToday())
    .order("booking_date")
    .order("booking_time");
  if (error) return c.json({ error: error.message }, 500);
  return c.json({ bookings: data ?? [] });
});

booking.post("/liff/api/cancel", async (c) => {
  const { uid, body } = await liffUser(c);
  if (!uid) return c.json({ error: "not_line", message: "กรุณาเปิดหน้านี้ผ่านแอป LINE ค่ะ" }, 401);
  const id = typeof body.id === "string" && /^[0-9a-f-]{36}$/i.test(body.id) ? body.id : null;
  if (!id) return c.json({ error: "invalid_id" }, 400);
  // Only this LINE account's own, still-confirmed booking from today on — a past day stays as it was.
  const { data, error } = await admin
    .from("bookings")
    .update({ status: "cancelled" })
    .eq("id", id)
    .eq("line_user_id", uid)
    .eq("status", "confirmed")
    .gte("booking_date", bangkokToday())
    .select("id");
  if (error) return c.json({ error: error.message }, 500);
  if (!data || data.length === 0) {
    return c.json({ error: "not_found", message: "ไม่พบการจองนี้ หรือยกเลิกไปแล้วค่ะ" }, 404);
  }
  return c.json({ ok: true });
});

// ---- GET /liff/api/slots ----
booking.get("/liff/api/slots", async (c) => {
  const today = new Date();
  const rangeEnd = new Date(today);
  rangeEnd.setDate(rangeEnd.getDate() + BOOKABLE_DAYS_AHEAD);

  const { data: closures, error: closuresErr } = await admin
    .from("closures")
    .select("start_date, end_date, closure_type")
    .eq("active", true)
    .eq("closure_type", "CLOSE_ALL")
    .lte("start_date", toYMD(rangeEnd))
    .gte("end_date", toYMD(today));
  if (closuresErr) return c.json({ error: closuresErr.message }, 500);

  const closedDates = new Set<string>();
  for (const cl of closures ?? []) {
    const d = new Date(cl.start_date);
    const end = new Date(cl.end_date);
    while (d <= end) {
      closedDates.add(toYMD(d));
      d.setDate(d.getDate() + 1);
    }
  }

  const { data: existing, error: bookedErr } = await admin
    .from("bookings")
    .select("booking_date, booking_time")
    .eq("status", "confirmed")
    .gte("booking_date", toYMD(today))
    .lte("booking_date", toYMD(rangeEnd));
  if (bookedErr) return c.json({ error: bookedErr.message }, 500);

  const bookedSet = new Set((existing ?? []).map((b) => `${b.booking_date}|${b.booking_time}`));

  const now = new Date();
  const result: { date: string; times: string[] }[] = [];
  for (let d = new Date(today); d <= rangeEnd; d.setDate(d.getDate() + 1)) {
    const dow = d.getDay();
    const times = SLOT_TIMES[dow];
    if (!times) continue;

    const ymd = toYMD(d);
    if (closedDates.has(ymd)) continue;

    const isToday = ymd === toYMD(now);
    const available = times.filter((t) => {
      if (bookedSet.has(`${ymd}|${t}`)) return false;
      if (isToday) {
        const parts = t.split(":").map(Number);
        const h = parts[0] ?? 0;
        const m = parts[1] ?? 0;
        const slotTime = new Date(now);
        slotTime.setHours(h, m, 0, 0);
        if (slotTime <= now) return false;
      }
      return true;
    });

    if (available.length > 0) result.push({ date: ymd, times: available });
  }

  return c.json({ dates: result });
});

// ---- POST /liff/api/book ----
booking.post("/liff/api/book", async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body) return c.json({ error: "invalid_json" }, 400);

  const { lineUserId, childName, date, time, reason } = body as {
    lineUserId?: string;
    childName?: string;
    date?: string;
    time?: string;
    reason?: string;
  };

  if (!lineUserId || typeof lineUserId !== "string") {
    return c.json({ error: "missing_line_user_id" }, 400);
  }
  if (!childName || typeof childName !== "string" || childName.trim().length === 0) {
    return c.json({ error: "missing_child_name" }, 400);
  }
  // ชื่อ + นามสกุล (12 Dec 2026): at least two words, so the desk can match the surname.
  if (childName.trim().split(/\s+/).length < 2) {
    return c.json({ error: "missing_last_name", message: "กรุณาใส่ทั้งชื่อและนามสกุลของเด็กค่ะ" }, 400);
  }
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return c.json({ error: "invalid_date" }, 400);
  }
  if (!time || !/^\d{2}:\d{2}$/.test(time)) {
    return c.json({ error: "invalid_time" }, 400);
  }
  if (reason !== "รับวัคซีน" && reason !== "ไม่สบาย") {
    return c.json({ error: "invalid_reason" }, 400);
  }

  const bookingDate = new Date(date);
  const dow = bookingDate.getDay() as number;
  const validTimes: string[] | undefined = SLOT_TIMES[dow];
  if (!validTimes || !validTimes.includes(time)) {
    return c.json({ error: "slot_not_offered_that_day" }, 400);
  }

  const { data: closures, error: closuresErr } = await admin
    .from("closures")
    .select("start_date, end_date")
    .eq("active", true)
    .eq("closure_type", "CLOSE_ALL")
    .lte("start_date", date)
    .gte("end_date", date);
  if (closuresErr) return c.json({ error: closuresErr.message }, 500);
  if ((closures ?? []).length > 0) {
    return c.json({ error: "date_closed", message: "วันที่เลือกเป็นวันหยุดของคลินิกค่ะ" }, 400);
  }

  // กันจองซ้ำ: this LINE account already booked this child on this day → say when, don't book.
  const { data: sameDay, error: sameDayErr } = await admin
    .from("bookings")
    .select("child_name, booking_time")
    .eq("line_user_id", lineUserId)
    .eq("booking_date", date)
    .eq("status", "confirmed");
  if (sameDayErr) return c.json({ error: sameDayErr.message }, 500);
  const dup = (sameDay ?? []).find((b) => childKey(b.child_name) === childKey(childName));
  if (dup) {
    return c.json(
      {
        error: "already_booked",
        message: `น้องมีจองในวันนี้แล้ว เวลา ${dup.booking_time} น. ค่ะ จองซ้ำวันเดียวกันไม่ได้ ถ้าต้องการเปลี่ยนเวลา กด "ยกเลิก" การจองเดิมด้านบนก่อน แล้วจองใหม่ค่ะ`,
      },
      409
    );
  }

  const { data: inserted, error: insertErr } = await admin
    .from("bookings")
    .insert({
      line_user_id: lineUserId,
      child_name: childName.trim(),
      booking_date: date,
      booking_time: time,
      reason,
      status: "confirmed",
    })
    .select()
    .single();

  if (insertErr) {
    if ((insertErr as any).code === "23505") {
      return c.json(
        { error: "slot_taken", message: "ขออภัยค่ะ ช่วงเวลานี้เพิ่งถูกจองไปแล้ว กรุณาเลือกเวลาอื่น" },
        409
      );
    }
    return c.json({ error: insertErr.message }, 500);
  }

  return c.json({
    ok: true,
    booking: inserted,
    confirmationText:
      `✅ จองคิวสำเร็จ\n` +
      `เด็ก: ${inserted.child_name}\n` +
      `วันที่: ${inserted.booking_date}  เวลา: ${inserted.booking_time}\n` +
      `เหตุผล: ${inserted.reason}\n\n` +
      `กรุณามาถึงคลินิกก่อนนัดหมาย 15 นาที กรณีมาเกินเวลานัดหมาย ถือว่าสละสิทธิ์คิวนั้นค่ะ\n` +
      `กรุณาแคปหน้าจอนี้ไว้เป็นหลักฐานค่ะ`,
    confirmationFlex: buildBookingFlex({
      childName: inserted.child_name,
      date: inserted.booking_date,
      time: inserted.booking_time,
      reason: inserted.reason,
    }),
  });
});
