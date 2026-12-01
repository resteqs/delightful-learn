r"""SM-2 spaced repetition and the course's atomic Anki cards.

Card style:
  - one idea per card: an intuition, one display formula \[...\], one knob or one trap
  - direct questions with <b>bold</b> key terms, answerable in a few seconds
  - Anki MathJax (\(...\) inline, \[...\] display) with \lt / \gt for HTML safety
  - short answers, 1-3 lines, using `-` bullets or `->` arrows
"""

from __future__ import annotations

import datetime as dt
import html
import contextlib
import re
from dataclasses import asdict, fields
from pathlib import Path
from typing import Iterator, Sequence

import ipywidgets as widgets
from IPython.display import Markdown, display

from course_lib.dopamine import CorruptStateError, atomic_write_json, locked_path, read_json_or_quarantine
from course_lib.models import CardProgress, Flashcard
from courses.slopoly_rl_ppo.cards import CARD_BANK

__all__ = ["CorruptStateError"]  # re-exported for callers that only import srs

COURSE_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_STATE_PATH = COURSE_ROOT / "progress" / "srs_state.json"


def strip_anki_markup(text: str) -> str:
    """Convert Anki HTML + MathJax into clean readable plain text."""
    s = text.replace("<br>", "\n").replace("<br/>", "\n")
    s = re.sub(r"</?(b|strong|i|em|code)>", "", s)
    s = s.replace(r"\(", "").replace(r"\)", "").replace(r"\[", "").replace(r"\]", "")
    s = s.replace(r"\lt", "<").replace(r"\gt", ">")
    return html.unescape(s)


CARDS_BY_ID: dict[str, Flashcard] = {c.card_id: c for c in CARD_BANK}


def _today_str() -> str:
    return dt.date.today().isoformat()


def load_srs_state(path: Path = DEFAULT_STATE_PATH) -> dict[str, CardProgress]:
    """Load persisted SM-2 state, initializing any missing cards.

    Corrupt JSON is quarantined (`<name>.corrupt-<ts>`) and raises `CorruptStateError`;
    it is never silently replaced by defaults. Unknown per-card keys are ignored."""
    with locked_path(path):
        raw = read_json_or_quarantine(path)
    if not isinstance(raw, dict):
        raw = {}
    known = {f.name for f in fields(CardProgress)}
    state: dict[str, CardProgress] = {}
    for card in CARD_BANK:
        entry = raw.get(card.card_id)
        if isinstance(entry, dict):
            state[card.card_id] = CardProgress(**{k: v for k, v in entry.items() if k in known})
        else:
            state[card.card_id] = CardProgress(due_date=_today_str(), unlocked=False)  # cards unlock with their lesson
    return state


def save_srs_state(state: dict[str, CardProgress], path: Path = DEFAULT_STATE_PATH) -> None:
    serializable = {cid: asdict(prog) for cid, prog in state.items()}
    with locked_path(path):
        atomic_write_json(path, serializable)


@contextlib.contextmanager
def srs_txn(path: Path = DEFAULT_STATE_PATH) -> Iterator[dict[str, CardProgress]]:
    """Locked load -> mutate -> atomic save. Nothing is written if the body raises."""
    with locked_path(path):
        state = load_srs_state(path)
        yield state
        save_srs_state(state, path)


def _try_live_anki_sync(modules: Sequence[str] | None = None, state_path: Path = DEFAULT_STATE_PATH) -> None:
    """Queue unlocked cards for a debounced background sync."""
    if state_path != DEFAULT_STATE_PATH:
        return
    from course_lib.anki import schedule_debounced_anki_sync

    schedule_debounced_anki_sync(modules=modules)


def sm2_update(prog: CardProgress, quality: int, today: dt.date | None = None) -> CardProgress:
    """Apply standard SM-2 scheduling update for recall rating `quality` in {0, 3, 4, 5}.

    Same-day cram guard: re-passing a card already reviewed today that is not yet due again
    leaves its interval and due date unchanged (no compounding from repeated cramming)."""
    today = today or dt.date.today()
    today_s = today.isoformat()
    q = max(0, min(5, int(quality)))
    if (
        q >= 3
        and prog.repetitions >= 1
        and prog.last_reviewed == today_s
        and prog.due_date
        and prog.due_date > today_s
    ):
        return CardProgress(**{**asdict(prog), "unlocked": True})
    ef = prog.ease_factor
    reps = prog.repetitions
    lapses = prog.lapses

    if q < 3:
        reps = 0
        interval = 1
        lapses += 1
    else:
        if reps == 0:
            interval = 1
        elif reps == 1:
            interval = 3 if q == 3 else 6
        else:
            mult = 1.2 if q == 3 else (ef * 1.3 if q == 5 else ef)
            interval = max(1, round(prog.interval_days * mult))
        reps += 1

    ef = max(1.3, ef + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02)))
    due = (today + dt.timedelta(days=interval)).isoformat()
    return CardProgress(
        repetitions=reps,
        interval_days=interval,
        ease_factor=round(ef, 3),
        due_date=due,
        unlocked=True,
        lapses=lapses,
        last_reviewed=today_s,
    )


