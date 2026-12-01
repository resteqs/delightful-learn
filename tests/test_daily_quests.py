"""Bronze/Silver/Gold daily quests and the timed boost queue (Local Studio side).

app.js mirrors these rules (tests/test_static_auth.py) and so does claim_rewards
(tests/daily_quests_pglite.test.mjs)."""

from __future__ import annotations

import datetime as dt
import json
from dataclasses import asdict
from pathlib import Path

import pytest

from course_lib import dopamine as d

NOW = dt.datetime(2026, 11, 28, 12, 0, tzinfo=dt.timezone.utc)


@pytest.fixture
def studio(tmp_path: Path, monkeypatch):
    """TestClient with progress redirected into tmp_path (same isolation as test_course_lib)."""
    from fastapi.testclient import TestClient

    from course_lib import srs, studio_server

    gam, st = tmp_path / "gamification.json", tmp_path / "srs_state.json"
    monkeypatch.setenv("ANKI_HEADLESS_HOME", str(tmp_path / "anki-home"))
    monkeypatch.setattr(studio_server, "DEFAULT_GAMIFICATION_PATH", gam)
    monkeypatch.setattr(studio_server, "DEFAULT_STATE_PATH", st)
    monkeypatch.setattr(d, "DEFAULT_GAMIFICATION_PATH", gam)
    monkeypatch.setattr(srs, "DEFAULT_STATE_PATH", st)
    monkeypatch.setattr(studio_server, "headless_authenticated", lambda: False)
    monkeypatch.setattr(studio_server._studio_anki_scheduler, "schedule", lambda *a, **k: None)
    client = TestClient(studio_server.app)
    client.gam_path = gam
    return client


def _at(minutes: float) -> dt.datetime:
    return NOW + dt.timedelta(minutes=minutes)


def _total_seconds(st: d.GamificationState, now: dt.datetime) -> int:
    until = dt.datetime.fromisoformat(st.xp_boost_until)
    running = max(0, int((until - now).total_seconds()))
    return running + sum(seg["seconds"] for seg in st.xp_boost_queue)


def _write(path: Path, **fields) -> None:
    path.write_text(json.dumps(asdict(d.GamificationState(**fields))), encoding="utf-8")


# --- fixed integer XP formula -------------------------------------------------------------

@pytest.mark.parametrize(("base", "pct", "expected"), [
    (10, 150, 15), (15, 150, 23), (25, 150, 38), (35, 150, 53), (1, 150, 2),
    (20, 200, 40), (25, 300, 75), (0, 300, 0), (-5, 200, 0), (10, 100, 10),
])
def test_boosted_xp_rounds_half_up_with_integers(base, pct, expected):
    assert d.boosted_xp(base, pct) == expected


# --- boost queue ----------------------------------------------------------------------------

def test_overlapping_boosts_keep_the_strongest_multiplier_and_all_remaining_time():
    st = d.GamificationState()
    d.grant_boost(st, 200, 900, NOW)
    d.grant_boost(st, 300, 900, _at(5))
    d.grant_boost(st, 150, 900, _at(6))
    assert st.xp_boost_queue == []
    assert _total_seconds(st, _at(6)) == 39 * 60
    assert d.active_boost_pct(st, _at(44)) == 300
    assert d.active_boost_pct(st, _at(45)) == 100


def test_merge_preserves_unspent_legacy_duration_after_the_running_boost_expires():
    st = d.GamificationState(xp_boost_until=_at(1).isoformat(), xp_boost_pct=300,
                            xp_boost_queue=[{"pct": 150, "seconds": 600}])
    d.grant_boost(st, 200, 900, _at(2) + dt.timedelta(microseconds=500))
    assert st.xp_boost_until == _at(26).isoformat()
    assert st.xp_boost_pct == 200
    assert st.xp_boost_queue == []


def test_invalid_boosts_are_rejected():
    st = d.GamificationState()
    for pct, seconds in ((120, 900), (200, 0), (200, 9.5), (400, 900)):
        with pytest.raises(ValueError):
            d.grant_boost(st, pct, seconds, NOW)


# --- the rotation --------------------------------------------------------------------------

