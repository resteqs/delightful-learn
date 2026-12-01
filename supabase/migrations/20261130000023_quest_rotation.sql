-- Daily quest rotation. Each day Bronze, Silver and Gold measure three DIFFERENT kinds of work
-- drawn from a pool that is recorded reliably on both the local and the cloud path: new lesson
-- steps, passing card reviews, lessons finished, finished lessons replayed, and XP earned today.
--
-- The trio is drawn deterministically per account and day (FNV-1a over "uid|day"), never repeats
-- two days in a row (a colliding draw takes the next combination), and runs in ascending
-- difficulty (Bronze the easiest, Gold the hardest). Targets scale with the day's XP goal tier.
-- Claim keys stay 'quest:<day>:<tier>', so the unique constraint still pays each tier exactly
-- once per UTC day and pre-existing rows keep their tiers won.
--
-- Grandfathering: a day that already started keeps its definition until it ends. The trigger
-- below pins the day's kinds and targets on the day's first paid award; before it is created,
-- profiles whose day already started today are pinned to the definition they started under -
-- the pooled "wins" quests of migration 0010 (the live baseline) or, should 0013 have applied
-- mid-day, its fixed per-kind trio. No quest ever depends on a focus sprint; the sprint counter
-- of migration 0013 stays readable only for those grandfathered days.
--
-- Mirrors course_lib/dopamine.py (QUEST_KINDS, QUEST_KIND_TARGETS, quest_kind_trio) and
-- app.js (QUEST_KINDS, QUEST_KIND_TARGETS, questKindTrio); keep the three in step.

-- =============================================================================
-- 1. Columns: the day's pinned kinds, beside the pinned targets of 0013
-- =============================================================================

alter table public.profiles
  add column if not exists quest_kinds text[],
  add column if not exists quest_kinds_date date;

-- =============================================================================
-- 2. The deterministic draw and the per-kind numbers
-- =============================================================================

create or replace function public.fnv1a32(p_text text)
returns bigint
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_h bigint := 2166136261;
  v_i integer;
