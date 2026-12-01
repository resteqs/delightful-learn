import json
import os
import socket
import stat
import subprocess
import sys
import time

import pytest

from course_lib import anki, srs
from course_lib.ankistore import AnkiStore


SYNC_USER = "test-user"
SYNC_PASSWORD = "throwaway-local-password"


@pytest.fixture
def sync_endpoint(tmp_path):
    with socket.socket() as reservation:
        reservation.bind(("127.0.0.1", 0))
        port = reservation.getsockname()[1]
    env = dict(
        os.environ, SYNC_HOST="127.0.0.1", SYNC_PORT=str(port),
        SYNC_BASE=str(tmp_path / "server"), SYNC_USER1=f"{SYNC_USER}:{SYNC_PASSWORD}",
    )
    with (tmp_path / "server.log").open("wb") as log:
        server = subprocess.Popen(
            [sys.executable, "-m", "anki.syncserver"], env=env,
            stdout=log, stderr=subprocess.STDOUT,
        )
        try:
            deadline = time.monotonic() + 10
            while server.poll() is None and time.monotonic() < deadline:
                try:
                    with socket.create_connection(("127.0.0.1", port), timeout=0.2):
                        break
                except OSError:
                    time.sleep(0.05)
            else:
                pytest.fail((tmp_path / "server.log").read_text())
            yield f"http://127.0.0.1:{port}/"
        finally:
            server.terminate()
            try:
                server.wait(timeout=5)
            except subprocess.TimeoutExpired:
                server.kill()
                server.wait()


def test_headless_sync_round_trip(sync_endpoint, tmp_path, monkeypatch):
    seed = AnkiStore(tmp_path / "seed", endpoint=sync_endpoint)
    seed.login(SYNC_USER, SYNC_PASSWORD)
    seed.sync(media=False, on_conflict="download")
    with seed.session() as col:
        seed.ensure_notetype(
            col, "Standard", ["Vorderseite", "Rückseite"], "{{Vorderseite}}", "{{Rückseite}}"
        )
        args = dict(
            deck="Seed", notetype="Standard", tags=["seed"],
            fields={"Vorderseite": r"<b>Question</b> \(x^2\)", "Rückseite": "Answer"},
            id_tag="seed-card",
        )
        assert seed.upsert_note(col, **args) == "added"
        assert seed.upsert_note(col, **args) == "unchanged"
        args["fields"]["Rückseite"] = "Edited answer"
        assert seed.upsert_note(col, **args) == "updated"
    seed.sync(media=False, on_conflict="upload")

    monkeypatch.setenv("ANKI_HEADLESS_HOME", str(tmp_path / "course"))
    store = AnkiStore(endpoint=sync_endpoint)
    assert store.home.name == "rl-course"
    assert not store.is_authenticated()
    store.login(SYNC_USER, SYNC_PASSWORD)
    assert store.is_authenticated()
    auth_text = store.auth_path.read_text()
    assert SYNC_PASSWORD not in auth_text
    assert json.loads(auth_text) == {"hkey": store.auth().hkey, "endpoint": sync_endpoint}
    assert stat.S_IMODE(store.auth_path.stat().st_mode) == 0o600

    sync_options = []
    real_sync = store.sync

    def sync(**kwargs):
        sync_options.append(kwargs)
        return real_sync(**kwargs)

    real_upsert = store.upsert_note

    def upsert(col, **kwargs):
        assert sync_options[0] == {"media": False, "on_conflict": "download"}
        assert col.find_notes("tag:seed-card")
        return real_upsert(col, **kwargs)

    monkeypatch.setattr(store, "sync", sync)
    monkeypatch.setattr(store, "upsert_note", upsert)
    state_path = tmp_path / "srs.json"
    from course_lib.srs import unlock_module
    unlock_module("M0", path=state_path)  # cards unlock with lessons; pretend unit 1 is done
    first = anki.sync_headless(modules=["M0", "M1"], state_path=state_path, store=store)
    expected = [card for card in srs.CARD_BANK if card.module == "M0"]
    assert first == dict(
        backend="headless", model="Standard", total=len(expected),
        added=len(expected), updated=0, unchanged=0,
    )
    assert sync_options == [{"media": False, "on_conflict": "download"}, {"media": False}]
    repeat = anki.sync_headless(modules=["M0"], state_path=state_path, store=store, do_remote_sync=False)
    assert repeat["unchanged"] == len(expected)
    assert len(sync_options) == 2

    mirror = AnkiStore(tmp_path / "mirror", endpoint=sync_endpoint)
    mirror.login(SYNC_USER, SYNC_PASSWORD)
    mirror.sync(media=False, on_conflict="download")
    with mirror.session() as col:
        assert col.get_note(col.find_notes("tag:seed-card")[0])["Rückseite"] == "Edited answer"
        assert len(col.find_notes("tag:delightful-learn-rl")) == len(expected)
        for card in expected:
            ids = col.find_notes(f"tag:card-{card.card_id.lower()}")
            assert len(ids) == 1
            note = col.get_note(ids[0])
            assert note["Vorderseite"] == card.front
            assert note["Rückseite"] == card.back
            assert col.decks.name(note.cards()[0].did) == "Delightful Learn::RL and PPO::00_The_Loop"


