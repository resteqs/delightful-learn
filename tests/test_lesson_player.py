"""Lesson player guards: click flow, titles, one Kubo per page, prose gutter, predictions, callouts, debrief.

Behaviour of the pure page functions is covered by tests/lesson_player.test.mjs (run here when node exists);
tests/lesson_clicks_browser.mjs drives the real clicks in Chrome.
"""
from __future__ import annotations

import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
STATIC = ROOT / "course_lib" / "static"
APP = (STATIC / "app.js").read_text(encoding="utf-8")
CSS = (STATIC / "style.css").read_text(encoding="utf-8")


def _fn(name: str) -> str:
    start = APP.index(f"function {name}(")
    depth = 0
    for i in range(APP.index(") {", start) + 2, len(APP)):  # skip destructured parameters
        if APP[i] == "{":
            depth += 1
        elif APP[i] == "}":
            depth -= 1
            if depth == 0:
                return APP[start:i + 1]
    raise AssertionError(name)


def test_lesson_footer_counts_fast_clicks_but_keeps_gates():
    footer = _fn("renderMissionFooter")
    guard = footer[footer.index("primary.onclick"):footer.index("void maybeAutoBoost();", footer.index("primary.onclick"))]
    # No blanket double-click filter: a second click inside the OS double-click window used to be dropped.
    assert "if (primary.disabled || state.inFlight || activeLessonBeat() !== beat) return;" in guard
    assert "event.detail > 1 ||" not in guard
    # The only click-count rule: a double click on Check must not also press the Continue that replaces it.
    assert guard.count("event.detail > 1") == 1 and "state.lesson.checkedAt === state.beatIdx" in guard
    assert "state.lesson.checkedAt = state.beatIdx" in _fn("submitLessonCheck")
    # Gates still hold: unanswered checks, unsolved micro-checks, unchosen bets and recall cards disable Continue.
    assert "(needsCheck && (tapToAnswer || checkBlocked(s)))" in footer
    assert "!state.lesson.solvedChecks?.has(state.beatIdx)" in footer
    assert "(needsBet && !checkedBet())" in footer


def test_lesson_recall_rating_has_no_click_count_filter():
    bind = _fn("bindAnkiBeat")
    rate = bind[bind.index("const rate"):bind.index("lesson.ratingCard = true;")]
    assert "event.detail" not in rate
    assert "lesson.ratingCard" in rate and "state.beatIdx !== idx" in rate


def test_kubo_stays_put_during_lesson_feedback():
    for name in ("animateLessonCheck", "bindMicroCheck", "submitLessonCheck"):
        body = _fn(name)
        assert "kuboJump(" not in body and "kuboShake(" not in body, name
        assert "kuboReact(" in body, name
    for rule in (".kubo-react-happy .kubo-cheeks", ".kubo-react-happy .kubo-mouth", ".kubo-react-oops .kubo-brows"):
        assert rule in CSS
    assert ".kubo-react-happy .kubo-actor" not in CSS and ".kubo-react-oops .kubo-actor" not in CSS


def test_one_kubo_per_page_and_no_decorative_banner():
    mount = _fn("mountBeat")
    # Pages open on their title: the unit scene banner is gone from lesson pages.
    assert "node.innerHTML = heading +" in mount and "lessonSceneSvg" not in mount and "sceneOwners" not in APP
    assert mount.count("settleTitleKubo(node)") == 2 and "if (active) handoffKubo(thread);" in mount
    assert ".lesson-thread .kubo-wrap.kubo-away" in CSS
    away = re.search(r"\.lesson-thread \.kubo-wrap\.kubo-away \{([^}]*)\}", CSS).group(1)
    assert "visibility: hidden" in away and "display" not in away  # keeps its space, nothing moves


def test_active_prose_gutter_does_not_shift_text():
    rule = re.search(r'#active-beat\[data-beat-kind="beat_md"\] > \.prose::before \{([^}]*)\}', CSS).group(1)
    assert "position: absolute" in rule and "inset-inline-start: clamp(-20px" in rule and "width: 4px" in rule
    reset = CSS.rindex('.lesson-thread > .lesson-beat[data-beat-kind="beat_md"] + .lesson-beat[data-beat-kind="beat_md"] {')
    old = CSS.index("border-inline-start: 1px solid var(--accent);")
    assert reset > old and "border-inline-start: 0;" in CSS[reset:reset + 200]


