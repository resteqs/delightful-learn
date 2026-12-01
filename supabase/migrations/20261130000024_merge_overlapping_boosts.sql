-- Preserve the elapsed timing of legacy segments and merge any time still banked.
create or replace function public.wallet_grant_boost(p_uid uuid, p_pct integer, p_seconds integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.profiles%rowtype;
  v_now timestamptz := now();
  v_start timestamptz;
  v_pct integer := p_pct;
  v_seconds bigint := p_seconds;
  v_segment jsonb;
begin
  if p_pct is null or p_pct not in (150, 200, 300) or p_seconds is null or p_seconds <= 0 then
    raise exception 'Invalid XP booster duration or multiplier';
  end if;

  perform 1 from public.profiles p where p.id = p_uid for update;
  if not found then
    return;
  end if;
  perform public.wallet_settle_boost(p_uid);
  select * into strict v from public.profiles p where p.id = p_uid;

  v_start := greatest(v_now, v.xp_boost_until);
  if v_start > v_now then
    v_pct := greatest(v_pct, public.wallet_boost_pct(v.xp_boost_pct, v.xp_boost_mult));
  end if;
  for v_segment in select value from jsonb_array_elements(v.xp_boost_queue) loop
    v_pct := greatest(v_pct, (v_segment->>'pct')::integer);
    v_seconds := v_seconds + (v_segment->>'seconds')::bigint;
  end loop;

  update public.profiles p
     set xp_boost_until = v_start + make_interval(secs => v_seconds),
         xp_boost_pct = v_pct,
         xp_boost_mult = greatest(1, v_pct / 100),
         xp_boost_queue = '[]'::jsonb
   where p.id = p_uid;
end;
$$;

-- Grant chest and unit elixirs in the same transaction as the reward ledger entry.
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
              perform public.wallet_grant_boost(v_uid, 200, 900);
              update public.profiles p set badge_boost_uses = p.badge_boost_uses + 1 where p.id = v_uid;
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
            perform public.wallet_grant_boost(v_uid, 200, 900);
            update public.profiles p set badge_boost_uses = p.badge_boost_uses + 1 where p.id = v_uid;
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
            when 'streak_freeze' then 45 when 'frost_scarf' then 70
            when 'chef_hat' then 105 when 'astronaut' then 165 when 'flame_crown' then 240
            when 'effect_frost' then 90 when 'effect_flame' then 140 when 'effect_rainbow' then 215 end;
          if v_cost is null then raise exception 'Unknown shop item'; end if;
          select * into v_p from public.profiles p where p.id = v_uid;
          if v_p.gems < v_cost then raise exception 'Insufficient gems'; end if;
          if v_item = 'streak_freeze' then
            if v_p.streak_freezes >= 2 then raise exception 'Streak freeze stock is full'; end if;
            update public.profiles p set streak_freezes = p.streak_freezes + 1 where p.id = v_uid;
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
revoke all on function public.claim_rewards(uuid, jsonb) from public, anon;
grant execute on function public.claim_rewards(uuid, jsonb) to authenticated;
