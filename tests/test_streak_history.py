"""The streak practice log: one practice_dates entry per practiced day, capped at 365.

Mirrors the app.js calendar (streakCalendarSets) and the SQL wallet (migration
20261129000014_streak_practice_dates.sql writes the same log in wallet_daily_activity).
"""

from __future__ import annotations

import datetime as dt
import json
from dataclasses import asdict
from pathlib import Path

from course_lib.dopamine import (
    GamificationState,
    award_xp,
    load_gamification,
    save_gamification,
)


def _write_gam(path: Path, **fields):
    path.write_text(json.dumps(asdict(GamificationState(**fields))), encoding="utf-8")


def test_practice_dates_record_one_entry_per_practiced_day(tmp_path: Path):
    p = tmp_path / "gam.json"
    _write_gam(p)
    award_xp("step-1", play_sound=False, path=p)
    award_xp("step-2", play_sound=False, path=p)  # same day: still one entry
    st = load_gamification(p)
    assert st.practice_dates == [dt.date.today().isoformat()]
    assert st.streak_days == 1


def test_practice_dates_record_new_days_only_and_skip_frozen_days(tmp_path: Path):
    p = tmp_path / "gam.json"
    today = dt.date.today()
    _write_gam(
        p,
        streak_days=2,
        streak_freezes=1,
        last_active_date=(today - dt.timedelta(days=2)).isoformat(),
    )
    # Yesterday was missed and the one freeze in stock covers it; today extends the run. The log
    # starts with today: earlier run days stay a reconstruction for the calendar, never invented.
    result = award_xp("step-1", play_sound=False, path=p)
    st = load_gamification(p)
    frozen = (today - dt.timedelta(days=1)).isoformat()
    assert result["streak_saved_on_ice"] is True
    assert st.practice_dates == [today.isoformat()]
    assert frozen in st.streak_frozen_dates and frozen not in st.practice_dates


def test_practice_dates_are_deduped_sorted_and_capped_at_365(tmp_path: Path):
    p = tmp_path / "gam.json"
    today = dt.date.today()
    days = [(today - dt.timedelta(days=400 - i)).isoformat() for i in range(400)]  # oldest first
    _write_gam(p, practice_dates=["2026-06-01", "2026-05-30", "2026-06-01", "not-a-date", 7])
    st = load_gamification(p)
    assert st.practice_dates == ["2026-05-30", "2026-06-01"]

    _write_gam(p, streak_days=400, streak_freezes=0, last_active_date=days[-1], practice_dates=days)
    st = load_gamification(p)
    assert len(st.practice_dates) == 365
    assert st.practice_dates == days[-365:]

    award_xp("step-1", play_sound=False, path=p)  # a new practiced day keeps the cap
    st = load_gamification(p)
    assert len(st.practice_dates) == 365
    assert st.practice_dates[-1] == today.isoformat()
    assert st.practice_dates[0] == days[-364]


def test_old_save_without_practice_dates_still_loads_and_then_records(tmp_path: Path):
    p = tmp_path / "gam.json"
    legacy = {"xp": 40, "streak_days": 3, "last_active_date": "2026-11-28", "streak_freezes": 2}
    p.write_text(json.dumps(legacy), encoding="utf-8")
    st = load_gamification(p)
    assert st.practice_dates == [] and st.streak_days == 3

    save_gamification(st, p)  # round-trips through the new field without touching the rest
    st = load_gamification(p)
    assert st.xp == 40 and st.practice_dates == []
