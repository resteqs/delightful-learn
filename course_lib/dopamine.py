"""Duolingo / Brilliant.org-inspired micro-win XP, streaks, audio chimes & 15-min sprint timer."""

from __future__ import annotations

import contextlib
import datetime as dt
import fcntl
import html
import json
import logging
import os
import platform
import subprocess
import tempfile
import threading
import re
import time
from dataclasses import asdict, dataclass, field, fields
from pathlib import Path
from typing import Any, Iterator, TypedDict

import ipywidgets as widgets
from IPython.display import HTML, display

COURSE_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_GAMIFICATION_PATH = COURSE_ROOT / "progress" / "gamification.json"
_ISO_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

LEVELS: tuple[tuple[int, str], ...] = (
    (0, "Lv.1 Random Policy"),
    (80, "Lv.2 Bellman Explorer"),
    (180, "Lv.3 Gradient Tamer"),
    (300, "Lv.4 Advantage Hunter"),
    (440, "Lv.5 Critic Whisperer"),
    (600, "Lv.6 Mask Architect"),
    (780, "Lv.7 Trust Region Pilot"),
    (980, "Lv.8 PPO Tactician"),
    (1200, "Lv.9 Self-Play Strategist"),
    (1450, "Lv.10 Grandmaster"),
    (1750, "Lv.11 Tabular Master"),
    (2100, "Lv.12 Dyna Architect"),
    (2500, "Lv.13 Deadly Triad Tamer"),
    (2950, "Lv.14 DQN Pioneer"),
    (3450, "Lv.15 Entropy Whisperer"),
    (4000, "Lv.16 Alignment Sage"),
    (4600, "Lv.17 Self-Play Titan"),
    (5200, "Lv.18 League Champion"),
    (5850, "Lv.19 Deep RL Virtuoso"),
    (6500, "Lv.20 RL Legend"),
)


# Every rank unlocks tangible Kubo customizations (accessories, shapes & colors).
LEVEL_REWARDS: tuple[dict, ...] = (
    {"threshold": 0, "accessory": "none", "shapes": ["cube"], "colors": ["indigo", "emerald", "sky"], "label": "Classic Cube (Indigo, Emerald & Sky)"},
    {"threshold": 80, "accessory": "headphones", "shapes": ["orb"], "colors": ["coral", "amber"], "label": "Headphones, Orb shape & Coral/Amber"},
    {"threshold": 180, "accessory": "glasses", "shapes": [], "colors": ["violet", "teal"], "label": "Cool Glasses & Violet/Teal"},
    {"threshold": 300, "accessory": "beanie", "shapes": ["prism"], "colors": ["rose"], "label": "Cozy Beanie, Triangle Prism & Rose"},
    {"threshold": 440, "accessory": "gradcap", "shapes": [], "colors": ["mint"], "label": "Graduation Cap & Mint"},
    {"threshold": 600, "accessory": "bowtie", "shapes": ["hexagon"], "colors": ["cobalt"], "label": "Bow Tie, Hexagon shape & Cobalt"},
    {"threshold": 780, "accessory": "visor", "shapes": [], "colors": ["gold"], "label": "Cyber Visor & Gold"},
    {"threshold": 980, "accessory": "wizard", "shapes": ["diamond"], "colors": ["crimson"], "label": "Wizard Hat, Diamond shape & Crimson"},
    {"threshold": 1200, "accessory": "aura", "shapes": [], "colors": ["obsidian"], "label": "Golden Sparkle Aura & Obsidian"},
    {"threshold": 1450, "accessory": "crown", "shapes": [], "colors": ["lime"], "label": "Royal Crown & Lime"},
    {"threshold": 1750, "accessory": "frost_scarf", "shapes": [], "colors": ["tangerine"], "label": "Frost Scarf & Tangerine"},
    {"threshold": 2100, "accessory": "none", "shapes": ["star"], "colors": ["glacier"], "label": "Star shape & Glacier"},
    {"threshold": 2500, "accessory": "detective", "shapes": [], "colors": ["orchid"], "effects": ["sparkle"], "label": "Detective Hat, Sparkle & Orchid"},
    {"threshold": 2950, "accessory": "chef_hat", "shapes": [], "colors": ["sakura"], "label": "Chef Hat & Sakura"},
    {"threshold": 3450, "accessory": "none", "shapes": ["shield"], "colors": [], "effects": ["frost"], "label": "Shield shape & Frost"},
    {"threshold": 4000, "accessory": "halo", "shapes": [], "colors": ["sand"], "label": "Halo & Sand"},
    {"threshold": 4600, "accessory": "none", "shapes": ["capsule"], "colors": ["copper"], "effects": ["flame"], "label": "Capsule shape, Flame & Copper"},
    {"threshold": 5200, "accessory": "astronaut", "shapes": [], "colors": ["aurora"], "label": "Astronaut Helmet & Aurora"},
    {"threshold": 5850, "accessory": "none", "shapes": [], "colors": ["lilac"], "effects": ["orbit"], "label": "Orbit & Lilac"},
    {"threshold": 6500, "accessory": "flame_crown", "shapes": [], "colors": [], "effects": ["rainbow"], "label": "Flame Crown & Rainbow"},
)

class ShopItem(TypedDict):
    cost: int
    label: str


SHOP_ITEMS: dict[str, ShopItem] = {
    "streak_freeze": {"cost": 45, "label": "Streak Freeze"},
    "frost_scarf": {"cost": 70, "label": "Frost Scarf"},
    "chef_hat": {"cost": 105, "label": "Chef Hat"},
    "astronaut": {"cost": 165, "label": "Astronaut Helmet"},
    "flame_crown": {"cost": 240, "label": "Flame Crown"},
    "effect_frost": {"cost": 90, "label": "Frost Effect"},
    "effect_flame": {"cost": 140, "label": "Flame Effect"},
    "effect_rainbow": {"cost": 215, "label": "Rainbow Effect"},
}
DEFAULT_DAILY_GOAL = 50
DAILY_GOALS = (30, DEFAULT_DAILY_GOAL, 100, 150)
DAILY_GOAL_TIERS = ((0, DEFAULT_DAILY_GOAL), (600, 100), (2100, 150))
STARTING_GEMS = 20
GEMS_PER_WIN = 1
MAX_BOOST_TOKENS = 10


def daily_goal_for_xp(xp: int) -> int:
    return next((goal for threshold, goal in reversed(DAILY_GOAL_TIERS) if xp >= threshold), DEFAULT_DAILY_GOAL)


def daily_goal_gems(target: int) -> int:
    return 10 + 5 * (target >= 100) + 5 * (target >= 150)

_STREAK_MILESTONES = (3, 7, 14, 30)
MAX_STREAK_FREEZES = 2

