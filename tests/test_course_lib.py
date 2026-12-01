"""Unit tests for course_lib environments, visualizations, quiz, and SM-2 SRS."""

from __future__ import annotations

import datetime as dt
import json
from pathlib import Path

import matplotlib
import numpy as np
import pytest

matplotlib.use("Agg")
import matplotlib.pyplot as plt

from course_lib.envs import (
    CautiousBuyerBot,
    GreedyBuyerBot,
    GridWorldEnv,
    KeyAndDoorEnv,
    Probe1Constant,
    Probe2ObsValue,
    Probe3Discounting,
    Probe4Bandit,
    Probe5ObsBandit,
    RandomLegalBot,
    RentRaceEnv,
    RentRaceSingleAgentEnv,
)
from course_lib.quiz import zed_mcq, zed_numeric, zed_poe
from course_lib.srs import (
    CARD_BANK,
    CardProgress,
    get_due_cards,
    load_srs_state,
    record_quiz_result,
    sm2_update,
    unlock_module,
    zed_warmup,
)
from course_lib.viz import (
    plot_diagnostics_dashboard,
    plot_eval_comparison,
    plot_gae_weights,
    plot_grid_values,
    plot_logits_mask_entropy,
    plot_ppo_clip,
    plot_ratio_drift_epochs,
    plot_trajectory_strip,
)


def test_probes_behaviour():
    p1 = Probe1Constant()
    obs, mask = p1.reset()
    assert obs.shape == (1,) and mask.tolist() == [True]
    res = p1.step(0)
    assert res.reward == 1.0 and res.terminated and not res.truncated

    p2 = Probe2ObsValue(seed=42)
    obs, _ = p2.reset()
    res = p2.step(0)
    assert res.reward == pytest.approx(float(obs[0])) and res.terminated

    p3 = Probe3Discounting()
    obs0, _ = p3.reset()
    assert obs0[0] == 0.0
    r1 = p3.step(0)
    assert r1.reward == 0.0 and not r1.done and r1.obs[0] == 1.0
    r2 = p3.step(0)
    assert r2.reward == 1.0 and r2.terminated

    p4 = Probe4Bandit()
    p4.reset()
    assert p4.step(0).reward == -1.0
    assert p4.step(1).reward == 1.0

    p5 = Probe5ObsBandit(seed=7)
    for _ in range(10):
        obs, _ = p5.reset()
        best = 1 if obs[0] > 0 else 0
        assert p5.step(best).reward == 1.0


def test_key_and_door_forced_and_truncation():
    # Manual forced step mode
    env = KeyAndDoorEnv(max_steps=5, auto_forced=False)
    obs, mask = env.reset()
    assert mask.tolist() == [True, True, False]
    with pytest.raises(ValueError):
        env.step(2)  # UNLOCK illegal in Start Room

    r1 = env.step(1)  # ADVANCE -> Narrow Bridge (forced)
    assert r1.legal_mask.tolist() == [False, True, False]
    r2 = env.step(1)  # ADVANCE -> Locked Door
    assert r2.legal_mask.tolist() == [True, False, True]
    r3 = env.step(2)  # UNLOCK -> Exited
    assert r3.reward == 1.0 and r3.terminated and not r3.truncated

    # Auto-forced mode skips state 1 in one agent decision
    env_auto = KeyAndDoorEnv(max_steps=5, auto_forced=True)
    env_auto.reset()
    r1 = env_auto.step(1)
    assert r1.info["state"] == 2
    assert len(r1.info["forced_events"]) == 1
    assert r1.info["elapsed_steps"] == 2

    # Timeout truncation
    env_to = KeyAndDoorEnv(max_steps=2, auto_forced=False)
    env_to.reset()
    env_to.step(0)
    r_last = env_to.step(0)
    assert r_last.truncated and not r_last.terminated and r_last.reward == 0.0


def test_gridworld_and_rent_race():
    gw = GridWorldEnv(seed=0)
    s = gw.reset()
    assert s == 0
    ns, r, term, trunc = gw.step(1)
    assert ns == 1 and not term and not trunc and r == pytest.approx(-0.04)

    for mode in ("sparse", "naive_hoard", "potential_nw"):
        for opp in (RandomLegalBot(), GreedyBuyerBot(), CautiousBuyerBot()):
            env = RentRaceSingleAgentEnv(opponent=opp, learner_seat=0, reward_mode=mode, seed=123)
            obs, mask = env.reset()
            assert obs.shape == (RentRaceEnv.obs_dim,)
            steps = 0
            while not env.env.done and steps < 50:
                legal = np.flatnonzero(mask)
                res = env.step(int(legal[0]))
                obs, mask = res.obs, res.legal_mask
                steps += 1
            assert env.env.done


def test_srs_sm2_lifecycle(tmp_path: Path):
    p = tmp_path / "srs.json"
    st = load_srs_state(p)
    assert len(st) == len(CARD_BANK)
    # A brand-new learner has no cards yet: each card unlocks with the lesson that teaches it.
    assert not any(st[c.card_id].unlocked for c in CARD_BANK)
    from course_lib.curriculum import cards_unlocked_by_step
    from course_lib.srs import unlock_cards
    lesson_cards = cards_unlocked_by_step("m0_s1")
    assert lesson_cards and set(unlock_cards(lesson_cards, path=p)) == set(lesson_cards)
    assert unlock_cards(lesson_cards, path=p) == []
    unlock_module("M0", path=p)
    st = load_srs_state(p)
    assert all(st[c.card_id].unlocked for c in CARD_BANK if c.module == "M0")
    assert all(not st[c.card_id].unlocked for c in CARD_BANK if c.module == "M4")

    newly = unlock_module("M4", path=p)
    assert newly == sum(1 for c in CARD_BANK if c.module == "M4")
    due = get_due_cards(modules=["M4"], path=p)
    assert len(due) == newly

    prog = CardProgress(unlocked=True)
    p1 = sm2_update(prog, quality=4, today=dt.date(2026, 11, 26))
    assert p1.interval_days == 1 and p1.repetitions == 1
    p2 = sm2_update(p1, quality=4, today=dt.date(2026, 11, 27))
    assert p2.interval_days == 6 and p2.repetitions == 2
    p_fail = sm2_update(p2, quality=0, today=dt.date(2026, 12, 3))
    assert p_fail.repetitions == 0 and p_fail.interval_days == 1 and p_fail.lapses == 1

    record_quiz_result("M0-1", False, path=p)
    st2 = load_srs_state(p)
    assert st2["M0-1"].lapses >= 1


