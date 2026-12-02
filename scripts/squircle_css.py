#!/usr/bin/env python3
"""Generate the squircle block at the end of course_lib/static/style.css.

Browsers with CSS `corner-shape` draw every rounded corner as a squircle (superellipse(2)). Squircles read tighter
than circular corners at the same radius, so this block repeats every radius declaration of the stylesheet with px
radii 40% larger, inside `@supports (corner-shape: squircle)` and inside the same @media/@supports/@container
wrappers as the original. Copying every radius declaration in the original order (unchanged ones too, such as 0 or
inherit) keeps the cascade between them exactly as it was. Percentage radii (circles, ellipses, blobs) keep round
corners. Browsers without `corner-shape` ignore the block; course_lib/static/squircle.js draws their squircles.

Run it again after changing radii in style.css:  python3 scripts/squircle_css.py   (--check exits 1 if stale)
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

STYLE = Path(__file__).resolve().parents[1] / "course_lib" / "static" / "style.css"
BEGIN = "/* BEGIN GENERATED SQUIRCLES (scripts/squircle_css.py). Do not edit by hand. */"
END = "/* END GENERATED SQUIRCLES */"
BOOST = 1.4
RADIUS_PROP = re.compile(r"^border(?:-(?:top|bottom|start|end)-(?:left|right|start|end))?-radius$")
GROUPING = ("@media", "@supports", "@container", "@layer")


def parse(css: str, i: int = 0, depth: int = 0):
    """Parse CSS into a list of (prelude, body) items; body is a list (block) or a str (declarations)."""
    items, start = [], i
    n = len(css)
    while i < n:
        c = css[i]
        if css.startswith("/*", i):
            i = css.index("*/", i + 2) + 2
            continue
        if c in "\"'":
            j = i + 1
            while css[j] != c:
                j += 2 if css[j] == "\\" else 1
            i = j + 1
            continue
        if c == ";":
            # Rule bodies are skipped whole, so a ';' here ends a statement such as @import or @charset.
            start = i + 1
        if c == "{":
            prelude = strip_comments(css[start:i]).strip()
            if prelude.startswith(GROUPING):
                body, i = parse(css, i + 1, depth + 1)
            else:
                j, level = i + 1, 1
                while level:
                    if css.startswith("/*", j):
                        j = css.index("*/", j + 2) + 2
                        continue
                    if css[j] in "\"'":
                        q, j = css[j], j + 1
                        while css[j] != q:
                            j += 2 if css[j] == "\\" else 1
                    elif css[j] == "{":
                        level += 1
                    elif css[j] == "}":
                        level -= 1
                    j += 1
                body, i = css[i + 1:j - 1], j
            items.append((prelude, body))
            start = i
            continue
        if c == "}":
            if depth == 0:
                raise ValueError(f"unbalanced }} at {i}")
            return items, i + 1
        i += 1
    if depth:
        raise ValueError("unterminated block")
    return items, i


def strip_comments(text: str) -> str:
    return re.sub(r"/\*.*?\*/", "", text, flags=re.S)


def declarations(body: str):
    out, buf, level, q = [], "", 0, None
    for ch in strip_comments(body):
        if q:
            buf += ch
            q = None if ch == q else q
            continue
        if ch in "\"'":
            q = ch
        elif ch == "(":
            level += 1
        elif ch == ")":
            level -= 1
        if ch == ";" and level == 0:
            out.append(buf.strip())
            buf = ""
        else:
            buf += ch
    if buf.strip():
        out.append(buf.strip())
    return [d for d in out if ":" in d]


def boost_value(value: str) -> tuple[str, str | None]:
    """Return the boosted value and the corner shape it needs (None leaves corner-shape alone)."""
    important = ""
    if value.endswith("!important"):
        value, important = value[: -len("!important")].strip(), " !important"
    if "%" in value:
        return value + important, "round"
    if "var(" in value or "calc(" in value:
        return value + important, None

    def scale(m: re.Match) -> str:
        px = float(m.group(1))
        if px >= 100:  # pills: already clamped to half the height
            return m.group(0)
        scaled = round(px * BOOST, 1)
        return (f"{scaled:g}") + "px"

    boosted = re.sub(r"(\d*\.?\d+)px", scale, value)
    shape = None if re.fullmatch(r"0(px)?|inherit|initial|unset|revert", value) else "squircle"
    return boosted + important, shape


def emit(items, indent: str) -> list[str]:
    lines = []
    for prelude, body in items:
        if isinstance(body, list):
            if prelude.startswith("@layer"):
                continue
            inner = emit(body, indent + "  ")
            if inner:
                lines.append(f"{indent}{prelude} {{")
                lines.extend(inner)
                lines.append(f"{indent}}}")
            continue
        if prelude.startswith("@"):
            continue  # @keyframes, @font-face, @page, @property
        decls = []
        shape = None
        for decl in declarations(body):
            prop, _, value = decl.partition(":")
            prop = prop.strip().lower()
            if not RADIUS_PROP.match(prop):
                continue
            value, needs = boost_value(value.strip())
            decls.append(f"{prop}: {value}")
            shape = needs or shape
        if not decls:
            continue
        if shape:
            decls.append(f"corner-shape: {shape}")
        selector = " ".join(prelude.split())
        lines.append(f"{indent}{selector} {{ {'; '.join(decls)}; }}")
    return lines


def generate(css: str) -> str:
    base = css.split(BEGIN)[0].rstrip() + "\n"
    items, _ = parse(base)
    body = emit(items, "  ")
    block = [BEGIN,
             "/* Squircle corners (decided 2 Dec 2026): strength 2.0, size 100%, radii +40%, pills included. */",
             "@supports (corner-shape: squircle) {",
             "  *, *::before, *::after { corner-shape: squircle; }",
             *body,
             "}",
             END]
    return base + "\n" + "\n".join(block) + "\n"


def main() -> int:
    css = STYLE.read_text(encoding="utf-8")
    out = generate(css)
    if "--check" in sys.argv:
        if out != css:
            print("style.css squircle block is stale: run python3 scripts/squircle_css.py")
            return 1
        print("style.css squircle block is up to date")
        return 0
    STYLE.write_text(out, encoding="utf-8")
    print(f"wrote {out.count(chr(10)) - css.split(BEGIN)[0].count(chr(10))} lines of squircle overrides")
    return 0


if __name__ == "__main__":
    sys.exit(main())