# Achievements pay gems (a spendable currency); XP comes from learning and unlocks looks.
_ACHIEVEMENT_LADDERS = (
    (("first_step", 15), ("first_move_silver", 30), ("first_move_gold", 60)),
    (("combo_3", 20), ("combo_5", 35), ("combo_gold", 65)),
    (("code_cracker", 30), ("code_cracker_silver", 45), ("code_cracker_gold", 75)),
    (("lab_explorer", 25), ("lab_explorer_silver", 40), ("lab_explorer_gold", 70)),
    (("card_shark", 25), ("card_shark_silver", 45), ("card_shark_gold", 75)),
    (("style_icon", 15), ("style_icon_silver", 25), ("style_icon_gold", 45)),
    (("district_clear", 40), ("district_clear_silver", 55), ("district_clear_gold", 85)),
    (("course_bronze", 25), ("halfway_hero", 50), ("full_mastery", 100)),
    (("ppo_bronze", 20), ("ppo_silver", 40), ("ppo_boss", 75)),
    (("streak_3", 25), ("streak_7", 50), ("streak_gold", 90)),
    (("ice_saver", 30), ("ice_saver_silver", 45), ("ice_saver_gold", 70)),
    (("booster_pro", 30), ("booster_pro_silver", 45), ("booster_pro_gold", 70)),
    (("social_butterfly", 25), ("social_butterfly_silver", 35), ("social_butterfly_gold", 55)),
    (("classical_bronze", 15), ("classical_silver", 30), ("classical_scholar", 50)),
    (("beyond_ppo_bronze", 20), ("beyond_ppo_silver", 35), ("beyond_ppo", 60)),
    (("monopoly_bronze", 20), ("monopoly_silver", 40), ("monopoly_scaler", 75)),
)
ACHIEVEMENT_GEMS: dict[str, int] = dict(tier for ladder in _ACHIEVEMENT_LADDERS for tier in ladder)
_ACHIEVEMENT_HIGHER = {
    badge_id: tuple(higher_id for higher_id, _ in ladder[rank + 1:])
    for ladder in _ACHIEVEMENT_LADDERS
    for rank, (badge_id, _) in enumerate(ladder)
}


def rewards_info(xp: int, unlocked_cosmetics=()) -> dict:
    """Return rank rewards and cosmetics unlocked by other means."""
    owned = set(unlocked_cosmetics)
    unlocked = [r for r in LEVEL_REWARDS if xp >= r["threshold"]]
    upcoming = [r for r in LEVEL_REWARDS if xp < r["threshold"]]
    accessories = list(dict.fromkeys(r["accessory"] for r in unlocked))
    shapes = [shape for r in unlocked for shape in r["shapes"]]
    colors = [color for r in unlocked for color in r["colors"]]
    effects = ["none", *(effect for r in unlocked for effect in r.get("effects", []))]
    for reward in upcoming:
        accessory = reward["accessory"]
        if accessory in owned and accessory not in accessories:
            accessories.append(accessory)
        shapes.extend(shape for shape in reward["shapes"] if shape in owned or f"shape_{shape}" in owned)
        colors.extend(color for color in reward["colors"] if color in owned or f"color_{color}" in owned)
        effects.extend(effect for effect in reward.get("effects", []) if effect in owned or f"effect_{effect}" in owned)
    return {
        "level_rewards": [dict(r, level=i + 1) for i, r in enumerate(LEVEL_REWARDS)],
        "unlocked_accessories": accessories,
        "unlocked_shapes": shapes,
        "unlocked_colors": colors,
        "unlocked_effects": effects,
        "next_unlock": dict(upcoming[0], level=LEVEL_REWARDS.index(upcoming[0]) + 1) if upcoming else None,
    }

@dataclass
class GamificationState:
    xp: int = 0
    streak_days: int = 0
    last_active_date: str = ""
    combo: int = 0
    sound_enabled: bool = True
    anki_sync_enabled: bool = False
    completed_events: list[str] = field(default_factory=list)
    gems: int = STARTING_GEMS
    weekly_xp: int = 0
    weekly_xp_reset_date: str = ""
    streak_freezes: int = 1
    streak_frozen_dates: list[str] = field(default_factory=list)
    # ISO dates the learner actually practiced on, oldest kept first, capped at the last 365.
    # The calendar reads this; the current run is still reconstructed from streak_days when the
    # log does not reach back that far.
    practice_dates: list[str] = field(default_factory=list)
    xp_boost_until: str = ""
    xp_boost_mult: int = 1
    xp_boost_tokens: int = 1
    badge_boost_uses: int = 0
    daily_xp: int = 0
    daily_xp_date: str = ""
    daily_goal: int = DEFAULT_DAILY_GOAL
    daily_goal_claimed_date: str = ""
    unlocked_cosmetics: list[str] = field(default_factory=list)
    quest_date: str = ""
    quest_progress: int = 0
    quest_claimed_date: str = ""
    # Bronze/Silver/Gold daily quests. quest_schema: 1 = the live baseline's pooled "wins"
    # counter, 2 = migration 0013's fixed per-kind counters, 3 = the daily rotation. The kinds
    # are recorded reliably on both the local and the cloud path; a day that already started
    # under an older schema keeps that definition until it ends (grandfathered).
    quest_wins_date: str = ""
    quest_wins: int = 0
    quest_tiers_won: list[str] = field(default_factory=list)
    quest_schema: int = 1
    quest_counts_date: str = ""
    quest_steps: int = 0
    quest_reviews: int = 0
    quest_sprints: int = 0
    quest_lessons: int = 0
    quest_replays: int = 0
    # Timed boosts: the running segment's multiplier in percent (0 = legacy, read xp_boost_mult)
    # and the segments waiting behind it, highest multiplier first: [{"pct": 150, "seconds": 900}].
    xp_boost_pct: int = 0
    xp_boost_queue: list[dict] = field(default_factory=list)
    # Lessons replayed for REPLAY_XP on replay_date (one payout per lesson per day).
    replay_date: str = ""
    replay_lessons: list[str] = field(default_factory=list)


def effective_streak_days(st: GamificationState, today: dt.date | None = None) -> int:
    """Return the streak while the available freezes can still cover any gap."""
    today = today or dt.date.today()
    try:
        gap = (today - dt.date.fromisoformat(st.last_active_date)).days
    except ValueError:
        return 0
    return st.streak_days if gap <= st.streak_freezes + 1 else 0


def week_start(today: dt.date) -> str:
    return (today - dt.timedelta(days=today.weekday())).isoformat()


def _boost_is_active(until: str, now: dt.datetime) -> bool:
    try:
        expiry = dt.datetime.fromisoformat(until)
    except (TypeError, ValueError):
        return False
    if expiry.tzinfo is None:
        expiry = expiry.replace(tzinfo=dt.timezone.utc)
    return expiry > now