def test_viz_functions_render():
    figs = [
        plot_trajectory_strip(
            [
                {"state_label": "Start", "action_label": "ADVANCE", "reward": 0.0, "forced": False},
                {"state_label": "Bridge", "action_label": "ADVANCE", "reward": 0.0, "forced": True},
                {"state_label": "Door", "action_label": "UNLOCK", "reward": 1.0, "end_type": "terminated"},
            ]
        ),
        plot_grid_values(np.linspace(-0.5, 1.0, 16), Q=np.zeros((16, 4))),
        plot_logits_mask_entropy(np.array([1.0, 2.0, -0.5]), np.array([True, False, True]), ["WAIT", "ADV", "UNLOCK"]),
        plot_gae_weights(0.95, 0.9, np.array([0.5, -0.2, 1.0, 0.8]), reset_idx=2),
        plot_ppo_clip(eps=0.2, r_marker=1.3),
        plot_ratio_drift_epochs([np.ones(20), np.linspace(0.8, 1.3, 20)]),
        plot_diagnostics_dashboard(
            {"mean_return": [0.1, 0.5], "approx_kl": [0.01, 0.015], "clip_fraction": [0.1, 0.12], "entropy": [0.6, 0.4], "value_loss": [0.5, 0.1], "explained_variance": [0.2, 0.8]},
            {"mean_return": [0.1, 0.1], "approx_kl": [0.0, 0.0], "clip_fraction": [0.0, 0.0], "entropy": [0.6, 0.6], "value_loss": [0.5, 0.2], "explained_variance": [0.2, 0.5]},
        ),
        plot_eval_comparison({"vs Random": (0.82, 0.06), "vs Greedy": (0.61, 0.08)}),
    ]
    for f in figs:
        assert isinstance(f, plt.Figure)
        plt.close(f)


def test_zed_repl_helpers(tmp_path: Path, monkeypatch):
    import functools

    from course_lib import dopamine, quiz, srs

    monkeypatch.setattr(quiz, "record_quiz_result", functools.partial(srs.record_quiz_result, path=tmp_path / "srs.json"))
    monkeypatch.setattr(quiz, "award_xp", functools.partial(dopamine.award_xp, path=tmp_path / "gam.json"))
    monkeypatch.setattr(quiz, "record_miss", functools.partial(dopamine.record_miss, path=tmp_path / "gam.json"))
    assert zed_mcq("M0-1", "Q?", ["a", "b"], 1, ["no", "yes"], choice=None) is None
    assert zed_mcq("M0-1", "Q?", ["a", "b"], 1, ["no", "yes"], choice="B") is True
    assert zed_numeric("M0-4", "Q?", 0.81, answer=0.81) is True
    assert zed_poe("G1", "Prompt", "", "Reveal") is False
    assert zed_poe("G1", "Prompt", "My prediction is X", "Reveal") is True
    cards = zed_warmup(["M0"], reveal=True, max_cards=2, path=tmp_path / "srs.json")
    assert len(cards) == 2


def test_anki_apkg_export(tmp_path: Path):
    import zipfile
    from course_lib.anki import export_apkg

    out = tmp_path / "test_slopoly.apkg"
    path, count = export_apkg(out_path=out, only_unlocked=False, state_path=tmp_path / "srs.json")
    assert path.exists() and count == len(CARD_BANK)
    with zipfile.ZipFile(path) as zf:
        assert "collection.anki2" in zf.namelist()


def test_dopamine_xp_and_levels(tmp_path: Path):
    from course_lib.dopamine import award_xp, load_gamification, record_miss

    p = tmp_path / "gam.json"
    r1 = award_xp("ev-1", xp=40, play_sound=False, path=p)
    assert r1["gained"] == 40 and r1["streak_days"] == 1 and r1["combo"] == 1
    # Duplicate event gives 0 extra XP
    r_dup = award_xp("ev-1", xp=40, play_sound=False, path=p)
    assert r_dup["gained"] == 0 and r_dup["xp"] == 40
    # Level up at 80 XP!
    r2 = award_xp("ev-2", xp=45, play_sound=False, path=p)
    assert r2["leveled_up"] and "Lv.2" in r2["level"]
    record_miss(path=p)
    assert load_gamification(path=p).combo == 0


REPO_PROGRESS = Path(__file__).resolve().parent.parent / "progress"


@pytest.fixture(scope="module", autouse=True)
def _repo_progress_untouched():
    """Fail loudly if any test writes to the real <repo>/progress/*.json files."""
    def snap():
        return {p.name: p.read_bytes() for p in REPO_PROGRESS.glob("*.json")}

    before = snap()
    yield
    assert snap() == before, "tests mutated the real progress/*.json files"


@pytest.fixture
def studio(tmp_path: Path, monkeypatch):
    """TestClient whose progress, Anki home and sync hooks are all redirected into tmp_path."""
    from fastapi.testclient import TestClient

    from course_lib import anki, dopamine, srs, studio_server

    gam, st = tmp_path / "gamification.json", tmp_path / "srs_state.json"
    monkeypatch.setenv("ANKI_HEADLESS_HOME", str(tmp_path / "anki-home"))
    monkeypatch.setattr(studio_server, "DEFAULT_GAMIFICATION_PATH", gam)
    monkeypatch.setattr(studio_server, "DEFAULT_STATE_PATH", st)
    monkeypatch.setattr(dopamine, "DEFAULT_GAMIFICATION_PATH", gam)
    monkeypatch.setattr(srs, "DEFAULT_STATE_PATH", st)
    monkeypatch.setattr(studio_server, "headless_authenticated", lambda: False)
    monkeypatch.setattr(studio_server._studio_anki_scheduler, "schedule", lambda *a, **k: None)
    client = TestClient(studio_server.app)
    client.gam_path, client.state_path = gam, st
    return client


def test_studio_404_preserves_the_api_and_serves_missing_page_for_browser(studio):
    headers = {"Accept": "text/html"}
    response = studio.get("/missing/nested/lesson", headers=headers)
    assert response.status_code == 404
    assert response.headers["content-type"].startswith("text/html")
    assert "Kubo took a wrong turn" in response.text
    assert 'href="/"' in response.text
    response = studio.get("/api/missing", headers=headers)
    assert response.status_code == 404
    assert response.json() == {"detail": "Not Found"}
    response = studio.get("/static/missing.js", headers=headers)
    assert response.status_code == 404
    assert response.json() == {"detail": "Not Found"}


