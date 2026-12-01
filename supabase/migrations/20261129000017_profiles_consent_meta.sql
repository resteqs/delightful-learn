-- =============================================================================
-- 17. Profiles keep a small jsonb meta column the client may write.
--
-- Delightful's consent-first analytics store the learner's PostHog consent choice
-- (granted|denied, with version and date) in profile meta next to the same record
-- in localStorage. Wallet and quest state stay server-owned, so this grant is
-- limited to the one column, one known key, and a small size cap: the column can
-- never become general client-writable storage.
-- =============================================================================

alter table public.profiles
  add column if not exists meta jsonb not null default '{}'::jsonb;

-- Keep meta a flat object of known keys only, within a small byte budget.
create or replace function public.ensure_profile_meta_object()
returns trigger language plpgsql as $$
declare
  kept jsonb;
begin
  if jsonb_typeof(new.meta) <> 'object' then
    new.meta := '{}'::jsonb;
    return new;
  end if;
  kept := '{}'::jsonb;
  if new.meta ? 'analytics_consent' then
    kept := jsonb_build_object('analytics_consent', new.meta->'analytics_consent');
  end if;
  if octet_length(kept::text) > 2048 then
    raise exception 'profiles.meta exceeds the 2048 byte budget';
  end if;
  new.meta := kept;
  return new;
end;
$$;

drop trigger if exists profiles_meta_object on public.profiles;
create trigger profiles_meta_object
  before update on public.profiles
  for each row execute function public.ensure_profile_meta_object();

-- The learner may update only their own meta object; reads are already self-scoped.
grant update (meta) on table public.profiles to authenticated;
