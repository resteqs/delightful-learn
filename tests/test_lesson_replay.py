"""Finishing a passed lesson again pays a flat 5 XP once per lesson per day (Local Studio side of migration 0012)."""

import datetime as dt
import json

from tests.test_course_lib import studio  # noqa: F401  (fixture)


def _seed(client, events, **fields):
    from course_lib.dopamine import GamificationState, save_gamification

    save_gamification(GamificationState(completed_events=list(events), **fields), client.gam_path)


def _gam(client):
    return json.loads(client.gam_path.read_text())


L3 = ["step-m0_s4b", "step-m0_s5"]  # m0_l3


def test_replay_pays_five_once_per_lesson_per_day(studio):  # noqa: F811
    _seed(studio, L3, combo=7, xp_boost_until="2999-01-01T00:00:00+00:00", xp_boost_pct=300)
    before = _gam(studio)
    res = studio.post("/api/lesson/replay", json={"lesson_id": "m0_l3"})
    assert res.status_code == 200
    body = res.json()["xp"]
    assert body["status"] == "ok" and body["gained"] == 5, "flat: no boost, no combo bonus"
    after = _gam(studio)
    assert after["xp"] - before["xp"] == 5
    assert after["daily_xp"] == 5 and after["weekly_xp"] == 5
    assert after["gems"] == before["gems"], "no per-award gem"
    assert after["quest_wins"] == before["quest_wins"], "replays are not quest wins"
    assert after["completed_events"] == before["completed_events"], "no new reward markers"
    assert after["replay_lessons"] == ["m0_l3"]

    # Reopening, going back and retrying the request pay nothing more today; the first-step alias is the same lesson.
    assert studio.post("/api/lesson/replay", json={"lesson_id": "m0_l3"}).json()["xp"]["gained"] == 0
    assert studio.post("/api/lesson/replay", json={"lesson_id": "m0_s4b"}).json()["xp"]["status"] == "duplicate"
    assert _gam(studio)["xp"] == after["xp"]


def test_replay_resets_on_a_new_day(studio):  # noqa: F811
    yesterday = (dt.date.today() - dt.timedelta(days=1)).isoformat()
    _seed(studio, L3, replay_date=yesterday, replay_lessons=["m0_l3"])
    assert studio.post("/api/lesson/replay", json={"lesson_id": "m0_l3"}).json()["xp"]["gained"] == 5
    assert _gam(studio)["replay_date"] == dt.date.today().isoformat()


def test_replay_needs_every_step_passed_not_skipped(studio):  # noqa: F811
    assert studio.post("/api/lesson/replay", json={"lesson_id": "nope"}).status_code == 404
    _seed(studio, ["step-m0_s4b"])
    assert studio.post("/api/lesson/replay", json={"lesson_id": "m0_l3"}).status_code == 409
    # m0_l4 = [m0_s6 (code), m0_s7]: finished by skipping the code, so no replay XP.
    _seed(studio, ["skip-m0_s6", "step-m0_s7"])
    assert studio.post("/api/lesson/replay", json={"lesson_id": "m0_l4"}).status_code == 409
    assert _gam(studio)["xp"] == 0


def test_replay_can_reach_the_daily_goal_and_keeps_the_streak(studio):  # noqa: F811
    today = dt.date.today().isoformat()
    yesterday = (dt.date.today() - dt.timedelta(days=1)).isoformat()
    _seed(studio, L3, xp=100, daily_xp=48, daily_xp_date=today, daily_goal=50, streak_days=3, last_active_date=yesterday)
    gems = _gam(studio)["gems"]
    body = studio.post("/api/lesson/replay", json={"lesson_id": "m0_l3"}).json()["xp"]
    assert body["daily_goal_reached"] is True and body["daily_goal_gems"] == 10
    g = _gam(studio)
    assert g["gems"] == gems + 10 and g["daily_goal_claimed_date"] == today
    assert g["streak_days"] == 4 and g["last_active_date"] == today


def test_award_xp_still_tracks_streaks_after_the_day_helper_refactor(tmp_path):
    from course_lib.dopamine import GamificationState, award_xp, save_gamification

    path = tmp_path / "g.json"
    three_days_ago = (dt.date.today() - dt.timedelta(days=3)).isoformat()
    save_gamification(GamificationState(streak_days=5, streak_freezes=2, last_active_date=three_days_ago), path)
    res = award_xp("step-x", xp=10, play_sound=False, path=path)
    assert res["streak_saved_on_ice"] is True and res["streak_days"] == 6
    assert json.loads(path.read_text())["streak_freezes"] == 0