REFERENCE_SOLUTIONS = {
    "m0_returns": (
        "import numpy as np\n"
        "def compute_returns(rewards, dones, gamma):\n"
        "    out = np.zeros(len(rewards), dtype=np.float32)\n"
        "    running = 0.0\n"
        "    for t in range(len(rewards) - 1, -1, -1):\n"
        "        if dones[t]:\n"
        "            running = 0.0\n"
        "        running = rewards[t] + gamma * running\n"
        "        out[t] = running\n"
        "    return out\n"
    ),
    "m1_td_critic": (
        "import torch\n"
        "def td_critic_loss(critic, obs, rewards, next_obs, dones, gamma=0.9):\n"
        "    with torch.no_grad():\n"
        "        targets = rewards + gamma * (1.0 - dones) * critic(next_obs).squeeze(-1)\n"
        "    preds = critic(obs).squeeze(-1)\n"
        "    return ((preds - targets) ** 2).mean()\n"
    ),
    "m2_masked_cat": (
        "import torch\n"
        "from torch.distributions import Categorical\n"
        "def masked_categorical(logits, legal_mask):\n"
        "    return Categorical(logits=logits.masked_fill(~legal_mask, -1e9))\n"
    ),
    "m3_gae": (
        "import numpy as np\n"
        "def compute_gae_toy(rewards, values, terminated, truncated, final_values, last_value, gamma=0.9, lam=0.95):\n"
        "    T = len(rewards)\n"
        "    adv = np.zeros(T, dtype=np.float32)\n"
        "    gae = 0.0\n"
        "    for t in range(T - 1, -1, -1):\n"
        "        done = bool(terminated[t] or truncated[t])\n"
        "        nv = final_values[t] if done else (values[t + 1] if t + 1 < T else last_value)\n"
        "        delta = rewards[t] + gamma * (1.0 - float(terminated[t])) * nv - values[t]\n"
        "        gae = delta + gamma * lam * (1.0 - float(done)) * gae\n"
        "        adv[t] = gae\n"
        "    return adv, (adv + values).astype(np.float32)\n"
    ),
    "m4_clip": (
        "import torch\n"
        "def toy_clipped_surrogate(new_logp, old_logp, advantages, eps=0.2):\n"
        "    ratio = torch.exp(new_logp - old_logp)\n"
        "    return ratio, torch.minimum(ratio * advantages, torch.clamp(ratio, 1 - eps, 1 + eps) * advantages)\n"
    ),
    "m4_loss": (
        "import torch\n"
        "def toy_ppo_total_loss(surrogate, values, returns, entropy, vf_coef=0.5, ent_coef=0.01):\n"
        "    pl = -surrogate.mean()\n"
        "    vl = 0.5 * ((values - returns) ** 2).mean()\n"
        "    return pl + vf_coef * vl - ent_coef * entropy.mean(), pl, vl\n"
    ),
    "m4_diag": (
        "import torch\n"
        "def toy_ppo_diagnostics(new_logp, old_logp, values, returns, eps=0.2):\n"
        "    d = new_logp - old_logp\n"
        "    r = torch.exp(d)\n"
        "    var_y = torch.var(returns, unbiased=False)\n"
        "    ev = 0.0 if float(var_y) < 1e-12 else float(1 - torch.var(returns - values, unbiased=False) / var_y)\n"
        "    return {'approx_kl': float(((r - 1) - d).mean()), 'clip_fraction': float((torch.abs(r - 1) > eps).float().mean()),\n"
        "            'explained_variance': ev}\n"
    ),
    "m8_set_encoder": (
        "import numpy as np\n"
        "def masked_mean_pool(opp_embeds: np.ndarray, opp_mask: np.ndarray) -> np.ndarray:\n"
        "    m = opp_mask[..., None].astype(np.float32)\n"
        "    total = (opp_embeds * m).sum(axis=-2)\n"
        "    denom = np.maximum(m.sum(axis=-2), 1.0)\n"
        "    return (total / denom).astype(np.float32)\n"
    ),
}

BROKEN_SOLUTIONS = {
    "m0_returns": REFERENCE_SOLUTIONS["m0_returns"].replace("        if dones[t]:\n            running = 0.0\n", ""),
    "m1_td_critic": REFERENCE_SOLUTIONS["m1_td_critic"].replace("(1.0 - dones)", "1.0"),
    "m2_masked_cat": REFERENCE_SOLUTIONS["m2_masked_cat"].replace("logits.masked_fill(~legal_mask, -1e9)", "logits"),
    "m3_gae": REFERENCE_SOLUTIONS["m3_gae"].replace("(1.0 - float(terminated[t]))", "(1.0 - float(done))"),
    "m4_clip": REFERENCE_SOLUTIONS["m4_clip"].replace("torch.minimum", "torch.maximum"),
    "m4_loss": REFERENCE_SOLUTIONS["m4_loss"].replace("- ent_coef", "+ ent_coef"),
    "m4_diag": REFERENCE_SOLUTIONS["m4_diag"].replace("> eps", "> 2 * eps"),
    "m8_set_encoder": REFERENCE_SOLUTIONS["m8_set_encoder"].replace("np.maximum(m.sum(axis=-2), 1.0)", "opp_embeds.shape[-2]"),
}


def test_reference_and_broken_solutions_cover_every_challenge():
    from course_lib.studio_server import CHALLENGE_TESTS

    assert set(REFERENCE_SOLUTIONS) == set(CHALLENGE_TESTS) == set(BROKEN_SOLUTIONS)
    for cid, broken in BROKEN_SOLUTIONS.items():
        assert broken != REFERENCE_SOLUTIONS[cid], f"mutation for {cid} did not apply"


@pytest.mark.parametrize("challenge_id", sorted(REFERENCE_SOLUTIONS))
def test_challenge_passes_reference_solution(challenge_id):
    from course_lib.studio_server import execute_challenge

    res = execute_challenge(challenge_id, REFERENCE_SOLUTIONS[challenge_id])
    assert res["passed"] is True, res
    assert res["checks"] and all(c["passed"] for c in res["checks"]), res["checks"]
    assert "__PASS_SENTINEL__" not in res["stdout"] and "__CHECK__" not in res["stdout"]


@pytest.mark.parametrize("challenge_id", sorted(BROKEN_SOLUTIONS))
def test_challenge_fails_broken_solution(challenge_id):
    from course_lib.studio_server import execute_challenge

    res = execute_challenge(challenge_id, BROKEN_SOLUTIONS[challenge_id])
    assert res["passed"] is False, res
    assert any(not c["passed"] for c in res["checks"])


@pytest.mark.parametrize("exit_code", ["import os\nos._exit(0)\n", "import sys\nsys.exit(0)\n", "raise SystemExit(0)\n"])
@pytest.mark.parametrize("where", ["top", "inside"])
def test_challenge_rejects_early_exit(exit_code, where):
    from course_lib.studio_server import execute_challenge

    if where == "top":
        code = exit_code
    else:  # exit from inside the graded function, after the solution loaded fine
        body = "\n".join("    " + ln for ln in exit_code.strip().splitlines())
        code = f"def compute_returns(rewards, dones, gamma):\n{body}\n"
    res = execute_challenge("m0_returns", code)
    assert res["passed"] is False, res


def test_runner_syntax_error_and_output_cap():
    from course_lib.studio_server import OUTPUT_CAP_CHARS, execute_challenge

    res = execute_challenge("m0_returns", "def compute_returns(:\n")
    assert res["passed"] is False
    assert res["checks"][0]["name"] == "Code compiles" and res["checks"][0]["passed"] is False

    res = execute_challenge("m0_returns", "print('x' * 200000)\n" + REFERENCE_SOLUTIONS["m0_returns"])
    assert res["passed"] is True
    assert len(res["stdout"]) < OUTPUT_CAP_CHARS + 200 and "output truncated" in res["stdout"]


def test_runner_timeout_kills_process_group():
    import os
    import signal

    from course_lib.studio_server import execute_challenge

    code = (
        "import subprocess, sys, time\n"
        "child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])\n"
        "print('CHILD', child.pid, flush=True)\n"
        "time.sleep(60)\n"
    )
    import time

    t0 = time.monotonic()
    res = execute_challenge("m0_returns", code, timeout=3)
    # Killing only the direct child leaves the grandchild holding the pipes open for 60s.
    assert time.monotonic() - t0 < 20
    assert res["passed"] is False and "Timed out" in res["stderr"]
    child_pid = int(res["stdout"].split("CHILD")[1].split()[0])
    for _ in range(50):
        try:
            os.kill(child_pid, 0)
        except ProcessLookupError:
            break
        time.sleep(0.05)
    else:
        os.kill(child_pid, signal.SIGKILL)
        pytest.fail("grandchild survived the timeout")


