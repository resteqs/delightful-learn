"""Engine-side indexes over the course curriculum.

The course content itself (districts, lessons, steps, sources, card lesson map) lives in
``courses/slopoly_rl_ppo/curriculum.py``; this module keeps the app-facing lookup tables built
from it, so ``from course_lib.curriculum import ...`` keeps working unchanged.
"""

from __future__ import annotations

from courses.slopoly_rl_ppo.curriculum import CARD_LESSON_FIRST_STEP, DISTRICTS

STEPS_BY_ID: dict[str, tuple[dict, dict]] = {}
for _d in DISTRICTS:
    for _s in _d["steps"]:
        STEPS_BY_ID[_s["id"]] = (_d, _s)


def card_unlock_step_ids(card_id: str) -> list[str]:
    """Step ids of the lesson that teaches `card_id` (empty when the card has no lesson)."""
    first = CARD_LESSON_FIRST_STEP.get(card_id)
    for district in DISTRICTS:
        for lesson in district.get("lessons", []):
            if lesson["step_ids"] and lesson["step_ids"][0] == first:
                return list(lesson["step_ids"])
    return []


def cards_unlocked_by_step(step_id: str) -> list[str]:
    """Card ids whose lesson contains `step_id`."""
    return [card_id for card_id in CARD_LESSON_FIRST_STEP if step_id in card_unlock_step_ids(card_id)]
