-- Bronze / Silver / Gold daily quests paying timed XP boosts, and a boost queue that never loses time.
--
-- Depends on 0001-0009. Mirrors course_lib/dopamine.py (QUEST_TIERS, grant_boost, boosted_xp) and
-- app.js (QUEST_TIERS, grantBoost, boostedXp); keep the three in step.
--
-- Quests
--   * Three quests run at once. Progress is the day's wins: live step rows, passing reviews
--     (quality >= 3, one per card and course) and focus sprints, all from reward_ledger on the
--     server's UTC day. Unranked courses never write step rows, so they never count.
--   * Targets come from the day's XP goal tier (set once per day from ranked XP): 50 -> 3/6/10,
--     100 -> 4/8/14, 150 -> 5/10/18. Reviews and sprints never run out, so every tier stays
--     reachable for new and long-time learners alike.
--   * Each tier pays once per account and UTC day ('quest:<day>:<tier>' ledger row, 0 gems) and
--     starts a 15-minute boost automatically: Bronze 1.5x, Silver 2x, Gold 3x. Earlier
--     'quest:<day>:<kind>' gem rows stay as they are. The retired {kind: 'quest'} claim only
--     settles tiers already reached.
--
-- Boosts
--   * One segment runs (xp_boost_until, xp_boost_pct); the rest wait in xp_boost_queue
--     ([{pct, seconds}], highest pct first, one entry per pct). A finished segment hands over to the
--     next at its end time, so queued time runs back to back. A stronger boost pauses a weaker
--     running one, whose remaining seconds (rounded up) go back to the queue. Equal boosts extend.
--   * Boosted XP = (base * pct + 50) / 100 in integers (half up). xp_boost_pct = 0 means a
--     pre-0010 boost: read xp_boost_mult (2 or 3). xp_boost_mult stays in step (pct / 100) for
--     older clients.
--   * Token boosts ({kind: 'boost'}) are 2x for 15 minutes through the same queue.

-- =============================================================================
-- 1. Columns (server-owned: no client update grant, stripped from course meta)
-- =============================================================================

alter table public.profiles
  add column if not exists xp_boost_pct integer not null default 0
    check (xp_boost_pct in (0, 150, 200, 300)),
  add column if not exists xp_boost_queue jsonb not null default '[]'::jsonb
    check (jsonb_typeof(xp_boost_queue) = 'array' and jsonb_array_length(xp_boost_queue) <= 3);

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
    'xp_boost_pct', 'xp_boost_queue', 'quest_wins_date', 'quest_wins', 'quest_tiers_won'];
$$;

-- =============================================================================
-- 2. Boost helpers
-- =============================================================================

create or replace function public.reward_boosted_xp(p_base bigint, p_pct integer)
returns bigint
language sql
immutable
set search_path = ''
as $$ select (greatest(p_base, 0) * p_pct + 50) / 100 $$;

create or replace function public.wallet_boost_pct(p_pct integer, p_mult integer)
returns integer
language sql
immutable
set search_path = ''
as $$ select case when p_pct in (150, 200, 300) then p_pct else least(300, greatest(200, coalesce(p_mult, 2) * 100)) end $$;

-- Merge a segment into the queue: one entry per pct, highest first.
create or replace function public.wallet_boost_enqueue(p_queue jsonb, p_pct integer, p_seconds bigint)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('pct', q.pct, 'seconds', q.seconds) order by q.pct desc), '[]'::jsonb)
    from (select s.pct, sum(s.seconds)::bigint as seconds
            from (select (e->>'pct')::integer as pct, (e->>'seconds')::bigint as seconds
                    from jsonb_array_elements(case when jsonb_typeof(p_queue) = 'array' then p_queue else '[]'::jsonb end) e
                   where jsonb_typeof(e) = 'object' and e->>'pct' in ('150', '200', '300')
                     and (e->>'seconds') ~ '^[0-9]{1,9}$' and (e->>'seconds')::bigint > 0
                  union all
                  select p_pct, p_seconds where p_pct in (150, 200, 300) and p_seconds > 0) s
           group by s.pct) q;
$$;

