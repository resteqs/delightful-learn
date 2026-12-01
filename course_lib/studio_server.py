"""FastAPI backend for Delightful Learn: interactive RL & PPO course studio.

Runs locally inside ~/Code/rl-course/.venv:
  - Serves the Delightful Learn single-page web UI
  - Executes student PyTorch coding challenges in isolated subprocesses against known-answer tests
  - Runs live PyTorch/NumPy labs (GridWorld, Probes 4-5, PPO Epoch Drift, 4-Bug Autopsy, Rent Race)
  - Persists XP/streaks/completed steps & live-syncs TML/Mathe-3 atomic cards to AnkiConnect
"""

from __future__ import annotations

import dataclasses
import datetime as dt
import functools
import hmac
import json
import logging
import math
import os
import secrets
import signal
import subprocess
import sys
import tempfile
import threading
import time
import webbrowser
from contextlib import asynccontextmanager
from dataclasses import asdict
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException, Request
from fastapi.exception_handlers import http_exception_handler
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.background import BackgroundTask
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.trustedhost import TrustedHostMiddleware

from course_lib.anki import (
    AnkiSyncScheduler,
    export_apkg,
    get_headless_store,
    headless_authenticated,
    sync_best_backend,
    sync_headless,
)
from course_lib.curriculum import DISTRICTS, STEPS_BY_ID, card_unlock_step_ids, cards_unlocked_by_step
from course_lib.dopamine import (
    claim_achievement_gems,
    open_lesson_chest,
    award_replay_xp,
    record_quest_progress,
    ACHIEVEMENT_XP,
    DEFAULT_GAMIFICATION_PATH,
    SHOP_ITEMS,
    CorruptStateError,
    GamificationState,
    activate_xp_boost,
    award_xp,
    buy_shop_item,
    record_skip,
    daily_goal_for_xp,
    daily_quests,
    settle_boost,
    effective_streak_days,
    gamification_txn,
    level_info,
    load_gamification,
    record_miss,
    rewards_info,
    week_start,
)
from course_lib.srs import (
    CARD_BANK,
    DEFAULT_STATE_PATH,
    get_due_cards,
    load_srs_state,
    rate_card,
    record_quiz_result,
    sm2_update,
    unlock_cards,
    unlock_module,
)
from courses.slopoly_rl_ppo.challenges import CHALLENGE_TESTS
from courses.slopoly_rl_ppo.labs import gae_advantages, run_course_lab  # gae_advantages: re-exported for tests

STATIC_DIR = Path(__file__).resolve().parent / "static"
COURSE_ROOT = Path(__file__).resolve().parent.parent

ALLOWED_HOSTS = ["127.0.0.1", "localhost", "testserver"]
ALLOWED_ORIGINS = ["http://127.0.0.1:8787", "http://localhost:8787", "https://resteqs.github.io"]
# Both loopback names serve this same studio, so requests from either count as same-origin.
LOCAL_ORIGINS = {"http://127.0.0.1:8787", "http://localhost:8787"}
PAIRING_TOKEN_PATH = COURSE_ROOT / "progress" / "pairing_token.txt"
PAIRING_HEADER = "x-studio-token"
PAIRING_REQUIRED_DETAIL = (
    "This page is not paired with the studio on this computer yet. "
    "Open Settings in the studio, copy the pair code, and paste it into Settings on this page once."
)
RUN_TIMEOUT_SEC = 15
OUTPUT_CAP_CHARS = 65536


def _load_or_create_pairing_token() -> str:
    """One random pairing token per install, created on first studio start.

    The GitHub Pages shell proves it was paired by this learner by sending this token;
    the studio itself never needs one because it is same-origin."""
    try:
        token = PAIRING_TOKEN_PATH.read_text(encoding="utf-8").strip()
    except OSError:
        token = ""
    if token:
        return token
    token = secrets.token_urlsafe(24)
    try:
        PAIRING_TOKEN_PATH.parent.mkdir(parents=True, exist_ok=True)
        PAIRING_TOKEN_PATH.write_text(token + "\n", encoding="utf-8")
    except OSError:
        logging.getLogger(__name__).exception("Could not persist the studio pairing token")
    return token


PAIRING_TOKEN = _load_or_create_pairing_token()


def _request_origins(scope) -> tuple[str, str]:
    headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope.get("headers", [])}
    return headers.get("origin", ""), headers.get("host", "")


def _is_same_origin(origin: str, host: str) -> bool:
    if not origin:
        return True
    origin = origin.rstrip("/")
    return origin in LOCAL_ORIGINS or origin in {f"http://{host}", f"https://{host}"}


