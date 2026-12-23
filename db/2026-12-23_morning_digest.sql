-- สรุปเช้าให้หมอกัลยา (Dr. Yai อนุมัติ 23 Dec 2026)
-- 1) emr_stock_digest: one row the EMR (Doctor01) replaces with its 20:00 stock upload, via
--    sync_emr_digest (secret key only). No patient data: item names/quantities and supplier bills.
-- 2) stock_alert_claim_day: the 8:00 alert sends once per Bangkok day even if called twice.
-- 3) internal_tokens: a random token made here, read only by pg_cron (below) and the Render
--    backend (service role) — never copied by a person. RLS on, no policies.
create table if not exists public.emr_stock_digest (
  id int primary key default 1 check (id = 1),
  payload jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.emr_stock_digest enable row level security;

create or replace function public.sync_emr_digest(payload jsonb)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.emr_stock_digest (id, payload, updated_at) values (1, payload, now())
  on conflict (id) do update set payload = excluded.payload, updated_at = now();
$$;
revoke all on function public.sync_emr_digest(jsonb) from public, anon, authenticated;
grant execute on function public.sync_emr_digest(jsonb) to service_role;

create table if not exists public.stock_alert_days (day date primary key, sent_at timestamptz not null default now());
alter table public.stock_alert_days enable row level security;
create or replace function public.stock_alert_claim_day(p_day date)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.stock_alert_days (day) values (p_day);
  return true;
exception when unique_violation then
  return false;
end;
$$;
revoke all on function public.stock_alert_claim_day(date) from public, anon, authenticated;
grant execute on function public.stock_alert_claim_day(date) to service_role;

create table if not exists public.internal_tokens (key text primary key, value text not null);
alter table public.internal_tokens enable row level security;
insert into public.internal_tokens (key, value)
values ('cron', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
on conflict (key) do nothing;

-- 4) (after the Render deploy) 8:00 Bangkok = 01:00 UTC, with a retry at 01:10 for a cold start;
--    the second call is a no-op once the first has sent (stock_alert_claim_day).
-- create extension if not exists pg_net;  create extension if not exists pg_cron;
-- select cron.schedule('stock-alert-0800', '0 1 * * *', $$ select net.http_post(
--   url := 'https://baandek-clinic.onrender.com/internal/stock-alert-run',
--   headers := jsonb_build_object('Content-Type', 'application/json',
--                'x-cron-token', (select value from public.internal_tokens where key = 'cron')),
--   body := '{}'::jsonb, timeout_milliseconds := 120000) $$);
-- select cron.schedule('stock-alert-0810', '10 1 * * *', <same command>);