def rate_card(card_id: str, quality: int, path: Path = DEFAULT_STATE_PATH, today: dt.date | None = None) -> CardProgress:
    """Atomically apply an SM-2 rating. `Again` (q < 3) stays due today. Raises KeyError for unknown ids."""
    today = today or dt.date.today()
    with srs_txn(path) as st:
        if card_id not in st:
            raise KeyError(card_id)
        new = sm2_update(st[card_id], quality=quality, today=today)
        if quality < 3:
            new.due_date = today.isoformat()
        st[card_id] = new
    return new


def unlock_cards(card_ids: Sequence[str], path: Path = DEFAULT_STATE_PATH, *, sync: bool = True) -> list[str]:
    """Unlock specific flashcards (the ones a lesson teaches); returns the ids that were newly unlocked."""
    wanted = set(card_ids)
    if not wanted:
        return []
    with locked_path(path):
        state = load_srs_state(path)
        newly = [card.card_id for card in CARD_BANK if card.card_id in wanted and not state[card.card_id].unlocked]
        for card_id in newly:
            state[card_id].unlocked = True
            state[card_id].due_date = _today_str()
        if newly or not Path(path).exists():
            save_srs_state(state, path)
    if sync and newly:
        _try_live_anki_sync(modules=sorted({card.module for card in CARD_BANK if card.card_id in newly}), state_path=path)
    return newly


def unlock_module(module: str, path: Path = DEFAULT_STATE_PATH, *, sync: bool = True) -> int:
    """Unlock all flashcards belonging to `module` (and live-sync to Anki if running)."""
    with locked_path(path):
        state = load_srs_state(path)
        newly = 0
        for card in CARD_BANK:
            if card.module == module and not state[card.card_id].unlocked:
                state[card.card_id].unlocked = True
                state[card.card_id].due_date = _today_str()
                newly += 1
        if newly > 0 or not Path(path).exists():
            save_srs_state(state, path)
    if sync and newly > 0:
        _try_live_anki_sync(modules=[module], state_path=path)
    return newly


def record_quiz_result(card_id: str, correct: bool, path: Path = DEFAULT_STATE_PATH, *, sync: bool = True) -> None:
    """Record a quiz attempt in local SRS and queue an Anki sync."""
    if card_id not in CARDS_BY_ID:
        return
    # A wrong answer on a card the learner hasn't unlocked yet must not unlock it (rating marks a card unlocked).
    if not correct and not load_srs_state(path)[card_id].unlocked:
        return
    rate_card(card_id, 4 if correct else 0, path=path)
    if sync:
        _try_live_anki_sync(modules=[CARDS_BY_ID[card_id].module], state_path=path)


def get_due_cards(
    modules: Sequence[str] | None = None,
    include_not_due: bool = False,
    path: Path = DEFAULT_STATE_PATH,
) -> list[Flashcard]:
    """Return unlocked cards that are due today (or all matching unlocked cards in cram mode)."""
    state = load_srs_state(path)
    today = _today_str()
    due: list[Flashcard] = []
    for card in CARD_BANK:
        if modules is not None and card.module not in modules:
            continue
        prog = state[card.card_id]
        if not prog.unlocked:
            continue
        if include_not_due or (not prog.due_date) or (prog.due_date <= today):
            due.append(card)
    return due