# ---------------------------------------------------------------------------
# Timed XP boosts (mirrored by app.js settleBoost/grantBoost and SQL wallet_grant_boost)
# ---------------------------------------------------------------------------
# A boost is a segment {pct, seconds}. One segment runs at a time (xp_boost_until/xp_boost_pct);
# the rest wait in xp_boost_queue, highest multiplier first, one entry per multiplier. When the
# running segment ends, the next one starts at that moment (no gap, no overlap), so every earned
# second is used exactly once. A stronger boost pauses a weaker running one: the weaker one's
# remaining seconds go back into the queue. Boosted XP = (base * pct + 50) // 100 (half up).

BOOST_MINUTES = 15
BOOST_SECONDS = BOOST_MINUTES * 60
BOOST_PCTS = (150, 200, 300)


def boosted_xp(base: int, pct: int) -> int:
    """Fixed integer formula shared with app.js (boostedXp) and SQL (wallet_earn_xp)."""
    return (max(0, int(base)) * int(pct) + 50) // 100


def _parse_until(until: str) -> dt.datetime | None:
    try:
        expiry = dt.datetime.fromisoformat(until)
    except (TypeError, ValueError):
        return None
    return expiry if expiry.tzinfo else expiry.replace(tzinfo=dt.timezone.utc)


def _clean_queue(queue: Any) -> list[dict]:
    merged: dict[int, int] = {}
    for seg in queue if isinstance(queue, list) else []:
        if not isinstance(seg, dict):
            continue
        pct, seconds = seg.get("pct"), seg.get("seconds")
        if type(pct) is int and pct in BOOST_PCTS and type(seconds) is int and seconds > 0:
            merged[pct] = merged.get(pct, 0) + seconds
    return [{"pct": pct, "seconds": merged[pct]} for pct in sorted(merged, reverse=True)]


def boost_pct(st: GamificationState) -> int:
    """The running segment's multiplier in percent (legacy saves only stored xp_boost_mult)."""
    if st.xp_boost_pct in BOOST_PCTS:
        return st.xp_boost_pct
    return max(200, min(300, int(st.xp_boost_mult or 2) * 100))


def settle_boost(st: GamificationState, now: dt.datetime) -> None:
    """Start queued segments back to back once the running one has ended."""
    st.xp_boost_queue = _clean_queue(st.xp_boost_queue)
    until = _parse_until(st.xp_boost_until)
    if until is None and st.xp_boost_queue:
        until = now
    while until is not None and until <= now and st.xp_boost_queue:
        seg = st.xp_boost_queue.pop(0)
        until += dt.timedelta(seconds=seg["seconds"])
        st.xp_boost_until, st.xp_boost_pct = until.isoformat(), seg["pct"]
        st.xp_boost_mult = seg["pct"] // 100


def active_boost_pct(st: GamificationState, now: dt.datetime) -> int:
    settle_boost(st, now)
    return boost_pct(st) if _boost_is_active(st.xp_boost_until, now) else 100


def grant_boost(st: GamificationState, pct: int, seconds: int, now: dt.datetime) -> None:
    """Add a timed boost without losing any earned duration."""
    if pct not in BOOST_PCTS or type(seconds) is not int or seconds <= 0:
        raise ValueError("Invalid XP booster duration or multiplier")
    settle_boost(st, now)
    until = _parse_until(st.xp_boost_until)
    start = now
    if until is not None and until > now:
        start = until
        pct = max(pct, boost_pct(st))
    for segment in st.xp_boost_queue:
        pct = max(pct, segment["pct"])
        seconds += segment["seconds"]
    st.xp_boost_queue = []
    st.xp_boost_until = (start + dt.timedelta(seconds=seconds)).isoformat()
    st.xp_boost_pct, st.xp_boost_mult = pct, pct // 100


# ---------------------------------------------------------------------------
# Crash-safe, concurrency-safe JSON persistence (shared with srs.py)
# ---------------------------------------------------------------------------

_log = logging.getLogger(__name__)


class CorruptStateError(RuntimeError):
    """A progress file held invalid JSON. It was moved aside (never overwritten) before raising."""

    def __init__(self, path: Path, quarantined: Path, cause: Exception):
        self.path = path
        self.quarantined = quarantined
        super().__init__(
            f"Progress file {path.name} was corrupt ({cause}); it was preserved as {quarantined.name}. "
            "Inspect or restore it, then retry."
        )


_PATH_LOCKS: dict[str, threading.RLock] = {}
_PATH_LOCKS_GUARD = threading.Lock()
_HELD = threading.local()


@contextlib.contextmanager
def locked_path(path: Path) -> Iterator[None]:
    """Hold a thread lock + an exclusive `fcntl.flock` on `<path>.lock` for a load-modify-save.

    Re-entrant within one thread (nested transactions on the same file don't deadlock)."""
    path = Path(path)
    key = str(path.resolve())
    with _PATH_LOCKS_GUARD:
        tlock = _PATH_LOCKS.setdefault(key, threading.RLock())
    with tlock:
        held: set[str] = getattr(_HELD, "paths", None) or set()
        _HELD.paths = held
        if key in held:
            yield
            return
        path.parent.mkdir(parents=True, exist_ok=True)
        held.add(key)
        try:
            with open(path.with_name(path.name + ".lock"), "a") as lf:
                fcntl.flock(lf, fcntl.LOCK_EX)
                try:
                    yield
                finally:
                    fcntl.flock(lf, fcntl.LOCK_UN)
        finally:
            held.discard(key)


