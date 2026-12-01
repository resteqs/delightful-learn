-- Daily quests per kind of work. Bronze "First Steps" counts new lesson steps, Silver
-- "Memory Check" counts passing card reviews (quality >= 3, once per card and course per
-- day), Gold "Deep Focus" counts focus sprints, replacing the pooled "wins" counter of
-- migration 0010. Targets per daily-goal tier: 50 -> 2/3/1, 100 -> 3/5/2, 150 -> 4/7/2,
-- pinned for the day (profiles.quest_targets + the keep_daily_quest_targets trigger, mirroring
-- keep_daily_quest_target). Claim keys stay 'quest:<day>:<tier>', so the unique constraint
-- still pays each tier exactly once per UTC day and pre-existing rows keep their tiers won.
--
-- No backfill: today's ledger rows are already kind-tagged, so per-kind progress for today is
-- computed exactly from them. Mirrors course_lib/dopamine.py (QUEST_TIERS, QUEST_TARGETS,
-- quest_description) and app.js (QUEST_TIERS, QUEST_TARGETS, questDescription); keep the three
-- in step. reward_quest_wins (pooled) stays for older callers such as migration 0012's tests.

-- =============================================================================
-- 1. Columns: the day's pinned targets (server-owned, stripped from course meta)
-- =============================================================================

alter table public.profiles
  add column if not exists quest_targets integer[],
  add column if not exists quest_targets_date date;

-- Keep the day's targets through their day. The day's first paid award changes daily_xp_date,
-- which pins the tier derived from the goal; every other write keeps the stored pins, so a
-- client profile sync or mid-day XP change cannot move them.
create or replace function public.keep_daily_quest_targets()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.quest_targets := null;
    new.quest_targets_date := null;
  elsif new.daily_xp_date is distinct from old.daily_xp_date then
    new.quest_targets := public.reward_quest_targets(
      case when old.xp >= 2100 then 150 when old.xp >= 600 then 100 else 50 end);
    new.quest_targets_date := case when new.daily_xp_date ~ '^\d{4}-\d{2}-\d{2}$'
                                    then new.daily_xp_date::date end;
  else
    new.quest_targets := old.quest_targets;
    new.quest_targets_date := old.quest_targets_date;
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_keep_daily_quest_targets on public.profiles;
create trigger profiles_keep_daily_quest_targets
  before insert or update of daily_goal, daily_xp_date, quest_targets, quest_targets_date on public.profiles
  for each row execute function public.keep_daily_quest_targets();

-- The day's targets: the stored pins once the day started, else the tier the goal will use.
create or replace function public.reward_pinned_quest_targets(p_uid uuid, p_day date)
returns integer[]
language sql
stable
security definer
set search_path = ''
as $$
  select case when p.quest_targets_date = p_day and p.quest_targets is not null then p.quest_targets
              else public.reward_quest_targets(public.reward_quest_goal(p_uid, p_day)) end
    from public.profiles p where p.id = p_uid;
$$;

-- =============================================================================
-- 2. Per-kind counting from the ledger (replaces the pooled counter in the payout paths)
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
    'sprints', (select count(*) from public.reward_ledger l
               where l.user_id = p_uid and l.activity_date = p_day and not l.legacy and l.kind = 'sprint'));
$$;

-- =============================================================================
-- 3. Tier definitions and targets
-- =============================================================================

create or replace function public.reward_quest_tiers()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select $tiers$[
           {"id": "bronze", "label": "Bronze", "pct": 150, "metric": "steps",
            "title": "First Steps",
            "description": "Finish {n} new lesson steps: read, answer or code."},
           {"id": "silver", "label": "Silver", "pct": 200, "metric": "reviews",
            "title": "Memory Check",
            "description": "Review cards and rate Good or Easy on {n} of them. Again doesn't count."},
           {"id": "gold", "label": "Gold", "pct": 300, "metric": "sprints",
            "title": "Deep Focus",
            "description": "Start a focus sprint and claim it when the timer ends."}
         ]$tiers$::jsonb;