class PairingTokenMiddleware:
    """A cross-origin page may only mutate or execute code in this studio when it was paired.

    Every https://resteqs.github.io page shares one origin, so the origin alone proves nothing:
    the request must also carry this install's pairing token. Same-origin requests (the studio's
    own pages, or non-browser tools) keep working with no pairing step."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and scope["method"] == "POST":
            origin, host = _request_origins(scope)
            if not _is_same_origin(origin, host):
                supplied = ""
                for key, value in scope.get("headers", []):
                    if key.decode("latin-1").lower() == PAIRING_HEADER:
                        supplied = value.decode("latin-1")
                        break
                if not supplied or not hmac.compare_digest(supplied, PAIRING_TOKEN):
                    response = JSONResponse(status_code=403, content={"detail": PAIRING_REQUIRED_DETAIL})
                    await response(scope, receive, send)
                    return
        await self.app(scope, receive, send)


@asynccontextmanager
async def _lifespan(_app: FastAPI):
    yield
    try:
        _studio_anki_scheduler.flush()
    except Exception:
        pass


app = FastAPI(title="Delightful Learn — RL & PPO Studio", lifespan=_lifespan)
# The code runner executes arbitrary Python: only answer requests addressed to this machine
# (blocks DNS-rebinding), and only pages of this studio or a paired copy of the course website.
app.add_middleware(TrustedHostMiddleware, allowed_hosts=ALLOWED_HOSTS)
# The pairing gate sits inside the CORS layer so a rejected request still explains itself.
app.add_middleware(PairingTokenMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type", "X-Studio-Token"],
    allow_private_network=True,
)
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


@app.exception_handler(404)
async def _not_found(request: Request, exc: StarletteHTTPException):
    route = request.url.path.strip("/").split("/", 1)[0]
    if request.method in {"GET", "HEAD"} and route not in {"api", "static"} and "text/html" in request.headers.get("accept", ""):
        return FileResponse(STATIC_DIR / "404.html", status_code=404, headers=exc.headers)
    return await http_exception_handler(request, exc)


@app.exception_handler(CorruptStateError)
async def _corrupt_state_handler(_request: Request, exc: CorruptStateError):
    return JSONResponse(
        status_code=500,
        content={"detail": "A progress file was corrupt and has been preserved for recovery.", "quarantined": exc.quarantined.name},
    )


# ---------------------------------------------------------------------------
# Request Schemas
# ---------------------------------------------------------------------------


class CompleteStepReq(BaseModel):
    step_id: str


class QuizReq(BaseModel):
    step_id: str
    choice: int | None = None
    answer: float | None = None
    prediction: str | None = None


class CodeReq(BaseModel):
    step_id: str
    challenge_id: str
    code: str


class LabReq(BaseModel):
    lab_type: str
    params: dict = {}


class AnkiSyncReq(BaseModel):
    all_cards: bool = False


class AnkiLoginReq(BaseModel):
    username: str = Field(..., min_length=1, max_length=254)
    password: str = Field(..., min_length=1, max_length=254)
    endpoint: str | None = Field(default=None, max_length=512)


class AchievementClaimReq(BaseModel):
    achievement_id: str = Field(..., min_length=1, max_length=64)


class SrsRateReq(BaseModel):
    card_id: str
    quality: Literal[0, 3, 4, 5]


class SprintClaimReq(BaseModel):
    minutes: int = 15


class SoundToggleReq(BaseModel):
    enabled: bool


class ShopBuyReq(BaseModel):
    item_id: str


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


@functools.lru_cache(maxsize=1)
def _supabase_public_config() -> dict:
    """Read optional Supabase URL & anon key from env or course root .env (once per process)."""
    url = os.environ.get("SUPABASE_URL", "").strip()
    anon_key = os.environ.get("SUPABASE_ANON_KEY", "").strip()
    env_file = STATIC_DIR.parent.parent / ".env"
    if (not url or not anon_key) and env_file.exists():
        for line in env_file.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            k, v = k.strip(), v.strip().strip('"').strip("'")
            if k == "SUPABASE_URL" and not url:
                url = v
            elif k == "SUPABASE_ANON_KEY" and not anon_key:
                anon_key = v
    return {"url": url, "anon_key": anon_key}


_ANKI_SYNC_LOCK = threading.Lock()


def _anki_backend() -> str:
    enabled = load_gamification(DEFAULT_GAMIFICATION_PATH).anki_sync_enabled is True
    return "headless" if enabled and headless_authenticated() else "none"


def _sync_studio_anki(*, modules: list[str] | None = None, only_unlocked: bool = True) -> dict | None:
    # Check consent again when a queued job runs. Disabling sync also waits for an active job.
    with _ANKI_SYNC_LOCK:
        if _anki_backend() != "headless":
            return None
        return sync_best_backend(modules=modules, only_unlocked=only_unlocked, state_path=DEFAULT_STATE_PATH)


_studio_anki_scheduler = AnkiSyncScheduler(lambda modules: _sync_studio_anki(modules=modules))


def _trigger_bg_anki_sync(modules: list[str] | None = None) -> None:
    if _anki_backend() == "headless":
        _studio_anki_scheduler.schedule(modules, min_interval_sec=60.0)


def _unlock_step_cards(step_id: str, district_id: str) -> None:
    if unlock_cards(cards_unlocked_by_step(step_id), path=DEFAULT_STATE_PATH, sync=False):
        _trigger_bg_anki_sync(modules=[district_id])


def _fmt_interval(days: int) -> str:
    if days <= 0:
        return "<10m"
    if days == 1:
        return "1d"
    if days < 30:
        return f"{days}d"
    return f"{round(days / 30, 1)}mo"


def _card_payload(c, srs: dict, district_lookup: dict) -> dict:
    prog = srs[c.card_id]
    d = district_lookup.get(c.module, {})
    previews = {
        "0": "<10m",
        "3": _fmt_interval(sm2_update(prog, 3).interval_days),
        "4": _fmt_interval(sm2_update(prog, 4).interval_days),
        "5": _fmt_interval(sm2_update(prog, 5).interval_days),
    }
    return {
        "card_id": c.card_id,
        "module": c.module,
        "chapter": d.get("chapter", c.module),
        "street": d.get("chapter", c.module),
        "unit_title": d.get("subtitle", ""),
        "unit_color": d.get("color", "#4F46E5"),
        "front": c.front,
        "back": c.back,
        "repetitions": prog.repetitions,
        "interval_previews": previews,
    }


def _gamification_payload(gam: GamificationState) -> dict:
    lvl, _, next_t, pct = level_info(gam.xp)
    today = dt.date.today()
    # Show the boost segment running now (queued segments start back to back; nothing is saved here).
    gam = dataclasses.replace(gam, xp_boost_queue=list(gam.xp_boost_queue))
    settle_boost(gam, dt.datetime.now(dt.timezone.utc))
    yesterday = (today - dt.timedelta(days=1)).isoformat()
    return {
        **asdict(gam),
        "level": lvl,
        "next_threshold": next_t,
        "pct": round(pct, 1),
        "weekly_xp": gam.weekly_xp if gam.weekly_xp_reset_date == week_start(today) else 0,
        "daily_xp": gam.daily_xp if gam.daily_xp_date == today.isoformat() else 0,
        "daily_goal": gam.daily_goal if gam.daily_xp_date == today.isoformat() else daily_goal_for_xp(gam.xp),
        "daily_goal_reward_date": gam.daily_goal_claimed_date,
        "streak_days": effective_streak_days(gam, today),
        "streak_on_ice": yesterday in gam.streak_frozen_dates,
        "daily_quests": daily_quests(gam, today.isoformat()),
        "shop_items": SHOP_ITEMS,
        **rewards_info(gam.xp, gam.unlocked_cosmetics),
    }


def _build_state_payload() -> dict:
    gam = load_gamification(DEFAULT_GAMIFICATION_PATH)
    srs = load_srs_state(DEFAULT_STATE_PATH)
    due_cards = get_due_cards(include_not_due=False, path=DEFAULT_STATE_PATH)
    all_unlocked = get_due_cards(include_not_due=True, path=DEFAULT_STATE_PATH)
    district_lookup = {d["id"]: d for d in DISTRICTS}

    # Build mixed end-of-unit recall packs (up to 3 from this unit + 1 interleaved earlier card)
    unit_packs: dict[str, list[dict]] = {}
    mod_order = [d["id"] for d in DISTRICTS]
    for idx, m in enumerate(mod_order):
        same_mod = [c for c in CARD_BANK if c.module == m]
        prev_mods = set(mod_order[:idx])
        earlier = [c for c in CARD_BANK if c.module in prev_mods and srs[c.card_id].unlocked]
        pack = same_mod[:3] + (earlier[-1:] if earlier else [])
        unit_packs[m] = [_card_payload(c, srs, district_lookup) for c in pack]

    return {
        "course_meta": {
            "title": "Reinforcement Learning & PPO",
            "description": "Master Reinforcement Learning from first principles to PPO. Bite-sized interactive lessons, hands-on visualizers, Python coding labs, and built-in flashcards.",
        },
        "districts": DISTRICTS,
        "gamification": _gamification_payload(gam),
        "srs": {
            "due_count": len(due_cards),
            "unlocked_count": len(all_unlocked),
            "total_cards": len(CARD_BANK),
            "due_cards": [_card_payload(c, srs, district_lookup) for c in (due_cards[:12] if due_cards else all_unlocked[:8])],
            "all_cards": [
                {
                    "card_id": c.card_id,
                    "module": c.module,
                    "tags": c.tags,
                    "front": c.front,
                    "back": c.back,
                    "unlocked": bool(srs[c.card_id].unlocked),
                    "reviewed": srs[c.card_id].repetitions > 0 or srs[c.card_id].lapses > 0,
                    "lesson_step_ids": card_unlock_step_ids(c.card_id),
                }
                for c in CARD_BANK
            ],
            "is_cram_fallback": len(due_cards) == 0,
            "unit_packs": unit_packs,
            "by_module": {
                m: {
                    "chapter": district_lookup[m]["chapter"],
                    "street": district_lookup[m]["chapter"],
                    "subtitle": district_lookup[m]["subtitle"],
                    "color": district_lookup[m]["color"],
                    "unlocked": sum(1 for c in CARD_BANK if c.module == m and srs[c.card_id].unlocked),
                    "total": sum(1 for c in CARD_BANK if c.module == m),
                    "mastered": sum(1 for c in CARD_BANK if c.module == m and srs[c.card_id].repetitions >= 2),
                }
                for m in [d["id"] for d in DISTRICTS]
            },
        },
        "anki_connected": (backend := _anki_backend()) != "none",
        "anki_backend": backend,
        "anki_sync_enabled": gam.anki_sync_enabled is True,
        "supabase": _supabase_public_config(),
    }


# ---------------------------------------------------------------------------
# API Routes
# ---------------------------------------------------------------------------


@app.get("/")
def serve_index():
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/favicon.ico", include_in_schema=False)
def favicon():
    icon = STATIC_DIR / "favicon.svg"
    if icon.exists():
        return FileResponse(icon, media_type="image/svg+xml")
    return Response(status_code=204)


@app.get("/api/health")
def health():
    return {"ok": True, "mode": "local", "pytorch": True, "version": "2.0"}


@app.get("/api/pairing")
def pairing(request: Request):
    # The studio's own Settings page shows this code; a page on another origin must never read it.
    origin, host = _request_origins(request.scope)
    if not _is_same_origin(origin, host):
        raise HTTPException(403, "The pair code stays on this device.")
    return {"pair_code": PAIRING_TOKEN}


@app.get("/api/state")
def get_state():
    return _build_state_payload()


@app.post("/api/sound")
def toggle_sound(req: SoundToggleReq):
    with gamification_txn(DEFAULT_GAMIFICATION_PATH) as gam:
        gam.sound_enabled = req.enabled
    return {"sound_enabled": gam.sound_enabled}


class ActivateBoostReq(BaseModel):
    extend: bool = False


@app.post("/api/booster/activate")
def api_activate_booster(req: ActivateBoostReq | None = None):
    try:
        gam = activate_xp_boost(path=DEFAULT_GAMIFICATION_PATH, extend=bool(req and req.extend))
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return {"ok": True, "gamification": _gamification_payload(gam)}


class QuestProgressReq(BaseModel):
    kind: Literal["lessons", "cards", "first_try"]


# Legacy: quests are counted by every award now. Older cached clients still post here.
@app.post("/api/quest/progress")
def api_quest_progress(req: QuestProgressReq):
    gam, claimed = record_quest_progress(req.kind, path=DEFAULT_GAMIFICATION_PATH)
    return {"ok": True, "quest_claimed": claimed, "gamification": _gamification_payload(gam)}


class ChestReq(BaseModel):
    lesson_id: str = Field(min_length=1, max_length=80)


def _lesson_step_ids(lesson_id: str) -> list[str] | None:
    """Step ids of a canonical lesson (authored lessons are keyed by id or by their first step)."""
    for district in DISTRICTS:
        for lesson in district.get("lessons", []):
            if lesson.get("id") == lesson_id or (lesson["step_ids"] and lesson["step_ids"][0] == lesson_id):
                return list(lesson["step_ids"])
    return None


@app.post("/api/chest/open")
def api_open_lesson_chest(req: ChestReq):
    # The chest is the reward for a finished lesson: every step must already be done.
    steps = _lesson_step_ids(req.lesson_id)
    if not steps:
        raise HTTPException(404, "Unknown lesson")
    done = set(load_gamification(DEFAULT_GAMIFICATION_PATH).completed_events)
    if not all(_step_finished(sid, done) for sid in steps):
        raise HTTPException(409, "Finish every step of the lesson to open its chest")
    try:
        gam, reward = open_lesson_chest(req.lesson_id, path=DEFAULT_GAMIFICATION_PATH)
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    return {"ok": True, "reward": reward, "gamification": _gamification_payload(gam)}


def _canonical_lesson(lesson_id: str) -> tuple[str, list[str]] | None:
    for district in DISTRICTS:
        for lesson in district.get("lessons", []):
            if lesson.get("id") == lesson_id or (lesson["step_ids"] and lesson["step_ids"][0] == lesson_id):
                return lesson.get("id") or lesson["step_ids"][0], list(lesson["step_ids"])
    return None


@app.post("/api/lesson/replay")
def api_lesson_replay(req: ChestReq):
    # Finishing a lesson again pays REPLAY_XP once per lesson per day. Only lessons whose every step was
    # passed qualify: a lesson finished by skipping its code exercise never pays a replay.
    found = _canonical_lesson(req.lesson_id)
    if not found:
        raise HTTPException(404, "Unknown lesson")
    lesson_id, steps = found
    done = set(load_gamification(DEFAULT_GAMIFICATION_PATH).completed_events)
    if not all(f"step-{sid}" in done for sid in steps):
        raise HTTPException(409, "Pass every step of the lesson before replaying it for XP")
    res = award_replay_xp(lesson_id, path=DEFAULT_GAMIFICATION_PATH)
    return {"ok": True, "xp": res, "gamification": _gamification_payload(load_gamification(DEFAULT_GAMIFICATION_PATH))}


@app.post("/api/shop/buy")
def api_buy_shop_item(req: ShopBuyReq):
    try:
        gam = buy_shop_item(req.item_id, path=DEFAULT_GAMIFICATION_PATH)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return {"ok": True, "gamification": _gamification_payload(gam)}


@app.post("/api/daily-goal")
def api_set_daily_goal():
    raise HTTPException(409, "The daily quest target is fixed.")


def _step_lessons(step_id: str, district: dict) -> tuple[tuple[str, tuple[str, ...]], ...]:
    """The lessons this step belongs to, as (lesson id, its step ids) for quest counting."""
    return tuple((lesson.get("id") or lesson["step_ids"][0], tuple(lesson["step_ids"]))
                 for lesson in district.get("lessons", []) if step_id in lesson.get("step_ids", []))


def _award_step_xp(step_id: str, district: dict, points: int) -> dict:
    unit = (district["id"], tuple(step["id"] for step in district["steps"]))
    return award_xp(f"step-{step_id}", xp=points, play_sound=False, path=DEFAULT_GAMIFICATION_PATH, unit=unit,
                    lessons=_step_lessons(step_id, district))


# Code exercises and live labs can be skipped: the lesson then counts as finished (next lesson
# unlocks, chest opens once), while the exercise stays open and still pays its own XP once when its checks pass.
SKIPPABLE_KINDS = frozenset({"code", "live_lab"})


def _step_finished(step_id: str, done: set[str]) -> bool:
    if f"step-{step_id}" in done:
        return True
    entry = STEPS_BY_ID.get(step_id)
    return bool(entry) and entry[1]["kind"] in SKIPPABLE_KINDS and f"skip-{step_id}" in done


@app.post("/api/skip_step")
def skip_step(req: CompleteStepReq):
    entry = STEPS_BY_ID.get(req.step_id)
    if entry is None:
        raise HTTPException(404, f"Unknown step_id: {req.step_id}")
    if entry[1]["kind"] not in SKIPPABLE_KINDS:
        raise HTTPException(400, "Only code exercises and labs can be skipped")
    # A skip pays nothing, but a lesson it finishes still counts toward today's quests.
    record_skip(req.step_id, lessons=_step_lessons(req.step_id, entry[0]), path=DEFAULT_GAMIFICATION_PATH)
    return {"ok": True, "xp": {"gained": 0}, "state": _build_state_payload()}


@app.post("/api/complete_step")
def complete_step(req: CompleteStepReq):
    if req.step_id not in STEPS_BY_ID:
        raise HTTPException(404, f"Unknown step_id: {req.step_id}")
    district, step = STEPS_BY_ID[req.step_id]
    if step["kind"] != "bet":
        _unlock_step_cards(req.step_id, district["id"])
    xp_amount = 30 if step["kind"] == "debrief" else 10
    res = _award_step_xp(req.step_id, district, xp_amount)
    return {"ok": True, "xp": res, "state": _build_state_payload()}


@app.post("/api/quiz")
def submit_quiz(req: QuizReq):
    if req.step_id not in STEPS_BY_ID:
        raise HTTPException(404, f"Unknown step_id: {req.step_id}")
    district, step = STEPS_BY_ID[req.step_id]
    kind = step["kind"]

    # Validate first: a rejected request must never mutate progress.
    if kind == "mcq":
        if req.choice is None or not (0 <= req.choice < len(step["options"])):
            raise HTTPException(400, "Invalid option index")
    elif kind == "numeric":
        if req.answer is None or not math.isfinite(float(req.answer)):
            raise HTTPException(400, "Missing numeric answer")
    elif kind == "poe":
        if len((req.prediction or "").strip()) < 8:
            return {"correct": False, "explanation": "Write at least a brief 1-sentence prediction first — committing to a guess doubles retention!"}
    else:
        raise HTTPException(400, f"Step {req.step_id} is not a quiz step")

    if kind == "mcq":
        correct = req.choice == step["correct_index"]
        if correct:
            _unlock_step_cards(req.step_id, district["id"])
        record_quiz_result(step["card_id"], correct, path=DEFAULT_STATE_PATH, sync=False)
        _trigger_bg_anki_sync(modules=[district["id"]])
        if correct:
            xp_res = _award_step_xp(req.step_id, district, 20)
        else:
            record_miss(DEFAULT_GAMIFICATION_PATH)
            xp_res = None
        return {
            "correct": correct,
            "explanation": step["explanations"][req.choice],
            "xp": xp_res,
            "state": _build_state_payload(),
        }

    if kind == "numeric":
        correct = abs(float(req.answer) - float(step["expected"])) <= float(step.get("tol", 1e-2))
        if correct:
            _unlock_step_cards(req.step_id, district["id"])
        record_quiz_result(step["card_id"], correct, path=DEFAULT_STATE_PATH, sync=False)
        _trigger_bg_anki_sync(modules=[district["id"]])
        if correct:
            xp_res = _award_step_xp(req.step_id, district, 25)
        else:
            record_miss(DEFAULT_GAMIFICATION_PATH)
            xp_res = None
        return {
            "correct": correct,
            "explanation": step["explanation"] if correct else f"Not quite — off by more than ±{step.get('tol', 1e-2)}. Check signs/powers or reveal a hint!",
            "xp": xp_res,
            "state": _build_state_payload(),
        }

    if kind == "poe":
        xp_res = _award_step_xp(req.step_id, district, 15)
        return {
            "correct": True,
            "reveal_md": step["reveal_md"],
            "xp": xp_res,
            "state": _build_state_payload(),
        }

    raise HTTPException(400, f"Step {req.step_id} is not a quiz step")


_RUNNER_HARNESS = r"""
import json, os, sys, traceback

