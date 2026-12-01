"""ankistore.py - shared headless Anki layer (official `anki` pip package, Rust backend, zero Qt).

Verified against anki==26.9.4 (see ankiweb_sync_report.md). Used by BOTH agent-focus (review)
and Slopoly/rl-course (note creation). One isolated collection + one auth.json per app/profile.

    store = AnkiStore(home="~/.local/share/anki-headless", endpoint=None)  # None == AnkiWeb
    store.login(user, password)        # once; persists hkey+endpoint (never the password)
    with store.session() as col:       # exclusive file lock + open collection
        store.upsert_note(col, ...)
    store.sync()                       # silent, no GUI
"""
from __future__ import annotations

import contextlib
import fcntl
import json
import os
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Iterator, Sequence

from anki.collection import Collection
from anki.scheduler.v3 import CardAnswer
from anki.sync import SyncAuth
from anki.sync_pb2 import SyncCollectionResponse as _SCR

RATING = {1: CardAnswer.AGAIN, 2: CardAnswer.HARD, 3: CardAnswer.GOOD, 4: CardAnswer.EASY}


class FullSyncConflict(RuntimeError):
    """Local and server diverged in schema; caller must pick upload or download explicitly."""


@dataclass
class DueCard:
    card_id: int
    note_id: int
    queue: str              # new | learning | review
    front_html: str
    back_html: str
    css: str
    buttons: list[str]      # exact next-interval labels from the scheduler, e.g. ["<1m", "<6m", "<10m", "4d"]
    counts: tuple[int, int, int]  # (new, learning, review) remaining


