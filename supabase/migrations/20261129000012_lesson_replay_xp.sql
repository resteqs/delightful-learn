-- Small XP for finishing a lesson again.
--
-- Depends on 0001-0011. Mirrors course_lib/dopamine.py (REPLAY_XP, award_replay_xp) and app.js
-- (REPLAY_XP, the "replay" queue entry); keep the three in step.
--
-- A learner who plays a finished lesson through to its end again earns REPLAY_XP (5), once per
-- lesson per UTC day. The payout is deliberately flat and separate from claim_rewards so it cannot
-- change any existing claim:
--   * flat 5 XP: no boost multiplier, no combo bonus, no +1 gem (the daily-goal reward still pays if
--     these 5 XP reach the goal, like any other XP);
--   * only lessons whose every step has a real `step:` ledger row. A lesson that counts as finished
--     only because a code exercise was skipped (0011) never pays a replay;
--   * the 'replay:<course>:<lesson>:<day>' key makes a second claim that day a duplicate, so reopening
--     the lesson, going back, or retrying the request pays nothing more;
--   * replay rows are not step, review or sprint rows, so they never count as quest wins, never touch
--     the paid-award cap and never count toward achievements. They do count as the day's activity
--     (streak), since the learner went through a whole lesson.
-- The client sends {kind: 'replay', lesson_id} from its progress queue to claim_lesson_replay and
-- then refreshes the wallet through claim_rewards. Before this migration is applied the function is
-- missing (PGRST202 / 42883); the client then drops the entry and pays nothing.

alter table public.reward_ledger drop constraint if exists reward_ledger_kind_check;
alter table public.reward_ledger add constraint reward_ledger_kind_check
  check (kind in ('legacy', 'step', 'lesson', 'unit', 'review', 'sprint',
                  'chest', 'quest', 'achievement', 'shop', 'boost', 'replay'));

create or replace function public.reward_replay_xp() returns integer
language sql immutable set search_path = '' as $$ select 5 $$;

-- Every step has a step row (live or legacy). Unlike reward_steps_done, skip markers do not count.
create or replace function public.reward_steps_passed(p_uid uuid, p_course uuid, p_step_ids jsonb)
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

-- Flat XP: weekly/daily rollover like wallet_earn_xp, then the daily-goal reward if reached.
create or replace function public.wallet_earn_flat_xp(p_uid uuid, p_day date, p_points integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.profiles%rowtype;
  v_monday date := p_day - (extract(isodow from p_day)::integer - 1);
  v_gained bigint := greatest(0, p_points);
  v_goal boolean := false;
  v_gems integer := 0;
begin
  select * into v from public.profiles p where p.id = p_uid;
  if (v.weekly_xp_reset_at at time zone 'utc')::date <> v_monday then
    update public.profiles p set weekly_xp = 0, weekly_xp_reset_at = (v_monday::timestamp at time zone 'utc')
     where p.id = p_uid;
  end if;
  if v.daily_xp_date <> p_day::text then
    update public.profiles p set daily_xp = 0, daily_xp_date = p_day::text where p.id = p_uid;
  end if;
  update public.profiles p
     set xp = p.xp + v_gained, weekly_xp = p.weekly_xp + v_gained, daily_xp = p.daily_xp + v_gained
   where p.id = p_uid;
  select * into v from public.profiles p where p.id = p_uid;
  if v.daily_xp >= v.daily_goal and v.daily_goal_claimed_date <> p_day::text then
    v_gems := public.wallet_add_gems(p_uid, p_day,
      case when v.daily_goal >= 150 then 20 when v.daily_goal >= 100 then 15 else 10 end);
    update public.profiles p set daily_goal_claimed_date = p_day::text where p.id = p_uid;
    v_goal := true;
  end if;
  return jsonb_build_object('gained', v_gained, 'mult', 1, 'pct', 100, 'gems', v_gems, 'daily_goal_reached', v_goal);
end;
$$;

create or replace function public.claim_lesson_replay(p_course_id uuid, p_lesson_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_day date := public.utc_today();
  v_lesson jsonb;
  v_key text;
  v_ledger bigint;
  v_act jsonb;
  v_earn jsonb;
begin
  if v_uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_course_id is null or not public.is_course_member(p_course_id) then
    raise exception 'Not a member of this course' using errcode = '42501';
  end if;
  if p_lesson_id is null or char_length(p_lesson_id) > 200 then
    raise exception 'Unknown lesson' using errcode = '22023';
  end if;
  select public.course_lesson(c.content, p_lesson_id) into v_lesson from public.courses c where c.id = p_course_id;
  if v_lesson is null then
    raise exception 'Unknown lesson' using errcode = '22023';
  end if;
  if not public.reward_course_approved(p_course_id) then
    return jsonb_build_object('status', 'unranked', 'gained', 0);
  end if;

  -- Same lock as claim_rewards: one wallet, one writer.
  perform 1 from public.profiles p where p.id = v_uid for update;
  if not found then
    raise exception 'Profile missing' using errcode = 'P0002';
  end if;
  if not public.reward_steps_passed(v_uid, p_course_id, v_lesson->'step_ids') then
    return jsonb_build_object('status', 'not_passed', 'gained', 0);
  end if;

  -- Keyed by the canonical lesson id, so the first-step alias can't pay a second time.
  v_key := 'replay:' || p_course_id || ':' || (v_lesson->>'id') || ':' || v_day;
  insert into public.reward_ledger (user_id, claim_key, kind, course_id, activity_date, detail)
  values (v_uid, v_key, 'replay', p_course_id, v_day, jsonb_build_object('lesson_id', v_lesson->>'id'))
  on conflict (user_id, claim_key) do nothing
  returning id into v_ledger;
  if v_ledger is null then
    return jsonb_build_object('status', 'duplicate', 'gained', 0);
  end if;
  v_act := public.wallet_daily_activity(v_uid, v_day);
  v_earn := public.wallet_earn_flat_xp(v_uid, v_day, public.reward_replay_xp());
  update public.reward_ledger l set xp = (v_earn->>'gained')::bigint, gems = (v_earn->>'gems')::integer
   where l.id = v_ledger;
  return jsonb_build_object('status', 'ok', 'lesson_id', v_lesson->>'id') || v_earn || v_act;
end;
$$;

revoke all on function public.reward_replay_xp() from public, anon, authenticated;
revoke all on function public.reward_steps_passed(uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.wallet_earn_flat_xp(uuid, date, integer) from public, anon, authenticated;
revoke all on function public.claim_lesson_replay(uuid, text) from public, anon;
grant execute on function public.claim_lesson_replay(uuid, text) to authenticated;