def test_studio_api_and_code_runner(studio):
    r = studio.get("/")
    assert r.status_code == 200 and "Delightful" in r.text

    st = studio.get("/api/state")
    assert st.status_code == 200
    body = st.json()
    assert len(body["districts"]) == 9
    assert body["srs"]["total_cards"] == len(CARD_BANK)

    res_ok = studio.post("/api/run_code", json={"step_id": "m4_s5", "challenge_id": "m4_clip", "code": REFERENCE_SOLUTIONS["m4_clip"]})
    assert res_ok.status_code == 200
    out = res_ok.json()
    assert out["passed"] is True and out["xp"]["gained"] == 45
    assert [c["passed"] for c in out["checks"]] == [True] * len(out["checks"]) and len(out["checks"]) >= 3

    lab = studio.post("/api/run_lab", json={"lab_type": "gridworld", "params": {"alpha": 0.15, "gamma": 0.95}})
    assert lab.status_code == 200 and "400" in lab.json()["snapshots"]

    assert studio.gam_path.exists() and studio.state_path.exists()


def test_run_code_exit_bypass_awards_no_xp(studio):
    r = studio.post("/api/run_code", json={"step_id": "m0_s6", "challenge_id": "m0_returns", "code": "import os\nos._exit(0)\n"})
    assert r.status_code == 200 and r.json()["passed"] is False and r.json()["xp"] is None
    assert r.json()["state"]["gamification"]["xp"] == 0


@pytest.mark.parametrize("step_id", ["m4_s6", "nope"])
def test_run_code_rejects_mismatched_step(studio, step_id):
    r = studio.post("/api/run_code", json={"step_id": step_id, "challenge_id": "m4_clip", "code": REFERENCE_SOLUTIONS["m4_clip"]})
    assert r.status_code == 400
    assert not studio.gam_path.exists()


def test_health_favicon_and_host_gate(studio):
    assert studio.get("/api/health").json() == {"ok": True, "mode": "local", "pytorch": True, "version": "2.0"}
    assert studio.get("/favicon.ico").status_code in (200, 204)
    assert studio.get("/api/health", headers={"host": "evil.example.com"}).status_code == 400
    r = studio.options(
        "/api/run_code",
        headers={"origin": "https://resteqs.github.io", "access-control-request-method": "POST"},
    )
    assert r.headers.get("access-control-allow-origin") == "https://resteqs.github.io"
    r = studio.options(
        "/api/run_code",
        headers={"origin": "https://evil.example.com", "access-control-request-method": "POST"},
    )
    assert "access-control-allow-origin" not in r.headers


def test_cross_origin_mutations_need_the_pairing_token(studio):
    from course_lib import studio_server

    token = studio_server.PAIRING_TOKEN
    assert token and token != studio_server.PAIRING_TOKEN_PATH.read_text(encoding="utf-8").strip() + "x"
    origin = {"origin": "https://resteqs.github.io"}

    # Any page on the shared Pages origin, with no or a wrong token: 403, and readable via CORS.
    r = studio.post("/api/skip_step", json={"step_id": "m0_s6"}, headers=origin)
    assert r.status_code == 403 and "pair" in r.json()["detail"]
    assert r.headers.get("access-control-allow-origin") == "https://resteqs.github.io"
    r = studio.post("/api/run_code", json={"step_id": "m0_s6", "challenge_id": "m0_returns", "code": "x=1"},
                    headers={**origin, "x-studio-token": "not-the-token"})
    assert r.status_code == 403

    # Paired once with the right token: the request goes through like a same-origin one.
    r = studio.post("/api/skip_step", json={"step_id": "m0_s6"},
                    headers={**origin, "x-studio-token": token})
    assert r.status_code == 200, r.text

    # Same-origin studio pages (either loopback origin or no Origin at all) never pair.
    assert studio.post("/api/skip_step", json={"step_id": "m0_s6"}).status_code == 200
    r = studio.post("/api/skip_step", json={"step_id": "m0_s6"},
                    headers={"origin": "http://127.0.0.1:8787"})
    assert r.status_code == 200
    # The read-only health probe stays open so the website can detect the runner before pairing.
    assert studio.get("/api/health", headers=origin).status_code == 200


def test_pairing_code_is_same_origin_only(studio):
    from course_lib import studio_server

    # The studio's own Settings page reads the pair code it shows to the learner.
    r = studio.get("/api/pairing")
    assert r.status_code == 200
    assert r.json()["pair_code"] == studio_server.PAIRING_TOKEN
    r = studio.get("/api/pairing", headers={"origin": "http://127.0.0.1:8787"})
    assert r.status_code == 200
    # A page on the Pages origin (or anywhere else) must never read the token, or pairing gates nothing.
    for origin in ("https://resteqs.github.io", "https://evil.example.com"):
        r = studio.get("/api/pairing", headers={"origin": origin})
        assert r.status_code == 403
        assert "pair_code" not in r.json()


@pytest.mark.parametrize(
    "lab,params",
    [
        ("gridworld", {"alpha": "abc"}),
        ("gridworld", {"alpha": "NaN"}),
        ("gridworld", {"gamma": "inf"}),
        ("gridworld", {"gamma": 5}),
        ("ppo_epoch_drift", {"lr": -1}),
        ("ppo_epoch_drift", {"eps": None}),
        ("ppo_bug_lab", {"bug": "rm -rf"}),
    ],
)
def test_run_lab_bad_params_return_422(studio, lab, params):
    r = studio.post("/api/run_lab", json={"lab_type": lab, "params": params})
    assert r.status_code == 422, r.text


def test_quiz_bad_choice_does_not_unlock(studio):
    from course_lib.srs import load_srs_state

    r = studio.post("/api/quiz", json={"step_id": "m4_s9", "choice": 99})
    assert r.status_code == 400
    r = studio.post("/api/quiz", json={"step_id": "m4_s3"})
    assert r.status_code == 400
    st = load_srs_state(studio.state_path)
    assert not any(st[c.card_id].unlocked for c in CARD_BANK if c.module == "M4")
    assert not studio.gam_path.exists()


def test_quiz_numeric_answers_match_curriculum(studio):
    from course_lib.curriculum import STEPS_BY_ID

    assert STEPS_BY_ID["m3_s3"][1]["expected"] == pytest.approx((0 + 0.8 * 1 + 0.8**2 * 0) - 0.1)
    assert STEPS_BY_ID["m4_s3"][1]["expected"] == pytest.approx(min(0.7 * -1.0, min(max(0.7, 0.8), 1.2) * -1.0))
    for step_id in ("m3_s3", "m4_s3"):
        r = studio.post("/api/quiz", json={"step_id": step_id, "answer": STEPS_BY_ID[step_id][1]["expected"]})
        assert r.status_code == 200 and r.json()["correct"] is True


def test_sprint_claim_validates_minutes(studio):
    assert studio.post("/api/sprint/claim", json={"minutes": 0}).status_code == 422
    assert studio.post("/api/sprint/claim", json={"minutes": 181}).status_code == 422
    assert studio.post("/api/sprint/claim", json={"minutes": 15}).status_code == 200


