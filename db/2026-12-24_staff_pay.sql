-- ลงเวลา จนท. (Dr. Yai 24 Dec 2026, EMR migration 0164 applied to this project first).
-- When Doctor01 puts an approved pay summary in emr.bridge_time_pay, call the bot at once to
-- push it to that person; pg_cron retries once a morning (08:20) for anything left unsent.
-- Uses the same database-made token as the 8:00 summary (public.internal_tokens 'cron').
create or replace function emr.bridge_time_pay_notify()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform net.http_post(
    url := 'https://baandek-clinic.onrender.com/internal/staff-pay-send',
    headers := jsonb_build_object('Content-Type', 'application/json',
                                  'x-cron-token', (select value from public.internal_tokens where key = 'cron')),
    body := '{}'::jsonb,
    timeout_milliseconds := 30000);
  return null;
end;
$$;
revoke all on function emr.bridge_time_pay_notify() from public, anon, authenticated;

drop trigger if exists bridge_time_pay_notify on emr.bridge_time_pay;
create trigger bridge_time_pay_notify after insert on emr.bridge_time_pay
  for each statement execute function emr.bridge_time_pay_notify();

select cron.schedule('staff-pay-retry', '20 1 * * *', $$ select net.http_post(
  url := 'https://baandek-clinic.onrender.com/internal/staff-pay-send',
  headers := jsonb_build_object('Content-Type', 'application/json',
                                'x-cron-token', (select value from public.internal_tokens where key = 'cron')),
  body := '{}'::jsonb, timeout_milliseconds := 30000) $$);