begin
  for v_i in 1..length(p_text) loop
    v_h := ((v_h # ascii(substr(p_text, v_i, 1))) * 16777619) % 4294967296;
  end loop;
  return v_h;
end;
$$;

-- The day's three kinds in ascending difficulty order: deterministic per learner and day,
-- never the same trio two days in a row (a colliding draw takes the next combination).
create or replace function public.reward_quest_kind_trio(p_seed text, p_day date)
returns text[]
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_kinds text[] := array['steps', 'reviews', 'lessons', 'replays', 'xp'];
  v_combos int[][] := array[[0,1,2],[0,1,3],[0,1,4],[0,2,3],[0,2,4],[0,3,4],
                             [1,2,3],[1,2,4],[1,3,4],[2,3,4]];
  v_idx integer;
begin
  v_idx := public.fnv1a32(p_seed || '|' || p_day::text) % 10;
  if v_idx = public.fnv1a32(p_seed || '|' || (p_day - 1)::text) % 10 then
    v_idx := (v_idx + 1) % 10;
  end if;
  -- arrays are 1-based here: the combination is row v_idx + 1, its kind indices are 1-based too.
  return array[v_kinds[v_combos[v_idx + 1][1] + 1], v_kinds[v_combos[v_idx + 1][2] + 1], v_kinds[v_combos[v_idx + 1][3] + 1]];
end;
$$;

-- A kind's target, scaled by the day's XP goal tier. 'sprints' stays only for a grandfathered
-- 0013 day; 'wins' only for a grandfathered 0010 day (its per-tier targets come from the pins).
create or replace function public.reward_quest_target(p_metric text, p_goal integer)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case
    when p_metric = 'steps' then (case when p_goal >= 150 then 4 when p_goal >= 100 then 3 else 2 end)
    when p_metric = 'reviews' then (case when p_goal >= 150 then 7 when p_goal >= 100 then 5 else 3 end)
    when p_metric = 'lessons' then (case when p_goal >= 150 then 2 else 1 end)
    when p_metric = 'replays' then (case when p_goal >= 150 then 2 else 1 end)
    when p_metric = 'xp' then (case when p_goal >= 150 then 150 when p_goal >= 100 then 100 else 50 end)
    when p_metric = 'sprints' then (case when p_goal >= 150 then 2 when p_goal >= 100 then 2 else 1 end)
    when p_metric = 'wins' then (case when p_goal >= 150 then 18 when p_goal >= 100 then 14 else 10 end)
    else null end;
$$;

-- The title IS the description: one short line, no second line.
create or replace function public.reward_quest_kind_title(p_metric text, p_target integer)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_metric
    when 'steps' then 'Finish ' || p_target || ' new lesson step' || case when p_target = 1 then '' else 's' end
    when 'reviews' then 'Pass ' || p_target || ' Anki card' || case when p_target = 1 then '' else 's' end
    when 'lessons' then 'Finish ' || p_target || ' lesson' || case when p_target = 1 then '' else 's' end
    when 'replays' then 'Replay ' || p_target || ' finished lesson' || case when p_target = 1 then '' else 's' end
    when 'xp' then 'Earn ' || p_target || ' XP today'
    when 'sprints' then 'Start a focus sprint and claim it when the timer ends'
    when 'wins' then 'Earn wins today: finish steps or pass cards'
    else '' end;
$$;

-- =============================================================================
-- 3. Grandfather today: pin the definition the day started under, before the trigger returns
-- =============================================================================

drop trigger if exists profiles_keep_daily_quest_targets on public.profiles;

update public.profiles p
   set quest_targets = case when p.xp >= 2100 then array[5, 10, 18] when p.xp >= 600 then array[4, 8, 14] else array[3, 6, 10] end,
       quest_targets_date = public.utc_today(),
       quest_kinds = array['wins', 'wins', 'wins'],
       quest_kinds_date = public.utc_today()
 where p.daily_xp_date = public.utc_today()::text
   and p.quest_targets_date is null;

update public.profiles p
   set quest_kinds = array['steps', 'reviews', 'sprints'],
       quest_kinds_date = public.utc_today()
 where p.quest_targets_date = public.utc_today()
   and p.quest_kinds_date is null;

-- =============================================================================
-- 4. The day's pinning trigger: kinds and targets, pinned together on the first paid award
-- =============================================================================

create or replace function public.keep_daily_quest_targets()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_goal integer;
  v_day date;
  v_kinds text[];
  v_targets integer[] := array[]::integer[];
  v_i integer;
begin
  if tg_op = 'INSERT' then
    new.quest_targets := null;
    new.quest_targets_date := null;
    new.quest_kinds := null;
    new.quest_kinds_date := null;
  elsif new.daily_xp_date is distinct from old.daily_xp_date
        and new.daily_xp_date ~ '^\d{4}-\d{2}-\d{2}$' then
    v_day := new.daily_xp_date::date;
    v_goal := case when old.xp >= 2100 then 150 when old.xp >= 600 then 100 else 50 end;
    v_kinds := public.reward_quest_kind_trio(new.id::text, v_day);
    for v_i in 1..3 loop
      v_targets := v_targets || public.reward_quest_target(v_kinds[v_i], v_goal);
    end loop;
    new.quest_targets := v_targets;
    new.quest_targets_date := v_day;
    new.quest_kinds := v_kinds;
    new.quest_kinds_date := v_day;
  else
    new.quest_targets := old.quest_targets;
    new.quest_targets_date := old.quest_targets_date;
    new.quest_kinds := old.quest_kinds;
    new.quest_kinds_date := old.quest_kinds_date;
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_keep_daily_quest_targets on public.profiles;
create trigger profiles_keep_daily_quest_targets
  before insert or update of daily_goal, daily_xp_date, quest_targets, quest_targets_date, quest_kinds, quest_kinds_date
  on public.profiles
  for each row execute function public.keep_daily_quest_targets();

-- =============================================================================
-- 5. Per-kind counting from the ledger (every kind is recorded by an existing writer)
-- =============================================================================

create or replace function public.reward_quest_counts(p_uid uuid, p_day date)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'steps', (select count(*) from public.reward_ledger l
               where l.user_id = p_uid and l.activity_date = p_day and not l.legacy and l.kind = 'step'),
    'reviews', (select count(distinct (l.course_id, l.detail->>'card_id')) from public.reward_ledger l
               where l.user_id = p_uid and l.activity_date = p_day and not l.legacy and l.kind = 'review'
                 and coalesce((l.detail->>'quality')::integer, 0) >= 3),
    'lessons', (select count(*) from public.reward_ledger l
               where l.user_id = p_uid and l.activity_date = p_day and not l.legacy and l.kind = 'lesson'),
    'replays', (select count(*) from public.reward_ledger l
               where l.user_id = p_uid and l.activity_date = p_day and not l.legacy and l.kind = 'replay'),
    'sprints', (select count(*) from public.reward_ledger l
               where l.user_id = p_uid and l.activity_date = p_day and not l.legacy and l.kind = 'sprint'),
    'xp', (select case when p.daily_xp_date = p_day::text then p.daily_xp else 0 end
             from public.profiles p where p.id = p_uid),
    'wins', public.reward_quest_wins(p_uid, p_day));
$$;

-- =============================================================================
-- 6. The day's definition: pinned kinds when the day pinned them, else the rotation draw
-- =============================================================================

create or replace function public.reward_quest_kinds(p_uid uuid, p_day date)
returns text[]
language sql
stable
security definer
set search_path = ''
as $$
  select case when p.quest_kinds_date = p_day and p.quest_kinds is not null
                   and array_length(p.quest_kinds, 1) = 3
              then p.quest_kinds
              else public.reward_quest_kind_trio(p_uid::text, p_day) end
    from public.profiles p where p.id = p_uid;
$$;

-- The day's targets: the stored pins once the day started, else the per-kind numbers for the
-- tier the goal will use.
create or replace function public.reward_pinned_quest_targets(p_uid uuid, p_day date)
returns integer[]
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_kinds text[] := public.reward_quest_kinds(p_uid, p_day);
  v_goal integer := public.reward_quest_goal(p_uid, p_day);
  v_p integer[];
  v_i integer;
begin
  select p.quest_targets into v_p from public.profiles p
   where p.id = p_uid and p.quest_targets_date = p_day and p.quest_targets is not null;
  if v_p is not null then
    return v_p;
  end if;
  v_p := array[]::integer[];
  for v_i in 1..3 loop
    v_p := v_p || public.reward_quest_target(v_kinds[v_i], v_goal);
  end loop;
  return v_p;
end;
$$;

-- The day's three tiers: kind, one-line title (the title IS the description) and target.
create or replace function public.reward_quest_tiers(p_uid uuid, p_day date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_kinds text[] := public.reward_quest_kinds(p_uid, p_day);
  v_pinned integer[] := public.reward_pinned_quest_targets(p_uid, p_day);
  v_ids text[] := array['bronze', 'silver', 'gold'];
  v_labels text[] := array['Bronze', 'Silver', 'Gold'];
  v_pcts integer[] := array[150, 200, 300];
  v_tiers jsonb := '[]'::jsonb;
  v_target integer;
  v_title text;
  v_i integer;
begin
  for v_i in 1..3 loop
    v_target := coalesce(v_pinned[v_i], public.reward_quest_target(v_kinds[v_i], public.reward_quest_goal(p_uid, p_day)));
    v_title := public.reward_quest_kind_title(v_kinds[v_i], v_target);
    v_tiers := v_tiers || jsonb_build_object(
      'id', v_ids[v_i], 'label', v_labels[v_i], 'pct', v_pcts[v_i], 'metric', v_kinds[v_i],
      'title', v_title, 'description', v_title, 'target', v_target);
  end loop;
  return v_tiers;
end;
$$;

-- 0013's fixed no-arg trio is superseded: the tiers now belong to the learner's day.
drop function if exists public.reward_quest_tiers();

-- =============================================================================
-- 7. Payout and display
-- =============================================================================

-- Pays every tier whose own kind has reached its target and not yet been paid.
-- Claim keys stay 'quest:<day>:<tier>', so a tier pays exactly once per account and UTC day.
create or replace function public.wallet_award_daily_quests(p_uid uuid, p_day date)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_counts jsonb := public.reward_quest_counts(p_uid, p_day);
  v_tier jsonb;
  v_ledger bigint;
  v_won jsonb := '[]'::jsonb;
begin
  for v_tier in select value from jsonb_array_elements(public.reward_quest_tiers(p_uid, p_day)) loop
    if (v_counts->>(v_tier->>'metric'))::bigint >= (v_tier->>'target')::integer then
      insert into public.reward_ledger (user_id, claim_key, kind, activity_date, gems, detail)
      values (p_uid, 'quest:' || p_day || ':' || (v_tier->>'id'), 'quest', p_day, 0,
              v_tier || jsonb_build_object('counts', v_counts, 'seconds', 900))
      on conflict (user_id, claim_key) do nothing
      returning id into v_ledger;
      if v_ledger is not null then
        perform public.wallet_grant_boost(p_uid, (v_tier->>'pct')::integer, 900);
        v_won := v_won || to_jsonb(v_tier->>'id');
      end if;
    end if;
  end loop;
  return v_won;
end;
$$;

-- The display read: per-tier metric, title, target, progress and won; 'counts' carries the raw
-- per-kind totals and 'wins' stays the pooled sum for older clients.
create or replace function public.reward_daily_quests(p_uid uuid, p_day date)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with t as (
    select public.reward_quest_counts(p_uid, p_day) as counts,
           public.reward_pinned_quest_targets(p_uid, p_day) as targets,
           public.reward_quest_tiers(p_uid, p_day) as tiers
  )
  select jsonb_build_object(
           'date', p_day,
           'wins', (t.counts->>'wins')::bigint,
           'counts', t.counts,
           'tiers', jsonb_agg(
             tier.value || jsonb_build_object(
               'target', t.targets[tier.ordinality],
               'progress', least((t.counts->>(tier.value->>'metric'))::bigint, t.targets[tier.ordinality]),
               'minutes', 15,
               'won', exists (select 1 from public.reward_ledger l
                               where l.user_id = p_uid and l.claim_key = 'quest:' || p_day || ':' || (tier.value->>'id')))
             order by tier.ordinality))
    from t cross join lateral jsonb_array_elements(t.tiers) with ordinality tier
   group by t.counts, t.targets;
$$;

-- =============================================================================
-- 8. Client isolation
-- =============================================================================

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
    'unlocked_cosmetics', 'unit_rewards', 'quest_date', 'quest_progress', 'quest_claimed_date',
    'xp_boost_pct', 'xp_boost_queue', 'quest_wins_date', 'quest_wins', 'quest_tiers_won',
    'quest_schema', 'quest_counts_date', 'quest_steps', 'quest_reviews', 'quest_sprints',
    'quest_lessons', 'quest_replays', 'quest_kinds'];
$$;

revoke all on function public.fnv1a32(text) from public, anon, authenticated;
revoke all on function public.reward_quest_kind_trio(text, date) from public, anon, authenticated;
revoke all on function public.reward_quest_target(text, integer) from public, anon, authenticated;
revoke all on function public.reward_quest_kind_title(text, integer) from public, anon, authenticated;
revoke all on function public.reward_quest_counts(uuid, date) from public, anon, authenticated;
revoke all on function public.reward_quest_kinds(uuid, date) from public, anon, authenticated;
revoke all on function public.reward_pinned_quest_targets(uuid, date) from public, anon, authenticated;
revoke all on function public.reward_quest_tiers(uuid, date) from public, anon, authenticated;
revoke all on function public.reward_quest_wins(uuid, date) from public, anon, authenticated;
revoke all on function public.wallet_award_daily_quests(uuid, date) from public, anon, authenticated;
revoke all on function public.reward_daily_quests(uuid, date) from public, anon, authenticated;
revoke all on function public.keep_daily_quest_targets() from public, anon, authenticated;
