"""Brilliant.org-style quiz cards, POE gates & hint ladders (Zed REPL + JupyterLab)."""

from __future__ import annotations

import html
from typing import Sequence

import ipywidgets as widgets
from IPython.display import HTML, Markdown, display

from course_lib.dopamine import award_xp, record_miss
from course_lib.srs import record_quiz_result

_STYLES = {
    "info": ("#4F46E5", "#EEF2FF", "Key Idea"),
    "bridge": ("#0EA5E9", "#F0F9FF", "ML / NLP Bridge"),
    "warning": ("#D97706", "#FFFBEB", "Where the Analogy Breaks"),
    "misconception": ("#E11D48", "#FFF1F2", "Myth Buster"),
    "obsidian": ("#7C3AED", "#F5F3FF", "Concepts for Your Own Obsidian Notes"),
}

_MD_ICONS = {
    "info": "💡 KEY IDEA",
    "bridge": "🔗 ML / NLP BRIDGE",
    "warning": "⚠️ WHERE THE ANALOGY BREAKS",
    "misconception": "🚫 MYTH BUSTER",
    "obsidian": "📝 CONCEPTS FOR YOUR OWN OBSIDIAN NOTES",
}


# ---------------------------------------------------------------------------
# Zed-Native REPL Helpers (renders cleanly via Markdown / plain text in Zed!)
# ---------------------------------------------------------------------------


def zed_callout(title: str, body_md: str, kind: str = "info") -> None:
    """Render a clean Markdown callout block natively in Zed's REPL."""
    badge = _MD_ICONS.get(kind, "💡 KEY IDEA")
    display(Markdown(f"### {badge} — {title}\n\n{body_md}"))


def zed_obsidian_concepts(concepts: Sequence[str], slopoly_link: str = "") -> None:
    """List 2-4 concept names for the student's own Obsidian notes (never drafted text)."""
    bullets = "\n".join(f"- **{c}**" for c in concepts)
    extra = f"\n\n*Slopoly link:* {slopoly_link}" if slopoly_link else ""
    zed_callout(
        "Lock It In (Your Own Words)",
        f"Close this lesson and write short notes *in your own words* in your Obsidian vault for:\n\n{bullets}{extra}",
        kind="obsidian",
    )


def zed_mcq(
    card_id: str,
    question: str,
    options: Sequence[str],
    correct_index: int,
    explanations: Sequence[str],
    choice: str | int | None = None,
    hints: Sequence[tuple[str, str]] | None = None,
    hint_rung: int = 0,
) -> bool | None:
    """Zed REPL-native multiple-choice active recall check synced with SM-2 SRS.

    Usage in a Zed `# %%` cell:
      1. Run with `choice=None` to read the question and options (A, B, C...).
      2. Edit `choice="B"` (or index `1`) and re-run (`Ctrl+Shift+Enter`) to check!
      3. Stuck? Set `hint_rung=1` (then `2`, ...) to unlock one tutor rung at a time.
    """
    letters = "ABCDEFGH"
    lines = [f"### Active Recall Check (`{card_id}`)\n", f"**{question}**\n"]
    for i, opt in enumerate(options):
        lines.append(f"- **{letters[i]})** {opt}")

    if hints and hint_rung > 0:
        lines.append("")
        for i in range(min(hint_rung, len(hints))):
            lines.append(f"> **Hint Rung {i+1} ({hints[i][0]}):** {hints[i][1]}")

    if choice is None:
        lines.append(
            "\n*Set `choice='A'` (or `'B'`, `'C'`, ...) above and re-run this cell to check your answer.*"
        )
        display(Markdown("\n".join(lines)))
        return None

    if isinstance(choice, str):
        c = choice.strip().upper()
        if c not in letters[: len(options)]:
            display(Markdown(f"⚠️ Invalid choice `{choice}`. Pick one of: {', '.join(letters[:len(options)])}."))
            return False
        idx = letters.index(c)
    else:
        idx = int(choice)

    is_right = idx == correct_index
    record_quiz_result(card_id, is_right)
    if is_right:
        lines.append(f"\n✅ **Spot on (`{letters[idx]}`)!** {explanations[idx]}")
    else:
        lines.append(
            f"\n❌ **Not quite (`{letters[idx]}`) — good instinct to test!** {explanations[idx]}\n\n"
            "*Try another option (queued in your Spaced Repetition deck for review).*"
        )
    display(Markdown("\n".join(lines)))
    return is_right


