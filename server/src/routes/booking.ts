import { Hono } from "hono";
import { childKey } from "../lib/childKey";
import { bangkokToday, liffChannelId, lineUserFromAccessToken } from "../lib/lineAuth";
import { admin } from "../lib/supabase";
import { env } from "../lib/env";
import { cardQrSvg, childrenFor, parseBookingExtras, preregUrl } from "../services/lineChildren";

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
function buildBookingFlex(p: {
  childName: string;
  date: string;
  time: string;
  reason: string;
  // แบบ ข (20 Dec 2026)
  hn?: string | null;
  note?: string | null;
  visitType?: "returning" | "new" | null;
  preregLink?: string;
}) {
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
          ...(p.hn ? [row("HN", p.hn)] : []),
          ...(p.note ? [row("ข้อความ", p.note)] : []),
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
      // แบบ ข (20 Dec 2026): "มาครั้งแรก" → a green button with the booked names filled in;
      // "เคยมาแล้ว" needs no pre-registration, so no button.
      ...(p.visitType === "returning"
        ? {}
        : {
            footer: {
              type: "box",
              layout: "vertical",
              contents: [
                p.visitType === "new"
                  ? {
                      type: "button",
                      style: "primary",
                      color: "#12B886",
                      height: "sm",
                      action: { type: "uri", label: "📝 ลงทะเบียนประวัติล่วงหน้า", uri: p.preregLink ?? `${env.emrPublicUrl}/r` },
                    }
                  : {
                      type: "button",
                      style: "secondary",
                      height: "sm",
                      action: { type: "uri", label: "มาครั้งแรก? ลงทะเบียนล่วงหน้า", uri: p.preregLink ?? `${env.emrPublicUrl}/r` },
                    },
              ],
            },
          }),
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
  /* แบบ ข (20 Dec 2026) */
  .vt { display:flex; gap:8px; }
  .vt-btn { flex:1; padding:11px 8px; border-radius:10px; border:2px solid #14b8a6; background:#fff; color:#0f766e; font-size:15px; font-weight:700; }
  .vt-btn.active { background:#14b8a6; color:#fff; }
  .linkbtn { margin-top:8px; padding:8px 12px; border-radius:8px; border:none; background:#ccfbf1; color:#0f766e; font-size:14px; font-weight:700; }
  .sheet { position:fixed; inset:0; background:#fff; padding:16px; overflow-y:auto; z-index:10; }
  .sheet[hidden] { display:none; }
  .sheet-top { display:flex; justify-content:space-between; align-items:center; gap:8px; font-size:17px; color:#0f766e; border-bottom:1px solid #e5e7eb; padding-bottom:10px; }
  .x { padding:6px 12px; border-radius:8px; border:1px solid #cbd5e1; background:#fff; font-size:15px; color:#334155; }
  .kid { border:1.5px solid #99f6e4; border-radius:12px; padding:12px; margin-top:12px; background:#f0fdfa; }
  .kid-hn { font-size:22px; font-weight:700; color:#0f766e; letter-spacing:1px; margin:2px 0 8px; }
  .kid .vt-btn { font-size:14px; padding:8px; }
  .ask { margin-top:14px; background:#fff7ed; border:1.5px solid #fdba74; border-radius:12px; padding:10px 12px; font-size:14px; }
  .qrcard { margin:16px auto 0; max-width:300px; border:2px solid #14b8a6; border-radius:16px; padding:14px; text-align:center; }
  .qrcard svg { width:200px; height:200px; }
  .empty { background:#f1f5f9; border-radius:12px; padding:14px; margin-top:14px; font-size:15px; line-height:1.6; }
  .go { display:block; text-align:center; text-decoration:none; padding:14px; background:#12b886; color:#fff; border-radius:10px; font-size:16px; font-weight:700; margin-top:12px; }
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
    <label style="margin-top:0">เคยมาคลินิกบ้านเด็กแล้วหรือยัง *</label>
    <div class="vt">
      <button type="button" class="vt-btn" data-vt="returning">เคยมาแล้ว</button>
      <button type="button" class="vt-btn" data-vt="new">มาครั้งแรก</button>
    </div>
    <label>ชื่อเด็ก (ไม่ต้องใส่ ด.ช./ด.ญ.)</label>
    <input id="firstName" placeholder="ชื่อจริง เช่น ภูผา" />
    <label>นามสกุล</label>
    <input id="lastName" placeholder="นามสกุล เช่น ใจดี" />
    <label>ชื่อเล่น (ถ้ามี)</label>
    <input id="nickName" placeholder="เช่น ภู" />
    <div id="hnBox" style="display:none">
      <label>เลข HN (ถ้าจำได้)</label>
      <input id="hn" inputmode="numeric" maxlength="20" placeholder="เช่น 690123" />
      <button type="button" class="linkbtn" id="hnHelp">🔎 จำ HN ไม่ได้? กดดูเลข HN</button>
      <div class="hint">ไม่ใส่ก็จองได้ เจ้าหน้าที่จะค้นให้ค่ะ</div>
    </div>
    <div id="newHint" class="hint" style="display:none">จองเสร็จแล้ว กรอกประวัติล่วงหน้าต่อได้เลย (ชื่อจะเติมให้)</div>
    <label>เหตุผล</label>
    <select id="reason">
      <option value="รับวัคซีน">รับวัคซีน</option>
      <option value="ไม่สบาย">ไม่สบาย</option>
    </select>
    <label>ข้อความถึงคลินิก (ถ้ามี)</label>
    <input id="note" maxlength="300" placeholder="เช่น ไอ 3 วัน" />
    <button class="submit" id="submitBtn" disabled>ยืนยันการจอง</button>
    <div id="status"></div>
  </div>

  <div class="sheet" id="sheet" hidden>
    <div class="sheet-top"><b id="sheetTitle">เลข HN ของเด็กในบัญชีนี้</b><button type="button" class="x" id="sheetClose">✕ ปิด</button></div>
    <div id="sheetBody"></div>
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
  document.getElementById('submitBtn').disabled = !(selectedDate && selectedTime && visitType && val('firstName') && val('lastName'));
}

// แบบ ข (Dr. Yai 20 Dec 2026): เคยมาแล้ว / มาครั้งแรก, HN, and the HN + QR card page.
let visitType = null;
document.querySelectorAll('.vt-btn[data-vt]').forEach((b) => b.addEventListener('click', () => {
  visitType = b.dataset.vt;
  document.querySelectorAll('.vt-btn[data-vt]').forEach((x) => x.classList.toggle('active', x === b));
  document.getElementById('hnBox').style.display = visitType === 'returning' ? 'block' : 'none';
  document.getElementById('newHint').style.display = visitType === 'new' ? 'block' : 'none';
  updateSubmit();
}));
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
const kidName = (k) => (k.prefix ? k.prefix + ' ' : '') + k.first_name + ' ' + k.last_name;
function closeSheet() { document.getElementById('sheet').hidden = true; }
document.getElementById('sheetClose').addEventListener('click', closeSheet);
function showKids(kids) {
  document.getElementById('sheetTitle').textContent = 'เลข HN ของเด็กในบัญชีนี้';
  const body = document.getElementById('sheetBody');
  body.innerHTML = '';
  if (!kids.length) {
    const box = el('div', 'empty');
    box.appendChild(el('div', '', '🔍 ยังไม่พบเด็กที่ผูกกับบัญชี LINE นี้'));
    box.appendChild(el('div', '', '✅ เว้นช่อง HN ว่างได้เลย จองได้ตามปกติ เจ้าหน้าที่จะค้นทะเบียนให้ตอนมาถึง และผูกบัญชีให้ ครั้งหน้าจะดู HN ที่นี่ได้ค่ะ'));
    body.appendChild(box);
    const back = el('button', 'submit', '← กลับไปกรอกต่อ');
    back.onclick = closeSheet;
    body.appendChild(back);
    return;
  }
  kids.forEach((k) => {
    const box = el('div', 'kid');
    const name = el('div', '');
    name.appendChild(el('b', '', kidName(k)));
    if (k.nickname) name.appendChild(document.createTextNode(' (' + k.nickname + ')'));
    box.appendChild(name);
    box.appendChild(el('div', 'kid-hn', 'HN ' + k.hn));
    const row = el('div', 'vt');
    const use = el('button', 'vt-btn active', 'ใช้เลขนี้');
    use.type = 'button';
    use.onclick = () => {
      document.getElementById('firstName').value = k.first_name;
      document.getElementById('lastName').value = k.last_name;
      document.getElementById('nickName').value = k.nickname || '';
      document.getElementById('hn').value = k.hn;
      closeSheet();
      updateSubmit();
    };
    row.appendChild(use);
    if (k.qr) {
      const card = el('button', 'vt-btn', '📇 ดูบัตร QR');
      card.type = 'button';
      card.onclick = () => showCard(k, kids);
      row.appendChild(card);
    }
    box.appendChild(row);
    body.appendChild(box);
  });
  const ask = el('div', 'ask');
  ask.appendChild(el('b', '', '💡 ต้องการบัตร QR เก็บไว้ไหม?'));
  ask.appendChild(el('div', '', 'กด "ดูบัตร QR" แล้วบันทึกรูปไว้ในมือถือ ครั้งหน้ายื่นให้เจ้าหน้าที่สแกนได้เลยค่ะ'));
  body.appendChild(ask);
}
function showCard(k, kids) {
  document.getElementById('sheetTitle').textContent = '📇 บัตรคนไข้';
  const body = document.getElementById('sheetBody');
  body.innerHTML = '';
  const card = el('div', 'qrcard');
  card.appendChild(el('div', '', '🦕 คลินิกบ้านเด็ก'));
  const qr = el('div', '');
  qr.innerHTML = k.qr; // SVG made by our server from the card token
  card.appendChild(qr);
  card.appendChild(el('div', '', kidName(k)));
  card.appendChild(el('div', 'kid-hn', 'HN ' + k.hn));
  body.appendChild(card);
  body.appendChild(el('div', 'hint', '👆 กดค้างที่บัตร หรือแคปหน้าจอ เพื่อบันทึกรูปไว้ ครั้งหน้ายื่นให้เจ้าหน้าที่สแกนค่ะ'));
  const back = el('button', 'submit', '← กลับไปรายชื่อ');
  back.onclick = () => showKids(kids);
  body.appendChild(back);
  const done = el('button', 'x', '✕ ปิด กลับไปกรอกต่อ');
  done.style.width = '100%';
  done.style.marginTop = '8px';
  done.onclick = closeSheet;
  body.appendChild(done);
}
document.getElementById('hnHelp').addEventListener('click', async () => {
  document.getElementById('sheet').hidden = false;
  document.getElementById('sheetTitle').textContent = 'เลข HN ของเด็กในบัญชีนี้';
  document.getElementById('sheetBody').textContent = 'กำลังโหลด...';
  try {
    const res = await fetch('/liff/api/my-children', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accessToken: liff.getAccessToken() }),
    });
    const data = await res.json();
    showKids(res.ok ? (data.children || []) : []);
  } catch (e) { showKids([]); }
});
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
        visitType,
        hn: visitType === 'returning' ? val('hn') : '',
        note: val('note'),
        firstName: val('firstName'),
        lastName: val('lastName'),
        nickName: val('nickName'),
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
    if (data.preregUrl) {
      // มาครั้งแรก: go straight on to the pre-registration form, names already filled in.
      statusEl.textContent = '✅ จองสำเร็จแล้วค่ะ ขั้นต่อไป (ไม่บังคับ แต่ช่วยให้ไม่ต้องรอนาน):';
      const go = el('a', 'go', '📝 ลงทะเบียนประวัติล่วงหน้าเลย');
      go.href = data.preregUrl;
      statusEl.appendChild(go);
      return;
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

// ---- แบบ ข (Yai อนุมัติ 20 Dec 2026): จำ HN ไม่ได้ → the children linked to this LINE account ----
// Only after LINE verifies the access token; the clinic linked these children at the desk.
booking.post("/liff/api/my-children", async (c) => {
  const { uid } = await liffUser(c);
  if (!uid) return c.json({ error: "not_line", message: "กรุณาเปิดหน้านี้ผ่านแอป LINE ค่ะ" }, 401);
  const kids = await childrenFor(uid);
  return c.json({
    children: kids.map((k) => ({
      hn: k.hn,
      prefix: k.prefix,
      first_name: k.first_name,
      last_name: k.last_name,
      nickname: k.nickname,
      qr: k.card ? cardQrSvg(k.card) : "",
    })),
  });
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
  const extras = parseBookingExtras(body as Record<string, unknown>);
  if ("error" in extras) return c.json(extras, 400);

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
      // แบบ ข: only what was sent, so an old cached page books as before
      ...(extras.visit_type ? { visit_type: extras.visit_type } : {}),
      ...(extras.hn ? { hn: extras.hn } : {}),
      ...(extras.note ? { note: extras.note } : {}),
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

  const parts = body as { firstName?: unknown; lastName?: unknown; nickName?: unknown };
  const word = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const [first0 = "", ...rest] = childName.trim().split(/\s+/);
  const preregLink = preregUrl(
    env.emrPublicUrl,
    word(parts.firstName) || first0,
    word(parts.lastName) || (rest.filter((w) => !w.startsWith("น้อง")).join(" ")),
    word(parts.nickName)
  );
  return c.json({
    ok: true,
    booking: inserted,
    preregUrl: extras.visit_type === "new" ? preregLink : null,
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
      hn: extras.hn,
      note: extras.note,
      visitType: extras.visit_type,
      preregLink,
    }),
  });
});