def test_callouts_are_solid_molded_cards():
    block = CSS[CSS.index("/* Callouts: solid molded cards"):CSS.index("/* Debrief pages:")]
    assert "linear-gradient" not in block and "radial-gradient" not in block and "box-shadow: 0 4px 0" in block


def test_bridge_and_watch_out_share_one_editorial_shape():
    callout = _fn("calloutHtml")
    head = callout[:callout.index('return `<div class="note-surface')]
    # One compact editorial block for both callouts: same head, title and text proportions.
    assert '<aside class="note-aside ${c.kind}' in head and "is-standalone" in head
    assert 'gameObject(c.kind === "bridge" ? "code" : "bolt", 20)' in head, "small tactile 3D objects, one size"
    assert "note-art" not in callout, "no bulky icon tile"
    assert "note-surface:is(.warning, .bridge)" not in CSS and ".note-art" not in CSS
    # The semantic accent is the only difference: lesson blue vs warning amber, readable on both themes.
    assert ".note-aside.warning { --note-hue: #b45309; }" in CSS
    assert '[data-theme="dark"] .note-aside.warning { --note-hue: #fbbf24; }' in CSS


def test_predictions_keep_a_compact_reason_and_honest_feedback():
    bet = _fn("betHtml")
    assert '<details class="bet-reason-wrap" ${saved?.reason ? "open" : ""}>' in bet
    assert 'class="bet-radio"' in bet
    mission = _fn("missionBeatHtml")
    assert "const savedChoice = isStepDone(s.id) && s.options.includes(readBet(s.id)?.choice);" in mission
    assert ".bet-tile:has(.bet-radio:focus-visible)" in CSS and "@media (forced-colors: active)" in CSS


def test_debrief_pages_have_no_optional_toggles():
    page = _fn("debriefPageHtml")
    assert "<details" not in page
    assert "debrief-extra" not in _fn("missionBeatHtml")
    assert "expandDebriefBeats(applyPageTitles(flattenLessonBeats(district, lesson)), district.id)" in _fn("openLesson")


def test_quick_recall_intro_has_kubo():
    assert "mascotHtml(" in _fn("recapIntroHtml")
    assert "beat_anki_intro: () => recapIntroHtml(beat.count)" in APP


def test_recall_intro_uses_the_card_stack_object_not_css_cards():
    intro = _fn("recapIntroHtml")
    assert 'gameObject("recall-cards", 144)' in intro and "recap-fan" not in intro
    assert ".recap-fan" not in CSS


def test_saved_bets_stay_editable_without_more_xp():
    bet = _fn("betHtml")
    assert "disabled" not in bet, "a finished bet is no longer locked"
    assert "Your XP stays the same." not in bet
    edit = _fn("bindBetEditing")
    # Editing saves locally and touches no progress endpoint, so no XP can be paid twice.
    assert "saveBet(step, options)" in edit
    assert "applyLessonProgress" not in edit and "complete_step" not in edit and "recordLessonXp" not in edit
    footer = _fn("renderMissionFooter")
    assert 'else if (beat.kind === "bet" && betOptions && betOptions.dataset.editing !== "true")' in footer
    # The first bet still completes the step only while it is not done.
    assert 'const needsBet = beat.kind === "bet" && !isStepDone(s.id);' in footer
    assert "if (!checkedBet() || !saveBet(s, betOptions)) return;" in footer


def test_page_dots_only_go_back():
    footer = _fn("renderMissionFooter")
    assert 'id="lesson-page-dots" class="page-dots" aria-label="Steps on this page"' in footer
    assert "!(target < state.beatIdx)) return;" in footer, "a dot can never move forward past a gate"
    dots = _fn("pageDotsHtml")
    assert dots.count("<button") == 1 and "if (i < current)" in dots
    # The dots are scoped to one logical page: single-step pages render nothing, a new page starts the count over.
    steps = _fn("pageSteps")
    assert "return end > start ? { start, end } : null;" in steps, "a single-step page shows no dots"
    assert "next.stepId !== beat.stepId" in steps, "the count never crosses a lesson step"
    assert ".page-dot.is-past:focus-visible" in CSS
    # Every dot body is styled, including ahead dots whose inner span carries no aria-hidden of its own.
    assert ".page-dot > span:not(.sr-only) {" in CSS and ".page-dot > span[aria-hidden]" not in CSS