def atomic_write_json(path: Path, data: Any) -> None:
    """Write JSON via a sibling temp file + fsync + os.replace (readers never see a torn file)."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=path.parent, prefix=f".{path.name}.", suffix=".tmp", delete=False)
    try:
        with tmp:
            json.dump(data, tmp, indent=2)
            tmp.flush()
            os.fsync(tmp.fileno())
        os.replace(tmp.name, path)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp.name)
        raise


def read_json_or_quarantine(path: Path) -> Any | None:
    """Return parsed JSON, None if the file is absent; quarantine + raise on corrupt JSON."""
    path = Path(path)
    if not path.exists():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, UnicodeDecodeError) as exc:
        quarantined = path.with_name(f"{path.name}.corrupt-{int(time.time())}")
        n = 1
        while quarantined.exists():
            quarantined = path.with_name(f"{path.name}.corrupt-{int(time.time())}-{n}")
            n += 1
        os.replace(path, quarantined)
        _log.error("Corrupt progress file %s quarantined as %s: %s", path, quarantined, exc)
        raise CorruptStateError(path, quarantined, exc) from exc


def _known_fields(cls, data: dict) -> dict:
    names = {f.name for f in fields(cls)}
    return {k: v for k, v in data.items() if k in names}


def _clean_practice_dates(dates: Any) -> list[str]:
    """Keep unique ISO dates only, sorted oldest first, capped at the last 365."""
    if not isinstance(dates, list):
        return []
    seen = {d for d in dates if isinstance(d, str) and _ISO_DATE_RE.match(d)}
    return sorted(seen)[-365:]


def load_gamification(path: Path = DEFAULT_GAMIFICATION_PATH) -> GamificationState:
    with locked_path(path):
        data = read_json_or_quarantine(path)
    if not isinstance(data, dict):
        return GamificationState()
    data.setdefault("daily_goal_claimed_date", data.get("daily_goal_reward_date", ""))
    state = GamificationState(**_known_fields(GamificationState, data))
    state.streak_freezes = max(0, min(MAX_STREAK_FREEZES, int(state.streak_freezes)))  # older saves allowed 5
    state.streak_frozen_dates = [d for d in state.streak_frozen_dates if isinstance(d, str) and _ISO_DATE_RE.match(d)][-30:]
    state.practice_dates = _clean_practice_dates(state.practice_dates)
    state.xp_boost_queue = _clean_queue(state.xp_boost_queue)
    if state.xp_boost_pct not in BOOST_PCTS:
        state.xp_boost_pct = 0
    return state


def save_gamification(state: GamificationState, path: Path = DEFAULT_GAMIFICATION_PATH) -> None:
    with locked_path(path):
        atomic_write_json(path, asdict(state))


@contextlib.contextmanager
def gamification_txn(path: Path = DEFAULT_GAMIFICATION_PATH) -> Iterator[GamificationState]:
    """Locked load -> mutate -> atomic save. Nothing is written if the body raises."""
    with locked_path(path):
        st = load_gamification(path)
        yield st
        save_gamification(st, path)


def level_info(xp: int) -> tuple[str, int, int, float]:
    """Return (level_name, current_floor, next_threshold, pct_0_to_100)."""
    cur_name, cur_floor = LEVELS[0][1], LEVELS[0][0]
    next_thresh = LEVELS[1][0]
    for idx, (thresh, name) in enumerate(LEVELS):
        if xp >= thresh:
            cur_name, cur_floor = name, thresh
            next_thresh = LEVELS[idx + 1][0] if idx + 1 < len(LEVELS) else thresh
    if next_thresh <= cur_floor:
        return cur_name, cur_floor, cur_floor, 100.0
    pct = min(100.0, max(0.0, 100.0 * (xp - cur_floor) / (next_thresh - cur_floor)))
    return cur_name, cur_floor, next_thresh, pct


def _play_chime(level_up: bool = False) -> None:
    """Play a subtle non-blocking macOS system sound if available."""
    if platform.system() != "Darwin":
        return
    sound = "/System/Library/Sounds/Hero.aiff" if level_up else "/System/Library/Sounds/Glass.aiff"
    if Path(sound).exists():
        try:
            subprocess.Popen(["afplay", "-v", "0.35", sound], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except OSError:
            pass


def record_miss(path: Path = DEFAULT_GAMIFICATION_PATH) -> None:
    """Reset combo gently on a missed attempt (keeps XP and streak intact!)."""
    with gamification_txn(path) as st:
        st.combo = 0


def activate_xp_boost(
    minutes: int = BOOST_MINUTES,
    mult: int = 2,
    path: Path = DEFAULT_GAMIFICATION_PATH,
    *,
    extend: bool = False,
) -> GamificationState:
    """Spend one stored token on a 2x (or 3x) boost; with extend, it joins a running boost."""
    if type(minutes) is not int or minutes <= 0 or type(mult) is not int or not 2 <= mult <= 3:
        raise ValueError("Invalid XP booster duration or multiplier")
    with gamification_txn(path) as st:
        now = dt.datetime.now(dt.timezone.utc)
        settle_boost(st, now)
        if _boost_is_active(st.xp_boost_until, now) and not extend:
            raise ValueError("An XP booster is already active")
        if st.xp_boost_tokens < 1:
            raise ValueError("No XP booster tokens available")
        grant_boost(st, mult * 100, minutes * 60, now)
        st.xp_boost_tokens -= 1
        st.badge_boost_uses += 1
    return st


def buy_shop_item(item_id: str, path: Path = DEFAULT_GAMIFICATION_PATH) -> GamificationState:
    item = SHOP_ITEMS.get(item_id)
    if item is None:
        raise ValueError("Unknown shop item")

    with gamification_txn(path) as st:
        cost = item["cost"]
        if st.gems < cost:
            raise ValueError("Insufficient gems")
        if item_id == "streak_freeze":
            if st.streak_freezes >= MAX_STREAK_FREEZES:
                raise ValueError("Streak freeze stock is full")
            st.streak_freezes += 1
        else:
            rewards = rewards_info(st.xp, st.unlocked_cosmetics)
            key = "unlocked_effects" if item_id.startswith("effect_") else "unlocked_accessories"
            if item_id.removeprefix("effect_") in rewards[key]:
                raise ValueError("Cosmetic is already unlocked")
            st.unlocked_cosmetics.append(item_id)
        st.gems -= cost
    return st


# Lesson chests: a once-per-lesson surprise. Mostly gems, sometimes more, rarely a Boost or a Streak Freeze.
# The odds live here and in app.js (LESSON_CHEST_TABLE); keep them identical.
LESSON_CHEST_TABLE: tuple[tuple[float, str, int], ...] = (
    (0.68, "gems", 5),
    (0.24, "gems", 10),
    (0.04, "gems", 40),
    (0.025, "boost", 1),
    (0.015, "freeze", 1),
)


def roll_lesson_chest(roll: float, st: GamificationState) -> dict:
    """Map a uniform roll in [0, 1) to a reward; full stocks fall back to 10 gems."""
    edge = 0.0
    kind, amount = LESSON_CHEST_TABLE[-1][1:]
    for chance, k, a in LESSON_CHEST_TABLE:
        edge += chance
        if roll < edge:
            kind, amount = k, a
            break
    if kind == "freeze" and st.streak_freezes >= MAX_STREAK_FREEZES:
        kind, amount = "gems", 10
    if kind == "boost" and st.xp_boost_tokens >= MAX_BOOST_TOKENS:
        kind, amount = "gems", 10
    return {"kind": kind, "amount": amount}


def open_lesson_chest(lesson_id: str, path: Path = DEFAULT_GAMIFICATION_PATH, roll: float | None = None) -> tuple[GamificationState, dict]:
    import random

    event = f"chest-{lesson_id}"
    with gamification_txn(path) as st:
        if event in st.completed_events:
            raise ValueError("This lesson's chest is already open")
        reward = roll_lesson_chest(random.random() if roll is None else roll, st)
        if reward["kind"] == "gems":
            st.gems += reward["amount"]
        elif reward["kind"] == "boost":
            grant_boost(st, 200, BOOST_SECONDS, dt.datetime.now(dt.timezone.utc))
            st.badge_boost_uses += 1
        else:
            st.streak_freezes += 1
        st.completed_events.append(event)
    return st, reward


# Daily quests: Bronze, Silver and Gold run at once and each pays an automatic 15-minute boost
# once per day. Each day the three tiers measure three DIFFERENT kinds of work drawn from a pool
# that is recorded reliably on both the local and the cloud path (the cloud counts its reward
# ledger rows, migration 0023): new lesson steps, passing card reviews, lessons finished,
# finished lessons replayed and XP earned today. The trio is deterministic per learner and day,
# ordered by ascending difficulty (Bronze the easiest, Gold the hardest), never repeats two days
# in a row, and its targets scale with the day's XP goal tier. A day that already started under an
# older definition keeps that definition until it ends (grandfathering): quest_schema 1 is the
# live baseline's pooled "wins", quest_schema 2 migration 0013's fixed per-kind quests. No quest
# ever depends on a focus sprint. app.js (questKindTrio, QUEST_KIND_*) and SQL (reward_quest_kinds,
# reward_quest_target) mirror these definitions; keep the three in step.
QUEST_SCHEMA = 3
QUEST_KINDS: tuple[str, ...] = ("steps", "reviews", "lessons", "replays", "xp")
_QUEST_KIND_COMBOS: tuple[tuple[int, int, int], ...] = (
    (0, 1, 2), (0, 1, 3), (0, 1, 4), (0, 2, 3), (0, 2, 4), (0, 3, 4),
    (1, 2, 3), (1, 2, 4), (1, 3, 4), (2, 3, 4),
)
QUEST_TIERS: tuple[dict, ...] = (
    {"id": "bronze", "label": "Bronze", "pct": 150},
    {"id": "silver", "label": "Silver", "pct": 200},
    {"id": "gold", "label": "Gold", "pct": 300},
)
# The title IS the description: one short line, no second line.
QUEST_KIND_TITLES: dict[str, str] = {
    "steps": "Finish {n} new lesson step{s}",
    "reviews": "Pass {n} Anki card{s}",
    "lessons": "Finish {n} lesson{s}",
    "replays": "Replay {n} finished lesson{s}",
    "xp": "Earn {n} XP today",
}
QUEST_KIND_TARGETS: dict[str, dict[int, int]] = {
    "steps": {50: 2, 100: 3, 150: 4},
    "reviews": {50: 3, 100: 5, 150: 7},
    "lessons": {50: 1, 100: 1, 150: 2},
    "replays": {50: 1, 100: 1, 150: 2},
    "xp": {50: 50, 100: 100, 150: 150},
}
# The pooled "wins" quests of the live baseline (schema 1), kept so a wallet from that
# definition finishes its day under the old rules.
LEGACY_QUEST_TARGETS: dict[int, tuple[int, int, int]] = {50: (3, 6, 10), 100: (4, 8, 14), 150: (5, 10, 18)}
# Migration 0013's fixed per-kind quests with migration 0021's copy (schema 2).
LEGACY_QUEST_TIERS: tuple[dict, ...] = (
    {"id": "bronze", "label": "Bronze", "pct": 150, "metric": "steps", "title": "First Steps",
     "description": "Finish {n} new lesson steps: read, answer or code."},
    {"id": "silver", "label": "Silver", "pct": 200, "metric": "reviews", "title": "Memory Check",
     "description": "Review cards and rate Good or Easy on {n} of them. Cards you rate Again don't count."},
    {"id": "gold", "label": "Gold", "pct": 300, "metric": "sprints", "title": "Deep Focus",
     "description": "Start a focus sprint and claim it when the timer ends."},
)
LEGACY_QUEST_KIND_TARGETS: dict[int, tuple[int, int, int]] = {50: (2, 3, 1), 100: (3, 5, 2), 150: (4, 7, 2)}
QUEST_WIN_PREFIXES = ("step-", "srs-", "sprint-")

QUEST_SEED = "local-studio"  # the local wallet has one learner; the cloud seeds with the account id


def _goal_tier(daily_goal: int) -> int:
    return 150 if daily_goal >= 150 else 100 if daily_goal >= 100 else 50


def _fnv1a(text: str) -> int:
    h = 0x811C9DC5
    for ch in text:
        h = ((h ^ ord(ch)) * 0x01000193) & 0xFFFFFFFF
    return h


def quest_kind_trio(seed: str, today_s: str) -> tuple[str, str, str]:
    """The day's three kinds: deterministic per learner and day, never the same trio two days
    in a row (a colliding draw takes the next combination), in ascending difficulty order."""
    idx = _fnv1a(f"{seed}|{today_s}") % len(_QUEST_KIND_COMBOS)
    yesterday = (dt.date.fromisoformat(today_s) - dt.timedelta(days=1)).isoformat()
    prev = _fnv1a(f"{seed}|{yesterday}") % len(_QUEST_KIND_COMBOS)
    if idx == prev:
        idx = (idx + 1) % len(_QUEST_KIND_COMBOS)
    return tuple(QUEST_KINDS[i] for i in _QUEST_KIND_COMBOS[idx])  # type: ignore[return-value]


def quest_title(kind: str, target: int) -> str:
    return QUEST_KIND_TITLES[kind].replace("{s}", "" if target == 1 else "s").replace("{n}", str(target))


def _quest_kind_target(kind: str, daily_goal: int) -> int:
    return QUEST_KIND_TARGETS[kind][_goal_tier(daily_goal)]


def quest_goal_for_today(st: GamificationState, today_s: str) -> int:
    return st.daily_goal if st.daily_xp_date == today_s else daily_goal_for_xp(st.xp)


def _quest_schema(st: GamificationState) -> int:
    return st.quest_schema or 1


def _grandfathered_quest_day(st: GamificationState, today_s: str) -> bool:
    schema = _quest_schema(st)
    return (schema == 1 and st.quest_wins_date == today_s) or (schema == 2 and st.quest_counts_date == today_s)


def _quest_counts(st: GamificationState, today_s: str, schema: int) -> dict[str, int]:
    """Today's counters under the day's definition. The xp kind reads the daily XP directly."""
    if schema == 1:
        return {"wins": st.quest_wins if st.quest_wins_date == today_s else 0}
    counts = {"steps": 0, "reviews": 0, "lessons": 0, "replays": 0, "sprints": 0}
    if st.quest_counts_date == today_s:
        counts.update(steps=st.quest_steps, reviews=st.quest_reviews, lessons=st.quest_lessons,
                      replays=st.quest_replays, sprints=st.quest_sprints)
    counts["xp"] = st.daily_xp if st.daily_xp_date == today_s else 0
    return counts


def _quest_day(st: GamificationState, today_s: str) -> tuple[int, list[dict], dict[str, int]]:
    """The day's definition: (schema, tiers with their metric/title/target, counts)."""
    goal = quest_goal_for_today(st, today_s)
    if _grandfathered_quest_day(st, today_s) and _quest_schema(st) == 1:
        tiers = [{**tier, "metric": "wins", "target": target, "title": quest_title_legacy(target),
                  "description": quest_title_legacy(target)}
                 for tier, target in zip(QUEST_TIERS, LEGACY_QUEST_TARGETS[_goal_tier(goal)])]
        return 1, tiers, _quest_counts(st, today_s, 1)
    if _grandfathered_quest_day(st, today_s) and _quest_schema(st) == 2:
        targets = LEGACY_QUEST_KIND_TARGETS[_goal_tier(goal)]
        tiers = [{**tier, "target": target, "description": quest_description(tier, target)}
                 for tier, target in zip(LEGACY_QUEST_TIERS, targets)]
        return 2, tiers, _quest_counts(st, today_s, 2)
    kinds = quest_kind_trio(QUEST_SEED, today_s)
    tiers = [{**tier, "metric": kind, "target": _quest_kind_target(kind, goal),
              "title": quest_title(kind, _quest_kind_target(kind, goal)),
              "description": quest_title(kind, _quest_kind_target(kind, goal))}
             for tier, kind in zip(QUEST_TIERS, kinds)]
    return QUEST_SCHEMA, tiers, _quest_counts(st, today_s, QUEST_SCHEMA)


