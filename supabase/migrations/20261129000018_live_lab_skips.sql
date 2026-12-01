-- Live labs join code exercises as skippable steps.
--
-- 0011 (already applied to the live project) made skip markers count only for code steps, so a
-- lab-and-code lesson finished by skipping both steps never counted as done and the next lesson
-- stayed closed. This migration re-creates the two 0011 functions verbatim with one change: the
-- step-kind gate widens from 'code' to 'code' and 'live_lab'. Rows without lab skip markers
-- behave exactly as before, so existing progress is unaffected.
--
-- Kept from 0011: the security definer and search_path of both functions, and their revokes and
-- grants. No later migration redefines either function (0012-0017 do not touch them), so nothing
-- can undo this.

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
                           where l.user_id = p_uid and l.claim_key = 'step:' || p_course || ':' || s.value)
          and not exists (
            select 1
              from public.course_progress cp
              join public.courses c on c.id = cp.course_id
             where cp.user_id = p_uid and cp.course_id = p_course
               and jsonb_typeof(cp.completed_events) = 'array'
               and cp.completed_events ? ('skip-' || s.value)
               and exists (
                 select 1
                   from jsonb_array_elements(case when jsonb_typeof(c.content->'districts') = 'array'
                                                  then c.content->'districts' else '[]'::jsonb end) d
                  cross join lateral jsonb_array_elements(case when jsonb_typeof(d->'steps') = 'array'
                                                               then d->'steps' else '[]'::jsonb end) st
                  where st->>'id' = s.value and st->>'kind' in ('code', 'live_lab'))));
$$;

create or replace function public.record_code_skip(p_course_id uuid, p_step_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_day date := public.utc_today();
  v_content jsonb;
  v_step jsonb;
  v_district jsonb;
  v_lesson jsonb;
  v_ledger bigint;
  v_lessons jsonb := '[]'::jsonb;
begin
  if v_uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_course_id is null or not public.is_course_member(p_course_id) then
    raise exception 'Not a member of this course' using errcode = '42501';
  end if;
  if p_step_id is null or char_length(p_step_id) > 200 then
    raise exception 'Unknown step' using errcode = '22023';
  end if;
  select c.content into v_content from public.courses c where c.id = p_course_id;
  select d, s into v_district, v_step
    from jsonb_array_elements(case when jsonb_typeof(v_content->'districts') = 'array'
                                   then v_content->'districts' else '[]'::jsonb end) d
   cross join lateral jsonb_array_elements(case when jsonb_typeof(d->'steps') = 'array'
                                                then d->'steps' else '[]'::jsonb end) s
   where s->>'id' = p_step_id
   limit 1;
  if v_step is null then
    raise exception 'Unknown step' using errcode = '22023';
  end if;
  if v_step->>'kind' not in ('code', 'live_lab') then
    raise exception 'Only code exercises and labs can be skipped' using errcode = '22023';
  end if;
  if not exists (select 1 from public.course_progress cp
                  where cp.user_id = v_uid and cp.course_id = p_course_id
                    and jsonb_typeof(cp.completed_events) = 'array'
                    and (cp.completed_events ? ('skip-' || p_step_id) or cp.completed_events ? ('step-' || p_step_id))) then
    raise exception 'Save the skip before recording it' using errcode = '22023';
  end if;
  if not public.reward_course_approved(p_course_id) then
    return jsonb_build_object('status', 'unranked', 'lessons', '[]'::jsonb);
  end if;

  -- Same lock as claim_rewards, so a concurrent flush can't count the lesson twice.
  perform 1 from public.profiles p where p.id = v_uid for update;
  for v_lesson in
    select l from jsonb_array_elements(case when jsonb_typeof(v_district->'lessons') = 'array'
                                            then v_district->'lessons' else '[]'::jsonb end) l
     where l->'step_ids' ? p_step_id
  loop
    if public.reward_steps_done(v_uid, p_course_id, v_lesson->'step_ids') then
      v_ledger := null;
      insert into public.reward_ledger (user_id, claim_key, kind, course_id, activity_date)
      values (v_uid, 'lesson:' || p_course_id || ':' || (v_lesson->>'id'), 'lesson', p_course_id, v_day)
      on conflict (user_id, claim_key) do nothing
      returning id into v_ledger;
      if v_ledger is not null then
        v_lessons := v_lessons || jsonb_build_array(v_lesson->>'id');
      end if;
    end if;
  end loop;
  return jsonb_build_object('status', 'ok', 'lessons', v_lessons);
end;
$$;

revoke all on function public.record_code_skip(uuid, text) from public, anon;
grant execute on function public.record_code_skip(uuid, text) to authenticated;