def zed_numeric(
    card_id: str,
    question: str,
    expected: float,
    answer: float | None = None,
    tol: float = 1e-2,
    explanation: str = "",
    hints: Sequence[tuple[str, str]] | None = None,
    hint_rung: int = 0,
) -> bool | None:
    """Zed REPL-native numeric hand-calculation check synced with SM-2 SRS."""
    lines = [f"### Hand-Check (`{card_id}`)\n", f"**{question}**"]
    if hints and hint_rung > 0:
        lines.append("")
        for i in range(min(hint_rung, len(hints))):
            lines.append(f"> **Hint Rung {i+1} ({hints[i][0]}):** {hints[i][1]}")

    if answer is None:
        lines.append("\n*Compute by hand, set `answer=...` above, and re-run this cell!*")
        display(Markdown("\n".join(lines)))
        return None

    val = float(answer)
    ok = abs(val - expected) <= tol
    record_quiz_result(card_id, ok)
    if ok:
        lines.append(f"\n✅ **Correct (`{expected:.4g}`)!** {explanation}")
    else:
        lines.append(
            f"\n❌ **Not quite** (`{val:.4g}` is off by more than ±{tol}). "
            "Check signs/bounds, or set `hint_rung=1` for a guiding question!"
        )
    display(Markdown("\n".join(lines)))
    return ok


def zed_poe(gate_id: str, prompt: str, prediction: str, reveal_md: str) -> bool:
    """Zed REPL-native Predict -> Observe -> Explain gate.

    Refuses to reveal the key takeaway until the student writes a brief prediction.
    """
    if len(prediction.strip()) < 8:
        display(
            Markdown(
                f"### 🔮 Predict → Observe → Explain (`{gate_id}`)\n\n"
                f"**{prompt}**\n\n"
                "*Write a 1–2 sentence guess in `prediction = \"...\"` above and re-run this cell before running the experiment below!*"
            )
        )
        return False

    display(
        Markdown(
            f"### 🔮 Predict → Observe → Explain (`{gate_id}`) — Prediction Locked!\n\n"
            f"**Your prediction:** {prediction.strip()}\n\n"
            f"**Key Takeaway (compare after running the experiment below):**\n\n{reveal_md}"
        )
    )
    return True


def zed_hint(title: str, rungs: Sequence[tuple[str, str]], rung: int = 0) -> None:
    """Progressive one-rung-at-a-time hint ladder for Zed `# %%` exercise cells."""
    if rung <= 0:
        display(
            Markdown(
                f"💡 **{title}** — *{len(rungs)} progressive hint rungs available.* "
                "Try first! If stuck, set `rung=1` (then `2`, ...) and re-run."
            )
        )
        return
    blocks = [f"### 💡 {title} (Showing Rung 1–{min(rung, len(rungs))} of {len(rungs)})"]
    for i in range(min(rung, len(rungs))):
        blocks.append(f"- **Rung {i+1} — {rungs[i][0]}:** {rungs[i][1]}")
    if rung < len(rungs):
        blocks.append(f"\n*Still stuck? Set `rung={rung+1}` and re-run.*")
    display(Markdown("\n".join(blocks)))


# ---------------------------------------------------------------------------
# JupyterLab Widget Helpers (kept for .ipynb browser usage)
# ---------------------------------------------------------------------------


def callout(title: str, body_html: str, kind: str = "info") -> None:
    """Display a clean Brilliant.org-style left-accented concept/bridge/warning card."""
    accent, bg, badge = _STYLES.get(kind, _STYLES["info"])
    card = f"""
    <div style="
        border-left: 5px solid {accent};
        background: {bg};
        padding: 14px 18px;
        border-radius: 10px;
        margin: 12px 0;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
        color: #1E293B;
        line-height: 1.55;
    ">
      <div style="font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: {accent}; margin-bottom: 4px;">
        {html.escape(badge)}
      </div>
      <div style="font-size: 16px; font-weight: 700; margin-bottom: 6px; color: #0F172A;">
        {html.escape(title)}
      </div>
      <div style="font-size: 14px;">
        {body_html}
      </div>
    </div>
    """
    display(HTML(card))