def quest_title_legacy(target: int) -> str:
    """The pooled quest's one line, for a schema-1 day that is still running."""
    return "Earn wins today: finish steps or pass cards"


def quest_description(tier: dict, target: int) -> str:
    """Format a schema-2 tier's description template for a concrete target (migration 0021 copy)."""
    return tier["description"].replace("{s}", "" if target == 1 else "s").replace("{n}", str(target))


def daily_quests(st: GamificationState, today_s: str) -> list[dict]:
    """Today's three quests for display: kind of work, target, progress and whether each was won."""
    _, tiers, counts = _quest_day(st, today_s)
    return [
        {**tier, "progress": min(counts[tier["metric"]], tier["target"]),
         "won": f"{today_s}:{tier['id']}" in st.quest_tiers_won, "minutes": BOOST_MINUTES}
        for tier in tiers
    ]


def _begin_quest_day(st: GamificationState, today_s: str) -> int:
    """The schema the day counts under: a grandfathered day keeps its older definition, a fresh
    day moves to the rotation and resets the per-kind counters."""
    if _grandfathered_quest_day(st, today_s):
        return _quest_schema(st)
    st.quest_schema = QUEST_SCHEMA
    if st.quest_counts_date != today_s:
        st.quest_counts_date = today_s
        st.quest_steps = st.quest_reviews = st.quest_lessons = st.quest_replays = st.quest_sprints = 0
    return QUEST_SCHEMA