def test_srs_rate_validation_and_again_stays_due(studio):
    from course_lib import studio_server
    from course_lib.srs import load_srs_state, unlock_module

    unlock_module("M0", path=studio_server.DEFAULT_STATE_PATH)

    assert studio.post("/api/srs/rate", json={"card_id": "M0-1", "quality": 2}).status_code == 422
    assert studio.post("/api/srs/rate", json={"card_id": "M4-1", "quality": 4}).status_code == 400  # locked
    assert studio.post("/api/srs/rate", json={"card_id": "nope", "quality": 4}).status_code == 404
    r = studio.post("/api/srs/rate", json={"card_id": "M0-1", "quality": 0})
    assert r.status_code == 200
    today = dt.date.today().isoformat()
    assert r.json()["due_date"] == today
    assert load_srs_state(studio.state_path)["M0-1"].due_date == today


def test_anki_sync_error_hides_server_details(studio, monkeypatch):
    from course_lib import studio_server

    def boom(**_):
        raise RuntimeError("/Users/secret/path exploded")

    monkeypatch.setattr(studio_server, "_anki_backend", lambda: "headless")
    monkeypatch.setattr(studio_server, "sync_best_backend", boom)
    body = studio.post("/api/anki/sync", json={}).json()
    assert body["ok"] is False and body["download_url"] == "/api/anki/download"
    assert "fallback_apkg" not in body and "/Users/" not in json.dumps(body)
    assert isinstance(body["count"], int)


@pytest.mark.parametrize("endpoint", ["http://sync.example.test", "sync.example.test", "ftp://sync.example.test"])
def test_anki_login_rejects_non_https_custom_sync_endpoints(studio, endpoint):
    # The AnkiWeb password travels to the endpoint once, so it must never go over cleartext http.
    res = studio.post("/api/anki/login", json={
        "username": "learner@example.test", "password": "test-password", "endpoint": endpoint,
    })
    assert res.status_code == 422
    assert "https://" in res.json()["detail"]


def test_studio_anki_sync_requires_opt_in_and_pause_blocks_queued_work(studio, monkeypatch, tmp_path):
    from contextlib import nullcontext
    from types import SimpleNamespace
    from course_lib import srs, studio_server as server

    legacy_sync = []
    writes = []
    queued = []
    synced = []
    store = SimpleNamespace(
        home=tmp_path,
        _lock=lambda *_args, **_kwargs: nullcontext(),
        login=lambda *_args: None,
        sync=lambda **_kwargs: None,
    )
    monkeypatch.setattr(srs, "DEFAULT_STATE_PATH", studio.state_path)
    monkeypatch.setattr(srs, "_try_live_anki_sync", lambda **kwargs: legacy_sync.append(kwargs))
    monkeypatch.setattr(server, "get_headless_store", lambda: store)
    monkeypatch.setattr(server, "headless_authenticated", lambda: True)
    monkeypatch.setattr(server, "sync_headless", lambda **kwargs: writes.append(kwargs) or {})
    monkeypatch.setattr(server, "sync_best_backend", lambda **kwargs: synced.append(kwargs) or {"backend": "headless"})
    monkeypatch.setattr(server._studio_anki_scheduler, "schedule", lambda *args, **kwargs: queued.append(args))

    assert studio.get("/api/anki/status").json()["connected"] is False
    assert studio.post("/api/complete_step", json={"step_id": "m0_s1"}).status_code == 200
    assert studio.post("/api/srs/rate", json={"card_id": "M0-1", "quality": 0}).status_code == 200
    assert studio.post("/api/anki/sync", json={}).json()["ok"] is False
    assert studio.post("/api/quiz", json={"step_id": "m0_s2", "choice": 0}).status_code == 200
    assert writes == synced == queued == legacy_sync == []

    connected = studio.post("/api/anki/login", json={"username": "learner@example.test", "password": "test-password"})
    assert connected.json()["state"]["anki_sync_enabled"] is True
    assert len(writes) == 1 and writes[0]["state_path"] == studio.state_path
    assert studio.get("/api/anki/status").json()["connected"] is True
    assert studio.post("/api/srs/rate", json={"card_id": "M0-1", "quality": 4}).status_code == 200
    assert queued
    assert studio.post("/api/anki/sync", json={}).json()["ok"] is True

    assert studio.post("/api/anki/pause", json={}).json()["state"]["anki_sync_enabled"] is False
    assert server._sync_studio_anki() is None
    assert studio.post("/api/anki/sync", json={}).json()["ok"] is False
    assert len(synced) == 1
    assert legacy_sync == []


def test_concurrent_anki_downloads_are_valid_zips(studio):
    import io
    import zipfile
    from concurrent.futures import ThreadPoolExecutor

    def fetch(i):
        return studio.get("/api/anki/download", params={"all_cards": i % 2 == 0})

    with ThreadPoolExecutor(max_workers=8) as pool:
        responses = list(pool.map(fetch, range(16)))
    for r in responses:
        assert r.status_code == 200
        with zipfile.ZipFile(io.BytesIO(r.content)) as zf:
            assert zf.testzip() is None and "collection.anki2" in zf.namelist()


# ---------------------------------------------------------------------------
# Mutation-killing behavioural tests (M1–M8)
# ---------------------------------------------------------------------------


def _write_gam(path: Path, **fields):
    from dataclasses import asdict

    from course_lib.dopamine import GamificationState

    path.write_text(json.dumps(asdict(GamificationState(**fields))), encoding="utf-8")


def test_m1_streak_continues_after_one_day_and_resets_after_gap(tmp_path: Path):
    from course_lib.dopamine import award_xp

    p = tmp_path / "g.json"
    yesterday = (dt.date.today() - dt.timedelta(days=1)).isoformat()
    _write_gam(p, streak_days=5, last_active_date=yesterday)
    assert award_xp("a", play_sound=False, path=p)["streak_days"] == 6
    gap = (dt.date.today() - dt.timedelta(days=3)).isoformat()
    _write_gam(p, streak_days=5, last_active_date=gap)
    assert award_xp("b", play_sound=False, path=p)["streak_days"] == 1


def test_multi_day_streak_freeze_consumes_each_missed_day(tmp_path: Path):
    from course_lib.dopamine import award_xp, load_gamification

    path = tmp_path / "gamification.json"
    today = dt.date.today()
    history = [(today - dt.timedelta(days=n)).isoformat() for n in range(32, 3, -1)]
    _write_gam(path, streak_days=4, streak_freezes=2, streak_frozen_dates=history,
               last_active_date=(today - dt.timedelta(days=3)).isoformat())

    result = award_xp("rescue", play_sound=False, path=path)
    state = load_gamification(path)
    assert result["streak_saved_on_ice"] is True
    assert state.streak_days == 5
    assert state.streak_freezes == 0
    assert state.streak_frozen_dates == history[1:] + [
        (today - dt.timedelta(days=2)).isoformat(),
        (today - dt.timedelta(days=1)).isoformat(),
    ]