def obsidian_concepts(concepts: Sequence[str], slopoly_link: str = "") -> None:
    """List 2-4 concept names for the student to write in their own Obsidian vault."""
    items = "".join(f"<li style='margin: 4px 0;'><strong>{html.escape(c)}</strong></li>" for c in concepts)
    extra = f"<p style='margin-top:8px; font-size:13px; color:#475569;'>Slopoly link: {html.escape(slopoly_link)}</p>" if slopoly_link else ""
    body = (
        "<p style='margin:0 0 8px 0;'>Close this notebook and write short notes <em>in your own words</em> in your Obsidian vault for:</p>"
        f"<ul style='margin:0 0 4px 18px;'>{items}</ul>"
        f"{extra}"
    )
    callout("Lock It In (Your Own Words)", body, kind="obsidian")


def hint_ladder(title: str, rungs: Sequence[tuple[str, str]]) -> widgets.VBox:
    """Progressive tutor hint widget for JupyterLab."""
    state = {"revealed": 0}
    header = widgets.HTML(
        f"<div style='font-weight:700; color:#334155; font-size:14px; margin-bottom:4px;'>💡 {html.escape(title)}</div>"
    )
    btn = widgets.Button(
        description=f"Reveal Rung 1 / {len(rungs)}: {rungs[0][0]}" if rungs else "No hints",
        button_style="info",
        layout=widgets.Layout(width="auto"),
    )
    out = widgets.HTML("")

    def _render() -> None:
        blocks = []
        for idx in range(state["revealed"]):
            label, text = rungs[idx]
            blocks.append(
                f"<div style='margin-top:8px; padding:10px 12px; background:#F8FAFC; border:1px solid #CBD5E1; border-radius:8px; font-size:13.5px;'>"
                f"<strong style='color:#4F46E5;'>Rung {idx+1} — {html.escape(label)}:</strong><br>{text}</div>"
            )
        out.value = "".join(blocks)
        if state["revealed"] < len(rungs):
            nxt_label = rungs[state["revealed"]][0]
            btn.description = f"Need more? Reveal Rung {state['revealed']+1} / {len(rungs)}: {nxt_label}"
        else:
            btn.description = "All hint rungs revealed"
            btn.disabled = True

    def _on_click(_):
        if state["revealed"] < len(rungs):
            state["revealed"] += 1
            _render()

    btn.on_click(_on_click)
    box = widgets.VBox(
        [header, btn, out],
        layout=widgets.Layout(
            border="1px solid #E2E8F0",
            padding="12px",
            margin="10px 0",
            border_radius="10px",
        ),
    )
    display(box)
    return box