$$;

create or replace function public.reward_quest_targets(p_goal integer)
returns integer[]
language sql
immutable
set search_path = ''
as $$
  select case when p_goal >= 150 then array[4, 7, 2] when p_goal >= 100 then array[3, 5, 2] else array[2, 3, 1] end;
$$;

-- =============================================================================
-- 4. Payout and display
-- =============================================================================

-- Pays every tier whose own kind has reached its pinned target and not yet been paid.
-- Claim keys stay 'quest:<day>:<tier>', so a tier pays exactly once per account and UTC day.
create or replace function public.wallet_award_daily_quests(p_uid uuid, p_day date)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_counts jsonb := public.reward_quest_counts(p_uid, p_day);
  v_targets integer[] := public.reward_pinned_quest_targets(p_uid, p_day);
  v_tier jsonb;
  v_i integer := 0;
  v_ledger bigint;
  v_won jsonb := '[]'::jsonb;
begin
  for v_tier in select value from jsonb_array_elements(public.reward_quest_tiers()) loop
    v_i := v_i + 1;
    if (v_counts->>(v_tier->>'metric'))::bigint >= v_targets[v_i] then
      insert into public.reward_ledger (user_id, claim_key, kind, activity_date, gems, detail)
      values (p_uid, 'quest:' || p_day || ':' || (v_tier->>'id'), 'quest', p_day, 0,
              v_tier || jsonb_build_object('target', v_targets[v_i], 'counts', v_counts, 'seconds', 900))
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

-- The display read: per-tier metric, title, formatted one-line description, target, progress
-- and won; 'counts' carries the raw per-kind totals and 'wins' stays the pooled sum for older
-- clients.
create or replace function public.reward_daily_quests(p_uid uuid, p_day date)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with t as (
    select public.reward_quest_counts(p_uid, p_day) as counts,
           public.reward_pinned_quest_targets(p_uid, p_day) as targets
  )
  select jsonb_build_object(
           'date', p_day,
           'wins', (t.counts->>'steps')::bigint + (t.counts->>'reviews')::bigint + (t.counts->>'sprints')::bigint,
           'counts', t.counts,
           'tiers', jsonb_agg(
             tier.value || jsonb_build_object(
               'target', t.targets[tier.ordinality],
               'progress', least((t.counts->>(tier.value->>'metric'))::bigint, t.targets[tier.ordinality]),
               'minutes', 15,
               'description', replace(replace(tier.value->>'description', '{s}',
                             case when t.targets[tier.ordinality] = 1 then '' else 's' end),
                             '{n}', t.targets[tier.ordinality]::text),
               'won', exists (select 1 from public.reward_ledger l
                               where l.user_id = p_uid and l.claim_key = 'quest:' || p_day || ':' || (tier.value->>'id')))
             order by tier.ordinality))
    from t cross join lateral jsonb_array_elements(public.reward_quest_tiers()) with ordinality tier
   group by t.counts;
$$;

-- =============================================================================
-- 5. Client isolation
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
    'quest_schema', 'quest_counts_date', 'quest_steps', 'quest_reviews', 'quest_sprints'];
$$;

revoke all on function public.reward_quest_counts(uuid, date) from public, anon, authenticated;
revoke all on function public.reward_pinned_quest_targets(uuid, date) from public, anon, authenticated;
revoke all on function public.reward_quest_tiers() from public, anon, authenticated;
revoke all on function public.reward_quest_targets(integer) from public, anon, authenticated;
revoke all on function public.reward_quest_goal(uuid, date) from public, anon, authenticated;
revoke all on function public.reward_quest_wins(uuid, date) from public, anon, authenticated;
revoke all on function public.wallet_award_daily_quests(uuid, date) from public, anon, authenticated;
revoke all on function public.reward_daily_quests(uuid, date) from public, anon, authenticated;
revoke all on function public.keep_daily_quest_targets() from public, anon, authenticated;
