-- =============================================================================
-- 20. Pin the search_path of the profiles.meta trigger function.
--
-- 0017 created public.ensure_profile_meta_object() without `set search_path`,
-- so the Supabase linter flags it as function_search_path_mutable. The function
-- is not SECURITY DEFINER, so this is hardening rather than a live hole, but it
-- keeps the one rule every other function in this schema already follows: no
-- trigger or RPC may resolve names against a caller-controlled search_path.
-- Migrations are never edited after they ship, so this replaces the body.
-- =============================================================================

create or replace function public.ensure_profile_meta_object()
returns trigger language plpgsql
set search_path = ''
as $$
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
