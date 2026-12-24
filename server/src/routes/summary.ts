import { Hono } from "hono";
import { bangkokToday, buildDigestBills, buildDigestStock, getDigest, isFresh } from "../services/morningDigest";
import { getDays, isViewer, tokenUser } from "../services/dailySummary";

// หน้า "ดูละเอียด" ของคำสั่ง "สรุป" (Dr. Yai อนุมัติ 24 Dec 2026, ข้อ 7). The bot hands หมอใหญ่ /
// หมอกัลยา a 30-minute link (public.summary_tokens); the page asks for the numbers with that
// token and draws tabs + 7/30-day graphs. Numbers only — no patient names or HN.
export const summaryPage = new Hono();

summaryPage.post("/summary/api/data", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { t?: string };
  const uid = await tokenUser(body.t);
  if (!uid || !(await isViewer(uid))) return c.json({ ok: false, error: "ลิงก์หมดอายุแล้ว — พิมพ์ \"สรุป\" ใน LINE อีกครั้ง" }, 401);
  try {
    const today = bangkokToday();
    const from = new Date(Date.parse(`${today}T00:00:00Z`) - 62 * 86_400_000).toISOString().slice(0, 10);
    const [rows, digest] = await Promise.all([getDays(from), getDigest()]);
    const stock = isFresh(digest)
      ? { at: digest.generated_at, stock: buildDigestStock(digest), bills: buildDigestBills(digest, today) }
      : null;
    c.header("Cache-Control", "no-store");
    return c.json({ ok: true, today, rows: rows.filter((r) => r.day < today), stock });
  } catch (err) {
    console.error("summary data failed", err);
    return c.json({ ok: false, error: "ระบบขัดข้องชั่วคราว" }, 500);
  }
});

summaryPage.get("/summary", (c) => {
  c.header("Cache-Control", "no-store");
  c.header("X-Robots-Tag", "noindex");
  c.header("Referrer-Policy", "no-referrer");
  return c.html(PAGE);
});