def test_the_trio_is_drawn_deterministically_and_never_repeats_two_days_in_a_row():
    # Pinned draws: the same FNV-1a draw as the SQL (reward_quest_kind_trio) and app.js
    # (questKindTrio); tests/daily_quests_pglite.test.mjs checks the three agree.
    assert d.quest_kind_trio("seed-a", "2026-11-30") == ("lessons", "replays", "xp")
    assert d.quest_kind_trio("seed-a", "2026-12-01") == ("reviews", "lessons", "replays")
    assert d.quest_kind_trio("seed-a", "2026-12-07") == ("steps", "reviews", "lessons")
    difficulty = {kind: i for i, kind in enumerate(d.QUEST_KINDS)}
    for day in range(40):
        today = dt.date(2026, 11, 1) + dt.timedelta(days=day)
        trio = d.quest_kind_trio(d.QUEST_SEED, today.isoformat())
        yesterday = d.quest_kind_trio(d.QUEST_SEED, (today - dt.timedelta(days=1)).isoformat())
        assert len(set(trio)) == 3, "three different kinds"
        assert "sprints" not in trio, "no quest ever depends on a focus sprint"
        assert [difficulty[k] for k in trio] == sorted(difficulty[k] for k in trio), "ascending difficulty"
        assert trio != yesterday, "never the same trio two days in a row"
        assert d.quest_kind_trio(d.QUEST_SEED, today.isoformat()) == trio, "deterministic per learner and day"


def test_targets_scale_with_the_goal_tier_and_stay_fixed_for_the_day():
    today = "2026-11-28"
    st = d.GamificationState(xp=0)
    beginner = d.daily_quests(st, today)
    assert [q["id"] for q in beginner] == ["bronze", "silver", "gold"]
    assert [(q["pct"], q["minutes"]) for q in beginner] == [(150, 15), (200, 15), (300, 15)]
    trio = d.quest_kind_trio(d.QUEST_SEED, today)
    assert [q["metric"] for q in beginner] == list(trio)
    assert [q["target"] for q in beginner] == [d._quest_kind_target(kind, 50) for kind in trio]
    # The title IS the description: one short line, no second line.
    for q in beginner:
        assert q["title"] == q["description"]
        assert q["title"] == d.quest_title(q["metric"], q["target"])
    veteran = d.GamificationState(xp=5000)
    assert [q["target"] for q in d.daily_quests(veteran, today)] == [d._quest_kind_target(kind, 150) for kind in trio]
    # Mid-day XP doesn't move the day's targets: they follow the goal set by the first award.
    started = d.GamificationState(xp=700, daily_xp_date=today, daily_goal=50)
    assert [q["target"] for q in d.daily_quests(started, today)] == [d._quest_kind_target(kind, 50) for kind in trio]


def test_each_kind_counts_only_its_own_work(tmp_path):
    today = dt.date.today().isoformat()
    path = tmp_path / "g.json"
    _write(path, daily_xp_date=today, daily_goal=50)

    # Steps feed only the steps counter; a lesson they finish feeds lessons too.
    lessons = (("m0_l1", ("a1", "a2")),)
    assert d.award_xp("step-a1", xp=10, play_sound=False, path=path,
                      lessons=lessons)["quests_won"] == []
    st = d.load_gamification(path)
    assert (st.quest_schema, st.quest_steps, st.quest_lessons) == (d.QUEST_SCHEMA, 1, 0)
    d.award_xp("step-a2", xp=10, play_sound=False, path=path, lessons=lessons)
    st = d.load_gamification(path)
    assert (st.quest_steps, st.quest_lessons) == (2, 1), "the finished lesson counts once"

    # Passing reviews feed only the reviews counter; failing ones feed nothing.
    d.award_xp("srs-c1-day", xp=10, play_sound=False, path=path)
    st = d.load_gamification(path)
    assert st.quest_reviews == 1 and st.quest_steps == 2 and st.quest_lessons == 1

    # Replays feed only the replays counter, through their own payout path.
    d.award_replay_xp("m0_l1", path=path)
    st = d.load_gamification(path)
    assert st.quest_replays == 1 and (st.quest_steps, st.quest_reviews, st.quest_lessons) == (2, 1, 1)

    # Sprints never feed any counter: no quest may depend on a focus sprint.
    d.award_xp("sprint-focus", xp=25, play_sound=False, path=path)
    st = d.load_gamification(path)
    assert (st.quest_steps, st.quest_reviews, st.quest_lessons, st.quest_replays) == (2, 1, 1, 1)


