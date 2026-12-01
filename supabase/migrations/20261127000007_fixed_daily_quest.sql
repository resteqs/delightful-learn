-- Keep an existing daily target through its assigned day. New days start at 50 XP.
-- The profile sync sends XP and its date; the server owns the target.
create or replace function public.keep_daily_quest_target()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.daily_goal := 50;
  elsif new.daily_xp_date is distinct from old.daily_xp_date then
    new.daily_goal := 50;
  else
    new.daily_goal := old.daily_goal;
  end if;
  return new;
end;
$$;

drop trigger if exists profiles_keep_daily_quest_target on public.profiles;
create trigger profiles_keep_daily_quest_target
  before insert or update of daily_goal, daily_xp_date on public.profiles
  for each row execute function public.keep_daily_quest_target();