def _bump_quest_counter(st: GamificationState, today_s: str, metric: str, amount: int = 1) -> None:
    if st.quest_counts_date != today_s:
        st.quest_counts_date = today_s
        st.quest_steps = st.quest_reviews = st.quest_lessons = st.quest_replays = st.quest_sprints = 0
    setattr(st, f"quest_{metric}", getattr(st, f"quest_{metric}") + amount)


def _settle_quest_tiers(st: GamificationState, today_s: str, now: dt.datetime) -> list[str]:
    """Pay every tier today's definition counts as reached and not yet paid (once per day)."""
    _, tiers, counts = _quest_day(st, today_s)
    won = []
    for tier in tiers:
        key = f"{today_s}:{tier['id']}"
        if counts[tier["metric"]] >= tier["target"] and key not in st.quest_tiers_won:
            st.quest_tiers_won.append(key)
            grant_boost(st, tier["pct"], BOOST_SECONDS, now)
            won.append(tier["id"])
    # Keep a week of markers: enough for any retry, small enough to stay bounded.
    cutoff = (dt.date.fromisoformat(today_s) - dt.timedelta(days=7)).isoformat()
    st.quest_tiers_won = [k for k in st.quest_tiers_won if k[:10] >= cutoff]
    return won


def _count_quest_event(st: GamificationState, today_s: str, now: dt.datetime,
                       event_id: str | None, lessons: tuple[tuple[str, tuple[str, ...]], ...] = ()) -> list[str]:
    """Count one award event (and the lessons it finished) toward today's quests, then pay every
    tier it completes. The xp kind needs no counter: it reads the day's daily_xp directly."""
    schema = _begin_quest_day(st, today_s)
    metric = None
    if event_id is not None:
        if event_id.startswith("step-"):
            metric = "steps"
        elif event_id.startswith("srs-"):
            metric = "reviews"
        elif event_id.startswith("sprint-"):
            metric = "sprints"
    if schema == 1:
        if metric is not None:
            if st.quest_wins_date != today_s:
                st.quest_wins_date, st.quest_wins = today_s, 0
            st.quest_wins += 1
    else:
        counted = ("steps", "reviews") if schema == QUEST_SCHEMA else ("steps", "reviews", "sprints")
        if metric in counted:
            _bump_quest_counter(st, today_s, metric)
        finished = 0
        events = set(st.completed_events)
        for _lesson_id, step_ids in lessons:
            if all(f"step-{sid}" in events or f"skip-{sid}" in events for sid in step_ids):
                finished += 1
        if schema == QUEST_SCHEMA and finished:
            _bump_quest_counter(st, today_s, "lessons", finished)
    return _settle_quest_tiers(st, today_s, now)


def _count_quest_replay(st: GamificationState, today_s: str, now: dt.datetime) -> list[str]:
    """Count one finished-lesson replay toward today's quests, then pay every tier it completes."""
    _begin_quest_day(st, today_s)
    _bump_quest_counter(st, today_s, "replays")
    return _settle_quest_tiers(st, today_s, now)


def record_skip(step_id: str, lessons: tuple[tuple[str, tuple[str, ...]], ...] = (),
                path: Path = DEFAULT_GAMIFICATION_PATH) -> GamificationState:
    """Save a skip marker. A skip pays nothing, but a lesson it finishes still counts toward
    today's quests, exactly like the cloud's record_code_skip writes its lesson rows."""
    with gamification_txn(path) as st:
        events = st.completed_events
        if f"step-{step_id}" not in events and f"skip-{step_id}" not in events:
            events.append(f"skip-{step_id}")
        finished = [lesson for lesson, step_ids in lessons
                    if all(f"step-{sid}" in events or f"skip-{sid}" in events for sid in step_ids)]
        if finished:
            today_s = dt.date.today().isoformat()
            _begin_quest_day(st, today_s)
            _bump_quest_counter(st, today_s, "lessons", len(finished))
            _settle_quest_tiers(st, today_s, dt.datetime.now(dt.timezone.utc))
    return st


def record_quest_progress(kind: str, amount: int = 1, path: Path = DEFAULT_GAMIFICATION_PATH, today: dt.date | None = None) -> tuple[GamificationState, bool]:
    """Legacy endpoint: quests are now counted by award_xp, so this only reads the state."""
    return load_gamification(path), False


ACHIEVEMENT_XP = ACHIEVEMENT_GEMS  # legacy name kept for imports