def test_the_xp_kind_reads_the_days_daily_xp(tmp_path):
    today = dt.date.today().isoformat()
    path = tmp_path / "g.json"
    _write(path, daily_xp_date=today, daily_goal=50, quest_counts_date=today,
           quest_steps=0, quest_reviews=0, quest_lessons=0, quest_replays=0)
    for i in range(4):
        d.award_xp(f"step-x{i}", xp=10, play_sound=False, path=path)
    quests = d.daily_quests(d.load_gamification(path), today)
    xp_tier = next(q for q in quests if q["metric"] == "xp")
    assert xp_tier["target"] == 50 and xp_tier["progress"] == 50 and xp_tier["won"] is True
    assert xp_tier["title"] == "Earn 50 XP today"


def test_each_tier_pays_once_per_day_and_the_boost_applies_from_the_next_win(tmp_path):
    path = tmp_path / "g.json"
    today = dt.date.today().isoformat()
    trio = d.quest_kind_trio(d.QUEST_SEED, today)
    # Steps feed the steps tier (target 2 at the fresh tier): the second step pays it.
    results = [d.award_xp(f"step-s{i}", xp=10, play_sound=False, path=path) for i in range(2)]
    paid = {tier for tiers in (r["quests_won"] for r in results) for tier in tiers}
    if "steps" in trio:
        # The steps tier pays on the step that reaches its target (2), whichever slot it occupies.
        slot = trio.index("steps")
        assert results[1]["quests_won"] == [["bronze", "silver", "gold"][slot]]
        assert results[1]["gained"] == 10, "the win that earns the boost is not boosted by it"
        assert st_free_boost_pct(path) in (150, 200, 300)
        assert d.award_xp("step-after", xp=10, play_sound=False, path=path)["mult"] > 1, "the next win is boosted"
        assert d.load_gamification(path).quest_steps == 3
    else:
        assert results == [[], []], "no other kind can pay from two steps"
        assert d.load_gamification(path).quest_steps == 2

    # Repeats never count; non-win events never count.
    before_steps = d.load_gamification(path).quest_steps
    assert d.award_xp("step-s1", xp=25, play_sound=False, path=path)["quests_won"] == []
    d.award_xp("ach-bonus", xp=0, play_sound=False, path=path)
    assert d.load_gamification(path).quest_steps == before_steps

    # Reaching every other kind's target pays its tier exactly once, then nothing more pays.
    st = d.load_gamification(path)
    goal = d.quest_goal_for_today(st, today)
    for kind, target in (("reviews", d._quest_kind_target("reviews", goal)),
                         ("lessons", d._quest_kind_target("lessons", goal)),
                         ("replays", d._quest_kind_target("replays", goal))):
        for i in range(target):
            if kind == "reviews":
                d.award_xp(f"srs-c{i}", xp=10, play_sound=False, path=path)
            elif kind == "lessons":
                # Each award finishes its own one-step lesson, so the lessons counter grows.
                d.award_xp(f"step-l{i}", xp=10, play_sound=False, path=path, lessons=((f"l{i}", (f"l{i}",)),))
            else:
                d.award_replay_xp(f"l{i}", path=path)
    d.award_xp("step-xp", xp=50, play_sound=False, path=path)
    st = d.load_gamification(path)
    assert sorted(st.quest_tiers_won) == sorted(f"{today}:{t}" for t in ("bronze", "silver", "gold"))
    assert st.xp_boost_pct == 300
    tokens, gems = st.xp_boost_tokens, st.gems
    more = [d.award_xp(f"srs-more{i}", xp=10, play_sound=False, path=path)["quests_won"] for i in range(10)]
    assert more == [[]] * 10, "each reward pays once per day"
    st = d.load_gamification(path)
    assert st.xp_boost_tokens == tokens and st.gems == gems + 10
    assert [q["won"] for q in d.daily_quests(st, today)] == [True, True, True]


def test_one_award_can_complete_several_tiers(tmp_path):
    path = tmp_path / "g.json"
    today = dt.date.today().isoformat()
    _write(path, quest_counts_date=today, quest_steps=1, quest_reviews=2, quest_lessons=0,
           quest_replays=0, daily_xp_date=today, daily_goal=50)
    res = d.award_xp("step-batch", xp=10, play_sound=False, path=path)
    # The step completes steps (2), the review completes reviews (3) and 10 more XP... only the
    # kinds that were one away pay here; the day's trio decides which tiers those are.
    st = d.load_gamification(path)
    won_ids = set(res["quests_won"])
    for q in d.daily_quests(st, today):
        counts = {"steps": st.quest_steps, "reviews": st.quest_reviews, "lessons": st.quest_lessons,
                  "replays": st.quest_replays, "xp": st.daily_xp if st.daily_xp_date == today else 0}
        if counts[q["metric"]] >= q["target"]:
            assert q["id"] in won_ids, f"{q['metric']} reached its target, so {q['id']} pays"
    assert st.xp_boost_pct in (150, 200, 300)
    assert st.quest_schema == d.QUEST_SCHEMA


