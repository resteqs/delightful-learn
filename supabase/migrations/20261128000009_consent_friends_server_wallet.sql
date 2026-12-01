-- Consent-based friendships, private profiles and a server-owned account wallet.
--
-- Depends on 0001-0008. 0006-0008 are left as written; everything they got wrong is fixed here.
--
-- Privacy
--   * profiles: a learner reads only their own row. Accepted friends see display fields
--     (handle, display name, mascot, XP, weekly XP, streak, current step) through RPCs only.
--   * course_members: a learner reads only their own memberships. Course mates are invisible.
--   * friendships need explicit consent from both people. Opening a ?friend= link never acts by
--     itself: the client asks, and only an explicit Accept calls accept_friend_link(), which
--     needs the sender's current link token. A typed handle sends a request the other person
--     must accept. Every friendship change takes the same pair lock. Removing a friend revokes
--     the links both people had shared with each other until they rotate them.
--
-- Rewards
--   * Clients cannot write XP, gems, weekly XP, streaks, freezes, boosters, cosmetics ownership,
--     daily goal, quest or achievement state (column privileges + a meta-stripping trigger).
--   * Every change goes through public.claim_rewards(), a security definer RPC that locks the
--     caller's profile row (one account wallet across all courses and tabs), uses the server's
--     UTC day, records each claim in public.reward_ledger under a server-built idempotency key,
--     and applies caps. A capped but valid completion is recorded at zero payout.
--   * Only admin-approved course revisions (public.reward_courses, bound to a content hash) earn
--     wallet or ranked rewards. Other courses keep learning progress but earn nothing ranked.
--   * Legacy (pre-cutover) XP is display-only (profiles.legacy_xp, 'legacy' ledger rows); it never
--     feeds ranking, caps, quests or achievements. All XP sums are bigint.
--
-- Still trust-the-client (a static course cannot prove an answer): whether a step was answered
-- correctly or a code check passed, the "first try" flag, the combo count, and the recall rating.

-- =============================================================================
-- 1. Profiles: own row only; clients edit only their look and path position
-- =============================================================================

alter table public.profiles
  add column if not exists daily_goal_claimed_date text not null default '',
  add column if not exists gems_earned_today integer not null default 0 check (gems_earned_today >= 0),
  add column if not exists gems_earned_date text not null default '',
  add column if not exists legacy_xp bigint not null default 0 check (legacy_xp >= 0),
  add column if not exists badge_boost_uses bigint not null default 0 check (badge_boost_uses >= 0);

alter table public.profiles
  alter column xp type bigint,
  alter column weekly_xp type bigint,
  alter column daily_xp type bigint,
  alter column gems set default 20;

drop policy if exists "profiles_read_authenticated" on public.profiles;
drop policy if exists "profiles_read_own" on public.profiles;
create policy "profiles_read_own"
  on public.profiles for select
  to authenticated
  using (id = (select auth.uid()));

-- Profiles are created by the auth.users trigger (ensure_profile); clients never insert them.
drop policy if exists "profiles_insert_own" on public.profiles;

revoke all on table public.profiles from public, anon, authenticated;
grant select on table public.profiles to authenticated;
grant update (display_name, mascot_color, mascot_accessory, mascot_shape, mascot_effect,
              current_step_id, completed_steps)
  on table public.profiles to authenticated;

-- =============================================================================
-- 2. Course members see only their own membership rows
-- =============================================================================

drop policy if exists "course_members_select" on public.course_members;
drop policy if exists "course_members_select_own" on public.course_members;
create policy "course_members_select_own"
  on public.course_members for select
  to authenticated
  using (user_id = (select auth.uid()));

-- No policy uses it any more; it only let callers probe who shares a course with them.
revoke all on function public.shares_course_with(uuid) from public, anon, authenticated;

-- =============================================================================
-- 3. Friendships with consent
-- =============================================================================

create table if not exists public.friend_requests (
  from_id uuid not null references public.profiles (id) on delete cascade,
  to_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (from_id, to_id),
  check (from_id <> to_id)
);
create index if not exists friend_requests_to_idx on public.friend_requests (to_id);

-- The secret half of a learner's own friend link (#ft= fragment).
create table if not exists public.friend_link_tokens (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  token text not null unique check (token ~ '^[a-f0-9]{32}$'),
  created_at timestamptz not null default now()
);

-- After a removal, links either side issued before revoked_at no longer work for that pair.
create table if not exists public.friend_link_revocations (
  owner_id uuid not null references public.profiles (id) on delete cascade,
  other_id uuid not null references public.profiles (id) on delete cascade,
  revoked_at timestamptz not null default now(),
  primary key (owner_id, other_id)
);

alter table public.friend_requests enable row level security;
alter table public.friend_link_tokens enable row level security;
alter table public.friend_link_revocations enable row level security;
revoke all on table public.friend_requests, public.friend_link_tokens, public.friend_link_revocations
  from public, anon, authenticated;

-- Friendship rows change only through the RPCs below (they take the pair lock).
drop policy if exists "friendships_insert_own" on public.friendships;
drop policy if exists "friendships_delete_own" on public.friendships;
revoke all on table public.friendships from public, anon, authenticated;
grant select on table public.friendships to authenticated;

-- Legacy: before 0009 anyone could insert a one-way edge. Only mutual pairs survive as friends;
-- a one-way edge becomes a pending request the other side can accept.
insert into public.friend_requests (from_id, to_id, created_at)
select f.user_id, f.friend_id, f.created_at
  from public.friendships f
 where not exists (select 1 from public.friendships r
                    where r.user_id = f.friend_id and r.friend_id = f.user_id)
on conflict do nothing;

delete from public.friendships f
 where not exists (select 1 from public.friendships r
                    where r.user_id = f.friend_id and r.friend_id = f.user_id);

create or replace function public.are_friends(p_a uuid, p_b uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.friendships f where f.user_id = p_a and f.friend_id = p_b)
     and exists (select 1 from public.friendships f where f.user_id = p_b and f.friend_id = p_a);
$$;

-- Every request, acceptance, cancellation and removal for a pair runs under this lock.
create or replace function public.friend_pair_lock(p_a uuid, p_b uuid)
returns void
language sql
volatile
security definer
set search_path = ''
as $$
  select pg_advisory_xact_lock(hashtextextended(least(p_a, p_b)::text || greatest(p_a, p_b)::text, 7));
$$;