class AnkiStore:
    def __init__(self, home: str | os.PathLike | None = None, endpoint: str | None = None, profile: str = "rl-course"):
        if home is None:
            home = os.environ.get("ANKI_HEADLESS_HOME", "~/.local/share/anki-headless")
        self.home = Path(home).expanduser() / profile
        self.home.mkdir(parents=True, exist_ok=True)
        self.col_path = self.home / "collection.anki2"       # media -> self.home/collection.media/
        self.auth_path = self.home / "auth.json"
        self.lock_path = self.home / ".lock"
        self.endpoint = endpoint or os.environ.get("ANKI_SYNC_ENDPOINT")  # None => sync.ankiweb.net

    # ---------------------------------------------------------------- auth
    def _save_auth(self, hkey: str, endpoint: str | None) -> None:
        with tempfile.NamedTemporaryFile(mode="w", dir=self.home, delete=False) as tmp:
            path = Path(tmp.name)
            try:
                json.dump({"hkey": hkey, "endpoint": endpoint or None}, tmp)
                tmp.close()
                path.replace(self.auth_path)
            finally:
                path.unlink(missing_ok=True)

    def login(self, user: str, password: str) -> SyncAuth:
        """Password is used once and discarded; only hkey (+endpoint) hits disk, chmod 600."""
        with self.session() as col:
            auth = col.sync_login(username=user, password=password, endpoint=self.endpoint)
            self._save_auth(auth.hkey, auth.endpoint or self.endpoint)
        return auth

    def auth(self) -> SyncAuth:
        d = json.loads(self.auth_path.read_text())
        a = SyncAuth(hkey=d["hkey"])
        if d.get("endpoint"):
            a.endpoint = d["endpoint"]
        return a

    def is_authenticated(self) -> bool:
        """Check for a usable saved key without contacting the server."""
        try:
            return bool(self.auth().hkey.strip())
        except (OSError, UnicodeError, ValueError, TypeError, KeyError):
            return False

    # ---------------------------------------------------------------- session
    @contextlib.contextmanager
    def session(self) -> Iterator[Collection]:
        """Exclusive cross-process lock (a collection is single-writer) + open/close."""
        with self._lock(self.lock_path):
            col = Collection(str(self.col_path))
            try:
                yield col
            finally:
                with contextlib.suppress(Exception):
                    col.close()

    @staticmethod
    @contextlib.contextmanager
    def _lock(path: Path, timeout: float = 15.0) -> Iterator[None]:
        """Exclusive flock with a deadline: raises TimeoutError instead of hanging forever."""
        with path.open("a") as lf:
            deadline = time.monotonic() + timeout
            while True:
                try:
                    fcntl.flock(lf, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    break
                except BlockingIOError:
                    if time.monotonic() >= deadline:
                        raise TimeoutError(f"Anki collection is busy (lock {path.name} held > {timeout:.0f}s)") from None
                    time.sleep(0.05)
            try:
                yield
            finally:
                fcntl.flock(lf, fcntl.LOCK_UN)

    # ---------------------------------------------------------------- sync
    def sync(self, *, media: bool = True, on_conflict: str = "raise", timeout: float = 600) -> dict:
        """Silent two-way sync. on_conflict: raise | upload | download (only used for FULL_SYNC).

        NOTE: rslib runs media sync on a *background thread* (backend.rs `sync_media_in_background`):
        col.sync_media()/sync_collection(sync_media=True) return immediately, so we must poll
        media_sync_status() (it raises if the media sync failed) before closing the collection."""
        with self.session() as col:
            auth = self.auth()
            out = col.sync_collection(auth, sync_media=media)
            if out.new_endpoint:                              # AnkiWeb shard redirect: persist it
                auth.endpoint = out.new_endpoint
                self._save_auth(auth.hkey, auth.endpoint)
            req = out.required
            if req in (_SCR.FULL_SYNC, _SCR.FULL_UPLOAD, _SCR.FULL_DOWNLOAD):
                upload = {
                    _SCR.FULL_UPLOAD: True,
                    _SCR.FULL_DOWNLOAD: False,
                    _SCR.FULL_SYNC: {"upload": True, "download": False}.get(on_conflict),
                }[req]
                if upload is None:
                    raise FullSyncConflict("collection diverged; pass on_conflict='upload'|'download'")
                col.close_for_full_sync()                     # same sequence as aqt/sync.py
                col.full_upload_or_download(auth=auth, server_usn=out.server_media_usn if media else None,
                                            upload=upload)    # starts background media sync itself
                col.reopen(after_full_sync=True)
            elif media:
                col.sync_media(auth)                          # no-op if already running
            if media:
                t0 = time.time()
                while col.media_sync_status().active:         # raises on media-sync error
                    if time.time() - t0 > timeout:
                        col.abort_media_sync()
                        raise TimeoutError("media sync timed out")
                    time.sleep(0.1)
            return {"required": _SCR.ChangesRequired.Name(req), "server_message": out.server_message}

    # ---------------------------------------------------------------- notes (Slopoly side)
    @staticmethod
    def ensure_notetype(col: Collection, name: str, fields: Sequence[str], qfmt: str, afmt: str,
                        css: str = "", template_name: str = "Karte 1"):
        nt = col.models.by_name(name)
        if nt:
            return nt
        nt = col.models.new(name)
        for f in fields:
            col.models.add_field(nt, col.models.new_field(f))
        t = col.models.new_template(template_name)
        t["qfmt"], t["afmt"] = qfmt, afmt
        col.models.add_template(nt, t)
        nt["css"] = css
        col.models.add(nt)
        return col.models.by_name(name)

    @staticmethod
    def upsert_note(col: Collection, *, deck: str, notetype: str, fields: dict[str, str],
                    tags: Sequence[str], id_tag: str) -> str:
        """Idempotent by unique tag `id_tag` (same trick as rl-course/anki.py). Returns added|updated|unchanged.
        Never touches scheduling, so review history survives."""
        ids = col.find_notes(f'tag:"{id_tag}"')
        if ids:
            note = col.get_note(ids[0])
            changed = any(note[k] != v for k, v in fields.items())
            for k, v in fields.items():
                note[k] = v
            want = set(tags) | {id_tag}
            if want - set(note.tags):
                note.tags = sorted(set(note.tags) | want)
                changed = True
            if changed:
                col.update_note(note)
            return "updated" if changed else "unchanged"
        did = col.decks.id(deck, create=True)               # also creates parents ("Uni::Slopoly RL")
        note = col.new_note(col.models.by_name(notetype))
        for k, v in fields.items():
            note[k] = v
        note.tags = sorted(set(tags) | {id_tag})
        col.add_note(note, did)
        return "added"

    # ---------------------------------------------------------------- review (agent-focus side)
    @staticmethod
    def next_card(col: Collection, deck: str | None = None) -> DueCard | None:
        if deck:
            col.decks.select(col.decks.id(deck))            # queue honours the *selected* deck
        q = col.sched.get_queued_cards(fetch_limit=1)
        if not q.cards:
            return None
        qc = q.cards[0]
        card = col.get_card(qc.card.id)
        card.start_timer()
        ro = card.render_output(browser=False)
        return DueCard(
            card_id=card.id, note_id=card.nid,
            queue={0: "new", 1: "learning", 2: "review"}[qc.queue],
            front_html=ro.question_text, back_html=ro.answer_text, css=ro.css,
            buttons=[b.replace('\u2068', '').replace('\u2069', '') for b in col.sched.describe_next_states(qc.states)],  # strip Fluent bidi isolates
            counts=(q.new_count, q.learning_count, q.review_count),
        )

    @staticmethod
    def answer(col: Collection, card_id: int, rating: int, millis: int = 0) -> None:
        """rating 1..4 = Again/Hard/Good/Easy via the exact rslib scheduler (SM-2 or FSRS per collection config)."""
        card = col.get_card(card_id)
        card.start_timer()
        states = col._backend.get_scheduling_states(card_id)
        ans = col.sched.build_answer(card=card, states=states, rating=RATING[rating])
        if millis:
            ans.milliseconds_taken = millis
        col.sched.answer_card(ans)