def warmup_widget(
    modules: Sequence[str],
    max_cards: int = 4,
    title: str = "Active Recall Warm-Up (Spaced Repetition)",
    cram_fallback: bool = True,
    path: Path = DEFAULT_STATE_PATH,
) -> widgets.VBox:
    """Interactive spaced-repetition flashcard widget for JupyterLab warm-ups."""
    for m in modules:
        unlock_module(m, path=path)

    cards = get_due_cards(modules=modules, include_not_due=False, path=path)[:max_cards]
    cram_mode = False
    if not cards and cram_fallback:
        cards = get_due_cards(modules=modules, include_not_due=True, path=path)[:max_cards]
        cram_mode = True

    idx_state = {"i": 0, "revealed": False}
    header, card_html = widgets.HTML(), widgets.HTML()
    show_btn = widgets.Button(description="Show Answer", button_style="primary", layout=widgets.Layout(width="150px"))
    rate_btns = [
        widgets.Button(description="Again (1d)", button_style="danger", layout=widgets.Layout(width="115px")),
        widgets.Button(description="Hard", button_style="warning", layout=widgets.Layout(width="100px")),
        widgets.Button(description="Good", button_style="success", layout=widgets.Layout(width="100px")),
        widgets.Button(description="Easy", button_style="info", layout=widgets.Layout(width="100px")),
    ]
    rate_row = widgets.HBox(rate_btns)
    status_out = widgets.HTML("")

    def _render() -> None:
        if not cards or idx_state["i"] >= len(cards):
            header.value = f"<div style='font-weight:700; color:#10B981; font-size:15px;'>✅ {html.escape(title)} complete!</div>"
            card_html.value = "<div style='color:#475569; font-size:13.5px; margin-top:4px;'>All warm-up recall cards reviewed!</div>"
            show_btn.layout.display = "none"
            rate_row.layout.display = "none"
            return

        c = cards[idx_state["i"]]
        mode_tag = " (Refresh)" if cram_mode else " (Due)"
        header.value = (
            f"<div style='font-size:11px; font-weight:700; text-transform:uppercase; color:#7C3AED; letter-spacing:0.05em;'>"
            f"🧠 {html.escape(title)}{mode_tag} | Card {idx_state['i']+1}/{len(cards)} | {c.module}</div>"
        )
        answer_block = (
            f"<div style='margin-top:10px; padding:10px 12px; background:#ECFDF5; border-left:4px solid #10B981; border-radius:6px; color:#065F46;'>"
            f"<strong>Answer:</strong> {c.back}</div>"
            if idx_state["revealed"]
            else "<div style='margin-top:8px; color:#64748B; font-style:italic; font-size:13px;'>Pause and answer aloud or in your head BEFORE clicking Show Answer!</div>"
        )
        card_html.value = f"<div style='font-size:15px; font-weight:600; color:#0F172A; margin-top:6px;'>{c.front}</div>{answer_block}"
        show_btn.layout.display = "none" if idx_state["revealed"] else "inline-flex"
        rate_row.layout.display = "flex" if idx_state["revealed"] else "none"

    def _on_show(_):
        idx_state["revealed"] = True
        _render()

    def _make_rate(quality: int):
        def _handler(_):
            c = cards[idx_state["i"]]
            new = rate_card(c.card_id, quality, path=path)
            _try_live_anki_sync(modules=[c.module], state_path=path)
            if quality >= 3:
                from course_lib.dopamine import award_xp

                award_xp(f"srs-{c.card_id}-{_today_str()}", xp=10, play_sound=True)
            status_out.value = f"<div style='font-size:12.5px; color:#64748B; margin-top:6px;'>Scheduled <b>{c.card_id}</b> again in <b>{new.interval_days} day(s)</b>.</div>"
            idx_state["i"] += 1
            idx_state["revealed"] = False
            _render()
        return _handler

    show_btn.on_click(_on_show)
    for btn, q in zip(rate_btns, (0, 3, 4, 5)):
        btn.on_click(_make_rate(q))

    _render()
    box = widgets.VBox(
        [header, card_html, show_btn, rate_row, status_out],
        layout=widgets.Layout(border="1.5px solid #DDD6FE", padding="14px", margin="12px 0", border_radius="10px"),
    )
    display(box)
    return box


def dashboard_widget(path: Path = DEFAULT_STATE_PATH) -> widgets.VBox:
    """Summary progress table for 00_Review_Dashboard."""
    state = load_srs_state(path)
    today = _today_str()
    modules = tuple(dict.fromkeys(c.module for c in CARD_BANK))

    rows = []
    total_due = 0
    for m in modules:
        m_cards = [c for c in CARD_BANK if c.module == m]
        unlocked = sum(1 for c in m_cards if state[c.card_id].unlocked)
        due = sum(1 for c in m_cards if state[c.card_id].unlocked and (not state[c.card_id].due_date or state[c.card_id].due_date <= today))
        mastered = sum(1 for c in m_cards if state[c.card_id].repetitions >= 2)
        total_due += due
        rows.append(
            f"<tr><td style='padding:6px 12px; font-weight:700;'>{m}</td>"
            f"<td style='padding:6px 12px;'>{unlocked}/{len(m_cards)}</td>"
            f"<td style='padding:6px 12px; color:{'#E11D48' if due else '#10B981'}; font-weight:700;'>{due}</td>"
            f"<td style='padding:6px 12px;'>{mastered}/{len(m_cards)}</td></tr>"
        )

    table = widgets.HTML(
        "<div style='font-family:-apple-system,sans-serif;'>"
        f"<h3 style='margin:0 0 8px 0; color:#0F172A;'>Spaced Repetition Progress ({total_due} cards due today)</h3>"
        "<table style='border-collapse:collapse; width:100%; max-width:520px; font-size:13.5px; border:1px solid #E2E8F0;'>"
        "<thead style='background:#F8FAFC;'><tr>"
        "<th style='text-align:left; padding:8px 12px;'>Module</th>"
        "<th style='text-align:left; padding:8px 12px;'>Unlocked</th>"
        "<th style='text-align:left; padding:8px 12px;'>Due Today</th>"
        "<th style='text-align:left; padding:8px 12px;'>Mastered (2+ reps)</th>"
        "</tr></thead><tbody>" + "".join(rows) + "</tbody></table></div>"
    )
    box = widgets.VBox([table])
    display(box)
    return box