-- Start queued segments back to back once the running one has ended.
create or replace function public.wallet_settle_boost(p_uid uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.profiles%rowtype;
  v_until timestamptz;
  v_pct integer;
  v_queue jsonb;
  v_seg jsonb;
begin
  select * into v from public.profiles p where p.id = p_uid;
  v_queue := public.wallet_boost_enqueue(v.xp_boost_queue, 0, 0);
  if jsonb_array_length(v_queue) = 0 then
    if v_queue is distinct from v.xp_boost_queue then
      update public.profiles p set xp_boost_queue = v_queue where p.id = p_uid;
    end if;
    return;
  end if;
  v_until := coalesce(v.xp_boost_until, now());
  v_pct := v.xp_boost_pct;
  while v_until <= now() and jsonb_array_length(v_queue) > 0 loop
    v_seg := v_queue->0;
    v_queue := v_queue - 0;
    v_until := v_until + make_interval(secs => (v_seg->>'seconds')::bigint);
    v_pct := (v_seg->>'pct')::integer;
  end loop;
  update public.profiles p
     set xp_boost_until = v_until, xp_boost_pct = v_pct, xp_boost_mult = greatest(1, v_pct / 100),
         xp_boost_queue = v_queue
   where p.id = p_uid
     and (p.xp_boost_until, p.xp_boost_pct, p.xp_boost_queue) is distinct from (v_until, v_pct, v_queue);
end;
$$;

-- Add a timed boost without losing any earned duration.
create or replace function public.wallet_grant_boost(p_uid uuid, p_pct integer, p_seconds integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.profiles%rowtype;
  v_current integer;
  v_left bigint;
begin
  if p_pct not in (150, 200, 300) or p_seconds is null or p_seconds <= 0 then
    raise exception 'Invalid XP booster duration or multiplier';
  end if;
  perform public.wallet_settle_boost(p_uid);
  select * into v from public.profiles p where p.id = p_uid;
  if v.xp_boost_until is null or v.xp_boost_until <= now() then
    update public.profiles p
       set xp_boost_until = now() + make_interval(secs => p_seconds), xp_boost_pct = p_pct,
           xp_boost_mult = greatest(1, p_pct / 100)
     where p.id = p_uid;
    return;
  end if;
  v_current := public.wallet_boost_pct(v.xp_boost_pct, v.xp_boost_mult);
  if p_pct = v_current then
    update public.profiles p
       set xp_boost_until = p.xp_boost_until + make_interval(secs => p_seconds), xp_boost_pct = p_pct
     where p.id = p_uid;
  elsif p_pct < v_current then
    update public.profiles p set xp_boost_queue = public.wallet_boost_enqueue(p.xp_boost_queue, p_pct, p_seconds)
     where p.id = p_uid;
  else
    v_left := ceil(extract(epoch from (v.xp_boost_until - now())))::bigint;
    update public.profiles p
       set xp_boost_queue = public.wallet_boost_enqueue(p.xp_boost_queue, v_current, v_left),
           xp_boost_until = now() + make_interval(secs => p_seconds), xp_boost_pct = p_pct,
           xp_boost_mult = greatest(1, p_pct / 100)
     where p.id = p_uid;
  end if;
end;
$$;

-- =============================================================================
-- 3. XP awards use the running segment and the integer formula
-- =============================================================================

-- Mirrors earnWalletXp: weekly/daily rollover, booster multiplier, +5 combo bonus at 3+,
-- +1 gem per award, and the first award that reaches the daily target pays its gems.
create or replace function public.wallet_earn_xp(p_uid uuid, p_day date, p_points integer, p_combo integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.profiles%rowtype;
  v_monday date := p_day - (extract(isodow from p_day)::integer - 1);
  v_pct integer;
  v_gained bigint;
  v_goal boolean := false;
  v_gems integer;
begin
  perform public.wallet_settle_boost(p_uid);
  select * into v from public.profiles p where p.id = p_uid;
  if (v.weekly_xp_reset_at at time zone 'utc')::date <> v_monday then
    update public.profiles p set weekly_xp = 0, weekly_xp_reset_at = (v_monday::timestamp at time zone 'utc')
     where p.id = p_uid;
  end if;
  if v.daily_xp_date <> p_day::text then
    update public.profiles p set daily_xp = 0, daily_xp_date = p_day::text where p.id = p_uid;
  end if;
  v_pct := case when v.xp_boost_until > now() then public.wallet_boost_pct(v.xp_boost_pct, v.xp_boost_mult) else 100 end;
  v_gained := public.reward_boosted_xp(greatest(0, p_points) + case when coalesce(p_combo, 0) >= 3 then 5 else 0 end, v_pct);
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
  return jsonb_build_object('gained', v_gained, 'mult', v_pct / 100.0, 'pct', v_pct, 'gems', v_gems,
                            'daily_goal_reached', v_goal);
end;
$$;

-- =============================================================================
-- 4. Daily quests
-- =============================================================================

create or replace function public.reward_quest_tiers()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select '[{"id": "bronze", "label": "Bronze", "pct": 150},
           {"id": "silver", "label": "Silver", "pct": 200},
           {"id": "gold", "label": "Gold", "pct": 300}]'::jsonb;
$$;

create or replace function public.reward_quest_targets(p_goal integer)
returns integer[]
language sql
immutable
set search_path = ''
as $$
  select case when p_goal >= 150 then array[5, 10, 18] when p_goal >= 100 then array[4, 8, 14] else array[3, 6, 10] end;
$$;

-- The day's goal tier: the stored goal once the day's first award set it, else what it will be.
create or replace function public.reward_quest_goal(p_uid uuid, p_day date)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select case when p.daily_xp_date = p_day::text then p.daily_goal
              when p.xp >= 2100 then 150 when p.xp >= 600 then 100 else 50 end
    from public.profiles p where p.id = p_uid;
$$;

create or replace function public.reward_quest_wins(p_uid uuid, p_day date)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select (select count(*) from public.reward_ledger l
           where l.user_id = p_uid and l.activity_date = p_day and not l.legacy and l.kind in ('step', 'sprint'))
       + (select count(distinct (l.course_id, l.detail->>'card_id')) from public.reward_ledger l
           where l.user_id = p_uid and l.activity_date = p_day and not l.legacy and l.kind = 'review'
             and coalesce((l.detail->>'quality')::integer, 0) >= 3);
$$;

-- Pays every tier the day's wins have reached and not yet paid. Returns the tier ids paid now.
create or replace function public.wallet_award_daily_quests(p_uid uuid, p_day date)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_wins bigint := public.reward_quest_wins(p_uid, p_day);
  v_targets integer[] := public.reward_quest_targets(public.reward_quest_goal(p_uid, p_day));
  v_tier jsonb;
  v_i integer := 0;
  v_ledger bigint;
  v_won jsonb := '[]'::jsonb;
begin
  for v_tier in select value from jsonb_array_elements(public.reward_quest_tiers()) loop
    v_i := v_i + 1;
    if v_wins >= v_targets[v_i] then
      insert into public.reward_ledger (user_id, claim_key, kind, activity_date, gems, detail)
      values (p_uid, 'quest:' || p_day || ':' || (v_tier->>'id'), 'quest', p_day, 0,
              v_tier || jsonb_build_object('target', v_targets[v_i], 'wins', v_wins, 'seconds', 900))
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

create or replace function public.reward_daily_quests(p_uid uuid, p_day date)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with t as (
    select public.reward_quest_wins(p_uid, p_day) as wins,
           public.reward_quest_targets(public.reward_quest_goal(p_uid, p_day)) as targets
  )
  select jsonb_build_object('date', p_day, 'wins', t.wins, 'tiers', jsonb_agg(
           tier.value || jsonb_build_object(
             'target', t.targets[tier.ordinality], 'progress', least(t.wins, t.targets[tier.ordinality]),
             'minutes', 15,
             'won', exists (select 1 from public.reward_ledger l
                             where l.user_id = p_uid and l.claim_key = 'quest:' || p_day || ':' || (tier.value->>'id'))
           ) order by tier.ordinality))
    from t cross join lateral jsonb_array_elements(public.reward_quest_tiers()) with ordinality tier
   group by t.wins;
$$;

-- =============================================================================
-- 5. claim_rewards: quests and boosts settle on the server
-- =============================================================================
-- Same contract as 0009. Changes: step, review and sprint results carry quests_won (tier ids paid
-- by that claim); {kind: 'quest'} only settles reached tiers; boost claims go through the queue;
-- the response carries 'quests' (date, wins, tiers) instead of the single 'quest', and the wallet
-- adds xp_boost_pct and xp_boost_queue.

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
  v_won jsonb;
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
          v_res := v_res || jsonb_build_object('status', 'ok') || v_earn || v_act
                   || jsonb_build_object('quests_won', public.wallet_award_daily_quests(v_uid, v_day));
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
          v_res := v_res || jsonb_build_object('status', 'ok') || v_earn || v_act
                   || jsonb_build_object('quests_won', public.wallet_award_daily_quests(v_uid, v_day));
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
          v_res := v_res || jsonb_build_object('status', 'ok') || v_earn || v_act
                   || jsonb_build_object('quests_won', public.wallet_award_daily_quests(v_uid, v_day));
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
        -- Retired single bonus quest (cached clients still send it): quests pay automatically now.
        -- Settles any tier the day's wins already reached; never pays gems.
        v_won := public.wallet_award_daily_quests(v_uid, v_day);
        v_res := v_res || jsonb_build_object('status', case when jsonb_array_length(v_won) > 0 then 'ok' else 'duplicate' end,
                                             'gems', 0, 'quests_won', v_won);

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
          perform public.wallet_settle_boost(v_uid);
          select * into v_p from public.profiles p where p.id = v_uid;
          if v_p.xp_boost_until > now() and (v_claim->'extend') is distinct from 'true'::jsonb then
            raise exception 'An XP booster is already active';
          end if;
          if v_p.xp_boost_tokens < 1 then raise exception 'No XP booster tokens available'; end if;
          perform public.wallet_grant_boost(v_uid, 200, 900);
          update public.profiles p
             set xp_boost_tokens = p.xp_boost_tokens - 1,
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

  perform public.wallet_settle_boost(v_uid);
  select * into v_p from public.profiles p where p.id = v_uid;
  if p_course_id is not null then
    -- Course XP display: legacy + earned in this course.
    select coalesce(sum(l.xp), 0)::bigint into v_course_xp from public.reward_ledger l
     where l.user_id = v_uid and l.course_id = p_course_id;
  end if;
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
      'xp_boost_pct', case when v_p.xp_boost_until > now()
                           then public.wallet_boost_pct(v_p.xp_boost_pct, v_p.xp_boost_mult) else 0 end,
      'xp_boost_queue', v_p.xp_boost_queue,
      'badge_boost_uses', v_p.badge_boost_uses,
      'daily_xp', v_p.daily_xp, 'daily_xp_date', v_p.daily_xp_date, 'daily_goal', v_p.daily_goal,
      'daily_goal_claimed_date', v_p.daily_goal_claimed_date,
      'unlocked_cosmetics', v_p.unlocked_cosmetics, 'achievements', v_p.achievements,
      'gems_earned_today', case when v_p.gems_earned_date = v_day::text then v_p.gems_earned_today else 0 end,
      'daily_gem_cap', public.reward_daily_gem_cap()),
    'course_xp', v_course_xp,
    'quests', public.reward_daily_quests(v_uid, v_day),
    'claimed_achievements', coalesce((select jsonb_agg(substr(l.claim_key, 5)) from public.reward_ledger l
                                       where l.user_id = v_uid and l.kind = 'achievement'), '[]'::jsonb),
    'opened_chests', coalesce((select jsonb_agg(substr(l.claim_key, char_length('chest:' || p_course_id || ':') + 1))
                                 from public.reward_ledger l
                                where l.user_id = v_uid and l.kind = 'chest' and l.course_id = p_course_id), '[]'::jsonb));
