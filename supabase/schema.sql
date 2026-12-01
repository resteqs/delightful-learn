-- Operation Schlossallee — consolidated Supabase schema.
-- Equivalent to applying, in order:
--   migrations/20261126000001_init_profiles_and_friends.sql
--   migrations/20261126000002_courses_invites_and_security.sql
--   supabase/migrations/20261127000006_social_leaderboard_boosters_streaks_cosmetics.sql
-- Paste this entire file into Supabase Dashboard -> SQL Editor -> Run (idempotent; safe to re-run).
-- Keep it in sync with supabase/migrations/ whenever a migration is added.

-- #############################################################################
-- 20261126000001_init_profiles_and_friends
-- #############################################################################

-- Operation Schlossallee — Supabase Multiplayer Schema
--   supabase/migrations/20261127000006_social_leaderboard_boosters_streaks_cosmetics.sql
-- Paste this entire file into your Supabase Dashboard -> SQL Editor -> Run.

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text unique not null check (char_length(username) between 2 and 24),
  display_name text not null,
  mascot_color text not null default '#4F46E5',
  mascot_accessory text not null default 'none',
  mascot_shape text not null default 'cube',
  xp integer not null default 0,
  streak_days integer not null default 0,
  current_step_id text not null default 'm0_s1',
  completed_steps jsonb not null default '[]'::jsonb,
  achievements jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.friendships (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  friend_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (user_id, friend_id),
  check (user_id <> friend_id)
);

-- Enable Row Level Security
alter table public.profiles enable row level security;
alter table public.friendships enable row level security;

-- Profile SELECT access is scoped below, after course membership is defined.

drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own"
  on public.profiles for insert
  to authenticated
  with check (auth.uid() = id);

drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own"
  on public.profiles for update
  to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

-- Friendships: signed-in users can see edges involving them, add friends, and remove their own edges.
drop policy if exists "friendships_read_own" on public.friendships;
create policy "friendships_read_own"
  on public.friendships for select
  to authenticated
  using (auth.uid() = user_id or auth.uid() = friend_id);

drop policy if exists "friendships_insert_own" on public.friendships;
create policy "friendships_insert_own"
  on public.friendships for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "friendships_delete_own" on public.friendships;
create policy "friendships_delete_own"
  on public.friendships for delete
  to authenticated
  using (auth.uid() = user_id);

-- Auto-update updated_at
create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists profiles_touch on public.profiles;
create trigger profiles_touch
  before update on public.profiles
  for each row execute function public.touch_updated_at();

-- #############################################################################
-- 20261126000002_courses_invites_and_security
-- #############################################################################

-- Operation Schlossallee — Decoupled multi-course schema, invite codes & RLS hardening.
--
-- Depends on 20261126000001_init_profiles_and_friends.sql.
-- Idempotent: safe to re-run (drop ... if exists / create or replace / if not exists).
--
-- Security model
--   * anon gets NOTHING on courses / course_members / course_progress (no policies, privileges revoked).
--   * Every security definer function pins `set search_path = ''` and fully qualifies objects.
--   * Membership checks go through public.is_course_member() (security definer), so the
--     course_members SELECT policy never queries course_members under RLS -> no recursion.
--   * Rows in course_members are only created by the RPCs (no INSERT policy).

-- =============================================================================
-- 1. Harden profiles & friendships
-- =============================================================================

-- touch_updated_at: pin search_path (Supabase linter: function_search_path_mutable)
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- Normalize existing rows so the new CHECK constraints validate cleanly.
update public.profiles
   set mascot_color = '#4F46E5'
 where mascot_color is null
    or mascot_color !~ '^#[0-9A-Fa-f]{6}$';

update public.profiles
   set display_name = coalesce(
         nullif(left(btrim(regexp_replace(display_name, '[<>"''&]', '', 'g')), 32), ''),
         left(username, 32))
 where char_length(display_name) not between 1 and 32
    or display_name ~ '[<>"''&]';

do $$
declare
  r record;
  v_candidate text;