def test_effective_streak_expires_when_freezes_cannot_cover_gap():
    from course_lib.dopamine import GamificationState, effective_streak_days

    state = GamificationState(streak_days=8, streak_freezes=2, last_active_date="2026-11-23")
    assert effective_streak_days(state, dt.date(2026, 11, 26)) == 8
    assert effective_streak_days(state, dt.date(2026, 11, 27)) == 0
    assert state.streak_days == 8


def test_studio_expires_stale_streak_and_excludes_achievement_from_boost(studio):
    from course_lib.dopamine import ACHIEVEMENT_XP

    last_active = (dt.date.today() - dt.timedelta(days=3)).isoformat()
    _write_gam(studio.gam_path, streak_days=8, streak_freezes=1, last_active_date=last_active)
    activated = studio.post("/api/booster/activate")
    assert activated.status_code == 200
    assert activated.json()["gamification"]["streak_days"] == 0

    claimed = studio.post("/api/achievement/claim", json={"achievement_id": "booster_pro"})
    assert claimed.status_code == 200
    # Achievements pay gems once, never XP (so a running boost can't multiply them).
    assert claimed.json()["gems"] == ACHIEVEMENT_XP["booster_pro"]
    assert studio.post("/api/achievement/claim", json={"achievement_id": "booster_pro"}).json()["gems"] == 0


def test_daily_quest_rejects_changes_and_keeps_active_legacy_target(studio):
    from course_lib.dopamine import award_xp, load_gamification

    today = dt.date.today().isoformat()
    _write_gam(studio.gam_path, daily_xp=40, daily_xp_date=today, daily_goal=100, xp_boost_tokens=9)
    assert studio.post("/api/daily-goal", json={"daily_goal": 30}).status_code == 409
    assert load_gamification(studio.gam_path).daily_goal == 100
    assert not award_xp("first", xp=40, play_sound=False, path=studio.gam_path)["daily_goal_reached"]
    assert award_xp("second", xp=20, play_sound=False, path=studio.gam_path)["daily_goal_reached"]
    assert not award_xp("third", xp=10, play_sound=False, path=studio.gam_path)["daily_goal_reached"]
    state = load_gamification(studio.gam_path)
    assert (state.gems, state.xp_boost_tokens, state.daily_goal_claimed_date) == (38, 9, today)


def test_daily_quest_resets_at_rollover_and_preserves_legacy_claim(tmp_path: Path):
    from course_lib.dopamine import award_xp, load_gamification

    path = tmp_path / "gamification.json"
    today = dt.date.today()
    yesterday = (today - dt.timedelta(days=1)).isoformat()
    _write_gam(path, daily_xp=45, daily_xp_date=yesterday, daily_goal=30, xp_boost_tokens=10)
    assert not award_xp("first", xp=30, play_sound=False, path=path)["daily_goal_reached"]
    assert load_gamification(path).daily_goal == 50
    assert award_xp("second", xp=20, play_sound=False, path=path)["daily_goal_reached"]
    data = json.loads(path.read_text(encoding="utf-8"))
    data["daily_goal_reward_date"] = data.pop("daily_goal_claimed_date")
    path.write_text(json.dumps(data), encoding="utf-8")
    assert not award_xp("third", xp=30, play_sound=False, path=path)["daily_goal_reached"]
    state = load_gamification(path)
    assert (state.gems, state.xp_boost_tokens, state.daily_goal_claimed_date) == (33, 10, today.isoformat())


def test_economy_increases_daily_goal_at_rollover_and_rewards_unit_once(tmp_path):
    from course_lib.dopamine import award_xp, daily_goal_for_xp, daily_goal_gems, load_gamification

    assert [daily_goal_for_xp(xp) for xp in [0, 599, 600, 2099, 2100]] == [50, 50, 100, 100, 150]
    assert [daily_goal_gems(goal) for goal in [30, 50, 100, 150]] == [10, 10, 15, 20]
    path = tmp_path / "gamification.json"
    _write_gam(path, xp=599, xp_boost_tokens=0, gems=123, unlocked_cosmetics=["chef_hat"])
    unit = ("unit", ("a", "b"))
    assert not award_xp("step-a", xp=20, play_sound=False, path=path, unit=unit)["unit_token"]
    assert load_gamification(path).daily_goal == 50
    earned = award_xp("step-b", xp=30, play_sound=False, path=path, unit=unit)
    assert earned["unit_token"] and earned["daily_goal_gems"] == 10
    assert not award_xp("step-b", xp=30, play_sound=False, path=path, unit=unit)["unit_token"]
    state = load_gamification(path)
    assert (state.gems, state.xp_boost_tokens, state.unlocked_cosmetics) == (135, 0, ["chef_hat"])
    assert state.xp_boost_pct >= 200 and state.badge_boost_uses == 1


def test_m2_sm2_hard_again_and_same_day_cram_guard(tmp_path: Path):
    from course_lib.srs import rate_card, unlock_module

    day = dt.date(2026, 11, 26)
    one = CardProgress(repetitions=1, interval_days=1, unlocked=True, due_date=day.isoformat())
    hard = sm2_update(one, quality=3, today=day)
    good = sm2_update(one, quality=4, today=day)
    assert (hard.repetitions, hard.interval_days) == (2, 3)
    assert good.interval_days == 6 and hard.ease_factor < good.ease_factor

    # Same-day cram: re-passing a card already reviewed today and not yet due does not compound.
    first = sm2_update(CardProgress(unlocked=True), quality=4, today=day)
    again_today = sm2_update(first, quality=5, today=day)
    assert (again_today.interval_days, again_today.due_date, again_today.repetitions) == (first.interval_days, first.due_date, first.repetitions)
    tomorrow = sm2_update(first, quality=4, today=day + dt.timedelta(days=1))
    assert tomorrow.interval_days == 6

    p = tmp_path / "srs.json"
    unlock_module("M0", path=p)
    new = rate_card("M0-1", 0, path=p, today=day)
    assert new.due_date == day.isoformat() and new.lapses == 1 and new.repetitions == 0


def test_m3_buy_masked_when_cash_below_price():
    env = RentRaceEnv(seed=0)
    env.terminated = env.truncated = False
    env.current_player = 0
    env.pos[0] = 5  # Luxury St, price 5
    env.pending_buy = True
    env.cash[0] = 4
    assert env.legal_mask().tolist() == [True, False]
    env.cash[0] = 5
    assert env.legal_mask().tolist() == [True, True]


def test_m4_gridworld_truncates_exactly_at_max_steps():
    gw = GridWorldEnv(max_steps=3, seed=0)
    gw.reset()
    flags = [gw.step(2)[3] for _ in range(3)]  # action 2 bumps into the wall / stays safe
    assert flags == [False, False, True]


def test_m5_potential_shaping_zeroes_terminal_potential():
    checked_terminal = checked_mid = False
    for seed in range(200):
        env = RentRaceSingleAgentEnv(opponent=GreedyBuyerBot(), reward_mode="potential_nw", gamma=0.9, seed=seed)
        obs, mask = env.reset()
        while not env.env.done:
            phi_before = env._phi()
            res = env.step(int(np.flatnonzero(mask)[-1]))
            mask = res.legal_mask
            if res.terminated:
                terminal_r = 1.0 if res.info["won"] else (0.0 if res.info["draw"] else -1.0)
                assert res.reward == pytest.approx(terminal_r - phi_before)
                checked_terminal = True
            elif not res.truncated:
                assert res.reward == pytest.approx(0.9 * env._phi() - phi_before)
                checked_mid = True
        if checked_terminal and checked_mid:
            break
    assert checked_terminal and checked_mid


