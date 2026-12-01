-- Plain wording for the Silver quest description, mirroring the same copy change in
-- course_lib/dopamine.py (QUEST_TIERS) and app.js (QUEST_TIERS): "Again doesn't count" became
-- "Cards you rate Again don't count" so non-native readers don't need the rating name as a verb.
-- Only reward_quest_tiers() is replaced; every other shape (ids, pct, metric, title, targets)
-- is unchanged, and claim keys and payouts are untouched.

create or replace function public.reward_quest_tiers()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select $tiers$[
           {"id": "bronze", "label": "Bronze", "pct": 150, "metric": "steps",
            "title": "First Steps",
            "description": "Finish {n} new lesson steps: read, answer or code."},
           {"id": "silver", "label": "Silver", "pct": 200, "metric": "reviews",
            "title": "Memory Check",
            "description": "Review cards and rate Good or Easy on {n} of them. Cards you rate Again don't count."},
           {"id": "gold", "label": "Gold", "pct": 300, "metric": "sprints",
            "title": "Deep Focus",
            "description": "Start a focus sprint and claim it when the timer ends."}
         ]$tiers$::jsonb;
$$;

revoke all on function public.reward_quest_tiers() from public, anon, authenticated;