create or replace function public.make_friends(p_a uuid, p_b uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.friendships (user_id, friend_id)
  values (p_a, p_b), (p_b, p_a)
  on conflict (user_id, friend_id) do nothing;
  delete from public.friend_requests r
   where (r.from_id = p_a and r.to_id = p_b) or (r.from_id = p_b and r.to_id = p_a);
end;
$$;

-- Display fields only. Callers must check friendship (or self) before using it.
-- xp here is the display total (legacy + earned); ranking uses weekly_xp, then earned xp.
create or replace function public.friend_card(p_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p.id, 'username', p.username, 'display_name', p.display_name,
    'mascot_color', p.mascot_color, 'mascot_accessory', p.mascot_accessory,
    'mascot_shape', p.mascot_shape, 'mascot_effect', p.mascot_effect,
    'xp', p.legacy_xp + p.xp,
    'weekly_xp', case when (p.weekly_xp_reset_at at time zone 'utc')::date
                           >= date_trunc('week', now() at time zone 'utc')::date
                      then p.weekly_xp else 0 end,
    'streak_days', p.streak_days,
    'streak_on_ice', jsonb_typeof(p.streak_frozen_dates) = 'array'
                     and p.streak_frozen_dates ? to_char((now() at time zone 'utc')::date - 1, 'YYYY-MM-DD'),
    'current_step_id', p.current_step_id)
  from public.profiles p where p.id = p_id;
$$;

create or replace function public.profile_id_by_username(p_username text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select p.id from public.profiles p where p.username = lower(ltrim(btrim(coalesce(p_username, '')), '@'));
$$;

create or replace function public.my_friend_token()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_token text;
begin
  if v_uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  insert into public.friend_link_tokens (user_id, token)
  values (v_uid, replace(gen_random_uuid()::text, '-', ''))
  on conflict (user_id) do nothing;
  select t.token into v_token from public.friend_link_tokens t where t.user_id = v_uid;
  return v_token;
end;
$$;

-- Invalidates every friend link the learner has shared so far.
create or replace function public.rotate_friend_token()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_token text := replace(gen_random_uuid()::text, '-', '');
begin
  if v_uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  insert into public.friend_link_tokens (user_id, token, created_at) values (v_uid, v_token, clock_timestamp())
  on conflict (user_id) do update set token = excluded.token, created_at = excluded.created_at;
  return v_token;
end;
$$;

-- Knowing a handle only proves you know a handle, so it returns nothing but the handle.
create or replace function public.find_user_by_username(p_username text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_username text := lower(ltrim(btrim(coalesce(p_username, '')), '@'));
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if v_username !~ '^[a-z0-9_]{2,24}$' then
    raise exception 'Invalid username' using errcode = '22023';
  end if;
  return (select jsonb_build_object('username', p.username) from public.profiles p where p.username = v_username);
end;
$$;

-- 0006's one-call "befriend by handle" is gone; the explicit RPCs below replace it.
drop function if exists public.accept_friend_invite(text);
drop function if exists public.accept_friend_invite(text, text);

-- Resolves the other learner for the friendship RPCs; raises for bad, unknown or own handles.
create or replace function public.friend_target(p_username text)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_username text := lower(ltrim(btrim(coalesce(p_username, '')), '@'));
  v_target uuid;
begin
  if v_user is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if v_username !~ '^[a-z0-9_]{2,24}$' then
    raise exception 'Invalid username' using errcode = '22023';
  end if;
  v_target := public.profile_id_by_username(v_username);
  if v_target is null then
    raise exception 'User not found' using errcode = 'P0002';
  end if;
  if v_target = v_user then
    raise exception 'Cannot add yourself as a friend' using errcode = '22023';
  end if;
  return v_target;
end;
$$;

-- An explicit, typed request. If the other learner already asked, both have now asked: friends.
create or replace function public.send_friend_request(p_username text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_target uuid := public.friend_target(p_username);
begin
  perform public.friend_pair_lock(v_user, v_target);
  if public.are_friends(v_user, v_target) then
    return public.friend_card(v_target) || jsonb_build_object('status', 'friends', 'already_friends', true);
  end if;
  if exists (select 1 from public.friend_requests r where r.from_id = v_target and r.to_id = v_user) then
    perform public.make_friends(v_user, v_target);
    return public.friend_card(v_target) || jsonb_build_object('status', 'friends', 'already_friends', false);
  end if;
  if (select count(*) from public.friend_requests r where r.from_id = v_user) >= 50 then
    raise exception 'Too many pending friend requests' using errcode = '54000';
  end if;
  insert into public.friend_requests (from_id, to_id) values (v_user, v_target)
  on conflict (from_id, to_id) do nothing;
  return jsonb_build_object('status', 'requested', 'username', lower(ltrim(btrim(p_username), '@')), 'already_friends', false);
end;
$$;

-- Called only after the recipient pressed Accept on a link. The token must be the sender's
-- current one, issued after any removal between the two; otherwise nothing happens.
create or replace function public.accept_friend_link(p_username text, p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_target uuid := public.friend_target(p_username);
  v_token public.friend_link_tokens%rowtype;
begin
  perform public.friend_pair_lock(v_user, v_target);
  if public.are_friends(v_user, v_target) then
    return public.friend_card(v_target) || jsonb_build_object('status', 'friends', 'already_friends', true);
  end if;
  -- Row lock: a concurrent rotation either finishes first (old token fails) or waits for us.
  select * into v_token from public.friend_link_tokens t where t.user_id = v_target for update;
  if v_token.user_id is null
     or p_token is null
     or v_token.token <> lower(btrim(p_token))
     or exists (select 1 from public.friend_link_revocations r
                 where r.owner_id = v_target and r.other_id = v_user and r.revoked_at >= v_token.created_at) then
    raise exception 'This friend link is no longer valid' using errcode = '22023';
  end if;
  perform public.make_friends(v_user, v_target);
  return public.friend_card(v_target) || jsonb_build_object('status', 'friends', 'already_friends', false);
end;
$$;

create or replace function public.respond_friend_request(p_username text, p_accept boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_from uuid := public.friend_target(p_username);
begin
  perform public.friend_pair_lock(v_user, v_from);
  if not exists (select 1 from public.friend_requests r where r.from_id = v_from and r.to_id = v_user) then
    raise exception 'No pending request from that user' using errcode = 'P0002';
  end if;
  if coalesce(p_accept, false) then
    perform public.make_friends(v_user, v_from);
    return public.friend_card(v_from) || jsonb_build_object('status', 'friends');
  end if;
  delete from public.friend_requests r where r.from_id = v_from and r.to_id = v_user;
  return jsonb_build_object('status', 'declined');
end;
$$;

create or replace function public.cancel_friend_request(p_username text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_target uuid := public.friend_target(p_username);
begin
  perform public.friend_pair_lock(v_user, v_target);
  delete from public.friend_requests r where r.from_id = v_user and r.to_id = v_target;
end;
$$;

-- Removes both edges and any requests, and revokes both people's earlier links for this pair.
create or replace function public.remove_friend(p_username text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_target uuid := public.friend_target(p_username);
begin
  perform public.friend_pair_lock(v_user, v_target);
  delete from public.friendships f
   where (f.user_id = v_user and f.friend_id = v_target) or (f.user_id = v_target and f.friend_id = v_user);
  delete from public.friend_requests r
   where (r.from_id = v_user and r.to_id = v_target) or (r.from_id = v_target and r.to_id = v_user);
  insert into public.friend_link_revocations (owner_id, other_id, revoked_at)
  values (v_user, v_target, clock_timestamp()), (v_target, v_user, clock_timestamp())
  on conflict (owner_id, other_id) do update set revoked_at = excluded.revoked_at;
end;
$$;

-- Incoming requests show who asked (they chose to reveal themselves); outgoing show only the handle.
create or replace function public.list_friend_requests()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'incoming', coalesce((
      select jsonb_agg(jsonb_build_object('username', p.username, 'display_name', p.display_name,
                                          'mascot_color', p.mascot_color) order by r.created_at)
        from public.friend_requests r join public.profiles p on p.id = r.from_id
       where r.to_id = v_user), '[]'::jsonb),
    'outgoing', coalesce((
      select jsonb_agg(jsonb_build_object('username', p.username) order by r.created_at)
        from public.friend_requests r join public.profiles p on p.id = r.to_id
       where r.from_id = v_user), '[]'::jsonb));
end;
$$;

create or replace function public.get_friend_profiles()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(public.friend_card(f.friend_id))
      from public.friendships f
     where f.user_id = v_user and public.are_friends(v_user, f.friend_id)), '[]'::jsonb);
end;
$$;

-- =============================================================================
-- 4. Approved course revisions, reward ledger, achievement table
-- =============================================================================

-- Rewards come only from course revisions an admin approved. The approval is bound to a hash of
-- the content, so editing an approved course stops its rewards until it is approved again.
create table if not exists public.reward_courses (
  course_id uuid primary key references public.courses (id) on delete cascade,
  content_sha text not null check (content_sha ~ '^[a-f0-9]{64}$'),
  approved_at timestamptz not null default now()
);
alter table public.reward_courses enable row level security;
revoke all on table public.reward_courses from public, anon, authenticated;

create or replace function public.course_content_sha(p_content jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select encode(sha256(convert_to(p_content::text, 'UTF8')), 'hex');
$$;

create or replace function public.reward_course_approved(p_course_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.reward_courses r join public.courses c on c.id = r.course_id
                  where r.course_id = p_course_id and r.content_sha = public.course_content_sha(c.content));
$$;

-- The system-seeded RL & PPO course (no creator) is approved as it stands. course_export's seed
-- SQL re-approves it whenever it refreshes the content.
insert into public.reward_courses (course_id, content_sha)
select c.id, public.course_content_sha(c.content)
  from public.courses c
 where c.slug = 'slopoly-rl-ppo' and c.creator_id is null
on conflict (course_id) do update set content_sha = excluded.content_sha, approved_at = now();

create table if not exists public.reward_ledger (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  claim_key text not null check (char_length(claim_key) <= 200),
  kind text not null check (kind in ('legacy', 'step', 'lesson', 'unit', 'review', 'sprint',
                                     'chest', 'quest', 'achievement', 'shop', 'boost')),
  course_id uuid references public.courses (id) on delete set null,
  activity_date date not null,
  xp bigint not null default 0,
  gems integer not null default 0,
  legacy boolean not null default false,  -- imported at cutover: completion only, never counted
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (user_id, claim_key)
);
create index if not exists reward_ledger_day_idx on public.reward_ledger (user_id, activity_date, kind);
create index if not exists reward_ledger_course_idx on public.reward_ledger (user_id, course_id, kind);

alter table public.reward_ledger enable row level security;
revoke all on table public.reward_ledger from public, anon, authenticated;
grant select on table public.reward_ledger to authenticated;
drop policy if exists "reward_ledger_select_own" on public.reward_ledger;
create policy "reward_ledger_select_own"
  on public.reward_ledger for select
  to authenticated
  using (user_id = (select auth.uid()));

create table if not exists public.reward_achievements (
  id text primary key,
  gems integer not null check (gems between 0 and 200),
  metric text not null,
  tier integer not null check (tier between 1 and 3),
  target integer not null check (target > 0),
  unique (metric, tier)
);
alter table public.reward_achievements enable row level security;
revoke all on table public.reward_achievements from public, anon, authenticated;
-- Keep legacy IDs at their original milestones so backfill recognizes earned medals.
insert into public.reward_achievements (id, gems, metric, tier, target) values
  ('first_step', 15, 'steps', 1, 1), ('first_move_silver', 30, 'steps', 2, 10), ('first_move_gold', 60, 'steps', 3, 30),
  ('combo_3', 20, 'combo', 1, 3), ('combo_5', 35, 'combo', 2, 5), ('combo_gold', 65, 'combo', 3, 8),
  ('code_cracker', 30, 'code', 1, 1), ('code_cracker_silver', 45, 'code', 2, 3), ('code_cracker_gold', 75, 'code', 3, 8),
  ('lab_explorer', 25, 'labs', 1, 1), ('lab_explorer_silver', 40, 'labs', 2, 3), ('lab_explorer_gold', 70, 'labs', 3, 5),
  ('card_shark', 25, 'cards', 1, 10), ('card_shark_silver', 45, 'cards', 2, 30), ('card_shark_gold', 75, 'cards', 3, 60),
  ('style_icon', 15, 'style', 1, 1), ('style_icon_silver', 25, 'style', 2, 2), ('style_icon_gold', 45, 'style', 3, 4),
  ('district_clear', 40, 'units', 1, 1), ('district_clear_silver', 55, 'units', 2, 3), ('district_clear_gold', 85, 'units', 3, 6),
  ('course_bronze', 25, 'course', 1, 25), ('halfway_hero', 50, 'course', 2, 50), ('full_mastery', 100, 'course', 3, 100),
  ('ppo_bronze', 20, 'M4', 1, 25), ('ppo_silver', 40, 'M4', 2, 60), ('ppo_boss', 75, 'M4', 3, 100),
  ('streak_3', 25, 'streak', 1, 3), ('streak_7', 50, 'streak', 2, 7), ('streak_gold', 90, 'streak', 3, 21),
  ('ice_saver', 30, 'freezes', 1, 1), ('ice_saver_silver', 45, 'freezes', 2, 3), ('ice_saver_gold', 70, 'freezes', 3, 7),
  ('booster_pro', 30, 'boosts', 1, 1), ('booster_pro_silver', 45, 'boosts', 2, 4), ('booster_pro_gold', 70, 'boosts', 3, 10),
  ('social_butterfly', 25, 'friends', 1, 1), ('social_butterfly_silver', 35, 'friends', 2, 3), ('social_butterfly_gold', 55, 'friends', 3, 6),
  ('classical_bronze', 15, 'M6', 1, 25), ('classical_silver', 30, 'M6', 2, 60), ('classical_scholar', 50, 'M6', 3, 100),
  ('beyond_ppo_bronze', 20, 'M7', 1, 25), ('beyond_ppo_silver', 35, 'M7', 2, 60), ('beyond_ppo', 60, 'M7', 3, 100),
  ('monopoly_bronze', 20, 'M8', 1, 25), ('monopoly_silver', 40, 'M8', 2, 60), ('monopoly_scaler', 75, 'M8', 3, 100)
on conflict (id) do update
   set gems = excluded.gems, metric = excluded.metric, tier = excluded.tier, target = excluded.target;

-- Canonical lesson for a lesson id or its first-step alias (the client accepts both).
create or replace function public.course_lesson(p_content jsonb, p_ref text)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select l
    from jsonb_array_elements(case when jsonb_typeof(p_content->'districts') = 'array'
                                   then p_content->'districts' else '[]'::jsonb end) d
   cross join lateral jsonb_array_elements(case when jsonb_typeof(d->'lessons') = 'array'
                                                then d->'lessons' else '[]'::jsonb end) l
   where l->>'id' = p_ref or l->'step_ids'->>0 = p_ref
   order by (l->>'id' = p_ref) desc
   limit 1;
$$;

-- =============================================================================
-- 5. course_progress: clients keep learning state, never reward state
-- =============================================================================

revoke all on table public.course_progress from public, anon, authenticated;
grant select on table public.course_progress to authenticated;
grant insert (course_id, user_id, combo, completed_events, srs_state, meta) on table public.course_progress to authenticated;
grant update (combo, completed_events, srs_state, meta) on table public.course_progress to authenticated;

create or replace function public.wallet_meta_keys()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array[
    'gems', 'weekly_xp', 'weekly_xp_reset_date', 'streak_freezes', 'streak_frozen_dates',
    'last_active_date', 'xp_boost_until', 'xp_boost_mult', 'xp_boost_tokens', 'daily_xp',
    'daily_xp_date', 'daily_goal', 'daily_goal_claimed_date', 'daily_goal_reward_date',
    'unlocked_cosmetics', 'unit_rewards', 'quest_date', 'quest_progress', 'quest_claimed_date'];
$$;

-- Wallet copies in meta are display caches at best; the profile row and ledger are the truth.
create or replace function public.strip_progress_wallet()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if jsonb_typeof(new.meta) <> 'object' then
    new.meta := '{}'::jsonb;
  end if;
  new.meta := new.meta - public.wallet_meta_keys();
  return new;
end;
$$;

drop trigger if exists course_progress_strip_wallet on public.course_progress;
create trigger course_progress_strip_wallet
  before insert or update on public.course_progress
  for each row execute function public.strip_progress_wallet();

-- Only rows that actually carry wallet keys are rewritten, so other rows keep their version
-- (updated_at) and pre-cutover recovery snapshots stay valid.
update public.course_progress
   set meta = meta - public.wallet_meta_keys()
 where jsonb_typeof(meta) = 'object' and meta ?| public.wallet_meta_keys();

-- =============================================================================
-- 6. Legacy backfill (display-only; never pays or ranks twice)
-- =============================================================================
--   * All XP earned before the cutover is display-only: one 'legacy' ledger row per course (course
--     XP display) and profiles.legacy_xp (account display). profiles.xp, the ranked figure, starts
--     at 0 and counts only server-awarded XP. All sums are bigint.
--   * step-* events of approved courses whose steps still exist become zero-XP legacy 'step' rows:
--     completion markers for chests and lesson/unit checks, excluded from every daily counter.
--   * chest-* events are resolved through the course's lesson catalog to the canonical lesson id.
--   * ach-* markers and every id already in profiles.achievements count as claimed (0 gems).
--   * Only well-formed calendar dates on or before the cutover day are carried over.

create or replace function public.try_date(p_text text)
returns date
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_text !~ '^\d{4}-\d{2}-\d{2}$' then
    return null;
  end if;
  return p_text::date;
exception when others then
  return null;
end;
$$;

insert into public.reward_ledger (user_id, claim_key, kind, course_id, activity_date, xp, legacy, detail)
select cp.user_id, 'legacy:' || cp.course_id, 'legacy', cp.course_id,
       least((cp.updated_at at time zone 'utc')::date, (now() at time zone 'utc')::date),
       cp.xp::bigint, true, '{}'::jsonb
  from public.course_progress cp
  join public.profiles p on p.id = cp.user_id
 where cp.xp > 0
on conflict (user_id, claim_key) do nothing;

insert into public.reward_ledger (user_id, claim_key, kind, course_id, activity_date, legacy, detail)
select distinct cp.user_id, 'step:' || cp.course_id || ':' || (s->>'id'), 'step', cp.course_id,
       (now() at time zone 'utc')::date, true,
       jsonb_build_object('step_kind', s->>'kind')
  from public.course_progress cp
  join public.profiles p on p.id = cp.user_id
  join public.courses c on c.id = cp.course_id
 cross join lateral jsonb_array_elements(case when jsonb_typeof(c.content->'districts') = 'array'
                                              then c.content->'districts' else '[]'::jsonb end) d
 cross join lateral jsonb_array_elements(case when jsonb_typeof(d->'steps') = 'array'
                                              then d->'steps' else '[]'::jsonb end) s
 where public.reward_course_approved(c.id)
   and jsonb_typeof(cp.completed_events) = 'array'
   and cp.completed_events ? ('step-' || (s->>'id'))
on conflict (user_id, claim_key) do nothing;

insert into public.reward_ledger (user_id, claim_key, kind, course_id, activity_date, legacy)
select distinct cp.user_id, 'chest:' || cp.course_id || ':' || (public.course_lesson(c.content, substr(e.value, 7))->>'id'),
       'chest', cp.course_id, (now() at time zone 'utc')::date, true
  from public.course_progress cp
  join public.profiles p on p.id = cp.user_id
  join public.courses c on c.id = cp.course_id
 cross join lateral jsonb_array_elements_text(
       case when jsonb_typeof(cp.completed_events) = 'array' then cp.completed_events else '[]'::jsonb end) e
 where e.value like 'chest-%' and char_length(e.value) between 7 and 200
   and public.reward_course_approved(c.id)
   and public.course_lesson(c.content, substr(e.value, 7)) is not null
on conflict (user_id, claim_key) do nothing;

insert into public.reward_ledger (user_id, claim_key, kind, activity_date, legacy)
select distinct x.user_id, 'ach:' || x.ach, 'achievement', (now() at time zone 'utc')::date, true
  from (
    select cp.user_id, substr(e.value, 5) as ach
      from public.course_progress cp
     cross join lateral jsonb_array_elements_text(
           case when jsonb_typeof(cp.completed_events) = 'array' then cp.completed_events else '[]'::jsonb end) e
     where e.value like 'ach-%'
    union
    select p.id, a.value
      from public.profiles p
     cross join lateral jsonb_array_elements_text(
           case when jsonb_typeof(p.achievements) = 'array' then p.achievements else '[]'::jsonb end) a
  ) x
  join public.profiles p on p.id = x.user_id
  join public.reward_achievements ra on ra.id = x.ach
on conflict (user_id, claim_key) do nothing;

update public.profiles p
   set legacy_xp = greatest(p.xp, coalesce((select sum(l.xp) from public.reward_ledger l
                                              where l.user_id = p.id and l.kind = 'legacy'), 0))::bigint,
       xp = 0,
       weekly_xp = 0,
       daily_xp = 0,
       -- Legacy streaks were client-written: keep them for display, bounded so +1 can't overflow.
       streak_days = least(greatest(p.streak_days, 0), 3650),
       achievements = coalesce((select jsonb_agg(distinct substr(l.claim_key, 5))
                                  from public.reward_ledger l
                                 where l.user_id = p.id and l.kind = 'achievement'), '[]'::jsonb);

update public.profiles p
   set last_active_date = coalesce((
         select to_char(max(public.try_date(substr(e.value, 7))), 'YYYY-MM-DD')
           from public.course_progress cp
          cross join lateral jsonb_array_elements_text(
                case when jsonb_typeof(cp.completed_events) = 'array' then cp.completed_events else '[]'::jsonb end) e
          where cp.user_id = p.id
            and e.value like 'study-%'
            and public.try_date(substr(e.value, 7)) <= (now() at time zone 'utc')::date), '');

-- =============================================================================
-- 7. Wallet helpers (internal; callable only from claim_rewards)
-- =============================================================================

create or replace function public.utc_today() returns date
language sql stable set search_path = '' as $$ select (now() at time zone 'utc')::date $$;

-- Set the tier once per UTC day, using ranked XP before the first award.
create or replace function public.keep_daily_quest_target()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.daily_goal := 50;
  elsif new.daily_xp_date is distinct from old.daily_xp_date then
    new.daily_goal := case when old.xp >= 2100 then 150 when old.xp >= 600 then 100 else 50 end;
  else
    new.daily_goal := old.daily_goal;
  end if;
  return new;
end;
$$;

-- Repeatable gem sources (step +1, daily goal, chest, quest) stop paying after this per day.
-- One-time achievements are exempt.
create or replace function public.reward_daily_gem_cap() returns integer
language sql immutable set search_path = '' as $$ select 300 $$;

-- Paid step and review awards per account per day. Beyond it, completions record at zero payout.
create or replace function public.reward_daily_award_cap() returns integer
language sql immutable set search_path = '' as $$ select 200 $$;

create or replace function public.reward_paid_awards_today(p_uid uuid, p_day date) returns bigint
language sql stable security definer set search_path = '' as $$
  select count(*) from public.reward_ledger l
   where l.user_id = p_uid and l.activity_date = p_day and not l.legacy
     and l.kind in ('step', 'review') and l.xp > 0;
$$;

-- Adds up to p_amount gems, honoring the daily cap unless p_uncapped. Returns what was paid.
create or replace function public.wallet_add_gems(p_uid uuid, p_day date, p_amount integer, p_uncapped boolean default false)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today integer;
  v_pay integer;
begin
  if p_amount <= 0 then return 0; end if;
  select case when p.gems_earned_date = p_day::text then p.gems_earned_today else 0 end
    into v_today from public.profiles p where p.id = p_uid;
  v_pay := case when p_uncapped then p_amount
                else greatest(0, least(p_amount, public.reward_daily_gem_cap() - v_today)) end;
  update public.profiles p
     set gems = p.gems + v_pay,
         gems_earned_today = case when p_uncapped then v_today else v_today + v_pay end,
         gems_earned_date = p_day::text
   where p.id = p_uid;
  return v_pay;
end;
$$;

-- Mirrors applyDailyActivity in app.js and dopamine.award_xp: the next day extends the streak,
-- each missed day spends a freeze, too few freezes reset it. Milestones add a freeze (max 2).
create or replace function public.wallet_daily_activity(p_uid uuid, p_day date)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.profiles%rowtype;
  v_last date;
  v_gap integer;
  v_missed integer;
  v_iced jsonb;
  v_streak integer;
  v_freezes integer;
  v_saved boolean := false;
  v_earned boolean := false;
begin
  select * into v from public.profiles p where p.id = p_uid;
  if v.last_active_date = p_day::text then
    return jsonb_build_object('streak_saved_on_ice', false, 'freeze_earned', false);
  end if;
  v_last := public.try_date(v.last_active_date);
  if v_last is not null and v_last > p_day then
    v_last := null;  -- a stored future day (pre-cutover data) never blocks the streak
  end if;
  v_gap := coalesce(p_day - v_last, 0);
  v_missed := v_gap - 1;
  v_streak := least(v.streak_days, 3650);
  v_freezes := least(v.streak_freezes, 2);
  v_iced := case when jsonb_typeof(v.streak_frozen_dates) = 'array' then v.streak_frozen_dates else '[]'::jsonb end;
  if v_gap = 1 then
    v_streak := v_streak + 1;
  elsif v_missed >= 1 and v_missed <= v_freezes then
    v_freezes := v_freezes - v_missed;
    select coalesce(jsonb_agg(d order by d), '[]'::jsonb) into v_iced
      from (select d from (
              select distinct x.value as d from jsonb_array_elements_text(v_iced) x
              union
              select to_char(v_last + g, 'YYYY-MM-DD') from generate_series(1, v_missed) g
            ) u order by d desc limit 30) w;
    v_streak := v_streak + 1;
    v_saved := true;
  else
    v_streak := 1;
  end if;
  if v_streak in (3, 7, 14, 30) and v_freezes < 2 then
    v_freezes := v_freezes + 1;
    v_earned := true;
  end if;
  update public.profiles p
     set streak_days = v_streak, streak_freezes = v_freezes, streak_frozen_dates = v_iced,
         last_active_date = p_day::text
   where p.id = p_uid;
  return jsonb_build_object('streak_saved_on_ice', v_saved, 'freeze_earned', v_earned);
end;
$$;

-- Mirrors earnWalletXp: weekly/daily rollover, booster multiplier, +5 combo bonus at 3+,
-- +5 gems per award, and the first award that reaches the daily target pays 25 gems + 1 token.
create or replace function public.wallet_earn_xp(p_uid uuid, p_day date, p_points integer, p_combo integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.profiles%rowtype;
  v_monday date := p_day - (extract(isodow from p_day)::integer - 1);
  v_mult integer;
  v_gained bigint;
  v_goal boolean := false;
  v_gems integer;
begin
  select * into v from public.profiles p where p.id = p_uid;
  if (v.weekly_xp_reset_at at time zone 'utc')::date <> v_monday then
    update public.profiles p set weekly_xp = 0, weekly_xp_reset_at = (v_monday::timestamp at time zone 'utc')
     where p.id = p_uid;
  end if;
  if v.daily_xp_date <> p_day::text then
    update public.profiles p set daily_xp = 0, daily_xp_date = p_day::text where p.id = p_uid;
  end if;
  v_mult := case when v.xp_boost_until > now() then least(3, greatest(2, v.xp_boost_mult)) else 1 end;
  v_gained := (greatest(0, p_points) + case when coalesce(p_combo, 0) >= 3 then 5 else 0 end) * v_mult;
  update public.profiles p
     set xp = p.xp + v_gained, weekly_xp = p.weekly_xp + v_gained, daily_xp = p.daily_xp + v_gained
   where p.id = p_uid;
  v_gems := public.wallet_add_gems(p_uid, p_day, 1);
  select * into v from public.profiles p where p.id = p_uid;
  if v.daily_xp >= v.daily_goal and v.daily_goal_claimed_date <> p_day::text then
    v_gems := v_gems + public.wallet_add_gems(p_uid, p_day,
      case when v.daily_goal >= 150 then 20 when v.daily_goal >= 100 then 15 else 10 end);
    update public.profiles p
       set daily_goal_claimed_date = p_day::text
     where p.id = p_uid;
    v_goal := true;
  end if;
  return jsonb_build_object('gained', v_gained, 'mult', v_mult, 'gems', v_gems, 'daily_goal_reached', v_goal);
end;
$$;

-- Every step of a lesson/unit has a step row (live or legacy) for this course.
create or replace function public.reward_steps_done(p_uid uuid, p_course uuid, p_step_ids jsonb)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_typeof(p_step_ids) = 'array' and jsonb_array_length(p_step_ids) > 0
     and not exists (
       select 1 from jsonb_array_elements_text(p_step_ids) s
        where not exists (select 1 from public.reward_ledger l
                           where l.user_id = p_uid and l.claim_key = 'step:' || p_course || ':' || s.value));
$$;

-- Distinct days with live (non-legacy) activity among the last p_days days.
create or replace function public.reward_active_days(p_uid uuid, p_day date, p_days integer)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select count(distinct l.activity_date) from public.reward_ledger l
   where l.user_id = p_uid and not l.legacy and l.kind in ('step', 'review', 'sprint')
     and l.activity_date > p_day - p_days and l.activity_date <= p_day;
$$;

-- Achievement criteria, checked against stored progress in approved courses only.
create or replace function public.reward_achievement_met(p_uid uuid, p_id text, p_day date)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_badge public.reward_achievements%rowtype;
  v public.profiles%rowtype;
begin
  select * into v_badge from public.reward_achievements a where a.id = p_id;
  if not found then return false; end if;
  select * into v from public.profiles p where p.id = p_uid;

  case v_badge.metric
    when 'steps' then
      return (select count(*) from public.reward_ledger l where l.user_id = p_uid and l.kind = 'step') >= v_badge.target;
    when 'combo' then
      return exists (select 1 from public.reward_ledger l where l.user_id = p_uid and l.kind = 'step'
                        and not l.legacy and coalesce((l.detail->>'combo')::integer, 0) >= v_badge.target);
    when 'code', 'labs' then
      return (select count(*) from public.reward_ledger l where l.user_id = p_uid and l.kind = 'step'
               and l.detail->>'step_kind' = case v_badge.metric when 'code' then 'code' else 'live_lab' end) >= v_badge.target;
    when 'cards' then
      return (select count(distinct (l.course_id, l.detail->>'card_id')) from public.reward_ledger l
               where l.user_id = p_uid and l.kind = 'review') >= v_badge.target;
    when 'style' then
      return (lower(v.mascot_color) <> '#4f46e5')::integer + (v.mascot_accessory <> 'none')::integer
           + (v.mascot_shape <> 'cube')::integer + (v.mascot_effect <> 'none')::integer >= v_badge.target;
    when 'streak' then
      return v.streak_days >= v_badge.target and public.reward_active_days(p_uid, p_day, v_badge.target + 2) >= v_badge.target;
    when 'freezes' then
      return jsonb_typeof(v.streak_frozen_dates) = 'array' and jsonb_array_length(v.streak_frozen_dates) >= v_badge.target;
    when 'boosts' then
      return v.badge_boost_uses >= v_badge.target;
    when 'friends' then
      return (select count(*) from public.friendships f
               where f.user_id = p_uid and public.are_friends(p_uid, f.friend_id)) >= v_badge.target;
    else
      -- A named unit or course needs a fraction of its steps. Unit Complete counts whole units.
      return exists (
        select 1 from public.course_members cm join public.courses c on c.id = cm.course_id
         cross join lateral (
           select count(*) filter (where u.total > 0 and u.done = u.total) as units_done,
                  sum(u.total) as total, sum(u.done) as done
             from jsonb_array_elements(case when jsonb_typeof(c.content->'districts') = 'array'
                                            then c.content->'districts' else '[]'::jsonb end) d
            cross join lateral (
              select count(*) as total, count(*) filter (where exists (
                select 1 from public.reward_ledger l where l.user_id = p_uid
                 and l.claim_key = 'step:' || c.id || ':' || (s->>'id'))) as done
                from jsonb_array_elements(case when jsonb_typeof(d->'steps') = 'array'
                                               then d->'steps' else '[]'::jsonb end) s
            ) u
            where v_badge.metric in ('units', 'course') or d->>'id' = v_badge.metric
         ) totals
         where cm.user_id = p_uid and public.reward_course_approved(c.id)
           and case when v_badge.metric = 'units' then totals.units_done >= v_badge.target
                    else totals.total > 0 and totals.done * 100 >= totals.total * v_badge.target end);
  end case;
end;
$$;

-- The day's bonus quest (BONUS_QUESTS / bonusQuestFor; Python date.toordinal() % 3).
create or replace function public.reward_quest_for(p_day date)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select (array[
    '{"kind": "lessons", "target": 2}'::jsonb,
    '{"kind": "cards", "target": 6}'::jsonb,
    '{"kind": "first_try", "target": 5}'::jsonb
  ])[((p_day - date '0001-01-01' + 1) % 3) + 1];
$$;

-- Live rows only; the card quest counts distinct cards (a miss then a pass is one card).
create or replace function public.reward_quest_progress(p_uid uuid, p_day date)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select case public.reward_quest_for(p_day)->>'kind'
    when 'lessons' then (select count(*) from public.reward_ledger l
                          where l.user_id = p_uid and l.activity_date = p_day and not l.legacy and l.kind = 'lesson')
    when 'cards' then (select count(distinct (l.course_id, l.detail->>'card_id')) from public.reward_ledger l
                        where l.user_id = p_uid and l.activity_date = p_day and not l.legacy and l.kind = 'review')
    else (select count(*) from public.reward_ledger l
           where l.user_id = p_uid and l.activity_date = p_day and not l.legacy and l.kind = 'step'
             and l.detail->>'first_try' = 'true')
  end;
$$;

-- =============================================================================
-- 8. claim_rewards: the only way rewards change
-- =============================================================================
-- p_claims: [{ id, kind, ... }] with kind one of
--   step {step_id, first_try, combo}   review {card_id, quality}   sprint {}
--   chest {lesson_id}   quest {}   achievement {achievement_id}   shop {item_id}   boost {extend}
-- id is the client's durable nonce: it keys review, sprint, shop and boost claims and is echoed
-- in every result, so a retried batch (even across midnight) settles instead of paying again.
-- The day is always the server's UTC day. Each claim runs in its own savepoint. Statuses:
--   ok         applied (a capped completion is ok with paid = false)
--   duplicate  already recorded (chest duplicates return the stored reward)
--   unranked   the course revision isn't approved: learning progress only, no reward
--   rejected   permanently invalid (reason says why)
create or replace function public.claim_rewards(p_course_id uuid, p_claims jsonb default '[]'::jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_day date := public.utc_today();
  v_content jsonb;
  v_ranked boolean := false;
  v_claim jsonb;
  v_kind text;
  v_nonce text;
  v_key text;
  v_ledger bigint;
  v_results jsonb := '[]'::jsonb;
  v_res jsonb;
  v_step jsonb;
  v_district jsonb;
  v_points integer;
  v_earn jsonb;
  v_act jsonb;
  v_lesson jsonb;
  v_roll double precision;
  v_reward jsonb;
  v_paid integer;
  v_quest jsonb;
  v_item text;
  v_cost integer;
  v_combo integer;
  v_quality integer;
  v_capped boolean;
  v_p public.profiles%rowtype;
  v_course_xp bigint;
begin
  if v_uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_claims is null or jsonb_typeof(p_claims) <> 'array' or jsonb_array_length(p_claims) > 100 then
    raise exception 'Claims must be an array of at most 100 items' using errcode = '22023';
  end if;
  if p_course_id is not null then
    if not public.is_course_member(p_course_id) then
      raise exception 'Not a member of this course' using errcode = '42501';
    end if;
    select c.content into v_content from public.courses c where c.id = p_course_id;
    v_ranked := public.reward_course_approved(p_course_id);
  end if;

  -- One wallet per account: every claim from every course and tab queues on this row lock.
  perform 1 from public.profiles p where p.id = v_uid for update;
  if not found then
    raise exception 'Profile missing' using errcode = 'P0002';
  end if;

  for v_claim in select value from jsonb_array_elements(p_claims) loop
    v_kind := v_claim->>'kind';
    v_nonce := v_claim->>'id';
    v_res := jsonb_build_object('id', v_nonce, 'kind', v_kind);
    begin
      if v_nonce is null or v_nonce !~ '^[A-Za-z0-9_-]{8,64}$' then
        raise exception 'Invalid claim id';
      end if;
      if v_kind in ('step', 'review', 'chest') and v_content is null then
        raise exception 'This claim needs a course';
      end if;

      if v_kind in ('step', 'review', 'chest') and not v_ranked then
        v_res := v_res || jsonb_build_object('status', 'unranked');

      elsif v_kind = 'step' then
        v_step := null;
        v_district := null;
        select d, s into v_district, v_step
          from jsonb_array_elements(coalesce(v_content->'districts', '[]'::jsonb)) d
         cross join lateral jsonb_array_elements(coalesce(d->'steps', '[]'::jsonb)) s
         where s->>'id' = v_claim->>'step_id'
         limit 1;
        if v_step is null then raise exception 'Unknown step'; end if;
        v_key := 'step:' || p_course_id || ':' || (v_step->>'id');
        v_combo := least(greatest(coalesce((v_claim->>'combo')::integer, 0), 0), 1000);
        v_capped := public.reward_paid_awards_today(v_uid, v_day) >= public.reward_daily_award_cap();
        insert into public.reward_ledger (user_id, claim_key, kind, course_id, activity_date, detail)
        values (v_uid, v_key, 'step', p_course_id, v_day, jsonb_build_object(
                  'step_kind', v_step->>'kind', 'combo', v_combo,
                  'first_try', coalesce((v_claim->>'first_try')::boolean, false)))
        on conflict (user_id, claim_key) do nothing
        returning id into v_ledger;
        if v_ledger is null then
          v_res := v_res || jsonb_build_object('status', 'duplicate');
        else
          v_act := public.wallet_daily_activity(v_uid, v_day);
          if v_capped then
            -- A valid completion over the cap: recorded (chests, quests, achievements see it), unpaid.
            v_earn := jsonb_build_object('gained', 0, 'gems', 0, 'paid', false);
          else
            v_points := case v_step->>'kind'
              when 'bet' then 10 when 'story_concept' then 10 when 'viz' then 15 when 'live_lab' then 20
              when 'debrief' then 30 when 'mcq' then 20 when 'numeric' then 25 when 'poe' then 15
              when 'code' then case when jsonb_typeof(v_step->'xp') = 'number'
                                    then least(greatest((v_step->>'xp')::numeric, 0), 50)::integer else 35 end
              else 10 end;
            v_earn := public.wallet_earn_xp(v_uid, v_day, v_points, v_combo) || jsonb_build_object('paid', true);
            update public.reward_ledger l set xp = (v_earn->>'gained')::bigint, gems = (v_earn->>'gems')::integer
             where l.id = v_ledger;
          end if;
          for v_lesson in
            select l from jsonb_array_elements(coalesce(v_district->'lessons', '[]'::jsonb)) l
             where l->'step_ids' ? (v_step->>'id')
          loop
            if public.reward_steps_done(v_uid, p_course_id, v_lesson->'step_ids') then
              insert into public.reward_ledger (user_id, claim_key, kind, course_id, activity_date)
              values (v_uid, 'lesson:' || p_course_id || ':' || (v_lesson->>'id'), 'lesson', p_course_id, v_day)
              on conflict (user_id, claim_key) do nothing;
            end if;
          end loop;
          if public.reward_steps_done(v_uid, p_course_id,
               (select coalesce(jsonb_agg(s->'id'), '[]'::jsonb) from jsonb_array_elements(v_district->'steps') s)) then
            insert into public.reward_ledger (user_id, claim_key, kind, course_id, activity_date, detail)
            values (v_uid, 'unit:' || p_course_id || ':' || (v_district->>'id'), 'unit', p_course_id, v_day,
                    jsonb_build_object('district', v_district->>'id'))
            on conflict (user_id, claim_key) do nothing
            returning id into v_ledger;
            if v_ledger is not null then
              update public.profiles p set xp_boost_tokens = least(10, p.xp_boost_tokens + 1) where p.id = v_uid;
              v_earn := v_earn || jsonb_build_object('unit_token', true);
            end if;
          end if;
          v_res := v_res || jsonb_build_object('status', 'ok') || v_earn || v_act;
        end if;

      elsif v_kind = 'review' then
        if not exists (select 1 from jsonb_array_elements(coalesce(v_content->'cards', '[]'::jsonb)) c
                        where c->>'card_id' = v_claim->>'card_id') then
          raise exception 'Unknown card';
        end if;
        v_quality := (v_claim->>'quality')::integer;
        if v_quality is null or v_quality not in (0, 3, 4, 5) then
          raise exception 'Invalid rating';
        end if;
        v_key := 'review:' || v_nonce;
        if exists (select 1 from public.reward_ledger l where l.user_id = v_uid and l.claim_key = v_key) then
          v_res := v_res || jsonb_build_object('status', 'duplicate');
        else
          -- A card pays once per day (first passing rating), within the daily award cap.
          v_capped := v_quality < 3
            or exists (select 1 from public.reward_ledger l
                        where l.user_id = v_uid and l.kind = 'review' and l.activity_date = v_day
                          and l.course_id = p_course_id and l.detail->>'card_id' = v_claim->>'card_id' and l.xp > 0)
            or public.reward_paid_awards_today(v_uid, v_day) >= public.reward_daily_award_cap();
          insert into public.reward_ledger (user_id, claim_key, kind, course_id, activity_date, detail)
          values (v_uid, v_key, 'review', p_course_id, v_day,
                  jsonb_build_object('card_id', v_claim->>'card_id', 'quality', v_quality))
          returning id into v_ledger;
          v_act := public.wallet_daily_activity(v_uid, v_day);
          if v_capped then
            v_earn := jsonb_build_object('gained', 0, 'gems', 0, 'paid', false);
          else
            v_earn := public.wallet_earn_xp(v_uid, v_day, 10, 0) || jsonb_build_object('paid', true);
            update public.reward_ledger l set xp = (v_earn->>'gained')::bigint, gems = (v_earn->>'gems')::integer
             where l.id = v_ledger;
          end if;
          v_res := v_res || jsonb_build_object('status', 'ok') || v_earn || v_act;
        end if;

      elsif v_kind = 'sprint' then
        v_key := 'sprint:' || v_nonce;
        if exists (select 1 from public.reward_ledger l where l.user_id = v_uid and l.claim_key = v_key) then
          v_res := v_res || jsonb_build_object('status', 'duplicate');
        else
          if (select count(*) from public.reward_ledger l
               where l.user_id = v_uid and l.kind = 'sprint' and l.activity_date = v_day) >= 8 then
            raise exception 'Daily focus sprint limit reached';
          end if;
          if exists (select 1 from public.reward_ledger l where l.user_id = v_uid and l.kind = 'sprint'
                        and l.created_at > now() - interval '20 minutes') then
            raise exception 'Focus sprints are at least 20 minutes apart';
          end if;
          insert into public.reward_ledger (user_id, claim_key, kind, course_id, activity_date)
          values (v_uid, v_key, 'sprint', p_course_id, v_day) returning id into v_ledger;
          v_act := public.wallet_daily_activity(v_uid, v_day);
          v_earn := public.wallet_earn_xp(v_uid, v_day, 25, 0);
          update public.reward_ledger l set xp = (v_earn->>'gained')::bigint, gems = (v_earn->>'gems')::integer
           where l.id = v_ledger;
          v_res := v_res || jsonb_build_object('status', 'ok') || v_earn || v_act;
        end if;

      elsif v_kind = 'chest' then
        v_lesson := public.course_lesson(v_content, v_claim->>'lesson_id');
        if v_lesson is null then raise exception 'Unknown lesson'; end if;
        -- Keyed by the lesson's canonical id, so its first-step alias can't open a second chest.
        v_key := 'chest:' || p_course_id || ':' || (v_lesson->>'id');
        select l.detail into v_reward from public.reward_ledger l where l.user_id = v_uid and l.claim_key = v_key;
        if found then
          v_res := v_res || jsonb_build_object('status', 'duplicate',
                     'reward', case when v_reward ? 'kind' then v_reward end);
        else
          if not public.reward_steps_done(v_uid, p_course_id, v_lesson->'step_ids') then
            raise exception 'Finish every step of the lesson to open its chest';
          end if;
          select * into v_p from public.profiles p where p.id = v_uid;
          v_roll := random();
          v_reward := case
            when v_roll < 0.68 then '{"kind": "gems", "amount": 5}'
            when v_roll < 0.92 then '{"kind": "gems", "amount": 10}'
            when v_roll < 0.96 then '{"kind": "gems", "amount": 40}'
            when v_roll < 0.985 then '{"kind": "boost", "amount": 1}'
            else '{"kind": "freeze", "amount": 1}' end::jsonb;
          if (v_reward->>'kind' = 'freeze' and v_p.streak_freezes >= 2)
             or (v_reward->>'kind' = 'boost' and v_p.xp_boost_tokens >= 10) then
            v_reward := '{"kind": "gems", "amount": 10}'::jsonb;
          end if;
          v_paid := 0;
          if v_reward->>'kind' = 'gems' then
            v_paid := public.wallet_add_gems(v_uid, v_day, (v_reward->>'amount')::integer);
            v_reward := jsonb_build_object('kind', 'gems', 'amount', v_paid,
                                           'capped', v_paid < (v_reward->>'amount')::integer);
          elsif v_reward->>'kind' = 'boost' then
            update public.profiles p set xp_boost_tokens = p.xp_boost_tokens + 1 where p.id = v_uid;
          else
            update public.profiles p set streak_freezes = p.streak_freezes + 1 where p.id = v_uid;
          end if;
          insert into public.reward_ledger (user_id, claim_key, kind, course_id, activity_date, gems, detail)
          values (v_uid, v_key, 'chest', p_course_id, v_day, v_paid, v_reward);
          v_res := v_res || jsonb_build_object('status', 'ok', 'reward', v_reward);
        end if;

      elsif v_kind = 'quest' then
        v_quest := public.reward_quest_for(v_day);
        v_key := 'quest:' || v_day || ':' || (v_quest->>'kind');
        if exists (select 1 from public.reward_ledger l where l.user_id = v_uid and l.claim_key = v_key) then
          v_res := v_res || jsonb_build_object('status', 'duplicate');
        else
          if public.reward_quest_progress(v_uid, v_day) < (v_quest->>'target')::integer then
            raise exception 'Quest not finished yet';
          end if;
          v_paid := public.wallet_add_gems(v_uid, v_day, 15);
          insert into public.reward_ledger (user_id, claim_key, kind, activity_date, gems, detail)
          values (v_uid, v_key, 'quest', v_day, v_paid, v_quest);
          v_res := v_res || jsonb_build_object('status', 'ok', 'gems', v_paid);
        end if;

      elsif v_kind = 'achievement' then
        select ra.gems into v_paid from public.reward_achievements ra where ra.id = v_claim->>'achievement_id';
        if v_paid is null then raise exception 'Unknown achievement'; end if;
        v_key := 'ach:' || (v_claim->>'achievement_id');
        if exists (
          select 1 from public.reward_achievements requested
            join public.reward_achievements earned on earned.metric = requested.metric and earned.tier >= requested.tier
            join public.reward_ledger l on l.user_id = v_uid and l.claim_key = 'ach:' || earned.id
           where requested.id = v_claim->>'achievement_id'
        ) then
          v_res := v_res || jsonb_build_object('status', 'duplicate', 'gems', 0);
        else
          if not public.reward_achievement_met(v_uid, v_claim->>'achievement_id', v_day) then
            raise exception 'Achievement criteria not met';
          end if;
          v_paid := public.wallet_add_gems(v_uid, v_day, v_paid, true);
          insert into public.reward_ledger (user_id, claim_key, kind, activity_date, gems)
          values (v_uid, v_key, 'achievement', v_day, v_paid);
          update public.profiles p
             set achievements = case when p.achievements ? (v_claim->>'achievement_id') then p.achievements
                                     else coalesce(p.achievements, '[]'::jsonb) || to_jsonb(v_claim->>'achievement_id') end
           where p.id = v_uid;
          v_res := v_res || jsonb_build_object('status', 'ok', 'gems', v_paid);
        end if;

      elsif v_kind = 'shop' then
        v_key := 'shop:' || v_nonce;
        if exists (select 1 from public.reward_ledger l where l.user_id = v_uid and l.claim_key = v_key) then
          v_res := v_res || jsonb_build_object('status', 'duplicate');
        else
          v_item := v_claim->>'item_id';
          v_cost := case v_item
            when 'streak_freeze' then 45 when 'xp_boost_15m' then 55 when 'frost_scarf' then 70
            when 'chef_hat' then 105 when 'astronaut' then 165 when 'flame_crown' then 240
            when 'effect_frost' then 90 when 'effect_flame' then 140 when 'effect_rainbow' then 215 end;
          if v_cost is null then raise exception 'Unknown shop item'; end if;
          select * into v_p from public.profiles p where p.id = v_uid;
          if v_p.gems < v_cost then raise exception 'Insufficient gems'; end if;
          if v_item = 'streak_freeze' then
            if v_p.streak_freezes >= 2 then raise exception 'Streak freeze stock is full'; end if;
            update public.profiles p set streak_freezes = p.streak_freezes + 1 where p.id = v_uid;
          elsif v_item = 'xp_boost_15m' then
            if v_p.xp_boost_tokens >= 10 then raise exception 'XP booster stock is full'; end if;
            update public.profiles p set xp_boost_tokens = p.xp_boost_tokens + 1 where p.id = v_uid;
          else
            if v_p.unlocked_cosmetics ? v_item then raise exception 'Cosmetic is already unlocked'; end if;
            update public.profiles p set unlocked_cosmetics = coalesce(p.unlocked_cosmetics, '[]'::jsonb) || to_jsonb(v_item)
             where p.id = v_uid;
          end if;
          update public.profiles p set gems = p.gems - v_cost where p.id = v_uid;
          insert into public.reward_ledger (user_id, claim_key, kind, activity_date, gems, detail)
          values (v_uid, v_key, 'shop', v_day, -v_cost, jsonb_build_object('item_id', v_item));
          v_res := v_res || jsonb_build_object('status', 'ok');
        end if;

      elsif v_kind = 'boost' then
        v_key := 'boost:' || v_nonce;
        if exists (select 1 from public.reward_ledger l where l.user_id = v_uid and l.claim_key = v_key) then
          v_res := v_res || jsonb_build_object('status', 'duplicate');
        else
          select * into v_p from public.profiles p where p.id = v_uid;
          if v_p.xp_boost_until > now() and (v_claim->'extend') is distinct from 'true'::jsonb then
            raise exception 'An XP booster is already active';
          end if;
          if v_p.xp_boost_tokens < 1 then raise exception 'No XP booster tokens available'; end if;
          update public.profiles p
             set xp_boost_until = greatest(now(), p.xp_boost_until) + interval '15 minutes',
                 xp_boost_mult = case when p.xp_boost_until > now() then greatest(2, p.xp_boost_mult) else 2 end,
                 xp_boost_tokens = p.xp_boost_tokens - 1,
                 badge_boost_uses = p.badge_boost_uses + 1
           where p.id = v_uid;
          insert into public.reward_ledger (user_id, claim_key, kind, activity_date)
          values (v_uid, v_key, 'boost', v_day);
          v_res := v_res || jsonb_build_object('status', 'ok');
        end if;

      else
        raise exception 'Unknown claim kind';
      end if;
    exception when others then
      v_res := v_res || jsonb_build_object('status', 'rejected', 'reason', sqlerrm);
    end;
    v_results := v_results || jsonb_build_array(v_res);
  end loop;

  select * into v_p from public.profiles p where p.id = v_uid;
  if p_course_id is not null then
    -- Course XP display: legacy + earned in this course.
    select coalesce(sum(l.xp), 0)::bigint into v_course_xp from public.reward_ledger l
     where l.user_id = v_uid and l.course_id = p_course_id;
  end if;
  v_quest := public.reward_quest_for(v_day);
  return jsonb_build_object(
    'day', v_day,
    'ranked', v_ranked,
    'results', v_results,
    'wallet', jsonb_build_object(
      'xp', v_p.xp, 'legacy_xp', v_p.legacy_xp, 'streak_days', v_p.streak_days, 'gems', v_p.gems,
      'weekly_xp', v_p.weekly_xp, 'weekly_xp_reset_at', v_p.weekly_xp_reset_at,
      'streak_freezes', v_p.streak_freezes, 'streak_frozen_dates', v_p.streak_frozen_dates,
      'last_active_date', v_p.last_active_date, 'xp_boost_until', v_p.xp_boost_until,
      'xp_boost_mult', v_p.xp_boost_mult, 'xp_boost_tokens', v_p.xp_boost_tokens,
      'badge_boost_uses', v_p.badge_boost_uses,
      'daily_xp', v_p.daily_xp, 'daily_xp_date', v_p.daily_xp_date, 'daily_goal', v_p.daily_goal,
      'daily_goal_claimed_date', v_p.daily_goal_claimed_date,
      'unlocked_cosmetics', v_p.unlocked_cosmetics, 'achievements', v_p.achievements,
      'gems_earned_today', case when v_p.gems_earned_date = v_day::text then v_p.gems_earned_today else 0 end,
      'daily_gem_cap', public.reward_daily_gem_cap()),
    'course_xp', v_course_xp,
    'quest', v_quest || jsonb_build_object(
      'date', v_day,
      'progress', least(public.reward_quest_progress(v_uid, v_day), (v_quest->>'target')::integer),
      'claimed', exists (select 1 from public.reward_ledger l
                          where l.user_id = v_uid and l.claim_key = 'quest:' || v_day || ':' || (v_quest->>'kind'))),
    'claimed_achievements', coalesce((select jsonb_agg(substr(l.claim_key, 5)) from public.reward_ledger l
                                       where l.user_id = v_uid and l.kind = 'achievement'), '[]'::jsonb),
    'opened_chests', coalesce((select jsonb_agg(substr(l.claim_key, char_length('chest:' || p_course_id || ':') + 1))
                                 from public.reward_ledger l
                                where l.user_id = v_uid and l.kind = 'chest' and l.course_id = p_course_id), '[]'::jsonb));
end;
$$;

-- 0009 drafts took a client date; that signature is gone.
drop function if exists public.claim_rewards(uuid, date, jsonb);

-- =============================================================================
-- 9. Leaderboard: friends only, server-maintained figures only
-- =============================================================================

create or replace function public.get_course_leaderboard(
  p_course_id uuid,
  p_scope text default 'course',
  p_timeframe text default 'weekly'
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if not public.is_course_member(p_course_id) then
    raise exception 'Not a member of this course' using errcode = '42501';
  end if;
  -- p_scope and p_timeframe stay for older clients; the board is always friends + me, weekly,
  -- ranked by server-earned weekly XP, then server-earned all-time XP (bigint).
  return (
    with ids as (
      select f.friend_id as id from public.friendships f
       where f.user_id = v_user and public.are_friends(v_user, f.friend_id)
      union
      select v_user
    ), entries as (
      select p.xp as ranked_xp,
             public.friend_card(i.id)
             || jsonb_build_object(
                  'is_me', i.id = v_user,
                  'is_friend', i.id <> v_user,
                  'course_xp', (select coalesce(sum(l.xp), 0) from public.reward_ledger l
                                 where l.user_id = i.id and l.course_id = p_course_id)) as card
        from ids i join public.profiles p on p.id = i.id
    ), ranked as (
      select e.card, (e.card->>'weekly_xp')::bigint as weekly, e.ranked_xp
        from entries e
       order by 2 desc, 3 desc, e.card->>'username'
       limit 100
    )
    select coalesce(jsonb_agg(r.card order by r.weekly desc, r.ranked_xp desc, r.card->>'username'), '[]'::jsonb)
      from ranked r
  );
end;
$$;

-- =============================================================================
-- 10. Function privileges
-- =============================================================================

revoke all on function public.are_friends(uuid, uuid) from public, anon, authenticated;
revoke all on function public.friend_pair_lock(uuid, uuid) from public, anon, authenticated;
revoke all on function public.make_friends(uuid, uuid) from public, anon, authenticated;
revoke all on function public.friend_card(uuid) from public, anon, authenticated;
revoke all on function public.profile_id_by_username(text) from public, anon, authenticated;
revoke all on function public.friend_target(text) from public, anon, authenticated;
revoke all on function public.course_content_sha(jsonb) from public, anon, authenticated;
revoke all on function public.reward_course_approved(uuid) from public, anon, authenticated;
revoke all on function public.course_lesson(jsonb, text) from public, anon, authenticated;
revoke all on function public.wallet_meta_keys() from public, anon, authenticated;
revoke all on function public.try_date(text) from public, anon, authenticated;
revoke all on function public.utc_today() from public, anon, authenticated;
revoke all on function public.reward_paid_awards_today(uuid, date) from public, anon, authenticated;
revoke all on function public.wallet_add_gems(uuid, date, integer, boolean) from public, anon, authenticated;
revoke all on function public.wallet_daily_activity(uuid, date) from public, anon, authenticated;
revoke all on function public.wallet_earn_xp(uuid, date, integer, integer) from public, anon, authenticated;
revoke all on function public.reward_steps_done(uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.reward_active_days(uuid, date, integer) from public, anon, authenticated;
revoke all on function public.reward_achievement_met(uuid, text, date) from public, anon, authenticated;
revoke all on function public.reward_quest_progress(uuid, date) from public, anon, authenticated;
revoke all on function public.reward_quest_for(date) from public, anon, authenticated;
revoke all on function public.reward_daily_gem_cap() from public, anon, authenticated;
revoke all on function public.reward_daily_award_cap() from public, anon, authenticated;
revoke all on function public.strip_progress_wallet() from public, anon, authenticated;

revoke all on function public.my_friend_token() from public, anon;
revoke all on function public.rotate_friend_token() from public, anon;
revoke all on function public.find_user_by_username(text) from public, anon;
revoke all on function public.send_friend_request(text) from public, anon;
revoke all on function public.accept_friend_link(text, text) from public, anon;
revoke all on function public.respond_friend_request(text, boolean) from public, anon;
revoke all on function public.cancel_friend_request(text) from public, anon;
revoke all on function public.remove_friend(text) from public, anon;
revoke all on function public.list_friend_requests() from public, anon;
revoke all on function public.get_friend_profiles() from public, anon;
revoke all on function public.claim_rewards(uuid, jsonb) from public, anon;
revoke all on function public.get_course_leaderboard(uuid, text, text) from public, anon;

grant execute on function public.my_friend_token() to authenticated;
grant execute on function public.rotate_friend_token() to authenticated;
grant execute on function public.find_user_by_username(text) to authenticated;
grant execute on function public.send_friend_request(text) to authenticated;
grant execute on function public.accept_friend_link(text, text) to authenticated;
grant execute on function public.respond_friend_request(text, boolean) to authenticated;
grant execute on function public.cancel_friend_request(text) to authenticated;
grant execute on function public.remove_friend(text) to authenticated;
grant execute on function public.list_friend_requests() to authenticated;
grant execute on function public.get_friend_profiles() to authenticated;
grant execute on function public.claim_rewards(uuid, jsonb) to authenticated;
grant execute on function public.get_course_leaderboard(uuid, text, text) to authenticated;
