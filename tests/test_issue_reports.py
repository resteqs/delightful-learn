"""The /api/issues endpoint: validation, per-field size limits, the hourly rate limit and the
JSON-line append to progress/issue_reports.jsonl."""

import json
import time

import pytest

from tests.test_course_lib import studio  # noqa: F401  (fixture)


@pytest.fixture
def issues(studio, tmp_path, monkeypatch):  # noqa: F811
    """The studio client with issue reports redirected into tmp_path."""
    from course_lib import studio_server

    path = tmp_path / "issue_reports.jsonl"
    monkeypatch.setattr(studio_server, "ISSUE_REPORTS_PATH", path)
    studio.issues_path = path
    monkeypatch.setattr(studio_server, "_issue_report_times", {})
    return studio


CTX = {"course": "RL & PPO", "unit": "M0", "lesson": "m0_l1", "step_id": "m0_s1", "beat_index": 2,
       "theme": "dark", "app_version": "2.0", "viewport": "1440x760"}


def read_lines(client):
    if not client.issues_path.exists():
        return []
    return [json.loads(line) for line in client.issues_path.read_text().splitlines()]


def post(client, category="typo_wording", message="", context=None):
    return client.post("/api/issues", json={"category": category, "message": message, "context": context if context is not None else CTX})


def test_appends_one_json_line_per_report(issues):
    res = post(issues, message="Misspelled 'policy' on the Bellman page.")
    assert res.status_code == 200 and res.json() == {"ok": True}
    post(issues, category="broken", message="The slider froze.")
    lines = read_lines(issues)
    assert len(lines) == 2
    first = lines[0]
    assert first["category"] == "typo_wording" and first["message"] == "Misspelled 'policy' on the Bellman page."
    assert first["context"] == CTX
    assert first["reported_at"], "each line carries a timestamp"
    # The file is valid JSONL and nothing else rides along (no screenshots, no lesson code).
    assert set(lines[0]) == {"reported_at", "category", "message", "context"}


def test_category_and_message_validation(issues):
    assert post(issues, category="nonsense").status_code == 422
    assert post(issues, category="other", message="   ").status_code == 422, "Other needs words"
    assert post(issues, category="other", message="The Anki button vanished mid lesson.").status_code == 200
    assert post(issues, category="typo_wording").status_code == 200, "most categories allow no message"
    assert post(issues, category="typo_wording", message="x" * 1001).status_code == 422
    assert post(issues, category="typo_wording", message="x" * 1000).status_code == 200
    assert len(read_lines(issues)) == 3, "only the valid reports reach the file"


def test_context_is_whitelisted_trimmed_and_size_limited(issues):
    res = post(issues, context={
        "course": "  RL & PPO  ", "lesson": "l" * 500, "step_id": "m0_s1",
        "beat_index": 3, "evil_key": "DROP TABLE", "theme": "dark",
    })
    assert res.status_code == 200
    ctx = read_lines(issues)[0]["context"]
    assert "evil_key" not in ctx, "unknown keys are dropped server side"
    assert ctx["course"] == "RL & PPO" and ctx["lesson"] == "l" * 200
    assert ctx["step_id"] == "m0_s1" and ctx["beat_index"] == 3 and ctx["theme"] == "dark"


def test_message_is_trimmed_and_blank_messages_stay_blank(issues):
    post(issues, message="  trailing spaces  ")
    assert read_lines(issues)[0]["message"] == "trailing spaces"


def test_rate_limit_is_ten_per_hour(issues, monkeypatch):
    for i in range(10):
        assert post(issues, message=f"report {i}").status_code == 200
    assert post(issues, message="one too many").status_code == 429
    assert len(read_lines(issues)) == 10, "the refused report never reaches the file"
    # After the hour passes the window slides open again.
    clock = [time.time()]
    monkeypatch.setattr("course_lib.studio_server.time.time", lambda: clock[0] + 3601)
    assert post(issues, message="a fresh hour").status_code == 200
    assert len(read_lines(issues)) == 11


def test_second_client_is_not_rate_limited_by_the_first(issues):
    for i in range(10):
        assert post(issues, message=f"report {i}").status_code == 200
    assert post(issues, message="one too many").status_code == 429
    # A different client id (TestClient sends a fixed host, so simulate directly).
    from course_lib import studio_server
    assert not studio_server._issue_rate_limited("another-client", time.time())
    assert len(read_lines(issues)) == 10