end;
$$;

revoke all on function public.reward_boosted_xp(bigint, integer) from public, anon, authenticated;
revoke all on function public.wallet_boost_pct(integer, integer) from public, anon, authenticated;
revoke all on function public.wallet_boost_enqueue(jsonb, integer, bigint) from public, anon, authenticated;
revoke all on function public.wallet_settle_boost(uuid) from public, anon, authenticated;
revoke all on function public.wallet_grant_boost(uuid, integer, integer) from public, anon, authenticated;
revoke all on function public.wallet_earn_xp(uuid, date, integer, integer) from public, anon, authenticated;
revoke all on function public.reward_quest_tiers() from public, anon, authenticated;
revoke all on function public.reward_quest_targets(integer) from public, anon, authenticated;
revoke all on function public.reward_quest_goal(uuid, date) from public, anon, authenticated;
revoke all on function public.reward_quest_wins(uuid, date) from public, anon, authenticated;
revoke all on function public.wallet_award_daily_quests(uuid, date) from public, anon, authenticated;
revoke all on function public.reward_daily_quests(uuid, date) from public, anon, authenticated;
-- strip_progress_wallet() runs as the caller (a course_progress trigger), so the caller must be able
-- to read this constant list. 0009 revoked it, which made every client progress write fail.
grant execute on function public.wallet_meta_keys() to authenticated;
revoke all on function public.claim_rewards(uuid, jsonb) from public, anon;
grant execute on function public.claim_rewards(uuid, jsonb) to authenticated;