def claim_achievement_gems(achievement_id: str, path: Path = DEFAULT_GAMIFICATION_PATH) -> tuple[GamificationState, int]:
    """Pay an achievement's gems once; returns (state, gems paid now)."""
    gems = ACHIEVEMENT_GEMS.get(achievement_id)
    if gems is None:
        raise KeyError(achievement_id)
    claimed_tiers = (achievement_id, *_ACHIEVEMENT_HIGHER[achievement_id])
    with gamification_txn(path) as st:
        if any(f"ach-{tier}" in st.completed_events for tier in claimed_tiers):
            return st, 0
        st.completed_events.append(f"ach-{achievement_id}")
        st.gems += gems
    return st, gems


def _claim_daily_goal(st: GamificationState, today_s: str) -> bool:
    if st.daily_xp_date != today_s or st.daily_xp < st.daily_goal or st.daily_goal_claimed_date == today_s:
        return False
    st.gems += daily_goal_gems(st.daily_goal)
    st.daily_goal_claimed_date = today_s
    return True


def _start_day(st: GamificationState, today: dt.date) -> bool:
    """Day bookkeeping before any award: streak (spending freezes for missed days), weekly and daily
    rollover. Returns True when a freeze saved the streak."""
    today_s = today.isoformat()
    streak_saved_on_ice = False
    if st.last_active_date != today_s:
        try:
            prev = dt.date.fromisoformat(st.last_active_date)
            gap = (today - prev).days
        except ValueError:
            gap = 0
        if gap == 1:
            st.streak_days += 1
        elif 2 <= gap <= st.streak_freezes + 1:
            missed = gap - 1
            st.streak_freezes -= missed
            st.streak_frozen_dates.extend(
                (prev + dt.timedelta(days=days)).isoformat()
                for days in range(1, missed + 1)
            )
            st.streak_frozen_dates = st.streak_frozen_dates[-30:]
            st.streak_days += 1
            streak_saved_on_ice = True
        else:
            st.streak_days = 1
        st.last_active_date = today_s
        st.practice_dates = _clean_practice_dates([*st.practice_dates, today_s])
        if st.streak_days in _STREAK_MILESTONES:
            st.streak_freezes = min(MAX_STREAK_FREEZES, st.streak_freezes + 1)

    monday = week_start(today)
    if st.weekly_xp_reset_date != monday:
        st.weekly_xp = 0
        st.weekly_xp_reset_date = monday
    if st.daily_xp_date != today_s:
        st.daily_xp = 0
        st.daily_xp_date = today_s
        st.daily_goal = daily_goal_for_xp(st.xp)
    return streak_saved_on_ice


def award_xp(
    event_id: str,
    xp: int = 20,
    play_sound: bool = True,
    path: Path = DEFAULT_GAMIFICATION_PATH,
    *,
    allow_boost: bool = True,
    unit: tuple[str, tuple[str, ...]] | None = None,
    lessons: tuple[tuple[str, tuple[str, ...]], ...] = (),
) -> dict:
    """Award XP for a unique micro-win, update daily streak & combo, and detect level-ups."""
    with gamification_txn(path) as st:
        today = dt.date.today()
        today_s = today.isoformat()
        streak_saved_on_ice = _start_day(st, today)

        old_lvl = level_info(st.xp)[0]
        first_time = event_id not in st.completed_events
        gained = 0
        boost = 100
        quests_won: list[str] = []
        st.combo += 1
        now = dt.datetime.now(dt.timezone.utc)
        if first_time:
            bonus = 5 if st.combo >= 3 else 0
            boost = active_boost_pct(st, now) if allow_boost else 100
            gained = boosted_xp(xp + bonus, boost)
            st.xp += gained
            st.weekly_xp += gained
            st.daily_xp += gained
            st.gems += GEMS_PER_WIN
            st.completed_events.append(event_id)
            # Steps and passing reviews feed their own kind; every award moves the day's XP. The
            # lessons this step finished count too (the server's count replaces any projection).
            quests_won = _count_quest_event(st, today_s, now, event_id, lessons)

        unit_token = False
        if first_time and unit:
            unit_id, steps = unit
            marker = f"unit-{unit_id}"
            completed = set(st.completed_events)
            if marker not in completed and all(f"step-{step_id}" in completed for step_id in steps):
                st.completed_events.append(marker)
                grant_boost(st, 200, BOOST_SECONDS, now)
                st.badge_boost_uses += 1
                unit_token = True

        daily_goal_reached = _claim_daily_goal(st, today_s)
        new_lvl, _, next_t, pct = level_info(st.xp)
        leveled_up = new_lvl != old_lvl

    if play_sound and st.sound_enabled and (first_time or leveled_up):
        _play_chime(level_up=leveled_up)

    return {
        "gained": gained,
        "xp": st.xp,
        "level": new_lvl,
        "next_threshold": next_t,
        "pct": pct,
        "streak_days": st.streak_days,
        "combo": st.combo,
        "leveled_up": leveled_up,
        "first_time": first_time,
        "streak_saved_on_ice": streak_saved_on_ice,
        "daily_goal_reached": daily_goal_reached,
        "daily_goal_gems": daily_goal_gems(st.daily_goal) if daily_goal_reached else 0,
        "unit_token": unit_token,
        "mult": boost / 100,
        "boosted": gained > 0 and boost > 100,
        "quests_won": quests_won,
    }


# Finishing a fully passed lesson again pays a small flat amount, once per lesson per day: no boost, no
# combo bonus, no per-award gem, and never a quest win. The daily-goal reward still pays if these XP
# reach the goal. app.js (REPLAY_XP) and SQL (reward_replay_xp, migration 0012) mirror it.
REPLAY_XP = 5


def award_replay_xp(lesson_id: str, path: Path = DEFAULT_GAMIFICATION_PATH) -> dict:
    """Pay REPLAY_XP for finishing `lesson_id` (canonical id) again, at most once per local day."""
    with gamification_txn(path) as st:
        today = dt.date.today()
        today_s = today.isoformat()
        if st.replay_date != today_s:
            st.replay_date, st.replay_lessons = today_s, []
        old_lvl = level_info(st.xp)[0]
        status = "duplicate" if lesson_id in st.replay_lessons else "ok"
        streak_saved_on_ice = False
        gained = 0
        quests_won: list[str] = []
        if status == "ok":
            streak_saved_on_ice = _start_day(st, today)
            gained = REPLAY_XP
            st.xp += gained
            st.weekly_xp += gained
            st.daily_xp += gained
            st.replay_lessons.append(lesson_id)
            quests_won = _count_quest_replay(st, today_s, dt.datetime.now(dt.timezone.utc))
        daily_goal_reached = status == "ok" and _claim_daily_goal(st, today_s)
        new_lvl, _, next_t, pct = level_info(st.xp)
    return {
        "status": status,
        "gained": gained,
        "xp": st.xp,
        "level": new_lvl,
        "next_threshold": next_t,
        "pct": pct,
        "streak_days": st.streak_days,
        "leveled_up": new_lvl != old_lvl,
        "streak_saved_on_ice": streak_saved_on_ice,
        "daily_goal_reached": daily_goal_reached,
        "daily_goal_gems": daily_goal_gems(st.daily_goal) if daily_goal_reached else 0,
        "mult": 1.0,
        "boosted": False,
        "quests_won": quests_won,
    }


