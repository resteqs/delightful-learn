"""Light theme: token contrast and the theme preference in course_lib/static/theme-init.js.

Light mode uses positive polarity (dark ink on a bright page; Piepenbrock et al. 2013, doi:10.1080/00140139.2013.790485)
and has to meet WCAG 2.2: 4.5:1 for normal text, 3:1 for large text and for UI boundaries, indicators and focus rings.
The palettes are tuned for the dark surface, so light mode reads its tokens from the :root block in style.css.
"""
from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

from test_palettes import GAME_OBJECT_VARS, PAIRS, contrast, shipped_table

ROOT = Path(__file__).resolve().parents[1]
STATIC = ROOT / "course_lib" / "static"
THEME_INIT = STATIC / "theme-init.js"
CSS = (STATIC / "style.css").read_text(encoding="utf-8")
NODE = shutil.which("node")

# Fallbacks style.css uses where a token is only defined by the dark palettes.
FALLBACKS = {"--on-accent": "#ffffff", "--primary-ink": "#ffffff", "--disabled-ink": "--ink-3", "--current-face": "--accent-solid",
             "--current-glyph": "--on-accent"}
EXTRA_PAIRS = [
    # The green fill is shared verbatim with the dark theme (single source in :root), so its
    # pairs live here: black label ink on the bright collectible green, and the darker --go-ink
    # for green text on bright surfaces.
    ("label ink on the shared go fill (Continue)", "--primary-ink", "--go", 4.5),
    ("green text on page", "--go-ink", "--bg", 4.5),
    ("green text on cards", "--go-ink", "--surface", 4.5),
    ("green text on success tint", "--go-ink", "--go-tint", 4.5),
    ("muted text on accent tint (selected rows)", "--ink-3", "--accent-tint", 4.5),
    ("muted text on success tint", "--ink-3", "--go-tint", 4.5),
    ("muted text on warning tint", "--ink-3", "--warn-tint", 4.5),
    ("secondary text on accent tint", "--ink-2", "--accent-tint", 4.5),
    ("accent text on page", "--accent", "--bg", 4.5),
    ("strong lines and neutral pucks on page", "--line-strong", "--bg", 3),
    ("accent borders on cards", "--accent-border", "--surface", 3),
    ("warning indicator on page", "--warn", "--bg", 3),
    ("warning indicator on raised panels and meters", "--warn", "--stage", 3),
    ("warning indicator on warning tint (lab verdicts)", "--warn", "--warn-tint", 3),
    ("danger fill on page", "--danger", "--bg", 3),
    ("field edges on raised panels", "--field-border", "--stage", 3),
]


def light_tokens() -> dict[str, str]:
    block = re.search(r"^:root \{(.*?)^\}", CSS, re.S | re.M).group(1)
    tokens = dict(re.findall(r"(--[\w-]+):\s*(#[0-9a-fA-F]{6})\s*;", block))
    for name, value in FALLBACKS.items():
        tokens.setdefault(name, value)
    for name, value in list(tokens.items()):
        while value.startswith("--"):
            value = tokens[value]
        tokens[name] = value.lower()
    return tokens


@pytest.mark.parametrize("label, fg, bg, need", [p for p in PAIRS if p[1] != "--current-ring"] + EXTRA_PAIRS)
def test_light_tokens_meet_wcag(label, fg, bg, need):
    tokens = light_tokens()
    ratio = contrast(tokens[fg], tokens[bg])
    assert ratio >= need, f"{label}: {fg} {tokens[fg]} on {bg} {tokens[bg]} is {ratio:.2f}:1, needs {need}:1"


def test_light_theme_is_positive_polarity():
    t = light_tokens()
    # A bright page with near-black body text: the page is lighter than the ink on every reading surface.
    for surface in ("--bg", "--surface", "--stage"):
        assert contrast(t["--ink"], t[surface]) >= 15
    assert t["--bg"] == "#ffffff" and t["--surface"] == "#ffffff"


def test_green_fill_tokens_are_defined_once_and_shared_with_dark():
    # The collectible green is one definition in :root; [data-theme="dark"] must not override
    # the fill tokens (the generated palette table no longer emits them either).
    import re as _re
    dark_block = _re.search(r"\[data-theme=\"dark\"\] \{(.*?)\n\}", CSS, _re.S)
    assert dark_block, "style.css has no dark block"
    for token in ("--go:", "--go-hover:", "--go-lip:", "--primary-ink:"):
        assert token not in dark_block.group(1), f"dark block redefines {token}"
    shipped = shipped_table()["palettes"]["default"]["vars"]
    assert "--go" not in shipped and "--primary-ink" not in shipped, "palette table still emits the shared green"