def test_schema_2_wallets_keep_their_day_and_move_to_the_rotation_next_day(tmp_path):
    path = tmp_path / "g.json"
    today = dt.date.today().isoformat()
    yesterday = (dt.date.today() - dt.timedelta(days=1)).isoformat()
    # A schema-2 wallet whose day already started keeps the 0013 quests until it ends.
    _write(path, quest_schema=2, quest_counts_date=today, quest_steps=1, quest_reviews=2,
           quest_sprints=0, daily_xp_date=today, daily_goal=50)
    quests = d.daily_quests(d.load_gamification(path), today)
    assert [q["metric"] for q in quests] == ["steps", "reviews", "sprints"]
    assert [q["title"] for q in quests] == ["First Steps", "Memory Check", "Deep Focus"]
    assert [q["target"] for q in quests] == [2, 3, 1]
    assert d.award_xp("step-s0", xp=10, play_sound=False, path=path)["quests_won"] == ["bronze"]
    st = d.load_gamification(path)
    assert (st.quest_schema, st.quest_steps) == (2, 2), "the grandfathered day never mixes definitions"

    # A schema-2 wallet on a fresh day moves to the rotation.
    _write(path, quest_schema=2, quest_counts_date=yesterday, quest_steps=1, quest_reviews=2,
           quest_sprints=0, daily_xp_date=yesterday, daily_goal=50)
    d.award_xp("step-s0", xp=10, play_sound=False, path=path)
    st = d.load_gamification(path)
    quests = d.daily_quests(st, today)
    assert st.quest_schema == d.QUEST_SCHEMA
    assert [q["metric"] for q in quests] == list(d.quest_kind_trio(d.QUEST_SEED, today))
    assert st.quest_sprints == 0, "the sprint counter never grows under the rotation"


# --- award_xp integration -------------------------------------------------------------------

def st_free_boost_pct(path):
    return d.load_gamification(path).xp_boost_pct



def test_one_win_can_complete_several_tiers(tmp_path):
    path = tmp_path / "g.json"
    today = dt.date.today().isoformat()
    _write(path, quest_wins_date=today, quest_wins=9, daily_xp_date=today, daily_goal=50)
    res = d.award_xp("step-batch", xp=10, play_sound=False, path=path)
    assert res["quests_won"] == ["bronze", "silver", "gold"]
    st = d.load_gamification(path)
    assert st.xp_boost_pct == 300
    assert _total_seconds(st, dt.datetime.now(dt.timezone.utc)) in range(3 * 900 - 2, 3 * 900 + 2)


def test_rollover_resets_wins_but_keeps_yesterdays_rewards_and_wallet(tmp_path):
    path = tmp_path / "g.json"
    today = dt.date.today()
    yesterday = (today - dt.timedelta(days=1)).isoformat()
    old = (today - dt.timedelta(days=9)).isoformat()
    until = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(minutes=10)).isoformat()
    _write(path, gems=321, xp_boost_tokens=4, quest_wins_date=yesterday, quest_wins=12,
           quest_tiers_won=[f"{old}:gold", f"{yesterday}:bronze", f"{yesterday}:silver"],
           quest_claimed_date=yesterday, xp_boost_until=until, xp_boost_pct=200, xp_boost_mult=2)
    res = d.award_xp("step-new-day", xp=10, play_sound=False, path=path)
    st = d.load_gamification(path)
    assert res["quests_won"] == [] and st.quest_counts_date == today.isoformat()
    assert (st.quest_steps, st.quest_reviews, st.quest_lessons, st.quest_replays) == (1, 0, 0, 0)
    assert st.quest_wins == 12, "the legacy pooled counter stays untouched"
    assert res["gained"] == 20, "the running 2x boost carried over midnight"
    assert (st.gems, st.xp_boost_tokens, st.quest_claimed_date) == (322, 4, yesterday)
    assert st.quest_tiers_won == [f"{yesterday}:bronze", f"{yesterday}:silver"], "markers older than a week are pruned"


