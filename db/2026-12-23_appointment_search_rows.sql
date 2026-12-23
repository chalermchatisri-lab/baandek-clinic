-- โปรแกรมค้นหานัดหมาย (Apps Script "BAANDEK Appointment Search") อ่านนัดจากตารางนี้แทน
-- Google Sheet ที่หยุดอัปเดต (Dr. Yai อนุมัติ 23 Dec 2026). Read-only. The caller (Apps Script,
-- server side) sends the token kept in its Script Properties; only its SHA-256 lives here, so
-- the publishable key alone reads nothing. Same fields the old Sheet had (no address).
-- Returns one jsonb array, not a set of rows: PostgREST caps a set at 1,000 rows (the first
-- version returned only the oldest 1,000 of ~2,800, so every future date came back empty).
drop function if exists public.appointment_search_rows(text);
create function public.appointment_search_rows(p_token text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'appt_date', a.appt_date, 'time_slot', a.time_slot, 'hn', coalesce(p.hn, a.hn),
           'full_name', p.full_name, 'nickname', p.nickname, 'purpose', a.purpose_raw, 'phone', p.phone)
         order by a.appt_date, a.time_slot), '[]'::jsonb)
  from public.appointments a
  left join public.patients p on p.id = a.patient_id
  where encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex') = '0e2b7b709ccc7cbb889b8eebce6ff96f5a28eb88a55220ce6d3bf094ed1d59d4'
    and a.status <> 'cancelled';
$$;
revoke all on function public.appointment_search_rows(text) from public;
revoke all on function public.appointment_search_rows(text) from authenticated;
grant execute on function public.appointment_search_rows(text) to anon;