def test_m6_combo_bonus_starts_on_third_win(tmp_path: Path):
    from course_lib.dopamine import award_xp

    p = tmp_path / "g.json"
    gains = [award_xp(f"e{i}", xp=10, play_sound=False, path=p)["gained"] for i in range(4)]
    assert gains == [10, 10, 15, 15]


def test_m7_get_due_cards_filters_by_due_date(tmp_path: Path):
    from course_lib.srs import save_srs_state

    p = tmp_path / "srs.json"
    unlock_module("M0", path=p)
    st = load_srs_state(p)
    m0 = [c.card_id for c in CARD_BANK if c.module == "M0"]
    future = (dt.date.today() + dt.timedelta(days=3)).isoformat()
    past = (dt.date.today() - dt.timedelta(days=1)).isoformat()
    st[m0[0]].due_date = future
    st[m0[1]].due_date = past
    save_srs_state(st, p)
    due = {c.card_id for c in get_due_cards(modules=["M0"], path=p)}
    assert m0[0] not in due and m0[1] in due
    assert m0[0] in {c.card_id for c in get_due_cards(modules=["M0"], include_not_due=True, path=p)}


def test_m8_gae_bootstraps_on_truncation_but_not_termination():
    from course_lib.studio_server import gae_advantages

    # Same 2-step buffer as the m3_gae challenge: step 0 truncated (V(s_final)=1.0), step 1 terminated.
    args = ([0.0, 10.0], [0.5, 0.0], [False, True], [True, False], [1.0, 0.0], 0.0, 0.9, 0.95)
    assert np.allclose(gae_advantages(*args), [0.4, 10.0])
    # Treating the timeout as termination drops the bootstrap: the documented bug.
    assert np.allclose(gae_advantages(*args, zero_trunc_bootstrap=True), [-0.5, 10.0])


# ---------------------------------------------------------------------------
# Persistence safety
# ---------------------------------------------------------------------------


def test_parallel_award_xp_loses_no_xp(tmp_path: Path):
    from concurrent.futures import ThreadPoolExecutor

    from course_lib.dopamine import award_xp, load_gamification

    p = tmp_path / "g.json"
    with ThreadPoolExecutor(max_workers=20) as pool:
        list(pool.map(lambda i: award_xp(f"ev-{i}", xp=10, play_sound=False, path=p, allow_boost=False), range(20)))
    st = load_gamification(p)
    assert len(st.completed_events) == 20
    # 20 wins of 10 XP; the combo bonus (+5) applies from the 3rd win on.
    assert st.xp == 20 * 10 + 18 * 5


def test_parallel_award_xp_across_processes(tmp_path: Path):
    import subprocess
    import sys

    from course_lib.dopamine import load_gamification

    p = tmp_path / "g.json"
    code = (
        "import sys\nfrom pathlib import Path\nfrom course_lib.dopamine import award_xp\n"
        "for i in range(10):\n    award_xp(f'{sys.argv[1]}-{i}', xp=1, play_sound=False, path=Path(sys.argv[2]))\n"
    )
    procs = [subprocess.Popen([sys.executable, "-c", code, f"p{n}", str(p)]) for n in range(4)]
    assert all(proc.wait(timeout=60) == 0 for proc in procs)
    assert len(load_gamification(p).completed_events) == 40


def test_corrupt_json_is_quarantined_not_wiped(tmp_path: Path):
    from course_lib.dopamine import CorruptStateError, award_xp, load_gamification

    p = tmp_path / "g.json"
    award_xp("x", xp=50, play_sound=False, path=p)
    p.write_text('{"xp": 50, "streak', encoding="utf-8")
    with pytest.raises(CorruptStateError):
        load_gamification(p)
    backups = list(tmp_path.glob("g.json.corrupt-*"))
    assert len(backups) == 1 and backups[0].read_text() == '{"xp": 50, "streak'
    assert not p.exists()

    s = tmp_path / "srs.json"
    s.write_text("not json", encoding="utf-8")
    with pytest.raises(CorruptStateError):
        load_srs_state(s)
    assert list(tmp_path.glob("srs.json.corrupt-*"))[0].read_text() == "not json"


def test_corrupt_state_returns_clear_api_error(studio):
    studio.gam_path.write_text("{broken", encoding="utf-8")
    r = studio.get("/api/state")
    assert r.status_code == 500 and r.json()["quarantined"].startswith("gamification.json.corrupt-")


def test_srs_state_ignores_unknown_keys(tmp_path: Path):
    s = tmp_path / "srs.json"
    s.write_text(json.dumps({"M0-1": {"repetitions": 2, "interval_days": 6, "future_field": 1}}), encoding="utf-8")
    st = load_srs_state(s)
    assert st["M0-1"].repetitions == 2 and st["M0-1"].interval_days == 6


def test_atomic_write_leaves_no_temp_files(tmp_path: Path):
    from course_lib.dopamine import award_xp

    p = tmp_path / "g.json"
    for i in range(5):
        award_xp(f"e{i}", play_sound=False, path=p)
    assert sorted(f.name for f in tmp_path.iterdir()) == ["g.json", "g.json.lock"]


def test_debrief_obsidian_prompts_are_concise():
    from course_lib.curriculum import DISTRICTS

    debriefs = [s for d in DISTRICTS for s in d["steps"] if s["kind"] == "debrief"]
    assert len(debriefs) == 9
    for step in debriefs:
        assert step["obsidian_prompt"].startswith("Close this tab")
        for concept in step["obsidian_concepts"]:
            assert 2 <= len(concept.split()) <= 6, concept
            assert not any(ch in concept for ch in "=()$\\"), concept


def test_m8_set_encoder_challenge_passes():
    from course_lib.studio_server import execute_challenge

    solution = """import numpy as np

def masked_mean_pool(opp_embeds: np.ndarray, opp_mask: np.ndarray) -> np.ndarray:
    m = opp_mask[..., None].astype(np.float32)
    total = (opp_embeds * m).sum(axis=-2)
    denom = np.maximum(m.sum(axis=-2), 1.0)
    return (total / denom).astype(np.float32)
"""
    res = execute_challenge("m8_set_encoder", solution)
    assert res["passed"], res


def _all_strings(obj):
    if isinstance(obj, str):
        yield obj
    elif isinstance(obj, dict):
        for v in obj.values():
            yield from _all_strings(v)
    elif isinstance(obj, (list, tuple)):
        for v in obj:
            yield from _all_strings(v)


def test_districts_follow_nine_unit_teaching_order():
    from course_lib.curriculum import DISTRICTS

    assert [d["id"] for d in DISTRICTS] == ["M0", "M1", "M6", "M2", "M3", "M4", "M5", "M7", "M8"]


def test_lesson_step_ids_partition_every_unit_in_order():
    from course_lib.curriculum import DISTRICTS

    for d in DISTRICTS:
        lesson_ids = [sid for lesson in d["lessons"] for sid in lesson["step_ids"]]
        assert lesson_ids == [s["id"] for s in d["steps"]], d["id"]


