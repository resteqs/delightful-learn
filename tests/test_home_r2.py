"""Home, invite and Settings chooser checks from the round 2 critique.

Colour checks resolve the CSS the invite copy button actually uses (on-accent on accent-solid before the click,
go-ink on go-tint after it) against every shipped palette, and guard the selectors that decide which pair applies.
"""
from __future__ import annotations

import re
from pathlib import Path

import pytest

from test_palettes import contrast, shipped_table

STATIC = Path(__file__).resolve().parents[1] / "course_lib" / "static"
CSS = (STATIC / "style.css").read_text(encoding="utf-8")
PALETTES = shipped_table()["palettes"]


def _rules(selector_pattern: str) -> list[str]:
    return [m.group(1) for m in re.finditer(selector_pattern + r"\s*\{([^}]*)\}", CSS)]


def test_invite_copy_button_selectors_keep_each_state_on_its_own_colours():
    # Every primary fill or label rule must exclude the copied state, or it would win over "Copied!".
    for match in re.finditer(r"([^{}]*\.share-btn\.primary[^{}]*)\{([^}]*)\}", CSS):
        selectors, body = match.group(1), match.group(2)
        if re.search(r"\b(color|background)\s*:", body) and ".share-btn.primary svg" not in selectors:
            for sel in selectors.split(","):
                if ".share-btn.primary" in sel:
                    assert ":not(.copied)" in sel, sel.strip()
    copied = _rules(r"\n\.share-btn\.copied")
    assert copied and "var(--go-tint)" in copied[0] and "var(--go-ink)" in copied[0]
    # Icons follow the label colour in both states, so they get the same contrast as the text.
    assert re.search(r"\.share-btn\.primary svg, \.share-btn\.copied svg \{ color: inherit; \}", CSS)
    assert not re.search(r"\.share-btn\.primary[^{]*svg\s*\{[^}]*#ffffff", CSS)


@pytest.mark.parametrize("pid", sorted(PALETTES))
def test_invite_copy_button_reads_before_and_after_the_click(pid):
    v = PALETTES[pid]["vars"]
    before = contrast(v["--on-accent"], v["--accent-solid"])
    after = contrast(v["--go-ink"], v["--go-tint"])
    assert before >= 4.5, f"{pid}: label and icon on the primary invite button {before:.2f}:1"
    assert after >= 4.5, f"{pid}: Copied! on the success tint {after:.2f}:1"


APP = (STATIC / "app.js").read_text(encoding="utf-8")


def test_each_lesson_is_one_named_button_that_drives_the_puck():
    render_map = APP[APP.index("function renderMap("):APP.index("// Theme-Aware Interactive Visualizers")]
    assert '<button type="button" class="path-node ${cls}" ${isCurrent ? \'aria-current="step"\' : ""}' in render_map
    assert 'tabindex="-1" aria-hidden="true"' not in render_map
    assert '<span class="node-puck ${cls}' in render_map
    for state in ("puck-top", "puck-side", "puck-shadow.rest", "puck-shadow.sunk"):
        assert f".path-node:active .node-puck .{state}" in CSS
    assert ".node-puck:active" not in CSS
    assert ".path-node:focus-visible .node-puck::after" in CSS
    assert ".path-node:hover:not(:active) .puck-face" in CSS


def test_graded_micro_check_tiles_carry_a_mark_and_move_focus_on_a_miss():
    bind = APP[APP.index("function markGradedTile("):APP.index('document.addEventListener("keydown"', APP.index("function bindMicroCheck("))]
    assert '"Correct answer" : "Not this one"' in bind
    assert 'sizedIcon(correct ? "check" : "close"' in bind
    assert "markGradedTile(item, correct);" in bind
    assert ".find((item) => !item.disabled);" in bind and "after?.focus(" in bind
