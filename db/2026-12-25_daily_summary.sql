-- คำสั่ง "สรุป" ใน LINE OA (Dr. Yai อนุมัติ 24 Dec 2026, ข้อ 7)
-- 1) emr_daily_summary: one row per Bangkok day, replaced by the EMR (Doctor01) with its 20:00
--    stock upload via sync_emr_daily (secret key only). Numbers only — no patient names, HN or
--    phone numbers; staff nicknames only (leave lines).
-- 2) summary_viewers: the LINE accounts that may type "สรุป" (หมอใหญ่ + หมอกัลยา). Kallaya's account
--    (clinic_config STOCK_ALERT_LINE_USERID) is let in by the bot without a row.
--    Adding an account: run  select public.summary_link_code_new('หมอใหญ่');  here → a 6-digit code
--    for 30 minutes → type "ลงทะเบียนสรุป 123456" in the clinic LINE OA from that phone.
-- 3) summary_tokens: 30-minute links for the "ดูละเอียด" web page (/summary?t=…).
-- RLS on, no policies: only the service role (Render backend) and these functions reach them.
create table if not exists public.emr_daily_summary (
  day date primary key,
  payload jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.emr_daily_summary enable row level security;

create or replace function public.sync_emr_daily(payload jsonb)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare n int;
begin
  if jsonb_typeof(payload) <> 'array' then raise exception 'payload must be an array'; end if;
  insert into public.emr_daily_summary (day, payload, updated_at)
  select (x->>'day')::date, x, now() from jsonb_array_elements(payload) x where x ? 'day'
  on conflict (day) do update set payload = excluded.payload, updated_at = now();
  get diagnostics n = row_count;
  delete from public.emr_daily_summary where day < current_date - 400;
  return n;
end;
$$;
revoke all on function public.sync_emr_daily(jsonb) from public, anon, authenticated;
grant execute on function public.sync_emr_daily(jsonb) to service_role;

create table if not exists public.summary_viewers (
  line_user_id text primary key,
  label text not null default '',
  linked_at timestamptz not null default now()
);
alter table public.summary_viewers enable row level security;

create table if not exists public.summary_link_codes (
  code text primary key,
  label text not null default '',
  expires_at timestamptz not null
);
alter table public.summary_link_codes enable row level security;

create or replace function public.summary_link_code_new(p_label text default '')
returns text
language plpgsql
security definer
set search_path = public
as $$
declare c text;
begin
  delete from public.summary_link_codes where expires_at < now();
  c := lpad((floor(random() * 1000000))::int::text, 6, '0');
  insert into public.summary_link_codes (code, label, expires_at) values (c, coalesce(p_label, ''), now() + interval '30 minutes');
  return c;
end;
$$;
revoke all on function public.summary_link_code_new(text) from public, anon, authenticated;
grant execute on function public.summary_link_code_new(text) to service_role;

-- The bot: a right code links the account (one use); a wrong one counts toward 5 tries a day.
create table if not exists public.summary_link_tries (line_user_id text, at timestamptz not null default now());
alter table public.summary_link_tries enable row level security;
create or replace function public.summary_link(p_line_user_id text, p_code text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare l text;
begin
  if (select count(*) from public.summary_link_tries where line_user_id = p_line_user_id and at > now() - interval '1 day') >= 5 then
    return 'too_many';
  end if;
  delete from public.summary_link_codes where code = p_code and expires_at > now() returning label into l;
  if not found then
    insert into public.summary_link_tries (line_user_id) values (p_line_user_id);
    return 'bad_code';
  end if;
  insert into public.summary_viewers (line_user_id, label) values (p_line_user_id, l)
  on conflict (line_user_id) do update set label = excluded.label, linked_at = now();
  return 'ok';
end;
$$;
revoke all on function public.summary_link(text, text) from public, anon, authenticated;
grant execute on function public.summary_link(text, text) to service_role;

create table if not exists public.summary_tokens (
  token uuid primary key default gen_random_uuid(),
  line_user_id text not null,
  expires_at timestamptz not null default now() + interval '30 minutes'
);
alter table public.summary_tokens enable row level security;

revoke all on public.emr_daily_summary, public.summary_viewers, public.summary_link_codes,
              public.summary_link_tries, public.summary_tokens from anon, authenticated;