def mcq(
    card_id: str,
    question: str,
    options: Sequence[str],
    correct_index: int,
    explanations: Sequence[str],
    hints: Sequence[tuple[str, str]] | None = None,
) -> widgets.VBox:
    """Interactive JupyterLab multiple-choice check synced with SRS."""
    q_html = widgets.HTML(
        f"<div style='font-size:11px; font-weight:700; text-transform:uppercase; color:#4F46E5; letter-spacing:0.05em;'>Active Recall Check · {html.escape(card_id)}</div>"
        f"<div style='font-size:15px; font-weight:700; color:#0F172A; margin:4px 0 8px 0;'>{question}</div>"
    )
    radio = widgets.RadioButtons(
        options=[(opt, i) for i, opt in enumerate(options)],
        value=None,
        layout=widgets.Layout(width="95%"),
    )
    check_btn = widgets.Button(description="Check Answer", button_style="primary", layout=widgets.Layout(width="140px"))
    feedback = widgets.HTML("")

    def _on_check(_):
        if radio.value is None:
            feedback.value = "<div style='color:#D97706; margin-top:6px;'>Pick an option first!</div>"
            return
        idx = int(radio.value)
        is_right = idx == correct_index
        record_quiz_result(card_id, is_right)
        if is_right:
            xp_res = award_xp(f"mcq-{card_id}", xp=20, play_sound=True)
            xp_tag = f" (+{xp_res['gained']} XP · {xp_res['xp']} XP total)" if xp_res["gained"] else ""
            combo_tag = f" 🔥 {xp_res['combo']}x" if xp_res["combo"] >= 2 else ""
            lvl_tag = f"<br><strong>🎉 LEVEL UP → {html.escape(xp_res['level'])}!</strong>" if xp_res["leveled_up"] else ""
            feedback.value = (
                f"<div style='margin-top:8px; padding:10px 12px; background:#ECFDF5; border-left:4px solid #10B981; border-radius:6px; color:#065F46;'>"
                f"<strong>Spot on!{xp_tag}{combo_tag}</strong> {explanations[idx]}{lvl_tag}</div>"
            )
        else:
            record_miss()
            feedback.value = (
                f"<div style='margin-top:8px; padding:10px 12px; background:#FFF1F2; border-left:4px solid #F43F5E; border-radius:6px; color:#881337;'>"
                f"<strong>Not quite — good instinct to test!</strong> {explanations[idx]}<br>"
                f"<em>Try again (this concept has been queued in your Spaced Repetition / Anki deck).</em></div>"
            )

    check_btn.on_click(_on_check)
    children: list[widgets.Widget] = [q_html, radio, check_btn, feedback]
    if hints:
        h_state = {"n": 0}
        h_btn = widgets.Button(description=f"Hint (0/{len(hints)})", layout=widgets.Layout(width="140px"))
        h_out = widgets.HTML("")

        def _on_hint(_):
            if h_state["n"] < len(hints):
                h_state["n"] += 1
                blocks = [
                    f"<div style='margin-top:6px; padding:8px 10px; background:#F8FAFC; border:1px solid #CBD5E1; border-radius:6px; font-size:13px;'>"
                    f"<strong>{html.escape(hints[i][0])}:</strong> {hints[i][1]}</div>"
                    for i in range(h_state["n"])
                ]
                h_out.value = "".join(blocks)
                h_btn.description = f"Hint ({h_state['n']}/{len(hints)})"
                if h_state["n"] == len(hints):
                    h_btn.disabled = True

        h_btn.on_click(_on_hint)
        children = [q_html, radio, widgets.HBox([check_btn, h_btn]), h_out, feedback]

    box = widgets.VBox(
        children,
        layout=widgets.Layout(
            border="1.5px solid #C7D2FE",
            padding="14px",
            margin="12px 0",
            border_radius="10px",
        ),
    )
    display(box)
    return box