def test_bridges_are_editorial_asides_never_molded_boxes():
    callout = _fn("calloutHtml")
    head = callout[:callout.index('return `<div class="note-surface')]
    assert '<aside class="note-aside ${c.kind}' in head and "is-standalone" in head
    assert "flattenLessonBeats" in APP and "placeBridges(pagedTextBeats(" in _fn("flattenLessonBeats")
    assert "#active-beat.bridge-aside-beat" in CSS, "the active aside must not inherit position: relative"
    assert ".note-aside::before" in CSS and "inline-size: 28px" in CSS
    # An aside floats beside a normal text paragraph only; next to another callout it stacks in the
    # reading column, and the margin gap to its paragraph stays moderate.
    mount = _fn("mountBeat")
    assert 'thread.lastElementChild?.dataset.beatKind === "beat_md"' in mount, "beside a text paragraph only"
    assert "calc(100% + 24px)" in CSS, "a moderate gap between the paragraph and its aside"


def test_lesson_and_recall_bars_share_one_style_from_a_real_zero():
    topbar = _fn("renderTopbar")
    assert "Math.max(0.04" not in topbar and "const finished = state.lesson.complete ? beats.length : state.beatIdx;" in topbar
    assert "const ratio = finished / beats.length;" in topbar
    assert 'aria-valuenow="${finished}"' in topbar
    assert 'class="progress-track session-progress lesson-progress"' in topbar
    assert 'progressBarHtml(index, total, "Cards reviewed", "session-progress")' in _fn("recallDeckHtml")
    assert ".session-progress > .progress-fill { min-inline-size: 10px;" in CSS


def test_agent_loop_progress_sits_under_the_phase_buttons():
    loop = _fn("mountAgentLoop")
    assert loop.index("</ol>") < loop.index("data-loop-progress") < loop.index('<p class="viz-insight"')
    # Five glossy segments on the phase grid fill left to right: one full track per finished phase.
    assert '<span class="loop-progress-track"><span></span></span>' in loop and "phases.map" in loop
    assert "loop-progress-segments" in loop
    assert ".loop-progress-segments { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 6px; }" in CSS
    paint = loop[loop.index("function draw()"):loop.index("const next =")]
    assert "scaleX(${i < phase ? 1 : 0})" in paint
    # No autoplay anywhere: no Auto-play toggle, no countdown, and the loop never starts on its own.
    assert "data-play" not in loop and "Auto-play" not in loop and "setInterval" not in loop
    assert 'role="timer"' not in loop
    assert 'hasAttribute("aria-current"))) start();' not in loop


def test_xp_progress_labels_the_next_numbered_level_without_rank_titles():
    progress = _fn("levelProgress")
    assert "Math.max(0, Number(xp) || 0)" in progress, "a negative or missing XP total reads as zero"
    assert "DEFAULT_LEVEL_REWARDS[level]?.threshold ?? null" in progress, "no ceiling at the max level"
    report = _fn("xpProgressHtml")
    # The bar is earned XP within the current level over that level's span.
    assert "levelProgress(total)" in report and 'track(intoLevel, span, "xp")' in report
    # The destination is the next numbered Level in full; the rank title stays off it.
    assert "to Level ${level + 1}" in report and "rankName(level + 1)" not in report
    assert '"Max level reached"' in report and "Top rank reached" not in report
    completion = _fn("completionLevelHtml")
    assert "levelProgress(now)" in completion
    assert "XP to Level ${level + 1}" in completion and "rankName(level + 1)" not in completion
    assert '"Max level reached"' in completion and "Top rank reached" not in completion
    assert 'aria-label="XP toward ${ceiling === null ? "the max level" : `Level ${level + 1}`}"' in completion


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_lesson_player_unit_checks_pass():
    subprocess.run(["node", "--check", str(STATIC / "app.js")], check=True)
    for suite in ("lesson_player.test.mjs", "xp_progress.test.mjs"):
        result = subprocess.run(["node", "--test", str(ROOT / "tests" / suite)],
                                capture_output=True, text=True)
        assert result.returncode == 0, result.stdout + result.stderr