def test_legacy_saves_keep_their_running_boost_and_tokens(tmp_path):
    path = tmp_path / "g.json"
    until = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(minutes=5)).isoformat()
    path.write_text(json.dumps({"xp": 40, "gems": 77, "xp_boost_until": until, "xp_boost_mult": 3,
                                "xp_boost_tokens": 2, "quest_date": "2026-11-27", "quest_progress": 2}), encoding="utf-8")
    st = d.load_gamification(path)
    assert (st.xp_boost_pct, st.xp_boost_queue, st.gems, st.xp_boost_tokens) == (0, [], 77, 2)
    assert d.boost_pct(st) == 300
    assert d.award_xp("step-legacy", xp=10, play_sound=False, path=path)["gained"] == 30


def test_corrupt_queue_entries_are_dropped_on_load(tmp_path):
    path = tmp_path / "g.json"
    path.write_text(json.dumps({"xp_boost_pct": 999, "xp_boost_queue": [
        {"pct": 200, "seconds": 60}, {"pct": 200, "seconds": 30}, {"pct": 7, "seconds": 60},
        {"pct": 150, "seconds": -1}, "junk", {"pct": 300, "seconds": 1.5}]}), encoding="utf-8")
    st = d.load_gamification(path)
    assert (st.xp_boost_pct, st.xp_boost_queue) == (0, [{"pct": 200, "seconds": 90}])


def test_a_token_joins_a_stronger_running_quest_boost(tmp_path):
    path = tmp_path / "g.json"
    until = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(minutes=10)).isoformat()
    _write(path, xp_boost_tokens=2, xp_boost_until=until, xp_boost_pct=300, xp_boost_mult=3)
    with pytest.raises(ValueError, match="already active"):
        d.activate_xp_boost(path=path)
    st = d.activate_xp_boost(path=path, extend=True)
    assert (st.xp_boost_pct, st.xp_boost_queue, st.xp_boost_tokens, st.badge_boost_uses) == (300, [], 1, 1)


# --- Local Studio API ----------------------------------------------------------------------

def test_studio_counts_steps_and_finished_lessons_per_kind(studio):
    from course_lib.curriculum import DISTRICTS

    today = dt.date.today().isoformat()
    trio = d.quest_kind_trio(d.QUEST_SEED, today)
    quests = studio.get("/api/state").json()["gamification"]["daily_quests"]
    assert [q["metric"] for q in quests] == list(trio)
    assert all(q["progress"] == 0 and q["won"] is False for q in quests)
    assert all(q["title"] == q["description"] for q in quests)

    # Finishing the first lesson of the course: its steps count, and the lesson counts once.
    lesson = DISTRICTS[0]["lessons"][0]
    won = [studio.post("/api/complete_step", json={"step_id": s}).json()["xp"]["quests_won"] for s in lesson["step_ids"]]
    state = studio.get("/api/state").json()["gamification"]
    assert (state["quest_steps"], state["quest_lessons"]) == (len(lesson["step_ids"]), 1)
    by_metric = {q["metric"]: q for q in state["daily_quests"]}
    assert by_metric["steps"]["progress"] == min(len(lesson["step_ids"]), by_metric["steps"]["target"])
    if "lessons" in by_metric:
        assert by_metric["lessons"]["progress"] == 1
    # Whatever tier the finished work completed, it paid once; nothing else did.
    paid = {tier for tiers in won for tier in tiers}
    assert paid == {q["id"] for q in state["daily_quests"] if q["won"]}
    assert state["xp_boost_pct"] in (0, 150, 200, 300)
    legacy = studio.post("/api/quest/progress", json={"kind": "lessons"}).json()
    assert legacy["quest_claimed"] is False


def test_studio_payload_shows_the_queued_segment_once_the_running_one_ends(studio):
    past = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(minutes=1)).isoformat()
    _write(studio.gam_path, xp_boost_until=past, xp_boost_pct=300, xp_boost_mult=3,
           xp_boost_queue=[{"pct": 200, "seconds": 900}])
    g = studio.get("/api/state").json()["gamification"]
    assert g["xp_boost_pct"] == 200 and g["xp_boost_queue"] == []
    assert dt.datetime.fromisoformat(g["xp_boost_until"]) > dt.datetime.now(dt.timezone.utc)
    assert d.load_gamification(studio.gam_path).xp_boost_queue, "reading never rewrites the save"