_RATING_MAP = {"again": 0, "hard": 3, "good": 4, "easy": 5, "1": 0, "2": 3, "3": 4, "4": 5}


def zed_dashboard(path: Path = DEFAULT_STATE_PATH) -> None:
    state = load_srs_state(path)
    today = _today_str()
    lines = ["### 🧠 Spaced Repetition Progress\n", "| Module | Unlocked | Due | Mastered |", "|---|---:|---:|---:|"]
    for m in tuple(dict.fromkeys(c.module for c in CARD_BANK)):
        mc = [c for c in CARD_BANK if c.module == m]
        u = sum(1 for c in mc if state[c.card_id].unlocked)
        d = sum(1 for c in mc if state[c.card_id].unlocked and (not state[c.card_id].due_date or state[c.card_id].due_date <= today))
        ms = sum(1 for c in mc if state[c.card_id].repetitions >= 2)
        lines.append(f"| **{m}** | {u}/{len(mc)} | **{d}** | {ms}/{len(mc)} |")
    display(Markdown("\n".join(lines)))


def zed_warmup(modules: Sequence[str], reveal: bool = False, rate: str | None = None, max_cards: int = 3, path: Path = DEFAULT_STATE_PATH) -> list[Flashcard]:
    for m in modules:
        unlock_module(m, path=path)
    cards = get_due_cards(modules=modules, include_not_due=False, path=path)[:max_cards]
    if not cards:
        cards = get_due_cards(modules=modules, include_not_due=True, path=path)[:max_cards]
    if rate is not None and cards and str(rate).strip().lower() in _RATING_MAP:
        top = cards[0]
        new = rate_card(top.card_id, _RATING_MAP[str(rate).strip().lower()], path=path)
        _try_live_anki_sync(modules=[top.module], state_path=path)
        display(Markdown(f"✅ Rated **{top.card_id}** → next review in **{new.interval_days} day(s)**!"))
        return cards
    lines = [f"### 🧠 Active Recall Warm-Up ({', '.join(modules)})\n"]
    for i, c in enumerate(cards, 1):
        lines.append(f"**{i}. [{c.card_id}]** {strip_anki_markup(c.front)}")
        if reveal:
            lines.append(f"   - **Answer:** {strip_anki_markup(c.back)}")
        lines.append("")
    display(Markdown("\n".join(lines)))
    return cards


def cli_review() -> None:
    """Interactive terminal SM-2 spaced-repetition trainer (`uv run rl-review`)."""
    import argparse

    parser = argparse.ArgumentParser(description="5-minute SM-2 spaced repetition review for the RL & PPO course.")
    parser.add_argument("--module", "-m", action="append")
    parser.add_argument("--all", action="store_true")
    parser.add_argument("--unlock-all", action="store_true")
    parser.add_argument("--limit", type=int, default=10)
    args = parser.parse_args()

    if args.unlock_all:
        for m in tuple(dict.fromkeys(c.module for c in CARD_BANK)):
            unlock_module(m)

    cards = get_due_cards(modules=args.module, include_not_due=args.all)[: args.limit]
    if not cards:
        print("\n✅ No cards due today! Run with `--all` or `--unlock-all`.\n")
        return

    print(f"\n🧠 RL & PPO spaced repetition ({len(cards)} cards)\n" + "=" * 60)
    for idx, c in enumerate(cards, 1):
        print(f"\n[{idx}/{len(cards)}] {c.card_id} ({c.module})")
        print(f"Q: {strip_anki_markup(c.front)}\n")
        try:
            input("Press [Enter] when you have answered in your head...")
        except (EOFError, KeyboardInterrupt):
            return
        print(f"\nA:\n{strip_anki_markup(c.back)}\n")
        while True:
            try:
                raw = input("Rate recall: [1] Again  [2] Hard  [3] Good  [4] Easy  [q] Quit > ").strip().lower()
            except (EOFError, KeyboardInterrupt):
                return
            if raw == "q":
                return
            if raw in _RATING_MAP:
                new = rate_card(c.card_id, _RATING_MAP[raw])
                _try_live_anki_sync(modules=[c.module])
                print(f"  -> Saved! Next review in {new.interval_days} day(s).")
                break