def _main():
    sentinel = os.environ.pop("RL_RUN_SENTINEL", "")
    solution_path, tests_path = sys.argv[1], sys.argv[2]

    def mark(name, ok, detail=""):
        sys.stdout.flush()
        print(f"__CHECK__:{sentinel}:" + json.dumps({"name": name, "passed": ok, "detail": detail}), flush=True)

    def describe(exc):
        if isinstance(exc, AssertionError):
            return str(exc) or "Assertion failed"
        if isinstance(exc, SystemExit):
            return "Code called exit() — return a value instead of exiting"
        return "".join(traceback.format_exception_only(type(exc), exc)).strip()

    with open(solution_path, encoding="utf-8") as fh:
        src = fh.read()
    try:
        code = compile(src, "solution.py", "exec")
    except SyntaxError as exc:
        mark("Code compiles", False, f"line {exc.lineno}: {exc.msg}")
        sys.exit(1)
    mark("Code compiles", True)

    ns = {"__name__": "__solution__"}
    try:
        exec(code, ns)
    except BaseException as exc:
        traceback.print_exc()
        mark("Solution loads", False, describe(exc))
        sys.exit(1)
    mark("Solution loads", True)

    with open(tests_path, encoding="utf-8") as fh:
        sections = json.load(fh)
    failed = False
    for name, body in sections:
        if failed:
            mark(name, False, "Not run (an earlier check failed)")
            continue
        try:
            exec(compile(body, f"<check: {name}>", "exec"), ns)
        except BaseException as exc:
            traceback.print_exc()
            mark(name, False, describe(exc))
            failed = True
        else:
            mark(name, True)
    if failed:
        sys.exit(1)
    sys.stdout.flush()
    print(f"__PASS_SENTINEL__:{sentinel}", flush=True)