begin
  for r in
    select id, username from public.profiles where username !~ '^[a-z0-9_]{2,24}$'
  loop
    v_candidate := left(regexp_replace(lower(r.username), '[^a-z0-9_]', '', 'g'), 24);
    if char_length(v_candidate) < 2
       or exists (select 1 from public.profiles p where p.username = v_candidate and p.id <> r.id) then
      -- 'learner_' + 16 hex chars of the uuid = 24 chars, unique per user
      v_candidate := 'learner_' || substr(replace(r.id::text, '-', ''), 1, 16);
    end if;
    update public.profiles set username = v_candidate where id = r.id;
  end loop;
end;
$$;

alter table public.profiles drop constraint if exists profiles_username_format;
alter table public.profiles add constraint profiles_username_format
  check (username ~ '^[a-z0-9_]{2,24}$');

alter table public.profiles drop constraint if exists profiles_display_name_safe;
alter table public.profiles add constraint profiles_display_name_safe
  check (char_length(display_name) between 1 and 32 and display_name !~ '[<>"''&]');

alter table public.profiles drop constraint if exists profiles_mascot_color_hex;
alter table public.profiles add constraint profiles_mascot_color_hex
  check (mascot_color ~ '^#[0-9A-Fa-f]{6}$');

-- Profile bootstrap shared by the auth.users trigger and the orphan backfill below.
-- Derives a valid, unique username and an HTML-safe display name; never raises on bad metadata.
create or replace function public.ensure_profile(p_id uuid, p_email text, p_meta jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_meta jsonb := coalesce(p_meta, '{}'::jsonb);
  v_base text;
  v_username text;
  v_display text;
  v_try int := 0;
begin
  v_base := coalesce(
    nullif(
      regexp_replace(
        lower(coalesce(v_meta->>'username', split_part(coalesce(p_email, ''), '@', 1))),
        '[^a-z0-9_]', '', 'g'),
      ''),
    'learner_' || substr(replace(p_id::text, '-', ''), 1, 6));

  if char_length(v_base) < 2 then
    v_base := v_base || '_' || substr(replace(p_id::text, '-', ''), 1, 6);
  end if;
  v_base := left(v_base, 24);
  v_username := v_base;

  -- On conflict, append a short random suffix: left(base, 17) || '_' || 6 chars = 24 max.
  while exists (select 1 from public.profiles p where p.username = v_username and p.id <> p_id) loop
    v_try := v_try + 1;
    if v_try > 20 then
      v_username := 'learner_' || substr(replace(p_id::text, '-', ''), 1, 16);
      exit;
    end if;
    v_username := left(v_base, 17) || '_'
      || substr(replace(gen_random_uuid()::text, '-', ''), 1, 6);
  end loop;

  v_display := left(btrim(regexp_replace(
                 coalesce(v_meta->>'display_name', v_meta->>'full_name', v_meta->>'name', v_username),
                 '[<>"''&]', '', 'g')), 32);
  if v_display is null or char_length(v_display) < 1 then
    v_display := left(v_username, 32);
  end if;

  insert into public.profiles (id, username, display_name)
  values (p_id, v_username, v_display)
  on conflict (id) do nothing;
end;
$$;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.ensure_profile(new.id, new.email, new.raw_user_meta_data);
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Backfill profiles for users who signed up before this trigger existed.
do $$
declare
  u record;
begin
  for u in
    select au.id, au.email, au.raw_user_meta_data
      from auth.users au
     where not exists (select 1 from public.profiles p where p.id = au.id)
  loop
    perform public.ensure_profile(u.id, u.email, u.raw_user_meta_data);
  end loop;
end;
$$;

revoke all on function public.ensure_profile(uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.handle_new_user() from public, anon, authenticated;

-- Friendships: either side of the edge may remove it.
drop policy if exists "friendships_delete_own" on public.friendships;
create policy "friendships_delete_own"
  on public.friendships for delete
  to authenticated
  using (auth.uid() = user_id or auth.uid() = friend_id);

-- =============================================================================
-- 2. Decoupled multi-course tables
-- =============================================================================

create table if not exists public.courses (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null check (slug ~ '^[a-z0-9-]{2,64}$'),
  title text not null check (char_length(title) between 2 and 120),
  description text not null default '' check (char_length(description) <= 500),
  creator_id uuid references auth.users (id) on delete set null,
  invite_code text unique not null check (invite_code ~ '^[A-Z2-9]{6,8}$'),
  content jsonb not null,  -- { schema_version: 1, meta, districts, cards, lab_snapshots }
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.course_members (
  course_id uuid not null references public.courses (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null default 'member' check (role in ('owner', 'member')),
  joined_at timestamptz not null default now(),
  primary key (course_id, user_id)
);

create index if not exists course_members_user_idx on public.course_members (user_id);
create index if not exists courses_creator_idx on public.courses (creator_id);

create table if not exists public.course_progress (
  course_id uuid not null references public.courses (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  xp integer not null default 0 check (xp >= 0),
  streak_days integer not null default 0 check (streak_days >= 0),
  combo integer not null default 0 check (combo >= 0),
  completed_events jsonb not null default '[]'::jsonb,
  srs_state jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (course_id, user_id)
);

create index if not exists course_progress_user_idx on public.course_progress (user_id);

drop trigger if exists courses_touch on public.courses;
create trigger courses_touch
  before update on public.courses
  for each row execute function public.touch_updated_at();

drop trigger if exists course_progress_touch on public.course_progress;
create trigger course_progress_touch
  before update on public.course_progress
  for each row execute function public.touch_updated_at();

-- =============================================================================
-- 3. RLS (zero anon access)
-- =============================================================================

alter table public.courses enable row level security;
alter table public.course_members enable row level security;
alter table public.course_progress enable row level security;

-- Supabase grants table privileges to anon by default; take them away entirely.
revoke all on table public.courses, public.course_members, public.course_progress
  from public, anon, authenticated;
grant select, insert, update, delete on table public.courses to authenticated;
grant select, delete on table public.course_members to authenticated;          -- inserts only via RPCs
grant select, insert, update on table public.course_progress to authenticated;

-- Recursion-free membership check: runs as owner, so it reads course_members without RLS.
create or replace function public.is_course_member(p_course_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.course_members cm
     where cm.course_id = p_course_id
       and cm.user_id = (select auth.uid())
  );
$$;

-- courses
drop policy if exists "courses_select_member" on public.courses;
create policy "courses_select_member"
  on public.courses for select
  to authenticated
  using (creator_id = (select auth.uid()) or public.is_course_member(id));

drop policy if exists "courses_insert_own" on public.courses;
create policy "courses_insert_own"
  on public.courses for insert
  to authenticated
  with check (creator_id = (select auth.uid()));

drop policy if exists "courses_update_own" on public.courses;
create policy "courses_update_own"
  on public.courses for update
  to authenticated
  using (creator_id = (select auth.uid()))
  with check (creator_id = (select auth.uid()));

drop policy if exists "courses_delete_own" on public.courses;
create policy "courses_delete_own"
  on public.courses for delete
  to authenticated
  using (creator_id = (select auth.uid()));

-- course_members: see your own rows and your co-members; leave by deleting your own row.
drop policy if exists "course_members_select" on public.course_members;
create policy "course_members_select"
  on public.course_members for select
  to authenticated
  using (user_id = (select auth.uid()) or public.is_course_member(course_id));

drop policy if exists "course_members_delete_self" on public.course_members;
create policy "course_members_delete_self"
  on public.course_members for delete
  to authenticated
  using (user_id = (select auth.uid()));

-- course_progress: only your own row, only in courses you belong to.
drop policy if exists "course_progress_select_own" on public.course_progress;
create policy "course_progress_select_own"
  on public.course_progress for select
  to authenticated
  using (user_id = (select auth.uid()) and public.is_course_member(course_id));

drop policy if exists "course_progress_insert_own" on public.course_progress;
create policy "course_progress_insert_own"
  on public.course_progress for insert
  to authenticated
  with check (user_id = (select auth.uid()) and public.is_course_member(course_id));

drop policy if exists "course_progress_update_own" on public.course_progress;
create policy "course_progress_update_own"
  on public.course_progress for update
  to authenticated
  using (user_id = (select auth.uid()) and public.is_course_member(course_id))
  with check (user_id = (select auth.uid()) and public.is_course_member(course_id));

-- =============================================================================
-- 4. Invite-code RPCs
-- =============================================================================

-- 6 chars from an unambiguous 32-symbol alphabet (no 0/O/1/I): 32^6 ≈ 1.07e9 codes.
-- Randomness: bytes 0-5 of gen_random_uuid() (fully random in v4; 256 % 32 = 0 so no modulo bias).
-- Needs no extension. Loops until the code is unused.
create or replace function public.generate_invite_code()
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_bytes bytea;
  v_code text;
  i int;
begin
  loop
    v_bytes := decode(replace(gen_random_uuid()::text, '-', ''), 'hex');
    v_code := '';
    for i in 0..5 loop
      v_code := v_code || substr(v_alphabet, (get_byte(v_bytes, i) % 32) + 1, 1);
    end loop;
    exit when not exists (select 1 from public.courses c where c.invite_code = v_code);
  end loop;
  return v_code;
end;
$$;

-- Turns arbitrary text into a slug matching ^[a-z0-9-]{2,64}$ (max 48 here, leaving room for a suffix).
create or replace function public.slugify_course(p_text text)
returns text
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    nullif(
      btrim(left(btrim(regexp_replace(lower(coalesce(p_text, '')), '[^a-z0-9]+', '-', 'g'), '-'), 48), '-'),
      ''),
    'course');
$$;

create or replace function public.create_course(
  p_title text,
  p_description text,
  p_content jsonb,
  p_slug text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_title text := btrim(coalesce(p_title, ''));
  v_desc text := btrim(coalesce(p_description, ''));
  v_base text;
  v_slug text;
  v_code text;
  v_id uuid;
  v_try int := 0;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;
  if char_length(v_title) not between 2 and 120 then
    raise exception 'Title must be 2-120 characters' using errcode = '22023';
  end if;
  if char_length(v_desc) > 500 then
    raise exception 'Description must be at most 500 characters' using errcode = '22023';
  end if;
  if p_content is null or jsonb_typeof(p_content) <> 'object' then
    raise exception 'Course content must be a JSON object' using errcode = '22023';
  end if;
  if octet_length(p_content::text) > 5 * 1024 * 1024 then
    raise exception 'Course content exceeds 5 MB' using errcode = '22023';
  end if;

  v_base := public.slugify_course(coalesce(nullif(btrim(p_slug), ''), v_title));
  if char_length(v_base) < 2 then
    v_base := 'course';
  end if;
  v_slug := v_base;
  while exists (select 1 from public.courses c where c.slug = v_slug) loop
    v_try := v_try + 1;
    if v_try > 20 then
      raise exception 'Could not allocate a unique slug' using errcode = '23505';
    end if;
    v_slug := v_base || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 6);
  end loop;

  v_code := public.generate_invite_code();

  insert into public.courses (slug, title, description, creator_id, invite_code, content)
  values (v_slug, v_title, v_desc, v_uid, v_code, p_content)
  returning id into v_id;

  insert into public.course_members (course_id, user_id, role)
  values (v_id, v_uid, 'owner')
  on conflict (course_id, user_id) do update set role = 'owner';

  return jsonb_build_object('id', v_id, 'slug', v_slug, 'title', v_title, 'invite_code', v_code);
end;
$$;

create or replace function public.join_course_by_code(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  -- upper() first, so lowercase input like 'abc234' is accepted rather than stripped.
  v_code text := regexp_replace(upper(btrim(coalesce(p_code, ''))), '[^A-Z0-9]', '', 'g');
  v_course public.courses%rowtype;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;
  if v_code !~ '^[A-Z2-9]{6,8}$' then
    raise exception 'Invalid invite code' using errcode = 'P0002';
  end if;

  select * into v_course from public.courses c where c.invite_code = v_code;
  if not found then
    raise exception 'Invalid invite code' using errcode = 'P0002';
  end if;

  insert into public.course_members (course_id, user_id, role)
  values (v_course.id, v_uid, 'member')
  on conflict (course_id, user_id) do nothing;

  return jsonb_build_object(
    'id', v_course.id,
    'slug', v_course.slug,
    'title', v_course.title,
    'description', v_course.description);
end;
$$;

create or replace function public.rotate_invite_code(p_course_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_code text;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.courses c
     where c.id = p_course_id
       and (c.creator_id = v_uid
            or exists (select 1 from public.course_members cm
                        where cm.course_id = c.id and cm.user_id = v_uid and cm.role = 'owner'))
  ) then
    raise exception 'Only the course owner can rotate the invite code' using errcode = '42501';
  end if;

  v_code := public.generate_invite_code();
  update public.courses set invite_code = v_code where id = p_course_id;
  return v_code;
end;
$$;

-- Leaving: if the caller is the last owner and others remain, the longest-standing member is
-- promoted to owner so the course is never stranded without someone who can manage invites.
create or replace function public.leave_course(p_course_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_role text;
  v_heir uuid;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  select cm.role into v_role
    from public.course_members cm
   where cm.course_id = p_course_id and cm.user_id = v_uid
   for update;
  if not found then
    return;
  end if;

  delete from public.course_members cm
   where cm.course_id = p_course_id and cm.user_id = v_uid;

  if v_role = 'owner'
     and not exists (select 1 from public.course_members cm
                      where cm.course_id = p_course_id and cm.role = 'owner') then
    select cm.user_id into v_heir
      from public.course_members cm
     where cm.course_id = p_course_id
     order by cm.joined_at, cm.user_id
     limit 1;
    if v_heir is not null then
      update public.course_members cm set role = 'owner'
       where cm.course_id = p_course_id and cm.user_id = v_heir;
    end if;
  end if;
end;
$$;

-- Membership-based: create_course always adds the creator as owner, and leave_course removes
-- the course from this list (the creator can still read/delete it via the courses policies).
create or replace function public.list_my_courses()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_result jsonb;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '42501';
  end if;

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'id', x.id,
               'slug', x.slug,
               'title', x.title,
               'description', x.description,
               'role', x.role,
               'content', x.content,
               'created_at', x.created_at,
               -- owners always see the code; system-seeded courses (creator_id null) share it with members
               'invite_code', case when x.role = 'owner' or x.creator_id is null then x.invite_code end)
             order by x.joined_at, x.created_at),
           '[]'::jsonb)
    into v_result
    from (
      select c.id, c.slug, c.title, c.description, c.content, c.created_at, c.creator_id,
             c.invite_code,
             cm.role,
             cm.joined_at
        from public.course_members cm
        join public.courses c on c.id = cm.course_id
       where cm.user_id = v_uid
    ) x;

  return v_result;
end;
$$;

-- =============================================================================
-- 5. Function privileges: RPCs to authenticated only; internals to nobody.
-- =============================================================================

revoke all on function public.generate_invite_code() from public, anon, authenticated;
revoke all on function public.slugify_course(text) from public, anon, authenticated;

revoke all on function public.is_course_member(uuid) from public, anon;
grant execute on function public.is_course_member(uuid) to authenticated;

revoke all on function public.create_course(text, text, jsonb, text) from public, anon;
revoke all on function public.join_course_by_code(text) from public, anon;
revoke all on function public.rotate_invite_code(uuid) from public, anon;
revoke all on function public.leave_course(uuid) from public, anon;
revoke all on function public.list_my_courses() from public, anon;

grant execute on function public.create_course(text, text, jsonb, text) to authenticated;
grant execute on function public.join_course_by_code(text) to authenticated;
grant execute on function public.rotate_invite_code(uuid) to authenticated;
grant execute on function public.leave_course(uuid) to authenticated;
grant execute on function public.list_my_courses() to authenticated;

-- 20261127000006_social_leaderboard_boosters_streaks_cosmetics
alter table public.profiles
  add column if not exists mascot_effect text not null default 'none',
  add column if not exists gems integer not null default 50 check (gems >= 0),
  add column if not exists weekly_xp integer not null default 0 check (weekly_xp >= 0),
  add column if not exists weekly_xp_reset_at timestamptz not null default date_trunc('week', now()),
  add column if not exists streak_freezes integer not null default 1 check (streak_freezes between 0 and 5),
  add column if not exists streak_frozen_dates jsonb not null default '[]'::jsonb,
  add column if not exists last_active_date text not null default '',
  add column if not exists xp_boost_until timestamptz,
  add column if not exists xp_boost_mult integer not null default 1 check (xp_boost_mult between 1 and 3),
  add column if not exists xp_boost_tokens integer not null default 1 check (xp_boost_tokens between 0 and 10),
  add column if not exists daily_xp integer not null default 0 check (daily_xp >= 0),
  add column if not exists daily_xp_date text not null default '',
  add column if not exists daily_goal integer not null default 50 check (daily_goal in (30, 50, 100, 150)),
  add column if not exists unlocked_cosmetics jsonb not null default '[]'::jsonb;

alter table public.profiles
  drop constraint if exists profiles_mascot_accessory_valid,
  drop constraint if exists profiles_mascot_shape_valid,
  drop constraint if exists profiles_mascot_effect_valid;

update public.profiles set mascot_accessory = 'none'
 where mascot_accessory is null or mascot_accessory not in (
   'none', 'headphones', 'glasses', 'beanie', 'gradcap', 'bowtie', 'visor', 'wizard',
   'aura', 'crown', 'frost_scarf', 'astronaut', 'chef_hat', 'detective', 'halo', 'flame_crown'
 );
update public.profiles set mascot_shape = 'cube'
 where mascot_shape is null or mascot_shape not in (
   'cube', 'orb', 'prism', 'hexagon', 'diamond', 'star', 'shield', 'capsule'
 );
update public.profiles set mascot_effect = 'none'
 where mascot_effect is null or mascot_effect not in ('none', 'sparkle', 'frost', 'flame', 'orbit', 'rainbow');

alter table public.profiles
  add constraint profiles_mascot_accessory_valid check (mascot_accessory in (
    'none', 'headphones', 'glasses', 'beanie', 'gradcap', 'bowtie', 'visor', 'wizard',
    'aura', 'crown', 'frost_scarf', 'astronaut', 'chef_hat', 'detective', 'halo', 'flame_crown'
  )),
  add constraint profiles_mascot_shape_valid check (mascot_shape in (
    'cube', 'orb', 'prism', 'hexagon', 'diamond', 'star', 'shield', 'capsule'
  )),
  add constraint profiles_mascot_effect_valid check (mascot_effect in (
    'none', 'sparkle', 'frost', 'flame', 'orbit', 'rainbow'
  ));

create index if not exists profiles_weekly_xp_idx on public.profiles (weekly_xp desc, xp desc);

alter table public.course_progress add column if not exists meta jsonb not null default '{}'::jsonb;

revoke all on table public.profiles, public.friendships, public.course_progress from public, anon;

create or replace function public.shares_course_with(p_other_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.course_members mine
      join public.course_members theirs on theirs.course_id = mine.course_id
     where mine.user_id = (select auth.uid()) and theirs.user_id = p_other_id
  );
$$;

revoke all on function public.shares_course_with(uuid) from public, anon;
grant execute on function public.shares_course_with(uuid) to authenticated;

drop policy if exists "profiles_read_authenticated" on public.profiles;
create policy "profiles_read_authenticated"
  on public.profiles for select
  to authenticated
  using (
    id = (select auth.uid())
    or exists (
      select 1 from public.friendships f
       where (f.user_id, f.friend_id) in (
         ((select auth.uid()), profiles.id), (profiles.id, (select auth.uid()))
       )
    )
    or public.shares_course_with(id)
  );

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

  return (
    select jsonb_build_object('id', p.id, 'username', p.username, 'display_name', p.display_name)
      from public.profiles p where p.username = v_username
  );
end;
$$;

revoke all on function public.find_user_by_username(text) from public, anon;
grant execute on function public.find_user_by_username(text) to authenticated;

create or replace function public.accept_friend_invite(p_username text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_username text := lower(ltrim(btrim(coalesce(p_username, '')), '@'));
  v_target public.profiles%rowtype;
  v_already boolean;
  v_first uuid;
  v_second uuid;
begin
  if v_user is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if v_username !~ '^[a-z0-9_]{2,24}$' then
    raise exception 'Invalid username' using errcode = '22023';
  end if;

  select p.* into v_target from public.profiles p where p.username = v_username;
  if not found then
    raise exception 'User not found' using errcode = 'P0002';
  end if;
  if v_target.id = v_user then
    raise exception 'Cannot add yourself as a friend' using errcode = '22023';
  end if;

  v_first := least(v_user, v_target.id);
  v_second := greatest(v_user, v_target.id);
  perform pg_advisory_xact_lock(hashtextextended(v_first::text || v_second::text, 0));
  select exists (
    select 1 from public.friendships f
     where (f.user_id, f.friend_id) in ((v_first, v_second), (v_second, v_first))
  ) into v_already;

  insert into public.friendships (user_id, friend_id)
  values (v_first, v_second), (v_second, v_first)
  on conflict (user_id, friend_id) do nothing;

  return jsonb_build_object(
    'id', v_target.id, 'username', v_target.username, 'display_name', v_target.display_name,
    'mascot_color', v_target.mascot_color, 'mascot_accessory', v_target.mascot_accessory,
    'mascot_shape', v_target.mascot_shape, 'mascot_effect', v_target.mascot_effect,
    'xp', v_target.xp, 'weekly_xp', v_target.weekly_xp, 'streak_days', v_target.streak_days,
    'already_friends', v_already
  );
end;
$$;

revoke all on function public.accept_friend_invite(text) from public, anon;
grant execute on function public.accept_friend_invite(text) to authenticated;

drop function if exists public.get_course_leaderboard(uuid, text);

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
  v_week_start timestamptz := date_trunc('week', now());
  v_yesterday text := to_char((now() at time zone 'utc')::date - 1, 'YYYY-MM-DD');
begin
  if v_user is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if not public.is_course_member(p_course_id) then
    raise exception 'Not a member of this course' using errcode = '42501';
  end if;
  if p_scope is null or p_scope not in ('course', 'friends') then
    raise exception 'Invalid leaderboard scope' using errcode = '22023';
  end if;
  if p_timeframe is null or p_timeframe not in ('weekly', 'all_time') then
    raise exception 'Invalid leaderboard timeframe' using errcode = '22023';
  end if;

  return (
    with friend_ids as (
      select friend_id as id from public.friendships where user_id = v_user
      union
      select user_id as id from public.friendships where friend_id = v_user
    ), candidate_ids as (
      select user_id as id from public.course_members
       where p_scope = 'course' and course_id = p_course_id
      union
      select id from friend_ids where p_scope = 'friends'
      union
      select v_user where p_scope = 'friends'
    ), entries as (
      select p.id, p.username, p.display_name, p.mascot_color, p.mascot_accessory,
             p.mascot_shape, p.mascot_effect, p.xp, coalesce(cp.xp, p.xp) as course_xp,
             case when p.weekly_xp_reset_at >= v_week_start then p.weekly_xp else 0 end as weekly_xp,
             greatest(p.xp, coalesce(cp.xp, 0)) as all_time_xp,
             p.streak_days, p.streak_freezes, p.current_step_id,
             jsonb_typeof(p.streak_frozen_dates) = 'array'
               and (p.streak_frozen_dates ? v_yesterday) as streak_on_ice,
             p.id = v_user as is_me,
             f.id is not null as is_friend
        from candidate_ids c
        join public.profiles p on p.id = c.id
        left join public.course_progress cp on cp.course_id = p_course_id and cp.user_id = p.id
        left join friend_ids f on f.id = p.id
    ), ranked as (
      select e.*, case when p_timeframe = 'weekly' then e.weekly_xp else e.all_time_xp end as ranking_xp
        from entries e
       order by ranking_xp desc, e.all_time_xp desc, e.username
       limit 100
    )
    select coalesce(
      jsonb_agg(to_jsonb(r) - 'ranking_xp' - 'all_time_xp'
                order by r.ranking_xp desc, r.all_time_xp desc, r.username),
      '[]'::jsonb
    ) from ranked r
  );
end;
$$;

revoke all on function public.get_course_leaderboard(uuid, text, text) from public, anon;
grant execute on function public.get_course_leaderboard(uuid, text, text) to authenticated;

-- Keep an existing daily target through its assigned day. New days start at 50 XP.
-- The profile sync sends XP and its date; the server owns the target.
create or replace function public.keep_daily_quest_target()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.daily_goal := 50;
  elsif new.daily_xp_date is distinct from old.daily_xp_date then
    new.daily_goal := 50;
  else
    new.daily_goal := old.daily_goal;
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_keep_daily_quest_target on public.profiles;
create trigger profiles_keep_daily_quest_target
  before insert or update of daily_goal, daily_xp_date on public.profiles
  for each row execute function public.keep_daily_quest_target();