def numeric_check(
    card_id: str,
    question: str,
    expected: float,
    tol: float = 1e-2,
    explanation: str = "",
    hints: Sequence[tuple[str, str]] | None = None,
) -> widgets.VBox:
    """Interactive JupyterLab numeric check synced with SRS."""
    q_html = widgets.HTML(
        f"<div style='font-size:11px; font-weight:700; text-transform:uppercase; color:#0EA5E9; letter-spacing:0.05em;'>Hand-Check · {html.escape(card_id)}</div>"
        f"<div style='font-size:15px; font-weight:700; color:#0F172A; margin:4px 0 8px 0;'>{question}</div>"
    )
    inp = widgets.FloatText(description="Answer:", value=0.0, layout=widgets.Layout(width="220px"))
    btn = widgets.Button(description="Check Value", button_style="primary", layout=widgets.Layout(width="130px"))
    feedback = widgets.HTML("")

    def _on_check(_):
        val = float(inp.value)
        ok = abs(val - expected) <= tol
        record_quiz_result(card_id, ok)
        if ok:
            xp_res = award_xp(f"num-{card_id}", xp=25, play_sound=True)
            xp_tag = f" (+{xp_res['gained']} XP)" if xp_res["gained"] else ""
            lvl_tag = f"<br><strong>🎉 LEVEL UP → {html.escape(xp_res['level'])}!</strong>" if xp_res["leveled_up"] else ""
            feedback.value = (
                f"<div style='margin-top:8px; padding:10px 12px; background:#ECFDF5; border-left:4px solid #10B981; border-radius:6px; color:#065F46;'>"
                f"<strong>Correct ({expected:.4g})!{xp_tag}</strong> {explanation}{lvl_tag}</div>"
            )
        else:
            record_miss()
            feedback.value = (
                f"<div style='margin-top:8px; padding:10px 12px; background:#FFF1F2; border-left:4px solid #F43F5E; border-radius:6px; color:#881337;'>"
                f"<strong>Not quite</strong> (your {val:.4g} is off by more than ±{tol}). Check signs, bounds, or use a hint rung!</div>"
            )

    btn.on_click(_on_check)
    row = [inp, btn]
    h_out = widgets.HTML("")
    if hints:
        h_state = {"n": 0}
        h_btn = widgets.Button(description=f"Hint (0/{len(hints)})", layout=widgets.Layout(width="130px"))

        def _on_hint(_):
            if h_state["n"] < len(hints):
                h_state["n"] += 1
                h_out.value = "".join(
                    f"<div style='margin-top:6px; padding:8px 10px; background:#F8FAFC; border:1px solid #CBD5E1; border-radius:6px; font-size:13px;'>"
                    f"<strong>{html.escape(hints[i][0])}:</strong> {hints[i][1]}</div>"
                    for i in range(h_state["n"])
                )
                h_btn.description = f"Hint ({h_state['n']}/{len(hints)})"
                if h_state["n"] == len(hints):
                    h_btn.disabled = True

        h_btn.on_click(_on_hint)
        row.append(h_btn)

    box = widgets.VBox(
        [q_html, widgets.HBox(row), h_out, feedback],
        layout=widgets.Layout(
            border="1.5px solid #BAE6FD",
            padding="14px",
            margin="12px 0",
            border_radius="10px",
        ),
    )
    display(box)
    return box


def poe_gate(gate_id: str, prompt: str, reveal_html: str) -> widgets.VBox:
    """JupyterLab Predict-Observe-Explain gate."""
    header = widgets.HTML(
        f"<div style='font-size:11px; font-weight:700; text-transform:uppercase; color:#D97706; letter-spacing:0.05em;'>Predict → Observe → Explain · {html.escape(gate_id)}</div>"
        f"<div style='font-size:15px; font-weight:700; color:#0F172A; margin:4px 0 8px 0;'>{prompt}</div>"
    )
    area = widgets.Textarea(
        placeholder="Write your prediction in 1-2 sentences before running the experiment below...",
        layout=widgets.Layout(width="96%", height="70px"),
    )
    btn = widgets.Button(description="Lock Prediction & Reveal Key Takeaway", button_style="warning", layout=widgets.Layout(width="auto"))
    out = widgets.HTML("")

    def _on_reveal(_):
        if len(area.value.strip()) < 8:
            out.value = "<div style='color:#E11D48; margin-top:6px;'>Write at least a brief prediction first — committing to a guess doubles retention!</div>"
            return
        area.disabled = True
        btn.disabled = True
        xp_res = award_xp(f"poe-{gate_id}", xp=15, play_sound=True)
        xp_tag = f" (+{xp_res['gained']} XP)" if xp_res["gained"] else ""
        out.value = (
            f"<div style='margin-top:10px; padding:12px 14px; background:#FFFBEB; border-left:4px solid #F59E0B; border-radius:6px; color:#1E293B;'>"
            f"<strong>Prediction locked!{xp_tag}</strong> Now run the experiment cell below and compare with:<br><div style='margin-top:6px;'>{reveal_html}</div></div>"
        )

    btn.on_click(_on_reveal)
    box = widgets.VBox(
        [header, area, btn, out],
        layout=widgets.Layout(
            border="1.5px solid #FDE68A",
            padding="14px",
            margin="12px 0",
            border_radius="10px",
        ),
    )
    display(box)
    return box