def celebrate(event_id: str, title: str, xp: int = 35, play_sound: bool = True, path: Path = DEFAULT_GAMIFICATION_PATH) -> None:
    """Display a punchy micro-win banner when a coding exercise or checkpoint passes!"""
    res = award_xp(event_id=event_id, xp=xp, play_sound=play_sound, path=path)
    xp_badge = f"+{res['gained']} XP" if res["gained"] > 0 else "Completed ✓"
    combo_badge = f" · 🔥 {res['combo']}x Combo" if res["combo"] >= 2 else ""
    lvl_banner = f"<div style='margin-top:6px; font-weight:800; color:#7C3AED;'>🎉 LEVEL UP! Welcome to {html.escape(res['level'])}!</div>" if res["leveled_up"] else ""
    card = f"""
    <div style="
        background: linear-gradient(135deg, #ECFDF5 0%, #EEF2FF 100%);
        border: 1.5px solid #10B981;
        border-radius: 12px;
        padding: 12px 16px;
        margin: 10px 0;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
        color: #0F172A;
    ">
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
        <div style="font-size:15px; font-weight:700; color:#065F46;">✅ {html.escape(title)}</div>
        <div style="font-size:13px; font-weight:800; color:#4F46E5; background:#FFFFFF; padding:4px 10px; border-radius:999px; border:1px solid #C7D2FE;">
          {xp_badge}{combo_badge} · {res['xp']} XP total
        </div>
      </div>
      <div style="margin-top:8px; background:#E2E8F0; height:8px; border-radius:999px; overflow:hidden;">
        <div style="width:{res['pct']:.1f}%; background:linear-gradient(90deg, #4F46E5, #10B981); height:100%;"></div>
      </div>
      <div style="font-size:12px; color:#475569; margin-top:4px;">
        <b>{html.escape(res['level'])}</b> · 🔥 {res['streak_days']}-day streak · Next rank at {res['next_threshold']} XP
      </div>
      {lvl_banner}
    </div>
    """
    display(HTML(card))


def xp_banner_widget(path: Path = DEFAULT_GAMIFICATION_PATH) -> widgets.VBox:
    """Compact Duolingo-style XP, level, streak & sound-toggle header for the Dashboard."""
    st = load_gamification(path)
    lvl, _, next_t, pct = level_info(st.xp)

    banner = widgets.HTML(
        f"""
        <div style="
            background: linear-gradient(135deg, #EEF2FF 0%, #F0FDF4 100%);
            border: 1.5px solid #C7D2FE;
            border-radius: 12px;
            padding: 14px 18px;
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
        ">
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
            <div style="font-size:17px; font-weight:800; color:#1E1B4B;">🏆 {html.escape(lvl)}</div>
            <div style="font-size:14px; font-weight:700; color:#4F46E5;">
              ⚡ {st.xp} XP &nbsp;·&nbsp; 🔥 {effective_streak_days(st)}-day streak &nbsp;·&nbsp; ✓ {len(st.completed_events)} wins
            </div>
          </div>
          <div style="margin-top:10px; background:#E2E8F0; height:10px; border-radius:999px; overflow:hidden;">
            <div style="width:{pct:.1f}%; background:linear-gradient(90deg, #4F46E5, #10B981); height:100%;"></div>
          </div>
          <div style="font-size:12px; color:#475569; margin-top:5px;">
            Progress toward next rank ({next_t} XP) · Tip: aim for just <b>one 15-minute sprint</b> today!
          </div>
        </div>
        """
    )
    sound_chk = widgets.Checkbox(value=st.sound_enabled, description="Subtle win chime sound (macOS)", indent=False)

    def _toggle(change):
        with gamification_txn(path) as cur:
            cur.sound_enabled = bool(change["new"])

    sound_chk.observe(_toggle, names="value")
    box = widgets.VBox([banner, sound_chk])
    display(box)
    return box


def sprint_timer_widget(default_minutes: int = 15, path: Path = DEFAULT_GAMIFICATION_PATH) -> widgets.VBox:
    """Low-friction Focus Sprint widget to beat startup resistance."""
    mins = widgets.Dropdown(options=[("10 min (Easy Start)", 10), ("15 min (Sweet Spot)", 15), ("25 min (Deep Block)", 25)], value=default_minutes, description="Sprint:")
    start_btn = widgets.Button(description="Start Focus Sprint", button_style="primary", layout=widgets.Layout(width="160px"))
    done_btn = widgets.Button(description="Claim +25 XP Sprint Win!", button_style="success", layout=widgets.Layout(width="190px"), disabled=True)
    status = widgets.HTML("<div style='font-size:13px; color:#475569; margin-top:6px;'>Rule: commit to ONLY 10–15 minutes. Stopping when the timer ends is a win!</div>")

    sprint_state = {"id": None}

    def _on_start(_):
        now = dt.datetime.now()
        end = now + dt.timedelta(minutes=int(mins.value))
        sprint_state["id"] = f"sprint-{now.strftime('%Y%m%d-%H%M')}"
        done_btn.disabled = False
        status.value = (
            f"<div style='margin-top:8px; padding:10px 12px; background:#EEF2FF; border-left:4px solid #4F46E5; border-radius:6px;'>"
            f"⏱️ <b>Sprint started!</b> Focus until <b>{end.strftime('%H:%M')}</b> ({mins.value} min), then click <b>Claim +25 XP</b>!</div>"
        )

    def _on_done(_):
        if sprint_state["id"]:
            res = award_xp(sprint_state["id"], xp=25, play_sound=True, path=path)
            done_btn.disabled = True
            status.value = (
                f"<div style='margin-top:8px; padding:10px 12px; background:#ECFDF5; border-left:4px solid #10B981; border-radius:6px; color:#065F46;'>"
                f"🎉 <b>Sprint complete (+{res['gained']} XP)!</b> Total: {res['xp']} XP ({html.escape(res['level'])}). Take a 3-min break or keep rolling!</div>"
            )

    start_btn.on_click(_on_start)
    done_btn.on_click(_on_done)
    box = widgets.VBox(
        [widgets.HTML("<div style='font-weight:700; font-size:15px; color:#0F172A;'>⏱️ Beat Procrastination: Micro-Sprint Launcher</div>"), widgets.HBox([mins, start_btn, done_btn]), status],
        layout=widgets.Layout(border="1.5px solid #BAE6FD", padding="14px", margin="12px 0", border_radius="10px"),
    )
    display(box)
    return box