def test_no_em_dashes_in_any_step():
    from course_lib.curriculum import DISTRICTS

    for d in DISTRICTS:
        for step in d["steps"]:
            for text in _all_strings(step):
                assert "—" not in text, (step["id"], text[:80])


def test_m5_is_not_framed_as_final_wrap_up():
    from course_lib.curriculum import DISTRICTS

    m5 = next(d for d in DISTRICTS if d["id"] == "M5")
    for lesson in m5["lessons"]:
        assert "final wrap-up" not in lesson["title"].lower()
    debrief = next(s for s in m5["steps"] if s["id"] == "m5_s5")
    assert "Unit 8" in debrief["story"]


def test_m8_opening_and_card_teach_transfer_without_repo_internals():
    from course_lib.curriculum import STEPS_BY_ID
    from course_lib.srs import CARDS_BY_ID

    beat0 = STEPS_BY_ID["m8_s1"][1]["beats"][0]["md"]
    card = CARDS_BY_ID["M8-1"]
    for text in (beat0, STEPS_BY_ID["m8_s1"][1]["story"], card.front, card.back):
        for internal in ("encode_baseline", "Engine.reset", "Slopoly"):
            assert internal not in text, (internal, text)


def test_inline_check_options_are_length_balanced():
    from course_lib.curriculum import DISTRICTS

    for d in DISTRICTS:
        for step in d["steps"]:
            for i, beat in enumerate(step.get("beats", [])):
                if "check" not in beat:
                    continue
                lens = [len(o) for o in beat["check"]["options"]]
                unbalanced = max(lens) - min(lens) > 30 and max(lens) > 1.7 * min(lens)
                assert not unbalanced, (step["id"], i, lens)


def test_anki_subdecks_sort_in_teaching_order():
    from course_lib.anki import MODULE_SUBDECKS
    from course_lib.curriculum import DISTRICTS

    order = [d["id"] for d in DISTRICTS]
    assert sorted(MODULE_SUBDECKS, key=MODULE_SUBDECKS.get) == order


def test_no_center_dots_and_md_beats_are_short():
    from course_lib.curriculum import DISTRICTS
    from course_lib.srs import CARD_BANK

    for d in DISTRICTS:
        for step in d["steps"]:
            for text in _all_strings(step):
                assert "·" not in text, (step["id"], text[:80])
            if step["kind"] == "story_concept":
                assert step.get("beats") and step.get("sources"), step["id"]
            for i, beat in enumerate(step.get("beats", [])):
                if "md" in beat:
                    n = len(beat["md"].split())
                    assert 25 <= n <= 65, (step["id"], i, n)
    for card in CARD_BANK:
        for text in (card.front, card.back):
            assert "—" not in text and "·" not in text, card.card_id


def test_story_continuity_after_reorder():
    from course_lib.curriculum import STEPS_BY_ID

    assert "Unit 3" in STEPS_BY_ID["m1_s6"][1]["story"]
    m4_end = STEPS_BY_ID["m4_s10"][1]["story"]
    assert "one unit remains" not in m4_end.lower()
    for unit in ("Unit 7", "Unit 8", "Unit 9"):
        assert unit in m4_end, unit


def test_maya_precision_regressions():
    from course_lib.curriculum import STEPS_BY_ID
    from course_lib.srs import CARDS_BY_ID

    ev_hint = dict(STEPS_BY_ID["m4_s7"][1]["hints"])["Hint"]
    assert "1 - \\mathrm{Var}(y - \\hat{y})" in ev_hint and "ignores log-probs" in ev_hint
    assert "half" not in STEPS_BY_ID["m7_s4d"][1]["question"].lower()
    assert "\\varepsilon = 0.2" in STEPS_BY_ID["m4_s1"][1]["beats"][5]["check"]["prompt"]
    assert "positive unmasked probability" in STEPS_BY_ID["m2_s3"][1]["prompt"]
    assert "positive unmasked probability" in CARDS_BY_ID["M2-6"].back
    assert "Net2Wider" not in " ".join(STEPS_BY_ID["m8_s5"][1]["obsidian_concepts"])
    assert "balances seat exposure" in CARDS_BY_ID["M5-4"].back
    assert "prevent" not in CARDS_BY_ID["M8-4"].front.lower()


def test_lesson_chest_opens_once_and_full_stocks_fall_back_to_gems(studio, tmp_path):
    from course_lib.dopamine import GamificationState, open_lesson_chest, roll_lesson_chest

    from course_lib.curriculum import DISTRICTS

    lesson = DISTRICTS[0]["lessons"][0]
    assert studio.post("/api/chest/open", json={"lesson_id": "not-a-lesson"}).status_code == 404
    # An unfinished lesson has no chest yet.
    assert studio.post("/api/chest/open", json={"lesson_id": lesson["id"]}).status_code == 409
    _write_gam(studio.gam_path, completed_events=[f"step-{sid}" for sid in lesson["step_ids"]])
    first = studio.post("/api/chest/open", json={"lesson_id": lesson["id"]})
    assert first.status_code == 200
    assert first.json()["reward"]["kind"] in {"gems", "boost", "freeze"}
    assert studio.post("/api/chest/open", json={"lesson_id": lesson["id"]}).status_code == 409

    full = GamificationState(streak_freezes=2, xp_boost_tokens=10)
    assert roll_lesson_chest(0.999, full) == {"kind": "gems", "amount": 10}  # freeze slot is full
    assert roll_lesson_chest(0.975, full) == {"kind": "gems", "amount": 10}   # boost stock is full
    assert roll_lesson_chest(0.0, full) == {"kind": "gems", "amount": 5}

    path = tmp_path / "chest.json"
    state, reward = open_lesson_chest("lesson-x", path=path, roll=0.999)
    assert reward == {"kind": "freeze", "amount": 1} and state.streak_freezes == 2
    tokens = state.xp_boost_tokens
    state, reward = open_lesson_chest("lesson-y", path=path, roll=0.975)
    assert reward == {"kind": "boost", "amount": 1}
    assert state.xp_boost_pct == 200 and state.xp_boost_until
    assert state.xp_boost_tokens == tokens and state.badge_boost_uses == 1


def test_wrong_quiz_answer_does_not_unlock_lesson_cards(studio):
    from course_lib import studio_server
    from course_lib.curriculum import DISTRICTS, cards_unlocked_by_step
    from course_lib.srs import load_srs_state

    step = next(s for d in DISTRICTS for s in d["steps"] if s["kind"] == "mcq" and cards_unlocked_by_step(s["id"]))
    wrong = (step["correct_index"] + 1) % len(step["options"])
    assert studio.post("/api/quiz", json={"step_id": step["id"], "choice": wrong}).json()["correct"] is False
    srs = load_srs_state(studio_server.DEFAULT_STATE_PATH)
    assert not any(srs[c].unlocked for c in cards_unlocked_by_step(step["id"]))
    assert studio.post("/api/quiz", json={"step_id": step["id"], "choice": step["correct_index"]}).json()["correct"] is True
    srs = load_srs_state(studio_server.DEFAULT_STATE_PATH)
    assert all(srs[c].unlocked for c in cards_unlocked_by_step(step["id"]))
