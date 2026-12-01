"""Skipping a code exercise finishes its lesson (chest once, next lesson unlocks) without paying the step,
and passing it later still pays the step exactly once."""

import json

import pytest

from tests.test_course_lib import studio  # noqa: F401  (fixture)


def _events(client):
    return json.loads(client.gam_path.read_text())["completed_events"]


def _seed(client, events):
    from course_lib.dopamine import GamificationState, save_gamification

    save_gamification(GamificationState(completed_events=list(events)), client.gam_path)


def test_skip_rejects_non_code_and_unknown_steps(studio):  # noqa: F811
    assert studio.post("/api/skip_step", json={"step_id": "nope"}).status_code == 404
    assert studio.post("/api/skip_step", json={"step_id": "m0_s7"}).status_code == 400  # debrief


def test_skip_finishes_lesson_once_and_pays_nothing(studio):  # noqa: F811
    # m0_l4 = [m0_s6 (code), m0_s7 (debrief)]
    _seed(studio, ["step-m0_s7"])
    before = json.loads(studio.gam_path.read_text())["xp"]
    assert studio.post("/api/chest/open", json={"lesson_id": "m0_l4"}).status_code == 409

    res = studio.post("/api/skip_step", json={"step_id": "m0_s6"})
    assert res.status_code == 200 and res.json()["xp"]["gained"] == 0
    assert "skip-m0_s6" in res.json()["state"]["gamification"]["completed_events"]
    assert studio.post("/api/skip_step", json={"step_id": "m0_s6"}).status_code == 200
    assert _events(studio).count("skip-m0_s6") == 1
    assert json.loads(studio.gam_path.read_text())["xp"] == before

    assert studio.post("/api/chest/open", json={"lesson_id": "m0_l4"}).status_code == 200
    assert studio.post("/api/chest/open", json={"lesson_id": "m0_l4"}).status_code == 409


def test_skip_after_pass_is_a_no_op(studio):  # noqa: F811
    _seed(studio, ["step-m0_s6"])
    assert studio.post("/api/skip_step", json={"step_id": "m0_s6"}).status_code == 200
    assert "skip-m0_s6" not in _events(studio)


@pytest.mark.parametrize("events,expected", [
    (["skip-m0_s6"], True), (["step-m0_s6"], True), ([], False), (["skip-m0_s7"], False),
])
def test_step_finished_counts_skips_for_code_only(events, expected):
    from course_lib.studio_server import _step_finished

    step = "m0_s6" if "m0_s7" not in "".join(events) else "m0_s7"
    assert _step_finished(step, set(events)) is expected
