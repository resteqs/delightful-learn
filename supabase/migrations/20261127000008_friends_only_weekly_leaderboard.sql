-- Leaderboard shows only the learner and their friends, ranked by this week's XP.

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
  -- p_scope and p_timeframe stay in the signature for older clients, but the board is
  -- always friends only and weekly: learners never see course members they haven't friended.

  return (
    with friend_ids as (
      select friend_id as id from public.friendships where user_id = v_user
      union
      select user_id as id from public.friendships where friend_id = v_user
    ), candidate_ids as (
      select id from friend_ids
      union
      select v_user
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
      select e.*, e.weekly_xp as ranking_xp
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