def test_light_mode_leaves_game_object_colours_alone():
    # Collectibles keep one identity: neither the light block nor light-only rules restyle game objects.
    light_rules = "\n".join(re.findall(r':root:not\(\[data-theme="dark"\]\)[^{]*\{[^}]*\}', CSS))
    for name in GAME_OBJECT_VARS + ("--kubo-shade", "--kubo-hi"):
        assert not re.search(re.escape(name) + r"\s*:", light_rules), name
    assert ".node-puck.done { --puck-top: #ffc21f;" in CSS


def run_theme_init(stored_theme, system_light, stored_palette="nord"):
    # `stored_palette` seeds a stale choice from before only the Default palette shipped; the
    # harness records whether theme-init clears it.
    script = f"""
const attrs = {{}}, props = {{}};
global.window = global;
const store = {{ course_studio_theme: {json.dumps(stored_theme)}, course_studio_palette: {json.dumps(stored_palette)} }};
global.document = {{ documentElement: {{ setAttribute: (k, v) => attrs[k] = String(v), removeAttribute: (k) => delete attrs[k],
  getAttribute: (k) => (k in attrs ? attrs[k] : null),
  style: {{ setProperty: (k, v) => props[k] = v, removeProperty: (k) => delete props[k] }} }}, addEventListener() {{}}, querySelector() {{ return null; }} }};
global.localStorage = {{ getItem: (k) => (store[k] === undefined ? null : store[k]), setItem: (k, v) => store[k] = v, removeItem: (k) => delete store[k] }};
let mediaListener = null;
const media = {{ matches: {json.dumps(system_light)}, addEventListener: (_, fn) => mediaListener = fn }};
global.matchMedia = () => media;
global.addEventListener = () => {{}};
global.setTimeout = () => 0;
require({json.dumps(str(THEME_INIT))});
const first = {{ theme: attrs["data-theme"], pref: attrs["data-theme-pref"], bg: props["--bg"] || null, staleKey: store["course_studio_palette"] === undefined }};
media.matches = !media.matches; if (mediaListener) mediaListener();
const flipped = {{ theme: attrs["data-theme"], bg: props["--bg"] || null }};
console.log(JSON.stringify({{ first, flipped }}));
"""
    return json.loads(subprocess.run([NODE, "-e", script], check=True, capture_output=True, text=True).stdout)


@pytest.mark.skipif(NODE is None, reason="node is not installed")
@pytest.mark.parametrize("stored, system_light, theme, pref, follows", [
    (None, True, "dark", "dark", False),        # no preference: dark stays the default
    ("dark", True, "dark", "dark", False),
    ("light", False, "light", "light", False),
    ("system", True, "light", "system", True),
    ("system", False, "dark", "system", True),
    ("sepia", True, "dark", "dark", False),     # unknown values fall back to the default
])
def test_theme_preference_and_system_support(stored, system_light, theme, pref, follows):
    out = run_theme_init(stored, system_light)
    default_bg = shipped_table()["palettes"]["default"]["vars"]["--bg"]
    assert out["first"]["theme"] == theme and out["first"]["pref"] == pref
    # Only the Default palette ships: its dark-tuned variables paint the dark theme, and a stale
    # stored palette (here "nord") is cleared before first paint.
    assert out["first"]["bg"] == (default_bg if theme == "dark" else None)
    assert out["first"]["staleKey"] is True
    flipped = ("light" if theme == "dark" else "dark") if follows else theme
    assert out["flipped"]["theme"] == flipped
    assert out["flipped"]["bg"] == (default_bg if flipped == "dark" else None)


def test_light_mode_keeps_the_dark_theme_original_fill_colours():
    """V2: no per-theme accent swaps. The light theme paints the dark theme's original accent and
    green fills verbatim (the live default palette values); only surfaces, ink and borders differ,
    plus the few text tones a bright page needs for 4.5:1."""
    tokens = light_tokens()
    default = shipped_table()["palettes"]["default"]["vars"]
    # Accent fills are the dark theme's original blue, read from the same palette table.
    for token in ("--accent-solid", "--accent-lip", "--accent-border"):
        assert tokens[token] == default[token].lower(), f"{token} differs between light and dark"
    # The collectible green is defined once in :root and shared with the dark theme.
    for token, value in (("--go", "#4bc957"), ("--go-hover", "#37b947"), ("--go-lip", "#31983d")):
        assert tokens[token] == value, f"{token} is not the shared collectible green"
    # Visibility tweaks, each with its measured contrast on the light page:
    # --accent text: the dark #7abdff is 1.93:1 on white, so light uses the darker lip blue.
    assert contrast(tokens["--accent"], "#ffffff") >= 4.5
    assert contrast(tokens["--accent"], tokens["--accent-tint"]) >= 4.5
    # --go-ink text: the dark #8de390 is 1.87:1 on white, so light keeps its darker green tone.
    assert contrast(tokens["--go-ink"], "#ffffff") >= 4.5
    # Labels on the shared fills keep the black ink the dark theme uses.
    assert tokens["--on-accent"] == "#000000" and tokens["--primary-ink"] == "#000000"
