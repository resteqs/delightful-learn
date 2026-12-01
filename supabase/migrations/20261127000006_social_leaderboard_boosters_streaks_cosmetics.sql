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
