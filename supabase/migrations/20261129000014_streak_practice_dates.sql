-- Streak practice log (2026-11-29): one ISO date per day the learner actually practiced, kept on
-- the wallet next to streak_frozen_dates and capped at the last 365 days. Written wherever a
-- day's activity is applied (public.wallet_daily_activity — the single choke point every claims
-- path goes through), read by the streak calendar through the profile row. Mirrors practice_dates
-- in course_lib/dopamine.py (Local Studio) and applyDailyActivity in app.js (the JS mirror).

alter table public.profiles
  add column if not exists practice_dates jsonb not null default '[]'::jsonb
    check (jsonb_typeof(practice_dates) = 'array');

-- One-time seed for existing learners, who have no log yet: the current run reconstructed
-- backwards from last_active_date + streak_days, skipping frozen dates — exactly the
-- reconstruction the app used before the log existed. Learners with no run keep an empty log;
-- the calendar honestly shows unlogged days as not practiced either way.
update public.profiles p
   set practice_dates = coalesce((
         select jsonb_agg(d order by d) from (
           select d from (
             select (public.try_date(p.last_active_date) - g)::text as d
               from generate_series(0, least(coalesce(p.streak_days, 0), 3650) + 30) g
              where public.try_date(p.last_active_date) is not null
                and not (jsonb_typeof(p.streak_frozen_dates) = 'array'
                         and p.streak_frozen_dates ? (public.try_date(p.last_active_date) - g)::text)
           ) run
            order by d desc
            limit least(coalesce(p.streak_days, 0), 365)
         ) days
       ), '[]'::jsonb)
 where p.practice_dates = '[]'::jsonb
   and coalesce(p.streak_days, 0) > 0;

-- practice_dates is wallet truth like streak_frozen_dates, so progress meta copies are stripped.
create or replace function public.wallet_meta_keys()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array[
    'gems', 'weekly_xp', 'weekly_xp_reset_date', 'streak_freezes', 'streak_frozen_dates',
    'practice_dates',
    'last_active_date', 'xp_boost_until', 'xp_boost_mult', 'xp_boost_tokens', 'daily_xp',
    'daily_xp_date', 'daily_goal', 'daily_goal_claimed_date', 'daily_goal_reward_date',
    'unlocked_cosmetics', 'unit_rewards', 'quest_date', 'quest_progress', 'quest_claimed_date',
    'xp_boost_pct', 'xp_boost_queue', 'quest_wins_date', 'quest_wins', 'quest_tiers_won'];
$$;

-- Mirrors applyDailyActivity in app.js and dopamine.award_xp: the next day extends the streak,
-- each missed day spends a freeze, too few freezes reset it. Milestones add a freeze (max 2).
-- The practiced day is appended once per day (the same-day early return guards that), deduped,
-- kept in ISO order and capped at the last 365 dates.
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
  v_practice jsonb;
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
  v_practice := case when jsonb_typeof(v.practice_dates) = 'array' then v.practice_dates else '[]'::jsonb end;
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
  select coalesce(jsonb_agg(d order by d), '[]'::jsonb) into v_practice
    from (select d from (
            select distinct x.value as d from jsonb_array_elements_text(v_practice) x
            union
            select to_char(p_day, 'YYYY-MM-DD')
          ) u order by d desc limit 365) w;
  update public.profiles p
     set streak_days = v_streak, streak_freezes = v_freezes, streak_frozen_dates = v_iced,
         practice_dates = v_practice,
         last_active_date = p_day::text
   where p.id = p_uid;
  return jsonb_build_object('streak_saved_on_ice', v_saved, 'freeze_earned', v_earned);
end;
$$;

revoke all on function public.wallet_daily_activity(uuid, date) from public, anon, authenticated;
-- strip_progress_wallet() runs as the caller (a course_progress trigger), so authenticated keeps
-- its 0010 grant to read this constant list; only public and anon lose it.
revoke all on function public.wallet_meta_keys() from public, anon;
grant execute on function public.wallet_meta_keys() to authenticated;