def test_debounced_scheduler_coalesces_and_flushes(monkeypatch):
    now = 0.0
    timers = []
    calls = []

    class Timer:
        def __init__(self, delay, callback):
            self.delay = delay
            self.callback = callback
            self.cancelled = False

        def start(self):
            timers.append(self)

        def cancel(self):
            self.cancelled = True

    monkeypatch.setattr(anki, "_sync_scheduler", anki.AnkiSyncScheduler())
    monkeypatch.setattr(anki.threading, "Timer", Timer)
    monkeypatch.setattr(anki.time, "monotonic", lambda: now)
    monkeypatch.setattr(anki, "sync_best_backend", lambda *, modules: calls.append(modules) or {})

    anki.schedule_debounced_anki_sync(["M1"], min_interval_sec=0)
    now = 30
    srs._try_live_anki_sync(["M0"])
    assert len(timers) == 1
    assert timers[0].delay == 60
    assert calls == []
    now = 60
    timers[0].callback()
    assert calls == []
    assert timers[1].delay == 30
    now = 90
    timers[1].callback()
    assert calls == [["M0", "M1"]]

    anki.schedule_debounced_anki_sync(["M2"])
    anki.schedule_debounced_anki_sync()
    assert anki.flush_anki_sync() == {}
    assert calls == [["M0", "M1"], None]
    assert timers[-1].cancelled
    timers[-1].callback()
    assert len(calls) == 2
    assert anki.flush_anki_sync() is None


@pytest.mark.parametrize("has_basic", [True, False])
def test_fresh_cache_uses_basic(sync_endpoint, tmp_path, has_basic):
    if not has_basic:
        seed = AnkiStore(tmp_path / "seed", endpoint=sync_endpoint)
        seed.login(SYNC_USER, SYNC_PASSWORD)
        with seed.session() as col:
            col.models.remove(col.models.by_name("Basic")["id"])
            note = col.new_note(col.models.by_name("Cloze"))
            note["Text"] = "{{c1::Existing server note}}"
            col.add_note(note, col.decks.id("Other"))
        seed.sync(media=False)
    store = AnkiStore(tmp_path / "course", endpoint=sync_endpoint)
    store.login(SYNC_USER, SYNC_PASSWORD)
    store.col_path.write_bytes(b"")

    from course_lib.srs import unlock_module
    unlock_module("M0", path=tmp_path / "srs.json")  # cards unlock with lessons; pretend unit 1 is done
    result = anki.sync_headless(modules=["M0"], state_path=tmp_path / "srs.json", store=store)
    assert result["model"] == "Basic"
    assert result["added"] == result["total"] > 0
    with store.session() as col:
        card = srs.CARDS_BY_ID["M0-1"]
        note = col.get_note(col.find_notes("tag:card-m0-1")[0])
        assert (note["Front"], note["Back"]) == (card.front, card.back)


def test_lock_times_out_instead_of_hanging(tmp_path):
    import fcntl

    lock = tmp_path / ".lock"
    with lock.open("a") as holder:
        fcntl.flock(holder, fcntl.LOCK_EX)
        t0 = time.monotonic()
        with pytest.raises(TimeoutError):
            with AnkiStore._lock(lock, timeout=0.3):
                pass
        assert time.monotonic() - t0 < 5
    with AnkiStore._lock(lock, timeout=0.3):  # released lock is acquirable again
        pass
