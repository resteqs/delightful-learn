"""Export the course as a decoupled JSON bundle and seed it into Supabase.

The static GitHub Pages frontend has no Python backend, so it cannot run the PyTorch labs or read
``curriculum.py``. This module packs everything it needs into one JSON document that lives in
``public.courses.content``:

    {
      "schema_version": 1,
      "meta": {"slug", "title", "description", "generated_at"},
      "districts": [...],      # course_lib.curriculum.DISTRICTS
      "cards": [...],          # course_lib.srs.CARD_BANK
      "lab_snapshots": {...}   # deterministic default outputs of the 5 interactive labs
    }

CLI (``uv run rl-course-seed``):
    --out-json PATH   write the bundle
    --out-sql PATH    write idempotent seed SQL (upsert on slug)
    --push            apply the seed SQL (psql with $SUPABASE_DB_URL / $DATABASE_URL,
                      else ``supabase db query --remote -f``); prints the SQL if neither is available
"""

from __future__ import annotations

import argparse
import dataclasses
import datetime as dt
import json
import math
import os
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Callable

from courses.slopoly_rl_ppo import SLUG as COURSE_SLUG

SCHEMA_VERSION = 1
COURSE_TITLE = "Reinforcement Learning & PPO"
COURSE_DESCRIPTION = (
    "Master Reinforcement Learning from first principles to PPO. Bite-sized interactive lessons, "
    "hands-on visualizers, Python coding labs, and built-in flashcards."
)

PPO_BUGS = (
    "bug_same_logp",
    "bug_flipped_entropy",
    "bug_zero_trunc_bootstrap",
    "bug_no_mask_recompute",
)

INVITE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
_INVITE_RE = re.compile(r"^[A-Z2-9]{6,8}$")
_SLUG_RE = re.compile(r"^[a-z0-9-]{2,64}$")


# -----------------------------------------------------------------------------
# JSON helpers
# -----------------------------------------------------------------------------

def _to_jsonable(obj: Any) -> Any:
    """Recursively convert numpy / torch / dataclass values into plain JSON types."""
    if obj is None or isinstance(obj, (bool, str)):
        return obj
    if isinstance(obj, int):
        return obj
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if dataclasses.is_dataclass(obj) and not isinstance(obj, type):
        return _to_jsonable(dataclasses.asdict(obj))
    if isinstance(obj, dict):
        return {str(k): _to_jsonable(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple, set, frozenset)):
        return [_to_jsonable(v) for v in obj]
    # numpy / torch without importing them eagerly
    if hasattr(obj, "tolist"):
        return _to_jsonable(obj.tolist())
    if hasattr(obj, "item"):
        try:
            return _to_jsonable(obj.item())
        except (TypeError, ValueError):
            pass
    return str(obj)


# -----------------------------------------------------------------------------
# Lab snapshots
# -----------------------------------------------------------------------------

def _seed_everything(seed: int = 0) -> None:
    """Make lab runs reproducible even where a lab does not seed torch itself."""
    try:
        import random

        import numpy as np
        import torch

        random.seed(seed)
        np.random.seed(seed)
        torch.manual_seed(seed)
        torch.use_deterministic_algorithms(True, warn_only=True)
    except Exception:
        pass


def _load_lab_runner() -> Callable[[str, dict], dict] | None:
    """Return a callable ``(lab_type, params) -> result`` backed by studio_server.run_lab."""
    try:
        from course_lib.studio_server import LabReq, run_lab
    except Exception as exc:  # torch/fastapi missing, or module invoked standalone
        print(f"[course_export] labs unavailable ({type(exc).__name__}: {exc}); "
              "lab_snapshots will be empty", file=sys.stderr)
        return None

    def _run(lab_type: str, params: dict) -> dict:
        _seed_everything(0)
        return run_lab(LabReq(lab_type=lab_type, params=params))

    return _run


