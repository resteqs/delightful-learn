-- Return SQLSTATE 22023 (invalid_parameter_value -> HTTP 400 in PostgREST) on invalid invite codes.
create or replace function public.join_course_by_code(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_code text;
  v_course record;
begin
  if v_uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  v_code := regexp_replace(upper(trim(coalesce(p_code, ''))), '[^A-Z0-9]', '', 'g');
  if char_length(v_code) < 6 then
    raise exception 'Invalid invite code' using errcode = '22023';
  end if;

  select id, slug, title, description
    into v_course
    from public.courses
   where invite_code = v_code;

  if not found then
    raise exception 'Invalid invite code' using errcode = '22023';
  end if;

  insert into public.course_members (course_id, user_id, role)
  values (v_course.id, v_uid, 'member')
  on conflict (course_id, user_id) do nothing;

  return jsonb_build_object(
    'id', v_course.id,
    'slug', v_course.slug,
    'title', v_course.title,
    'description', v_course.description
  );
end;
$$;

revoke all on function public.join_course_by_code(text) from public, anon;
grant execute on function public.join_course_by_code(text) to authenticated;
