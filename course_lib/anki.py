"""Anki integration matching the author's deck structure & Standard note style.

Inferred from the author's university Anki decks:
  - Note type: `Standard` with fields `Vorderseite` & `Rückseite` (falls back to `Basic` if absent)
  - Deck hierarchy: `Delightful Learn::RL and PPO::00_The_Loop` .. `05_Rewards_and_Evaluation`
  - Clean, atomic Front/Back HTML + Anki MathJax `\\(...\\)` (zero noisy banners)
  - Headless sync, optional AnkiConnect, and `.apkg` export
"""

from __future__ import annotations

import argparse
import getpass
import html
import json
import logging
import os
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Callable, Sequence

import genanki
import ipywidgets as widgets
from IPython.display import display

from course_lib.ankistore import AnkiStore
from course_lib.srs import CARD_BANK, COURSE_ROOT, DEFAULT_STATE_PATH, Flashcard, load_srs_state

DEFAULT_APKG_PATH = COURSE_ROOT / "progress" / "delightful_learn_rl_ppo.apkg"

DECK_PREFIX = "Delightful Learn::RL and PPO"
MODULE_SUBDECKS = {
    "M0": "00_The_Loop",
    "M1": "01_Values_and_Bellman",
    "M6": "02_Classical_RL_Sutton_Barto",
    "M2": "03_Policy_Gradients_and_Masking",
    "M3": "04_Actor_Critic_and_GAE",
    "M4": "05_PPO_Deep_Dive",
    "M5": "06_Rewards_and_Evaluation",
    "M7": "07_Deep_RL_and_Beyond_PPO",
    "M8": "08_Scaling_Monopoly_and_Self_Play",
}

_MODEL_ID = 1842907312
_DECK_IDS = {
    "M0": 1842907410,
    "M1": 1842907411,
    "M2": 1842907412,
    "M3": 1842907413,
    "M4": 1842907414,
    "M5": 1842907415,
    "M6": 1842907416,
    "M7": 1842907417,
    "M8": 1842907418,
}

# Clean minimal CSS matching the author's native Standard cards
_CARD_CSS = """
.card {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  font-size: 19px;
  line-height: 1.5;
  text-align: center;
  color: black;
  background-color: white;
}
"""

_ANKI_MODEL = genanki.Model(
    _MODEL_ID,
    "Delightful Learn Standard",
    fields=[{"name": "Vorderseite"}, {"name": "Rückseite"}],
    templates=[
        {
            "name": "Karte 1",
            "qfmt": "{{Vorderseite}}",
            "afmt": '{{FrontSide}}<hr id="answer">{{Rückseite}}',
        }
    ],
    css=_CARD_CSS,
)


def _deck_name(module: str) -> str:
    return f"{DECK_PREFIX}::{MODULE_SUBDECKS.get(module, module)}"


def _card_tags(card: Flashcard) -> list[str]:
    return ["delightful-learn-rl", card.module.lower(), f"card-{card.card_id.lower()}"]


def _select_cards(
    modules: Sequence[str] | None = None,
    only_unlocked: bool = False,
    state_path: Path = DEFAULT_STATE_PATH,
) -> list[Flashcard]:
    state = load_srs_state(state_path)
    out = []
    for c in CARD_BANK:
        if modules is not None and c.module not in modules:
            continue
        if only_unlocked and not state[c.card_id].unlocked:
            continue
        out.append(c)
    return out


