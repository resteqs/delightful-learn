"""Static guards for the Delightful notification cards, their copy rules and the friend feed wiring."""

from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
STATIC = ROOT / "course_lib" / "static"
APP = (STATIC / "app.js").read_text(encoding="utf-8")
CSS = (STATIC / "style.css").read_text(encoding="utf-8")
HTML = (STATIC / "index.html").read_text(encoding="utf-8")
MIGRATION = ROOT / "supabase" / "migrations" / "20261129000016_friend_activity.sql"


def test_notification_copy_has_no_em_dashes_or_center_dots():
    assert "\u2014" not in APP, "em dashes are banned in the app's copy"
    # Every notify({...}) call site keeps to the one-line, no center dot style.
    for match in re.finditer(r"notify\(\{(.*?)\}\);", APP, re.DOTALL):
        assert "\u00b7" not in match.group(1), match.group(1)[:120]


def test_container_stays_polite_and_cards_are_status():
    container = re.search(r'<div id="toast-container"[^>]*>', HTML).group(0)
    assert 'aria-live="polite"' in container
    assert "assertive" not in HTML
    notifications = APP[APP.index("// ==================== Delightful notifications"):APP.index("function unlockAchievement")]
    assert 'role="alert"' not in notifications
    assert 'el.setAttribute("role", "status")' in APP


def test_achievement_toast_is_unified_into_the_milestone_tier():
    assert "toast-achievement" not in APP
    assert "toast-ach-" not in APP + CSS
    assert re.search(r'tier: "milestone", key: `ach-\$\{def\.id\}`', APP)
    assert "Achievement unlocked" in APP


def test_plain_pills_stay_for_errors_and_confirmations():
    # Errors, validation and confirmations answer "did my action work?" and stay plain pills.
    for site in [
        "Badge reward could not be saved.",
        "You need ",
        "Copy the selected invite code.",
        "from your friends.",
        "Invite code copied.",
    ]:
        assert site in APP, site
        assert re.search(r"toast\((?:err\.message \|\| )?[\[`\"'].*" + re.escape(site), APP), site


def test_card_styles_follow_the_design_rules():
    assert ".notification {" in CSS
    assert "pointer-events: auto" in CSS.split(".notification {")[1].split("}")[0]
    assert "border: 2px solid var(--line)" in CSS.split(".notification {")[1].split("}")[0]
    assert "background: var(--surface);" in CSS.split(".notification {")[1].split("}")[0]
    assert "@keyframes notifyIn" in CSS and "@keyframes notifyOut" in CSS
    assert "translateY(-6px)" in CSS.split("@keyframes notifyIn")[1].split("}")[0]
    assert "animation: notifyFade 160ms var(--ease-out) !important;" in CSS
    assert "animation: notifyFadeOut 160ms var(--ease-out) !important;" in CSS


def test_tier_dwells_and_queue_limits():
    assert "const NOTIFY_MAX_VISIBLE = 3;" in APP
    for tier, dwell in [("info", 2900), ("boost", 5000), ("milestone", 6000), ("social", 8000)]:
        assert f"{tier}: {{ dwell: {dwell}," in APP, tier


def test_boost_events_merge_on_one_key():
    assert re.search(r"function notifyBoostState\(ended, next = null\)", APP)
    assert 'key: "xp-boost"' in APP
    assert "XP Boost ended." in APP and "is running now." in APP


def test_friend_polling_and_persistence_wiring():
    assert "const FRIEND_POLL_MS = 60000;" in APP
    assert "if (!document.hidden) friendPollTick();" in APP
    assert 'rpc("friend_feed", { p_since' in APP
    assert 'rpc("record_unit_completed"' in APP
    assert 'rpc("respond_friend_request"' in APP or "respondFriendRequest" in APP
    assert "friends_watch_" in APP  # persisted per account, so reloads never re-announce
    assert "stopFriendPoll();" in APP


def test_migration_0016_matches_the_client_wiring():
    sql = MIGRATION.read_text(encoding="utf-8")
    assert "create table if not exists public.friend_activity" in sql
    assert "unique (actor_id, course_id, unit_id)" in sql
    assert "kind text not null check (kind in ('unit_completed'))" in sql
    assert "record_unit_completed(p_course_id uuid, p_unit_id text, p_unit_title text)" in sql
    assert "friend_feed(p_since timestamptz)" in sql
    assert "public.are_friends(v_user, a.actor_id)" in sql
    assert "interval '30 days'" in sql
    assert "enable row level security" in sql
    assert "revoke all on table public.friend_activity from public, anon, authenticated" in sql