_main()
"""


def _split_checks(test_code: str) -> list[tuple[str, str]]:
    """Split a CHALLENGE_TESTS block on `# CHECK: <name>` markers into named sections."""
    sections: list[tuple[str, list[str]]] = []
    for line in test_code.strip("\n").splitlines():
        if line.startswith("# CHECK:"):
            sections.append((line[len("# CHECK:"):].strip(), []))
        elif sections:
            sections[-1][1].append(line)
        elif line.strip():
            sections.append(("Known-answer tests", [line]))
    return [(name, "\n".join(body)) for name, body in sections]


def _cap(text: str, limit: int = OUTPUT_CAP_CHARS) -> str:
    if len(text) <= limit:
        return text
    return text[:limit] + f"\n… [output truncated: {len(text) - limit} more characters]"


def execute_challenge(challenge_id: str, code: str, timeout: float = RUN_TIMEOUT_SEC) -> dict:
    """Run student code + known-answer checks in a fresh subprocess.

    A pass requires exit code 0 AND a per-run random sentinel printed only after every check
    succeeds, so `os._exit(0)` / `sys.exit(0)` cannot fake a pass. The whole process group is
    killed on timeout so spawned children never leak."""
    test_code, _xp, _title = CHALLENGE_TESTS[challenge_id]
    sentinel = secrets.token_hex(12)
    pass_line = f"__PASS_SENTINEL__:{sentinel}"
    check_prefix = f"__CHECK__:{sentinel}:"

    with tempfile.TemporaryDirectory(prefix="rl-run-") as tmp:
        tmp_dir = Path(tmp)
        (tmp_dir / "solution.py").write_text(code, encoding="utf-8")
        (tmp_dir / "checks.json").write_text(json.dumps(_split_checks(test_code)), encoding="utf-8")
        (tmp_dir / "harness.py").write_text(_RUNNER_HARNESS, encoding="utf-8")
        env = dict(os.environ, RL_RUN_SENTINEL=sentinel, PYTHONPATH=str(COURSE_ROOT), PYTHONIOENCODING="utf-8")
        proc = subprocess.Popen(
            [sys.executable, "-u", str(tmp_dir / "harness.py"), str(tmp_dir / "solution.py"), str(tmp_dir / "checks.json")],
            cwd=tmp,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            stdin=subprocess.DEVNULL,
            text=True,
            encoding="utf-8",
            errors="replace",
            start_new_session=True,
        )
        timed_out = False
        try:
            raw_stdout, raw_stderr = proc.communicate(timeout=timeout)
        except subprocess.TimeoutExpired:
            timed_out = True
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                proc.kill()
            raw_stdout, raw_stderr = proc.communicate()

    checks: list[dict] = []
    kept: list[str] = []
    saw_pass = False
    for line in (raw_stdout or "").splitlines():
        if line == pass_line:
            saw_pass = True
        elif line.startswith(check_prefix):
            try:
                checks.append(json.loads(line[len(check_prefix):]))
            except json.JSONDecodeError:
                pass
        else:
            kept.append(line)

    passed = (not timed_out) and proc.returncode == 0 and saw_pass
    stderr = (raw_stderr or "").strip()
    if timed_out:
        stderr = f"Timed out after {timeout:g} seconds — check for infinite loops!"
        checks.append({"name": "Finishes within time limit", "passed": False, "detail": stderr})
    elif not passed and all(c.get("passed") for c in checks):
        # Exited early (e.g. os._exit / sys.exit) before every check ran: never a pass.
        checks.append({"name": "All checks completed", "passed": False, "detail": "The program exited before the checks finished."})
    return {
        "passed": passed,
        "stdout": _cap("\n".join(kept).strip()),
        "stderr": _cap(stderr),
        "checks": checks,
        "returncode": proc.returncode,
    }


@app.post("/api/run_code")
def run_code(req: CodeReq):
    if req.challenge_id not in CHALLENGE_TESTS:
        raise HTTPException(404, f"Unknown challenge: {req.challenge_id}")
    entry = STEPS_BY_ID.get(req.step_id)
    if entry is None or entry[1].get("challenge_id") != req.challenge_id:
        raise HTTPException(400, f"step_id {req.step_id!r} does not belong to challenge {req.challenge_id!r}")
    district, _step = entry
    _test_code, xp_reward, win_title = CHALLENGE_TESTS[req.challenge_id]

    result = execute_challenge(req.challenge_id, req.code)
    passed = result["passed"]

    xp_res = None
    if passed:
        unlock_module(district["id"], path=DEFAULT_STATE_PATH, sync=False)
        _trigger_bg_anki_sync(modules=[district["id"]])
        xp_res = _award_step_xp(req.step_id, district, xp_reward)
    else:
        record_miss(DEFAULT_GAMIFICATION_PATH)

    return {
        "passed": passed,
        "stdout": result["stdout"],
        "stderr": result["stderr"],
        "checks": result["checks"],
        "win_title": win_title if passed else None,
        "xp": xp_res,
        "state": _build_state_payload(),
    }


@app.post("/api/run_lab")
def run_lab(req: LabReq):
    lab = req.lab_type
    params = req.params or {}
    if not isinstance(params, dict):
        raise HTTPException(422, "params must be an object")
    try:
        result = run_course_lab(lab, params)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from None
    if result is None:
        raise HTTPException(400, f"Unknown lab_type: {lab}")
    return result


@app.get("/api/anki/status")
def api_anki_status():
    backend = _anki_backend()
    return {"connected": backend == "headless", "backend": backend}


@app.post("/api/anki/login")
def api_anki_login(req: AnkiLoginReq):
    user = req.username.strip()
    if not user or not req.password:
        raise HTTPException(422, "Enter both your AnkiWeb email and password.")
    endpoint = req.endpoint.strip() if req.endpoint else None
    if endpoint and not endpoint.startswith("https://"):
        # The password travels to this endpoint once, so a custom endpoint must be encrypted.
        raise HTTPException(422, "A custom sync endpoint must start with https:// so your password is sent encrypted.")
    try:
        from course_lib.ankistore import AnkiStore

        store = AnkiStore(endpoint=endpoint) if endpoint else get_headless_store()
        with _ANKI_SYNC_LOCK:
            with gamification_txn(DEFAULT_GAMIFICATION_PATH) as gam:
                gam.anki_sync_enabled = False
            with store._lock(store.home / ".course-sync.lock", timeout=60.0):
                store.login(user, req.password)
                store.sync(media=False, on_conflict="download")
            res = sync_headless(only_unlocked=True, state_path=DEFAULT_STATE_PATH, store=store)
            with gamification_txn(DEFAULT_GAMIFICATION_PATH) as gam:
                gam.anki_sync_enabled = True
        return {"ok": True, "backend": "headless", "synced": res, "state": _build_state_payload()}
    except Exception:
        logging.getLogger(__name__).exception("AnkiWeb login failed")
        raise HTTPException(401, "Could not sign in to AnkiWeb. Check your email and password and try again.")


@app.post("/api/anki/pause")
def api_anki_pause():
    with _ANKI_SYNC_LOCK, gamification_txn(DEFAULT_GAMIFICATION_PATH) as gam:
        gam.anki_sync_enabled = False
    return {"ok": True, "state": _build_state_payload()}


@app.post("/api/anki/logout")
def api_anki_logout():
    try:
        store = get_headless_store()
        with _ANKI_SYNC_LOCK:
            with gamification_txn(DEFAULT_GAMIFICATION_PATH) as gam:
                gam.anki_sync_enabled = False
            with store._lock(store.home / ".course-sync.lock", timeout=15.0):
                store.auth_path.unlink(missing_ok=True)
    except Exception:
        logging.getLogger(__name__).exception("AnkiWeb logout failed")
        raise HTTPException(500, "Could not disconnect AnkiWeb.")
    return {"ok": True, "state": _build_state_payload()}


@app.post("/api/achievement/claim")
def api_achievement_claim(req: AchievementClaimReq):
    try:
        _, gems = claim_achievement_gems(req.achievement_id, path=DEFAULT_GAMIFICATION_PATH)
    except KeyError:
        raise HTTPException(400, "Unknown achievement.") from None
    return {"ok": True, "gems": gems, "state": _build_state_payload()}


@app.post("/api/anki/sync")
def api_anki_sync(req: AnkiSyncReq):
    only_unlocked = not req.all_cards
    failed = False
    try:
        res = _sync_studio_anki(only_unlocked=only_unlocked)
    except Exception:
        logging.getLogger(__name__).exception("Anki sync failed")
        failed = True
        res = None
    if res is None or res.get("backend") == "none":
        count = len(get_due_cards(include_not_due=True, path=DEFAULT_STATE_PATH)) if only_unlocked else len(CARD_BANK)
        return {
            "ok": False,
            "error": (
                "Anki sync failed. Download the .apkg instead and import it into Anki."
                if failed
                else "Connect AnkiWeb in Settings to sync your cards."
            ),
            "download_url": "/api/anki/download" + ("?all_cards=true" if req.all_cards else ""),
            "count": count,
        }
    return {"ok": True, **res, "state": _build_state_payload()}


@app.get("/api/anki/download")
def api_anki_download(all_cards: bool = False):
    # One temp file per request so parallel downloads never overwrite each other.
    tmp = tempfile.NamedTemporaryFile(suffix=".apkg", delete=False)
    tmp.close()
    tmp_path = tmp.name
    try:
        export_apkg(out_path=Path(tmp_path), only_unlocked=not all_cards, state_path=DEFAULT_STATE_PATH)
    except BaseException:
        Path(tmp_path).unlink(missing_ok=True)
        raise
    return FileResponse(
        tmp_path,
        media_type="application/octet-stream",
        filename="delightful_learn_rl_ppo.apkg",
        background=BackgroundTask(os.unlink, tmp_path),
    )


@app.post("/api/srs/rate")
def api_srs_rate(req: SrsRateReq):
    st = load_srs_state(DEFAULT_STATE_PATH)
    if req.card_id not in st:
        raise HTTPException(404, f"Unknown card_id: {req.card_id}")
    if not st[req.card_id].unlocked:
        raise HTTPException(400, f"Card {req.card_id} is still locked")
    # rate_card keeps "Again" (q < 3) due today so it comes back in this session.
    new = rate_card(req.card_id, req.quality, path=DEFAULT_STATE_PATH)
    _trigger_bg_anki_sync()
    xp_res = award_xp(f"srs-{req.card_id}-{time.strftime('%Y-%m-%d')}", xp=10, play_sound=False, path=DEFAULT_GAMIFICATION_PATH) if req.quality >= 3 else None
    return {"ok": True, "interval_days": new.interval_days, "due_date": new.due_date, "xp": xp_res, "state": _build_state_payload()}


@app.post("/api/sprint/claim")
def api_sprint_claim(req: SprintClaimReq):
    if not (1 <= req.minutes <= 180):
        raise HTTPException(422, "minutes must be between 1 and 180")
    ev = f"sprint-{time.strftime('%Y%m%d-%H%M')}"
    xp_res = award_xp(ev, xp=25, play_sound=False, path=DEFAULT_GAMIFICATION_PATH)
    return {"ok": True, "xp": xp_res, "state": _build_state_payload()}


# Learner issue reports: one JSON line per report in progress/issue_reports.jsonl.
ISSUE_REPORTS_PATH = COURSE_ROOT / "progress" / "issue_reports.jsonl"
ISSUE_CATEGORIES = {"typo_wording", "wrong_answer", "confusing", "broken", "other"}
ISSUE_MESSAGE_MAX = 1000
ISSUE_CONTEXT_KEYS = ("course", "unit", "lesson", "step_id", "beat_index", "theme", "app_version", "viewport")
ISSUE_CONTEXT_FIELD_MAX = 200
ISSUE_RATE_LIMIT = 10
ISSUE_RATE_WINDOW_SEC = 3600.0
_issue_report_times: dict[str, list[float]] = {}


class IssueReportReq(BaseModel):
    category: str = Field(min_length=1, max_length=40)
    message: str = Field(default="", max_length=ISSUE_MESSAGE_MAX)
    context: dict = Field(default_factory=dict)


def _clean_issue_context(raw: dict) -> dict:
    """Keep the known context keys only, trimmed and size-limited server side."""
    cleaned: dict = {}
    for key in ISSUE_CONTEXT_KEYS:
        value = raw.get(key)
        if value is None:
            continue
        if key == "beat_index" and isinstance(value, (int, float)):
            cleaned[key] = int(value)
        elif isinstance(value, str):
            text = value.strip()[:ISSUE_CONTEXT_FIELD_MAX]
            if text:
                cleaned[key] = text
    return cleaned


def _issue_rate_limited(client_id: str, now: float) -> bool:
    """Simple sliding window: at most ISSUE_RATE_LIMIT reports per hour per client."""
    recent = [t for t in _issue_report_times.get(client_id, ()) if now - t < ISSUE_RATE_WINDOW_SEC]
    if len(recent) >= ISSUE_RATE_LIMIT:
        _issue_report_times[client_id] = recent
        return True
    recent.append(now)
    _issue_report_times[client_id] = recent
    return False


@app.post("/api/issues")
def api_report_issue(req: IssueReportReq, request: Request):
    category = req.category.strip()
    message = req.message.strip()
    if category not in ISSUE_CATEGORIES:
        raise HTTPException(422, "Pick one of the issue categories.")
    if len(message) > ISSUE_MESSAGE_MAX:
        raise HTTPException(422, "Keep the message under 1000 characters.")
    if category == "other" and not message:
        raise HTTPException(422, "Tell us briefly what happened.")
    context = _clean_issue_context(req.context or {})
    client_id = request.client.host if request.client else "local"
    if _issue_rate_limited(client_id, time.time()):
        raise HTTPException(429, "That's a lot of reports right now. Please try again in a little while.")
    ISSUE_REPORTS_PATH.parent.mkdir(parents=True, exist_ok=True)
    record = {
        "reported_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        "category": category,
        "message": message,
        "context": context,
    }
    with open(ISSUE_REPORTS_PATH, "a", encoding="utf-8") as fh:
        fh.write(json.dumps(record, ensure_ascii=False) + "\n")
    return {"ok": True}


def cli_studio() -> None:
    """Launch the Delightful Learn studio (`uv run rl-studio`)."""
    import argparse
    import uvicorn

    parser = argparse.ArgumentParser(description="Launch the Delightful Learn studio.")
    parser.add_argument("--host", default=os.environ.get("HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8787")))
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()

    url = f"http://{args.host}:{args.port}"
    if not args.no_browser and args.host in ("127.0.0.1", "localhost"):
        threading.Timer(1.0, lambda: webbrowser.open(url)).start()
    print(f"\nDelightful Learn running at {url}\n   Press Ctrl+C to stop.\n")
    uvicorn.run("course_lib.studio_server:app", host=args.host, port=args.port, log_level="warning")