def export_apkg(
    out_path: Path = DEFAULT_APKG_PATH,
    modules: Sequence[str] | None = None,
    only_unlocked: bool = False,
    state_path: Path = DEFAULT_STATE_PATH,
) -> tuple[Path, int]:
    """Export flashcards to a native Anki `.apkg` under `Delightful Learn::RL and PPO::00_...`."""
    cards = _select_cards(modules=modules, only_unlocked=only_unlocked, state_path=state_path)
    decks: dict[str, genanki.Deck] = {}
    for c in cards:
        if c.module not in decks:
            decks[c.module] = genanki.Deck(_DECK_IDS.get(c.module, 1842907499), _deck_name(c.module))
        note = genanki.Note(
            model=_ANKI_MODEL,
            fields=[c.front, c.back],
            tags=_card_tags(c),
            guid=genanki.guid_for("slopoly-rl-standard", c.card_id),
        )
        decks[c.module].add_note(note)

    out_path = Path(out_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    pkg = genanki.Package(list(decks.values()))
    # Write to a sibling temp file then rename, so concurrent exports never interleave bytes.
    fd, tmp_name = tempfile.mkstemp(dir=out_path.parent, prefix=f".{out_path.name}.", suffix=".tmp")
    os.close(fd)
    try:
        pkg.write_to_file(tmp_name)
        os.replace(tmp_name, out_path)
    except BaseException:
        Path(tmp_name).unlink(missing_ok=True)
        raise
    return out_path, len(cards)


def _ankiconnect_request(action: str, params: dict | None = None, url: str = "http://127.0.0.1:8765"):
    payload = json.dumps({"action": action, "version": 6, "params": params or {}}).encode("utf-8")
    req = urllib.request.Request(url, data=payload, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=2.5) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    if data.get("error"):
        raise RuntimeError(f"AnkiConnect error on '{action}': {data['error']}")
    return data["result"]


def _resolve_model_and_fields(url: str) -> tuple[str, str, str]:
    """Prefer the German `Standard` (Vorderseite/Rückseite), else `Basic` (Front/Back)."""
    models = set(_ankiconnect_request("modelNames", url=url))
    if "Standard" in models:
        fields = _ankiconnect_request("modelFieldNames", {"modelName": "Standard"}, url=url)
        if len(fields) >= 2:
            return "Standard", fields[0], fields[1]
    if "Basic" in models:
        fields = _ankiconnect_request("modelFieldNames", {"modelName": "Basic"}, url=url)
        if len(fields) >= 2:
            return "Basic", fields[0], fields[1]
    raise RuntimeError(f"Neither 'Standard' nor 'Basic' note type found in Anki (available: {sorted(models)})")


def sync_ankiconnect(
    modules: Sequence[str] | None = None,
    only_unlocked: bool = True,
    url: str = "http://127.0.0.1:8765",
    state_path: Path = DEFAULT_STATE_PATH,
) -> dict[str, int]:
    """Live-sync cards into running Anki Desktop via AnkiConnect (code 2055492159).

    Uses the German `Standard` note type (`Vorderseite` / `Rückseite`) and
    `Delightful Learn::RL and PPO::00_...` subdecks. Updates existing notes in place by `card-<id>`
    tag without duplicating or resetting review history!
    """
    _ankiconnect_request("version", url=url)
    model_name, f_front, f_back = _resolve_model_and_fields(url)
    cards = _select_cards(modules=modules, only_unlocked=only_unlocked, state_path=state_path)
    state = load_srs_state(state_path)

    added, updated = 0, 0
    for c in cards:
        deck = _deck_name(c.module)
        _ankiconnect_request("createDeck", {"deck": deck}, url=url)
        id_tag = f"card-{c.card_id.lower()}"
        tags = _card_tags(c)
        if state[c.card_id].lapses > 0:
            tags.append("rl-needs-review")

        existing = _ankiconnect_request("findNotes", {"query": f"tag:{id_tag}"}, url=url)
        if existing:
            _ankiconnect_request(
                "updateNoteFields",
                {"note": {"id": existing[0], "fields": {f_front: c.front, f_back: c.back}}},
                url=url,
            )
            if state[c.card_id].lapses > 0:
                _ankiconnect_request("addTags", {"notes": [existing[0]], "tags": "rl-needs-review"}, url=url)
            updated += 1
        else:
            _ankiconnect_request(
                "addNote",
                {
                    "note": {
                        "deckName": deck,
                        "modelName": model_name,
                        "fields": {f_front: c.front, f_back: c.back},
                        "tags": tags,
                        "options": {"allowDuplicate": False},
                    }
                },
                url=url,
            )
            added += 1

    return {"added": added, "updated": updated, "total": len(cards), "model": model_name}


def get_headless_store() -> AnkiStore:
    return AnkiStore()


def headless_authenticated() -> bool:
    try:
        return get_headless_store().is_authenticated()
    except OSError:
        return False


_NOTETYPES = (
    ("Standard", "Vorderseite", "Rückseite"),
    ("Basic", "Front", "Back"),
)


def _headless_notetype(store: AnkiStore, col) -> tuple[str, str, str]:
    for name, front, back in _NOTETYPES:
        model = col.models.by_name(name)
        if model and {front, back} <= {field["name"] for field in model["flds"]}:
            return name, front, back

    name, front, back = _NOTETYPES[1]
    if col.models.by_name(name):
        # Preserve a custom Basic with different fields.
        name = "Delightful Learn Basic"
    model = store.ensure_notetype(
        col, name, [front, back], "{{Front}}", '{{FrontSide}}<hr id="answer">{{Back}}',
        css=_CARD_CSS, template_name="Card 1",
    )
    return model["name"], front, back


def _cache_initialized(store: AnkiStore) -> bool:
    try:
        if store.col_path.stat().st_size == 0:
            return False
    except FileNotFoundError:
        return False
    with store.session() as col:
        # Login opens the cache too. Anki's last-sync timestamp distinguishes
        # a newly opened collection from one that has completed a sync.
        return bool(col.db.scalar("select ls from col"))


def sync_headless(
    modules: Sequence[str] | None = None,
    only_unlocked: bool = True,
    state_path: Path = DEFAULT_STATE_PATH,
    store: AnkiStore | None = None,
    do_remote_sync: bool = True,
) -> dict:
    """Upsert the selected course notes into the dedicated headless collection."""
    store = get_headless_store() if store is None else store
    cards = _select_cards(modules, only_unlocked, state_path)
    state = load_srs_state(state_path)
    result = dict(backend="headless", added=0, updated=0, unchanged=0, total=len(cards), model=None)
    # Long deadline: the holder may be mid network sync; still never blocks forever.
    with store._lock(store.home / ".course-sync.lock", timeout=300.0):
        if not _cache_initialized(store):
            store.sync(media=False, on_conflict="download")
        if cards:
            with store.session() as col:
                model, front, back = _headless_notetype(store, col)
                result["model"] = model
                for card in cards:
                    id_tag = f"card-{card.card_id.lower()}"
                    tags = _card_tags(card)
                    if state[card.card_id].lapses > 0:
                        tags.append("rl-needs-review")
                    field_front, field_back = front, back
                    existing = col.find_notes(f'tag:"{id_tag}"')
                    if existing:
                        # Previously imported .apkg notes may use the older Standard note type.
                        note = col.get_note(existing[0])
                        for _, candidate_front, candidate_back in _NOTETYPES:
                            if candidate_front in note and candidate_back in note:
                                field_front, field_back = candidate_front, candidate_back
                                break
                    outcome = store.upsert_note(
                        col, deck=_deck_name(card.module), notetype=model,
                        fields={field_front: card.front, field_back: card.back},
                        tags=tags, id_tag=id_tag,
                    )
                    result[outcome] += 1
        if do_remote_sync:
            store.sync(media=False)
    return result


def _ankiconnect_available() -> bool:
    try:
        _ankiconnect_request("version")
    except (OSError, RuntimeError, ValueError):
        return False
    return True


def sync_best_backend(
    modules: Sequence[str] | None = None,
    only_unlocked: bool = True,
    state_path: Path = DEFAULT_STATE_PATH,
) -> dict:
    """AnkiWeb live sync is the only supported path (no AnkiConnect, no file exports)."""
    if headless_authenticated():
        return sync_headless(modules=modules, only_unlocked=only_unlocked, state_path=state_path)
    return dict(backend="none", added=0, updated=0, unchanged=0, total=0, model=None)


class AnkiSyncScheduler:
    def __init__(self, sync: Callable[[list[str] | None], dict | None] | None = None) -> None:
        self.sync = sync or (lambda modules: sync_best_backend(modules=modules))
        self.condition = threading.Condition()
        self.timer: threading.Timer | None = None
        self.pending: set[str] | None = set()  # None means all modules.
        self.running = False
        self.deadline = 0.0
        self.interval = 60.0

    def schedule(self, modules: Sequence[str] | None, min_interval_sec: float) -> None:
        with self.condition:
            if modules is None:
                self.pending = None
            elif self.pending is not None:
                self.pending.update(modules)
            self.interval = max(60.0, min_interval_sec)
            self.deadline = time.monotonic() + self.interval
            self._arm()

    def _arm(self) -> None:
        if self.running or self.timer is not None or self.pending == set():
            return

        def run() -> None:
            with self.condition:
                if self.timer is not timer:
                    return
                self.timer = None
                if time.monotonic() < self.deadline:
                    self._arm()
                    return
                modules = self._take_pending()
            try:
                self._sync(modules)
            except Exception:
                logging.getLogger(__name__).debug("Background Anki sync failed", exc_info=True)

        timer = threading.Timer(max(0.0, self.deadline - time.monotonic()), run)
        timer.daemon = True
        self.timer = timer
        timer.start()

    def _take_pending(self) -> list[str] | None:
        modules = None if self.pending is None else sorted(self.pending)
        self.pending = set()
        self.running = True
        return modules

    def _sync(self, modules: list[str] | None) -> dict | None:
        try:
            return self.sync(modules)
        finally:
            with self.condition:
                self.running = False
                self.deadline = max(self.deadline, time.monotonic() + self.interval)
                self._arm()
                self.condition.notify_all()

    def flush(self) -> dict | None:
        with self.condition:
            self.condition.wait_for(lambda: not self.running)
            if self.pending == set():
                return None
            if self.timer is not None:
                self.timer.cancel()
                self.timer = None
            modules = self._take_pending()
        return self._sync(modules)


_sync_scheduler = AnkiSyncScheduler()


def schedule_debounced_anki_sync(
    modules: Sequence[str] | None = None, min_interval_sec: float = 60.0,
) -> None:
    """Queue modules for one background sync after at least 60 seconds of inactivity."""
    _sync_scheduler.schedule(modules, min_interval_sec)


def flush_anki_sync() -> dict | None:
    """Immediately sync queued modules, waiting for an in-flight sync to finish."""
    return _sync_scheduler.flush()


def anki_sync_widget() -> widgets.VBox:
    """Interactive JupyterLab controls for Anki sync and `.apkg` export."""

    badge = (
        "<span style='color:#059669; font-weight:700;'>● Headless Anki</span>"
        if headless_authenticated()
        else "<span style='color:#059669; font-weight:700;'>● AnkiConnect Live</span>"
        if _ankiconnect_available()
        else "<span style='color:#D97706; font-weight:700;'>○ AnkiConnect Offline</span> (install add-on <code>2055492159</code> in Anki)"
    )
    title = widgets.HTML(
        f"<div style='font-weight:700; font-size:15px; color:#0F172A;'>🗂️ Anki Live Sync ({badge})</div>"
        "<div style='font-size:13px; color:#475569; margin:4px 0 8px 0;'>"
        "Cards use your <b>Standard</b> note type (<code>Vorderseite</code> / <code>Rückseite</code>), MathJax <code>\\(...\\)</code>, "
        "and subdecks under <code>Delightful Learn::RL and PPO::00_...</code>. Module unlocks and quiz results queue a background sync.</div>"
    )
    btn_sync_unlocked = widgets.Button(description="Sync Unlocked to Anki", button_style="success", layout=widgets.Layout(width="180px"))
    btn_sync_all = widgets.Button(description="Sync All 30 Cards", button_style="info", layout=widgets.Layout(width="150px"))
    btn_apkg = widgets.Button(description="Export .apkg Backup", layout=widgets.Layout(width="165px"))
    out = widgets.HTML("")

    def _run_sync(all_cards: bool):
        try:
            res = sync_best_backend(only_unlocked=not all_cards)
            if res["backend"] == "none":
                out.value = "<div>Run <code>uv run rl-anki login</code> or enable AnkiConnect to sync.</div>"
                return
            out.value = f"<div style='margin-top:8px; color:#065F46;'>✅ Synced to Anki ({res['model']})! Added <b>{res['added']}</b>, updated <b>{res['updated']}</b> cards under <code>Delightful Learn::RL and PPO</code>.</div>"
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            out.value = (
                "<div style='margin-top:8px; color:#B45309;'>⚠️ AnkiConnect not reachable on <code>127.0.0.1:8765</code>. "
                "In Anki: <b>Tools → Add-ons → Get Add-ons… → <code>2055492159</code></b> → restart Anki.</div>"
            )
        except Exception as exc:
            out.value = f"<div style='margin-top:8px; color:#E11D48;'>Error: {html.escape(str(exc))}</div>"

    btn_sync_unlocked.on_click(lambda _: _run_sync(False))
    btn_sync_all.on_click(lambda _: _run_sync(True))
    btn_apkg.on_click(
        lambda _: setattr(
            out,
            "value",
            (lambda r: f"<div style='margin-top:8px; color:#065F46;'>✅ Exported <b>{r[1]} cards</b> to <code>{r[0]}</code>.</div>")(export_apkg(only_unlocked=False)),
        )
    )

    box = widgets.VBox(
        [title, widgets.HBox([btn_sync_unlocked, btn_sync_all, btn_apkg]), out],
        layout=widgets.Layout(border="1.5px solid #C7D2FE", padding="14px", margin="12px 0", border_radius="10px"),
    )
    display(box)
    return box


def cli_anki() -> None:
    """CLI entry point for headless login, status, sync, and offline export."""
    parser = argparse.ArgumentParser(description="Live-sync or export RL & PPO flashcards with Anki.")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_exp = sub.add_parser("export", help="Export native Anki .apkg package")
    p_exp.add_argument("--out", type=Path, default=DEFAULT_APKG_PATH)
    p_exp.add_argument("--only-unlocked", action="store_true")
    p_exp.add_argument("--module", "-m", action="append")

    p_login = sub.add_parser("login", help="Authenticate and pull the Anki collection")
    p_login.add_argument("--endpoint", help="Custom Anki sync server URL")
    sub.add_parser("status", help="Show sync backend availability")

    p_sync = sub.add_parser("sync", help="Sync course flashcards to Anki")
    p_sync.add_argument("--all", action="store_true", help="Sync all cards (default: unlocked cards only)")
    p_sync.add_argument("--module", "-m", action="append")

    args = parser.parse_args()
    if args.cmd == "export":
        path, n = export_apkg(out_path=args.out, modules=args.module, only_unlocked=args.only_unlocked)
        print(f"✅ Exported {n} flashcards into {path}")
        return
    try:
        if args.cmd == "login":
            store = AnkiStore(endpoint=args.endpoint)
            user = input("AnkiWeb email or sync server username: ").strip()
            password = getpass.getpass("Password: ")
            with store._lock(store.home / ".course-sync.lock", timeout=300.0):
                store.login(user, password)
                del password
                store.sync(media=False, on_conflict="download")
            print(f"Authenticated and synced collection at {store.col_path}")
        elif args.cmd == "status":
            store = get_headless_store()
            authenticated = store.is_authenticated()
            endpoint = store.auth().endpoint if authenticated else store.endpoint
            print(f"Headless Anki: {'authenticated' if authenticated else 'signed out'}")
            print(f"Endpoint: {endpoint or 'AnkiWeb'}")
            print(f"Cache path: {store.col_path}")
            print(f"AnkiConnect fallback: {'available' if _ankiconnect_available() else 'unavailable'}")
        else:
            result = sync_best_backend(modules=args.module, only_unlocked=not args.all)
            if result["backend"] == "none":
                parser.exit(1, "Run uv run rl-anki login or enable AnkiConnect to sync.\n")
            print(
                f"Synced via {result['backend']}: added={result['added']}, "
                f"updated={result['updated']}, unchanged={result.get('unchanged', 0)} "
                f"(total={result['total']})"
            )
    except Exception as exc:
        parser.exit(1, f"Anki {args.cmd} failed: {exc}\n")
