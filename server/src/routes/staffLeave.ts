import { Hono } from "hono";
import { admin } from "../lib/supabase";

// แบบฟอร์มติ๊กวันลา (Dr. Yai 24 Dec 2026, EMR 0164). The bot hands a staff account a 30-minute
// link (emr.bridge_time_form_token); this page shows the open periods of the next three weeks,
// ticked where a leave is already told. Ticking adds, unticking cancels — until the period starts.
export const staffLeave = new Hono();

async function lineUser(token: unknown): Promise<string | null> {
  if (typeof token !== "string" || !/^[0-9a-f-]{36}$/i.test(token)) return null;
  const { data, error } = await admin.schema("emr").rpc("bridge_time_form_user", { p_token: token });
  return error || !data ? null : String(data);
}

staffLeave.post("/staff/api/leave-ctx", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { t?: string };
  const uid = await lineUser(body.t);
  if (!uid) return c.json({ ok: false, error: "ลิงก์หมดอายุแล้ว — พิมพ์ \"ฟอร์มลา\" ใน LINE อีกครั้ง" }, 401);
  const { data, error } = await admin.schema("emr").rpc("bridge_time_leave_ctx", { p_line_user_id: uid });
  if (error) return c.json({ ok: false, error: "ระบบขัดข้องชั่วคราว" }, 500);
  return c.json(data);
});

type Pair = { work_date: string; period: "am" | "pm" };
const pairs = (v: unknown): Pair[] =>
  Array.isArray(v)
    ? v.filter((x): x is Pair => !!x && /^\d{4}-\d{2}-\d{2}$/.test(String(x.work_date)) && (x.period === "am" || x.period === "pm")).slice(0, 60)
    : [];

staffLeave.post("/staff/api/leave-set", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { t?: string; add?: unknown; cancel?: unknown; note?: unknown };
  const uid = await lineUser(body.t);
  if (!uid) return c.json({ ok: false, error: "ลิงก์หมดอายุแล้ว — พิมพ์ \"ฟอร์มลา\" ใน LINE อีกครั้ง" }, 401);
  const { data, error } = await admin.schema("emr").rpc("bridge_time_leave_set", {
    p_line_user_id: uid, p_add: pairs(body.add), p_cancel: pairs(body.cancel), p_note: String(body.note ?? "").slice(0, 200),
  });
  if (error) return c.json({ ok: false, error: "ระบบขัดข้องชั่วคราว" }, 500);
  return c.json(data);
});

staffLeave.get("/staff/leave", (c) => {
  c.header("Cache-Control", "no-store");
  c.header("X-Robots-Tag", "noindex");
  return c.html(PAGE);
});