def build_lab_snapshots(verbose: bool = False) -> dict:
    """Run every interactive lab once with its default parameters.

    Returns ``{lab_key: {"lab_type", "params", "result"}}``; a lab that fails gets an ``"error"``
    entry instead of ``"result"`` so one broken lab never blocks the export.
    """
    runner = _load_lab_runner()
    if runner is None:
        return {}

    jobs: list[tuple[str, str, dict]] = [
        ("gridworld", "gridworld", {}),
        ("probes_4_5", "probes_4_5", {}),
        ("ppo_epoch_drift", "ppo_epoch_drift", {}),
        *[(f"ppo_bug_lab:{bug}", "ppo_bug_lab", {"bug": bug}) for bug in PPO_BUGS],
        ("rent_race", "rent_race", {}),
    ]

    snapshots: dict[str, dict] = {}
    for key, lab_type, params in jobs:
        t0 = time.perf_counter()
        entry: dict[str, Any] = {"lab_type": lab_type, "params": params}
        try:
            entry["result"] = _to_jsonable(runner(lab_type, params))
        except Exception as exc:
            entry["error"] = f"{type(exc).__name__}: {exc}"
            print(f"[course_export] lab {key} failed: {entry['error']}", file=sys.stderr)
        if verbose:
            print(f"[course_export] lab {key}: {time.perf_counter() - t0:.1f}s", file=sys.stderr)
        snapshots[key] = entry
    return snapshots


# -----------------------------------------------------------------------------
# Bundle
# -----------------------------------------------------------------------------

def _load_districts() -> list[dict]:
    from course_lib.curriculum import DISTRICTS

    return _to_jsonable(DISTRICTS)


def _load_cards() -> list[dict]:
    from course_lib.curriculum import card_unlock_step_ids
    from course_lib.srs import CARD_BANK

    # Each card carries the steps of the lesson that teaches it, so the browser unlocks it with that lesson.
    return [{**_to_jsonable(card), "lesson_step_ids": card_unlock_step_ids(card.card_id)} for card in CARD_BANK]


BROWSER_CHALLENGE_IDS = ("m0_returns", "m3_gae", "m8_set_encoder")


def _load_browser_checks() -> dict[str, list[dict[str, str]]]:
    """Export pure-NumPy challenge checks for authenticated Pyodide execution."""
    try:
        from course_lib.studio_server import CHALLENGE_TESTS, _split_checks
    except Exception as exc:
        print(f"[course_export] browser_checks unavailable ({type(exc).__name__}: {exc})", file=sys.stderr)
        return {}
    out: dict[str, list[dict[str, str]]] = {}
    for cid in BROWSER_CHALLENGE_IDS:
        if cid in CHALLENGE_TESTS:
            out[cid] = [{"name": name, "code": code} for name, code in _split_checks(CHALLENGE_TESTS[cid][0])]
    return out


def build_course_bundle(include_labs: bool = True, verbose: bool = False) -> dict:
    """Build the JSON-serializable course bundle stored in ``public.courses.content``."""
    bundle = {
        "schema_version": SCHEMA_VERSION,
        "meta": {
            "slug": COURSE_SLUG,
            "title": COURSE_TITLE,
            "description": COURSE_DESCRIPTION,
            "generated_at": dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat(),
        },
        "districts": _load_districts(),
        "cards": _load_cards(),
        "lab_snapshots": build_lab_snapshots(verbose=verbose) if include_labs else {},
        "browser_checks": _load_browser_checks(),
    }
    # Fail fast if anything slipped through that JSON (and therefore jsonb) cannot hold.
    json.dumps(bundle, allow_nan=False)
    return bundle


# -----------------------------------------------------------------------------
# Seed SQL
# -----------------------------------------------------------------------------

def generate_invite_code(length: int = 6) -> str:
    return "".join(secrets.choice(INVITE_ALPHABET) for _ in range(length))


def _sql_literal(text: str) -> str:
    return "'" + text.replace("'", "''") + "'"


def _dollar_quote(text: str) -> str:
    """Dollar-quote ``text`` with a tag that does not occur inside it."""
    while True:
        tag = f"$course_{secrets.token_hex(4)}$"
        if tag not in text:
            return f"{tag}{text}{tag}"


