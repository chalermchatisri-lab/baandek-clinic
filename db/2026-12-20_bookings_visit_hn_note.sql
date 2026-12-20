-- แบบ ข (Yai อนุมัติ 20 Dec 2026): the LIFF booking form sends เคยมาแล้ว / มาครั้งแรก, the HN
-- (optional) and a note to the clinic. Additive, nullable; the booking route only writes them
-- when sent, and the EMR bridge reads them through to_jsonb.
alter table public.bookings add column if not exists visit_type text;
alter table public.bookings add column if not exists hn text;
alter table public.bookings add column if not exists note text;
alter table public.bookings drop constraint if exists bookings_visit_type_check;
alter table public.bookings add constraint bookings_visit_type_check check (visit_type is null or visit_type in ('returning', 'new'));