const PAGE = `<!doctype html><html lang="th"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>แจ้งลา · คลินิกบ้านเด็ก</title>
<style>
body{font-family:-apple-system,"Sarabun","Noto Sans Thai",sans-serif;margin:0;background:#f3f5f7;color:#1d2a33}
main{max-width:480px;margin:0 auto;padding:14px}
.box{background:#fff;border-radius:16px;padding:14px;box-shadow:0 1px 4px #0002}
h1{font-size:18px;margin:0 0 2px}.m{color:#667;font-size:13px}
table{border-collapse:collapse;width:100%;margin-top:8px}td,th{border-bottom:1px solid #eceff1;padding:9px 4px;text-align:left;font-size:15px}
th{font-size:13px;color:#667}
input[type=checkbox]{width:22px;height:22px;accent-color:#1f7a6d}
.off{color:#aaa}.t{font-size:12px;color:#889;margin-left:4px}
textarea{width:100%;box-sizing:border-box;border:1px solid #b0bec5;border-radius:8px;padding:8px;font:inherit;margin-top:4px}
button{width:100%;background:#1f7a6d;color:#fff;border:0;border-radius:10px;padding:13px;font-size:16px;font-weight:bold;margin-top:12px}
button:disabled{background:#9bb}
.msg{margin-top:10px;padding:10px;border-radius:8px;background:#e8f5e9}.err{background:#fdecea;color:#b71c1c}
.ch{background:#fff8e1}
</style></head><body><main><div class="box">
<h1 id="h">📝 แจ้งลา</h1><div class="m" id="sub">กำลังโหลด…</div>
<div id="list"></div>
<div style="margin-top:10px">หมายเหตุ (ไม่บังคับ)<textarea id="note" rows="2" maxlength="200" placeholder="เช่น พาลูกไปหาหมอ"></textarea></div>
<button id="go" disabled>ส่ง</button>
<div id="out"></div>
</div></main>
<script>
const t=new URLSearchParams(location.search).get("t")||"";
const DAYS=["อา.","จ.","อ.","พ.","พฤ.","ศ.","ส."],MON=["ม.ค.","ก.พ.","มี.ค.","เม.ย.","พ.ค.","มิ.ย.","ก.ค.","ส.ค.","ก.ย.","ต.ค.","พ.ย.","ธ.ค."];
const dl=s=>{const[y,m,d]=s.split("-").map(Number);const w=new Date(Date.UTC(y,m-1,d)).getUTCDay();return DAYS[w]+" "+d+" "+MON[m-1]};
const add=(s,n)=>new Date(Date.parse(s+"T00:00:00Z")+n*864e5).toISOString().slice(0,10);
let ctx=null,start={};
const $=id=>document.getElementById(id);
async function post(p,b){const r=await fetch(p,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(Object.assign({t},b))});const j=await r.json().catch(()=>({}));if(!r.ok||j.ok===false)throw new Error(j.error||(j.reason==="not_linked"?"บัญชีนี้ยังไม่ได้ผูก LINE":"ระบบขัดข้อง"));return j}
function draw(){
 const s=ctx.slots,l=ctx.leaves;$("h").textContent="📝 แจ้งลา · คุณ"+ctx.nickname+" ("+ctx.full_name+")";
 $("sub").textContent="ติ๊ก = ลา · เอาติ๊กออก = ยกเลิกวันลา · แสดง 3 สัปดาห์ เฉพาะคาบที่คลินิกเปิด";
 start={};let html="<table><tr><th>วัน</th><th>เช้า</th><th>บ่าย</th></tr>";let closed=[];
 const last=s.length?s[s.length-1].work_date:ctx.today;
 const flush=()=>{if(closed.length){html+='<tr class="off"><td>'+(closed.length>1?dl(closed[0])+" – "+dl(closed[closed.length-1]):dl(closed[0]))+'</td><td colspan="2">ปิด</td></tr>';closed=[]}};
 for(let d=ctx.today;d<=last;d=add(d,1)){
  const cells=["am","pm"].map(p=>{const sl=s.find(x=>x.work_date===d&&x.period===p);const lv=l.find(x=>x.work_date===d&&x.period===p);
   if(!sl&&!lv)return null;const k=d+"|"+p;start[k]=!!lv;const dis=lv&&!lv.can_cancel||!sl&&lv;
   return '<label><input type="checkbox" data-k="'+k+'"'+(lv?" checked":"")+(dis?" disabled":"")+'><span class="t">'+((sl||lv).label.replace(/^(เช้า|บ่าย) /,""))+(dis?" (เริ่มแล้ว)":"")+'</span></label>'});
  if(cells.every(x=>!x)){if(d!==ctx.today)closed.push(d);continue}flush();
  html+="<tr><td>"+dl(d)+"</td><td>"+(cells[0]||'<span class="off">—</span>')+"</td><td>"+(cells[1]||'<span class="off">—</span>')+"</td></tr>"}
 flush();html+="</table>";$("list").innerHTML=html;
 document.querySelectorAll("input[type=checkbox]").forEach(b=>b.onchange=count);count()}
function diff(){const a=[],c=[];document.querySelectorAll("input[type=checkbox]:not(:disabled)").forEach(b=>{const[d,p]=b.dataset.k.split("|");if(b.checked&&!start[b.dataset.k])a.push({work_date:d,period:p});if(!b.checked&&start[b.dataset.k])c.push({work_date:d,period:p});b.closest("tr").classList.toggle("ch",false)});return{a,c}}
function count(){const{a,c}=diff();const n=[];if(a.length)n.push("ลา "+a.length+" คาบ");if(c.length)n.push("ยกเลิก "+c.length+" คาบ");$("go").disabled=!n.length;$("go").textContent=n.length?"ส่ง ("+n.join(" · ")+")":"ส่ง"}
async function load(){try{ctx=await post("/staff/api/leave-ctx",{});draw()}catch(e){$("sub").textContent="";$("out").innerHTML='<div class="msg err">'+e.message+'</div>';$("go").style.display="none"}}
$("go").onclick=async()=>{const{a,c}=diff();$("go").disabled=true;try{const r=await post("/staff/api/leave-set",{add:a,cancel:c,note:$("note").value});
 const lines=[];(r.added||[]).forEach(x=>lines.push("✅ ลา "+dl(x.work_date)+" "+x.label));(r.cancelled||[]).forEach(x=>lines.push("↩️ ยกเลิก "+dl(x.work_date)+" "+x.label));
 (r.skipped||[]).forEach(x=>lines.push("⚠️ "+dl(x.work_date)+" "+(x.label||"")+" — "+(x.reason==="started"?"เริ่มคาบไปแล้ว":x.reason==="already"?"ลาไว้แล้ว":x.reason==="closed"?"คลินิกปิด":"ไม่พบ")));
 $("out").innerHTML='<div class="msg">'+lines.join("<br>")+"<br>หมอกัลยาจะเห็นในตารางลงเวลา</div>";$("note").value="";await load()}catch(e){$("out").innerHTML='<div class="msg err">'+e.message+"</div>";count()}};
load();
</script></body></html>`;
