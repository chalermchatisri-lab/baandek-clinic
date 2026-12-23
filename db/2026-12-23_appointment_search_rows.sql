-- โปรแกรมค้นหานัดหมาย (Apps Script "BAANDEK Appointment Search") อ่านนัดจากตารางนี้แทน
-- Google Sheet ที่หยุดอัปเดต (Dr. Yai อนุมัติ 23 Dec 2026). Read-only. The caller (Apps Script,
-- server side) sends the token kept in its Script Properties; only its SHA-256 lives here, so
-- the publishable key alone reads nothing. Same fields the old Sheet had (no address).
create or replace function public.appointment_search_rows(p_token text)
returns table(appt_date date, time_slot text, hn text, full_name text, nickname text, purpose text, phone text)
language sql
stable
security definer
set search_path = public
as $$
  select a.appt_date, a.time_slot, coalesce(p.hn, a.hn), p.full_name, p.nickname, a.purpose_raw, p.phone
  from public.appointments a
  left join public.patients p on p.id = a.patient_id
  where encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex') = '0e2b7b709ccc7cbb889b8eebce6ff96f5a28eb88a55220ce6d3bf094ed1d59d4'
    and a.status <> 'cancelled'
  order by a.appt_date, a.time_slot;
$$;
revoke all on function public.appointment_search_rows(text) from public;
grant execute on function public.appointment_search_rows(text) to anon;
