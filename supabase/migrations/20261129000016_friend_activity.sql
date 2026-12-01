-- Friend activity: "a friend finished a unit" events (notifications stage 3).
--
-- Depends on 0001-0012. Nothing here is applied live; this is a staged migration.
--
-- Privacy
--   * friend_activity rows are never readable through the table: RLS is on, there is no select
--     policy and no grant, so even the actor cannot select their own rows directly.
--   * Friends read each other's events only through friend_feed(p_since), a security definer
--     RPC that returns rows of accepted friends and nobody else's.
--   * Only the actor inserts, about themselves, through record_unit_completed(). The idempotency
--     key is (actor, course, unit): finishing the same unit again never duplicates the row.
--   * Retention: the feed read prunes rows older than 30 days, so the table stays small.

create table if not exists public.friend_activity (
  id bigint generated always as identity primary key,
  actor_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null check (kind in ('unit_completed')),
  course_id uuid not null references public.courses (id) on delete cascade,
  unit_id text not null check (char_length(unit_id) between 1 and 80),
  unit_title text not null default '' check (char_length(unit_title) <= 160),
  created_at timestamptz not null default now(),
  unique (actor_id, course_id, unit_id)
);
create index if not exists friend_activity_recent_idx on public.friend_activity (created_at);

alter table public.friend_activity enable row level security;
revoke all on table public.friend_activity from public, anon, authenticated;

-- Called from the app's existing unit-completion path. The actor records their own event only.
create or replace function public.record_unit_completed(p_course_id uuid, p_unit_id text, p_unit_title text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_course_id is null or btrim(coalesce(p_unit_id, '')) = '' then
    raise exception 'A course and a unit are required' using errcode = '22023';
  end if;
  insert into public.friend_activity (actor_id, kind, course_id, unit_id, unit_title)
  values (v_user, 'unit_completed', p_course_id, btrim(p_unit_id),
          coalesce(nullif(btrim(p_unit_title), ''), btrim(p_unit_id)))
  on conflict (actor_id, course_id, unit_id) do nothing;
end;
$$;

-- Only accepted friends' rows, newer than the cursor. The same call prunes expired history.
create or replace function public.friend_feed(p_since timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  delete from public.friend_activity where created_at < now() - interval '30 days';
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'username', p.username, 'display_name', p.display_name,
             'kind', a.kind, 'course_id', a.course_id, 'unit_id', a.unit_id,
             'unit_title', a.unit_title, 'created_at', a.created_at)
           order by a.created_at)
      from public.friend_activity a
      join public.friendships f on f.friend_id = a.actor_id
      join public.profiles p on p.id = a.actor_id
     where f.user_id = v_user
       and public.are_friends(v_user, a.actor_id)
       and a.created_at > coalesce(p_since, now() - interval '30 days')), '[]'::jsonb);
end;
$$;

revoke all on function public.record_unit_completed(uuid, text, text) from public, anon;
revoke all on function public.friend_feed(timestamptz) from public, anon;
grant execute on function public.record_unit_completed(uuid, text, text) to authenticated;
grant execute on function public.friend_feed(timestamptz) to authenticated;