const PAGE = `<!doctype html><html lang="th"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>สรุป · คลินิกบ้านเด็ก</title>
<style>
body{font-family:-apple-system,"Sarabun","Noto Sans Thai",sans-serif;margin:0;background:#f3f5f7;color:#1d2a33}
main{max-width:560px;margin:0 auto;padding:12px}
header{background:#1f7a6d;color:#fff;border-radius:16px;padding:14px 16px;margin-bottom:10px}
header h1{font-size:19px;margin:0}header div{font-size:13px;opacity:.85}
.tabs{display:flex;gap:6px;overflow-x:auto;padding-bottom:6px;margin-bottom:6px}
.tabs button{flex:0 0 auto;border:1px solid #cfd8dc;background:#fff;border-radius:999px;padding:8px 12px;font-size:14px;font:inherit}
.tabs button.on{background:#1f7a6d;border-color:#1f7a6d;color:#fff;font-weight:bold}
.box{background:#fff;border-radius:16px;padding:14px;box-shadow:0 1px 4px #0002;margin-bottom:10px}
.box h2{font-size:16px;margin:0 0 6px}
.kpis{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.kpi{background:#f6faf9;border-radius:12px;padding:10px}.kpi b{font-size:20px;display:block}.kpi span{font-size:12px;color:#667}
.up{color:#1f7a6d}.down{color:#c0392b}
table{border-collapse:collapse;width:100%}td{border-bottom:1px solid #eceff1;padding:7px 2px;font-size:14px}td:last-child{text-align:right;font-weight:bold}
.seg{display:inline-flex;border:1px solid #cfd8dc;border-radius:10px;overflow:hidden;float:right}
.seg button{border:0;background:#fff;padding:5px 10px;font:inherit;font-size:13px}.seg button.on{background:#1f7a6d;color:#fff}
svg{width:100%;height:auto;display:block;margin-top:8px}
.m{color:#778;font-size:12px}.err{color:#c0392b;text-align:center;padding:30px 10px}
pre{white-space:pre-wrap;font:inherit;font-size:14px;margin:0}
</style></head><body><main>
<header><h1>📊 สรุปคลินิกบ้านเด็ก</h1><div id="sub">กำลังโหลด…</div></header>
<div class="tabs" id="tabs"></div>
<div id="view"></div>
<p class="m">ตัวเลขจาก EMR ส่งขึ้นทุกวัน 20:00 · ลิงก์นี้ใช้ได้ 30 นาที · ไม่มีชื่อคนไข้</p>
</main>
<script>
const TABS=[["overview","📊 ภาพรวม"],["patients","👶 คนไข้"],["revenue","💰 รายได้"],["vaccines","💉 วัคซีน"],["appts","📅 นัดไม่มา"],["staff","🧑‍⚕️ จนท.ลา"],["stock","📦 สต็อก"]];
const VISIT={vaccine:"วัคซีน",sick_visit:"ตรวจป่วย",wellness_checkup:"ตรวจสุขภาพ/พัฒนาการ",certificate_checkup:"ใบรับรองแพทย์",follow_up:"นัดติดตาม",refill:"รับยาต่อเนื่อง",other:"อื่น ๆ"};
const STAFF={leave:"ลา",absent:"ไม่ได้มา",missing:"ไม่ได้ลงเวลา",conflict:"ลงเวลาแต่แจ้งลาไว้"};
const TH_M=["ม.ค.","ก.พ.","มี.ค.","เม.ย.","พ.ค.","มิ.ย.","ก.ค.","ส.ค.","ก.ย.","ต.ค.","พ.ย.","ธ.ค."],TH_D=["อา.","จ.","อ.","พ.","พฤ.","ศ.","ส."];
const esc=s=>String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const d8=iso=>{const d=new Date(iso+"T00:00:00Z");return TH_D[d.getUTCDay()]+" "+d.getUTCDate()+" "+TH_M[d.getUTCMonth()]};
const n=x=>Math.round(x).toLocaleString("en-US"),baht=x=>n(x)+" ฿";
let DATA=null,TAB=(location.hash||"#overview").slice(1),RANGE=7;
const open=r=>r.patients.total>0||r.revenue.total!==0;
function last(){const rs=DATA.rows.slice().reverse();return rs.find(open)||rs[0]}
function weekAgo(d){const t=new Date(Date.parse(d.day+"T00:00:00Z")-7*864e5).toISOString().slice(0,10);return DATA.rows.find(r=>r.day===t)}
function month(d,f){return DATA.rows.filter(r=>r.day.slice(0,7)===d.day.slice(0,7)&&r.day<=d.day).reduce((s,r)=>s+f(r),0)}
function delta(d,f,fmt){const p=weekAgo(d);if(!p)return"";const x=f(d)-f(p);if(!x)return'<span class="m">= สัปดาห์ก่อน</span>';return'<span class="'+(x>0?"up":"down")+'">'+(x>0?"▲ ":"▼ ")+fmt(Math.abs(x))+"</span> <span class=m>จาก "+d8(p.day)+"</span>"}
function kpi(label,val,extra){return'<div class="kpi"><span>'+esc(label)+"</span><b>"+esc(val)+"</b>"+(extra||"")+"</div>"}
function rows(list){return"<table>"+list.map(([k,v])=>"<tr><td>"+esc(k)+"</td><td>"+esc(v)+"</td></tr>").join("")+"</table>"}
function chart(title,f,fmt){
  const all=DATA.rows.slice(-RANGE),W=520,H=190,P=28,bw=(W-P)/Math.max(all.length,1),max=Math.max(1,...all.map(f));
  let s='<svg viewBox="0 0 '+W+" "+(H+26)+'" role="img" aria-label="'+esc(title)+'">';
  s+='<line x1="'+P+'" y1="'+H+'" x2="'+W+'" y2="'+H+'" stroke="#cfd8dc"/>';
  s+='<text x="0" y="12" font-size="11" fill="#889">'+esc(fmt(max))+"</text>";
  all.forEach((r,i)=>{const v=f(r),h=Math.round(v/max*(H-20)),x=P+i*bw+bw*.15,w=bw*.7;
    s+='<rect x="'+x.toFixed(1)+'" y="'+(H-h)+'" width="'+w.toFixed(1)+'" height="'+h+'" rx="3" fill="'+(open(r)?"#1f7a6d":"#cfd8dc")+'"><title>'+esc(d8(r.day)+": "+fmt(v))+"</title></rect>";
    if(RANGE===7&&v)s+='<text x="'+(x+w/2).toFixed(1)+'" y="'+(H-h-4)+'" font-size="11" text-anchor="middle" fill="#1d2a33">'+esc(fmt(v))+"</text>";
    if(RANGE===7||i%5===0||i===all.length-1)s+='<text x="'+(i===all.length-1&&RANGE!==7?x+w:x+w/2).toFixed(1)+'" y="'+(H+16)+'" font-size="10" text-anchor="'+(i===all.length-1&&RANGE!==7?"end":"middle")+'" fill="#667">'+esc(RANGE===7?d8(r.day).replace(/ [^ ]+$/,""):(+r.day.slice(8))+"/"+(+r.day.slice(5,7)))+"</text>"});
  return'<div class="box"><div class="seg"><button data-r="7" class="'+(RANGE===7?"on":"")+'">7 วัน</button><button data-r="30" class="'+(RANGE===30?"on":"")+'">30 วัน</button></div><h2>'+esc(title)+"</h2>"+s+"</svg></div>"}
function render(){
  document.getElementById("tabs").innerHTML=TABS.map(([k,l])=>'<button data-t="'+k+'" class="'+(k===TAB?"on":"")+'">'+l+"</button>").join("");
  const v=document.getElementById("view");
  if(TAB==="stock"){const s=DATA.stock;v.innerHTML='<div class="box"><h2>📦 สต็อก + บิล</h2>'+(s?'<pre>'+esc([s.stock,s.bills].filter(Boolean).join("\\n\\n")||"✅ ไม่มีรายการต้องสั่ง และไม่มีบิลครบกำหนดใน 3 วัน")+"</pre>":'<p class="m">ยังไม่มีข้อมูลสต็อกล่าสุด</p>')+"</div>";return}
  if(!DATA.rows.length){v.innerHTML='<div class="box err">ยังไม่มีตัวเลขรายวันจาก EMR</div>';return}
  const d=last(),head='<div class="m" style="margin:0 0 6px">'+esc(d8(d.day)+" "+(+d.day.slice(0,4)+543))+"</div>";
  let h="";
  if(TAB==="overview"){
    h='<div class="box">'+head+'<div class="kpis">'+kpi("👶 คนไข้",d.patients.total+" คน",delta(d,r=>r.patients.total,n))+kpi("💰 รายได้",baht(d.revenue.total),delta(d,r=>r.revenue.total,baht))+kpi("💉 วัคซีน",d.vaccines.total+" เข็ม",delta(d,r=>r.vaccines.total,n))+kpi("📅 ไม่มาตามนัด",d.appts.missed+" / "+d.appts.total)+"</div></div>"+chart("👶 คนไข้ต่อวัน",r=>r.patients.total,n)+chart("💰 รายได้ต่อวัน",r=>r.revenue.total,baht);
  }else if(TAB==="patients"){
    h='<div class="box">'+head+'<div class="kpis">'+kpi("มาทั้งหมด",d.patients.total+" คน",delta(d,r=>r.patients.total,n))+kpi("รวมเดือนนี้",n(month(d,r=>r.patients.total))+" คน")+"</div>"+rows([...Object.entries(d.patients.by_type).sort((a,b)=>b[1]-a[1]).map(([k,x])=>[VISIT[k]||k,x]),["คนไข้ใหม่ (ลงทะเบียน)",d.patients.new],["จองผ่าน LINE",d.patients.line]])+"</div>"+chart("👶 คนไข้ต่อวัน",r=>r.patients.total,n)+chart("🆕 คนไข้ใหม่ต่อวัน",r=>r.patients.new,n);
  }else if(TAB==="revenue"){
    const R=d.revenue;h='<div class="box">'+head+'<div class="kpis">'+kpi("รับเงินรวม",baht(R.total),delta(d,r=>r.revenue.total,baht))+kpi("รวมเดือนนี้",baht(month(d,r=>r.revenue.total)))+"</div>"+rows([["เงินสด",baht(R.cash)],["โอน/อื่น ๆ",baht(R.transfer)],["ค่าวัคซีน (ในบิล)",baht(R.vaccine)],["หน้าร้าน",baht(R.shop)],["คืนเงิน",R.refunds?"−"+baht(R.refunds):"0 ฿"]])+'<p class="m">ยอดที่รับเงินจริงวันนั้น (บิล + หน้าร้าน − คืนเงิน)</p></div>'+chart("💰 รายได้ต่อวัน",r=>r.revenue.total,baht)+chart("💉 ค่าวัคซีนต่อวัน",r=>r.revenue.vaccine,baht);
  }else if(TAB==="vaccines"){
    h='<div class="box">'+head+'<div class="kpis">'+kpi("ฉีดทั้งหมด",d.vaccines.total+" เข็ม",delta(d,r=>r.vaccines.total,n))+kpi("รวมเดือนนี้",n(month(d,r=>r.vaccines.total))+" เข็ม")+"</div>"+rows(Object.entries(d.vaccines.by_name).sort((a,b)=>b[1]-a[1]))+"</div>"+chart("💉 วัคซีนต่อวัน",r=>r.vaccines.total,n);
    const tot={};DATA.rows.filter(r=>r.day.slice(0,7)===d.day.slice(0,7)).forEach(r=>Object.entries(r.vaccines.by_name).forEach(([k,x])=>tot[k]=(tot[k]||0)+x));
    h+='<div class="box"><h2>รวมเดือนนี้ แยกวัคซีน</h2>'+rows(Object.entries(tot).sort((a,b)=>b[1]-a[1]))+"</div>";
  }else if(TAB==="appts"){
    h='<div class="box">'+head+'<div class="kpis">'+kpi("ไม่มาตามนัด",d.appts.missed+" / "+d.appts.total)+kpi("ไม่มา เดือนนี้",n(month(d,r=>r.appts.missed)))+"</div>"+rows([["มาตามนัด",d.appts.came],...Object.entries(d.appts.missed_vaccines).map(([k,x])=>["วัคซีนค้าง "+k,x])])+'<p class="m">รายชื่อดูใน EMR → นัดหมาย</p></div>'+chart("📅 ไม่มาตามนัดต่อวัน",r=>r.appts.missed,n);
  }else if(TAB==="staff"){
    const list=DATA.rows.slice(-RANGE).slice().reverse().flatMap(r=>r.staff.map(s=>[d8(r.day)+" · "+s.who+" "+s.period,STAFF[s.status]||s.status]));
    h='<div class="box"><div class="seg"><button data-r="7" class="'+(RANGE===7?"on":"")+'">7 วัน</button><button data-r="30" class="'+(RANGE===30?"on":"")+'">30 วัน</button></div><h2>🧑‍⚕️ ลา / ไม่ได้มา / ไม่ได้ลงเวลา</h2>'+(list.length?rows(list):'<p class="m">มาครบทุกคน ✅</p>')+"</div>";
  }
  v.innerHTML=h;
}
document.addEventListener("click",e=>{const t=e.target.closest("button");if(!t)return;
  if(t.dataset.t){TAB=t.dataset.t;history.replaceState(null,"","#"+TAB);render()}
  if(t.dataset.r){RANGE=+t.dataset.r;render()}});
(async()=>{
  const t=new URLSearchParams(location.search).get("t");
  try{const r=await fetch("/summary/api/data",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({t})});
    const j=await r.json();if(!j.ok)throw new Error(j.error||"โหลดไม่สำเร็จ");
    DATA=j;const L=j.rows.length?last():null;
    document.getElementById("sub").textContent=L?"ข้อมูลถึง "+d8(L.day)+" "+(+L.day.slice(0,4)+543):"ยังไม่มีตัวเลข";
    if(!TABS.some(x=>x[0]===TAB))TAB="overview";render();
  }catch(e){document.getElementById("view").innerHTML='<div class="box err">'+esc(e.message)+"</div>";document.getElementById("sub").textContent=""}
})();
</script></body></html>`;
