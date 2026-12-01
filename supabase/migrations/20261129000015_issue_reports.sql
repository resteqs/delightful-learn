-- Learner issue reports ("Report an issue" in the lesson top bar and Settings).
--
-- Depends on 0001-0012. Nothing here is applied live; the app inserts into this table only when
-- the learner is signed in. Otherwise the client posts to the Local Studio endpoint
-- (/api/issues), which appends a JSON line to progress/issue_reports.jsonl.
--
--   * one row per report: category (fixed set, kept in step with app.js ISSUE_CATEGORIES and
--     studio_server.py ISSUE_CATEGORIES), message (max 1000 chars, required for 'other'),
--     context jsonb (max 4000 chars of serialized text, built client side, no screenshots);
--   * status defaults to 'new' so the admin can triage (new -> open -> resolved/dismissed).
--     Only the service role can change it: clients get INSERT (own rows) and SELECT (own rows),
--     never UPDATE or DELETE;
--   * RLS: authenticated learners insert and read only their own rows; anon gets nothing;
--   * rate limit: at most 10 reports per hour per learner, matching the local endpoint.
--
-- Where reports are read: the admin uses the Supabase service role (Table Editor or SQL),
-- which bypasses RLS. Learners only ever see their own rows.

create table if not exists public.issue_reports (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  category text not null,
  message text not null,
  context jsonb not null default '{}'::jsonb,
  status text not null default 'new',
  constraint issue_reports_category_check
    check (category in ('typo_wording', 'wrong_answer', 'confusing', 'broken', 'other')),
  constraint issue_reports_message_len_check
    check (char_length(message) <= 1000),
  constraint issue_reports_other_needs_message_check
    check (category <> 'other' or char_length(btrim(message)) > 0),
  constraint issue_reports_context_len_check
    check (char_length(context::text) <= 4000),
  constraint issue_reports_status_check
    check (status in ('new', 'open', 'resolved', 'dismissed'))
);

create index if not exists issue_reports_user_created_idx on public.issue_reports (user_id, created_at desc);

alter table public.issue_reports enable row level security;

create policy issue_reports_insert_own on public.issue_reports
  for insert to authenticated
  with check (user_id = auth.uid());

create policy issue_reports_select_own on public.issue_reports
  for select to authenticated
  using (user_id = auth.uid());

-- No update or delete policies: clients can never change or remove a report.

-- At most 10 reports per learner per hour (the 11th within the hour raises).
create or replace function public.enforce_issue_report_rate_limit() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_recent integer;
begin
  if v_uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  select count(*) into v_recent
    from public.issue_reports r
   where r.user_id = v_uid
     and r.created_at > now() - interval '1 hour';
  if v_recent >= 10 then
    raise exception 'Too many reports this hour. Please try again in a little while.';
  end if;
  return new;
end;
$$;

create trigger issue_report_rate_limit before insert on public.issue_reports
  for each row execute function public.enforce_issue_report_rate_limit();

revoke all on function public.enforce_issue_report_rate_limit() from public, anon, authenticated;

-- Default privileges would hand anon and authenticated every table right; narrow them.
revoke all on public.issue_reports from anon;
revoke all on public.issue_reports from authenticated;
grant insert, select on public.issue_reports to authenticated;
