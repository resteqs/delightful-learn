"""Runs the PGlite suites: every migration applied to PGlite (Postgres in WASM), then
tests/supabase_rls.test.mjs (RLS, friend consent, wallet RPCs) and tests/cloud_client_pglite.test.mjs
(app.js's cloud sync driven against that database) and tests/daily_quests_pglite.test.mjs (quest tiers and
the boost queue in claim_rewards).

PGlite is not a project dependency. Point PGLITE_MODULE at an installed copy
(``npm install @electric-sql/pglite`` anywhere, then
``PGLITE_MODULE=<dir>/node_modules/@electric-sql/pglite/dist/index.js``); without it the test skips.
"""

import os
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
MODULE = os.environ.get("PGLITE_MODULE", "")


@pytest.mark.skipif(not shutil.which("node") or not Path(MODULE).is_file(), reason="set PGLITE_MODULE to run")
@pytest.mark.parametrize("script", ["supabase_rls.test.mjs", "cloud_client_pglite.test.mjs", "daily_quests_pglite.test.mjs",
                                    "lesson_replay_pglite.test.mjs", "friend_activity_pglite.test.mjs"])
def test_migrations_in_pglite(script):
    result = subprocess.run(
        ["node", str(ROOT / "tests" / script)],
        capture_output=True, text=True, timeout=300, env={**os.environ, "PGLITE_MODULE": MODULE},
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert " passed" in result.stdout