def generate_seed_sql(bundle: dict, invite_code: str | None = None) -> str:
    """Idempotent upsert of the bundle into ``public.courses`` keyed on slug.

    Re-running refreshes title/description/content but keeps the existing invite code, so codes
    already shared with the team stay valid. The course is system-owned (``creator_id`` null); its
    members see the invite code via ``list_my_courses()``.
    """
    meta = bundle.get("meta") or {}
    slug = str(meta.get("slug") or COURSE_SLUG)
    title = str(meta.get("title") or COURSE_TITLE)
    description = str(meta.get("description") or "")[:500]

    if not _SLUG_RE.match(slug):
        raise ValueError(f"slug {slug!r} does not match ^[a-z0-9-]{{2,64}}$")
    if not 2 <= len(title) <= 120:
        raise ValueError("title must be 2-120 characters")

    if invite_code is not None:
        invite_code = re.sub(r"[^A-Z0-9]", "", invite_code.strip().upper())
        if not _INVITE_RE.match(invite_code):
            raise ValueError("invite code must be 6-8 chars from A-Z and 2-9")
        code_sql = _sql_literal(invite_code)
    else:
        code_sql = "public.generate_invite_code()"

    content = json.dumps(bundle, ensure_ascii=False, allow_nan=False, separators=(",", ":"))

    return (
        f"-- Seed course '{slug}' (generated by course_lib.course_export)\n"
        "insert into public.courses (slug, title, description, creator_id, invite_code, content)\n"
        "values (\n"
        f"  {_sql_literal(slug)},\n"
        f"  {_sql_literal(title)},\n"
        f"  {_sql_literal(description)},\n"
        "  null,\n"
        f"  {code_sql},\n"
        f"  {_dollar_quote(content)}::jsonb\n"
        ")\n"
        "on conflict (slug) do update set\n"
        "  content = excluded.content,\n"
        "  title = excluded.title,\n"
        "  description = excluded.description,\n"
        "  updated_at = now()\n"
        "returning slug, invite_code;\n"
        "-- Approve exactly this revision for rewards (migration 0009): edits stop rewards until re-seeded.\n"
        "insert into public.reward_courses (course_id, content_sha)\n"
        "select c.id, public.course_content_sha(c.content) from public.courses c\n"
        f" where c.slug = {_sql_literal(slug)} and c.creator_id is null\n"
        "on conflict (course_id) do update set content_sha = excluded.content_sha, approved_at = now();\n"
    )


# -----------------------------------------------------------------------------
# Push
# -----------------------------------------------------------------------------

def push_seed_sql(sql: str) -> int:
    """Apply seed SQL via psql (if a DB URL is set) or the Supabase CLI (linked project)."""
    db_url = os.environ.get("SUPABASE_DB_URL") or os.environ.get("DATABASE_URL")
    with tempfile.NamedTemporaryFile("w", suffix=".sql", delete=False, encoding="utf-8") as tf:
        tf.write(sql)
        sql_path = tf.name
    try:
        if db_url and shutil.which("psql"):
            cmd = ["psql", db_url, "-v", "ON_ERROR_STOP=1", "-f", sql_path]
            print("[course_export] applying seed via psql", file=sys.stderr)
        elif shutil.which("supabase"):
            cmd = ["supabase", "db", "query", "--remote", "-f", sql_path]
            print("[course_export] applying seed via `supabase db query --remote`", file=sys.stderr)
        else:
            print("[course_export] neither psql (+ SUPABASE_DB_URL) nor the supabase CLI is "
                  "available; printing SQL instead", file=sys.stderr)
            sys.stdout.write(sql)
            return 1
        return subprocess.run(cmd, check=False).returncode
    finally:
        Path(sql_path).unlink(missing_ok=True)


def cli_seed() -> None:
    parser = argparse.ArgumentParser(
        prog="rl-course-seed",
        description="Export the RL & PPO course bundle and seed it into Supabase public.courses.",
    )
    parser.add_argument("--out-json", type=Path, help="write the course bundle JSON here")
    parser.add_argument("--out-sql", type=Path, help="write the idempotent seed SQL here")
    parser.add_argument("--push", action="store_true", help="apply the seed SQL to the database")
    parser.add_argument("--invite-code", help="fixed invite code for a fresh insert (default: random)")
    parser.add_argument("--no-labs", action="store_true", help="skip running the PyTorch labs")
    args = parser.parse_args()

    bundle = build_course_bundle(include_labs=not args.no_labs, verbose=True)
    print(f"[course_export] {len(bundle['districts'])} districts, {len(bundle['cards'])} cards, "
          f"{len(bundle['lab_snapshots'])} lab snapshots", file=sys.stderr)

    if args.out_json:
        args.out_json.parent.mkdir(parents=True, exist_ok=True)
        args.out_json.write_text(json.dumps(bundle, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"[course_export] wrote {args.out_json}", file=sys.stderr)

    sql = None
    if args.out_sql or args.push:
        sql = generate_seed_sql(bundle, invite_code=args.invite_code)
    if args.out_sql:
        args.out_sql.parent.mkdir(parents=True, exist_ok=True)
        args.out_sql.write_text(sql, encoding="utf-8")
        print(f"[course_export] wrote {args.out_sql}", file=sys.stderr)
    if args.push:
        sys.exit(push_seed_sql(sql))
    if not (args.out_json or args.out_sql):
        sys.stdout.write(json.dumps(bundle, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    cli_seed()
