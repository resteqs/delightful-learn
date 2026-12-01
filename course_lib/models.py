"""Shared dataclasses for the SRS engine and the course card banks.

Both ``course_lib.srs`` (engine) and ``courses.slopoly_rl_ppo.cards`` (content) need
``Flashcard``; defining it here keeps the import graph acyclic.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Flashcard:
    card_id: str
    module: str
    tags: str  # free-form topic tags (no project or ticket ids)
    front: str
    back: str


@dataclass
class CardProgress:
    repetitions: int = 0
    interval_days: int = 0
    ease_factor: float = 2.5
    due_date: str = ""
    unlocked: bool = False
    lapses: int = 0
    last_reviewed: str = ""
