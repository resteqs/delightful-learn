"""Interactive lab simulations for the course, run by the studio's /api/run_lab endpoint.

The endpoint keeps the HTTP surface (request schema, 422/400 mapping); this module holds the
per-lab computation. Invalid lab knobs raise ValueError, which the endpoint maps to HTTP 422.
"""

from __future__ import annotations

import math

import numpy as np
import torch
import torch.nn as nn
from torch.distributions import Categorical

from course_lib.envs import (
    CautiousBuyerBot,
    GreedyBuyerBot,
    GridWorldEnv,
    KeyAndDoorEnv,
    Probe4Bandit,
    Probe5ObsBandit,
    RandomLegalBot,
    RentRaceSingleAgentEnv,
)


def gae_advantages(rew, val, term, trunc, final_v, last_v, gamma, lam, zero_trunc_bootstrap=False) -> np.ndarray:
    """GAE over a flat buffer of concatenated episodes.

    `terminated` zeroes the bootstrap value; `truncated` still bootstraps V(s_final) from `final_v`.
    Either flag stops the advantage from carrying across the episode boundary.
    `zero_trunc_bootstrap=True` reproduces the classic bug of treating truncation as termination."""
    T = len(rew)
    adv = np.zeros(T, dtype=np.float32)
    gae = 0.0
    for t in range(T - 1, -1, -1):
        dt = term[t] or trunc[t]
        nv = final_v[t] if dt else (val[t + 1] if t + 1 < T else last_v)
        nt = 0.0 if (dt if zero_trunc_bootstrap else term[t]) else 1.0
        delta = rew[t] + gamma * nt * nv - val[t]
        gae = delta + gamma * lam * (0.0 if dt else 1.0) * gae
        adv[t] = gae
    return adv


LAB_PARAM_BOUNDS: dict[str, tuple[float, float]] = {
    "alpha": (0.001, 1.0),
    "gamma": (0.0, 0.999),
    "lr": (1e-5, 1.0),
    "eps": (0.01, 0.9),
}
PPO_BUGS = ("bug_same_logp", "bug_no_mask_recompute", "bug_flipped_entropy", "bug_zero_trunc_bootstrap")


def _lab_param(params: dict, name: str, default: float) -> float:
    """Parse a numeric lab knob; reject non-numeric, NaN/inf and out-of-range values."""
    raw = params.get(name, default)
    if isinstance(raw, bool):
        raise ValueError(f"Parameter {name!r} must be a number")
    try:
        val = float(raw)
    except (TypeError, ValueError):
        raise ValueError(f"Parameter {name!r} must be a number, got {raw!r}") from None
    lo, hi = LAB_PARAM_BOUNDS[name]
    if not math.isfinite(val) or not (lo <= val <= hi):
        raise ValueError(f"Parameter {name!r} must be a finite number in [{lo}, {hi}]")
    return val


def run_course_lab(lab: str, params: dict) -> dict | None:
    """Run one interactive lab with `params`; returns its result payload, None for unknown labs."""
    if lab == "gridworld":
        alpha = _lab_param(params, "alpha", 0.15)
        gamma = _lab_param(params, "gamma", 0.95)
        env = GridWorldEnv(step_cost=-0.04, slip=0.0, seed=0)
        Q = np.zeros((16, 4), dtype=np.float64)
        rng = np.random.default_rng(0)
        snaps = {}
        for ep in range(1, 401):
            s = env.reset()
            for _ in range(30):
                a = int(rng.integers(0, 4)) if rng.random() < 0.2 else int(np.argmax(Q[s]))
                ns, r, term, trunc = env.step(a)
                Q[s, a] += alpha * ((r if term else r + gamma * np.max(Q[ns])) - Q[s, a])
                s = ns
                if term or trunc:
                    break
            if ep in (10, 50, 400):
                V = np.max(Q, axis=1).copy()
                V[15] = 1.0
                V[5] = -1.0
                V[11] = -1.0
                arrows = [int(np.argmax(Q[i])) for i in range(16)]
                snaps[str(ep)] = {"V": [round(float(x), 2) for x in V], "arrows": arrows}

        # Also MC vs TD random walk RMSE
        true_v = np.array([1, 2, 3, 4, 5], dtype=np.float64) / 6.0
        rng2 = np.random.default_rng(42)
        V_mc, V_td = np.full(5, 0.5), np.full(5, 0.5)
        err_mc, err_td = [], []
        for _ in range(120):
            s, traj = 2, []
            while True:
                ns = s + (1 if rng2.random() < 0.5 else -1)
                r, done = (0.0, True) if ns < 0 else ((1.0, True) if ns > 4 else (0.0, False))
                traj.append((s, r))
                V_td[s] += 0.1 * ((r if done else r + V_td[ns]) - V_td[s])
                if done:
                    break
                s = ns
            G = traj[-1][1]
            for st, _ in traj:
                V_mc[st] += 0.1 * (G - V_mc[st])
            err_mc.append(round(float(np.sqrt(np.mean((V_mc - true_v) ** 2))), 4))
            err_td.append(round(float(np.sqrt(np.mean((V_td - true_v) ** 2))), 4))
        return {"lab_type": lab, "snapshots": snaps, "err_mc": err_mc, "err_td": err_td}

    if lab == "probes_4_5":
        def _train(env_cls):
            torch.manual_seed(0)
            env = env_cls(seed=0)
            net = nn.Sequential(nn.Linear(1, 16), nn.Tanh(), nn.Linear(16, 2))
            opt = torch.optim.Adam(net.parameters(), lr=0.08)
            hist = []
            for _ in range(120):
                lps, rs = [], []
                for _ in range(16):
                    o, _ = env.reset()
                    dist = Categorical(logits=net(torch.tensor(o)))
                    a = dist.sample()
                    res = env.step(int(a.item()))
                    lps.append(dist.log_prob(a)); rs.append(res.reward)
                rt = torch.tensor(rs, dtype=torch.float32)
                loss = -(torch.stack(lps) * (rt - rt.mean())).mean()
                opt.zero_grad(); loss.backward(); opt.step()
                hist.append(round(float(np.mean(rs)), 3))
            return hist, net

        h4, _ = _train(Probe4Bandit)
        h5, net5 = _train(Probe5ObsBandit)
        with torch.no_grad():
            p_neg = torch.softmax(net5(torch.tensor([-1.0])), dim=-1).tolist()
            p_pos = torch.softmax(net5(torch.tensor([+1.0])), dim=-1).tolist()
        return {
            "lab_type": lab,
            "probe4": h4,
            "probe5": h5,
            "p_neg": [round(x, 3) for x in p_neg],
            "p_pos": [round(x, 3) for x in p_pos],
        }

    if lab == "ppo_epoch_drift":
        lr = _lab_param(params, "lr", 0.12)
        eps = _lab_param(params, "eps", 0.2)
        torch.manual_seed(7)
        obs = torch.randn(128, 4)
        acts = torch.randint(0, 3, (128,))
        adv = torch.randn(128)
        adv = (adv - adv.mean()) / (adv.std() + 1e-8)
        base = nn.Sequential(nn.Linear(4, 16), nn.Tanh(), nn.Linear(16, 3))
        with torch.no_grad():
            old_lp = Categorical(logits=base(obs)).log_prob(acts)

        out = {}
        for key, use_clip in (("unclipped", False), ("clipped", True)):
            net = nn.Sequential(nn.Linear(4, 16), nn.Tanh(), nn.Linear(16, 3))
            net.load_state_dict(base.state_dict())
            opt = torch.optim.Adam(net.parameters(), lr=lr)
            epochs = []
            for _ in range(4):
                new_lp = Categorical(logits=net(obs)).log_prob(acts)
                r = torch.exp(new_lp - old_lp)
                r_np = r.detach().numpy()
                counts, edges = np.histogram(r_np, bins=16, range=(0.4, 1.6))
                epochs.append({
                    "counts": counts.tolist(),
                    "clipfrac": round(float(np.mean(np.abs(r_np - 1.0) > eps)), 3),
                    "max_r": round(float(np.max(r_np)), 2),
                })
                surr = torch.minimum(r * adv, torch.clamp(r, 1 - eps, 1 + eps) * adv) if use_clip else (r * adv)
                opt.zero_grad(); (-surr.mean()).backward(); opt.step()
            out[key] = epochs
        return {"lab_type": lab, "eps": eps, "lr": lr, "runs": out}

    if lab == "ppo_bug_lab":
        bug = params.get("bug", "bug_same_logp")
        if bug not in PPO_BUGS:
            raise ValueError(f"Unknown bug {bug!r}; expected one of {list(PPO_BUGS)}")

        def _run(bug_name):
            torch.manual_seed(0); np.random.seed(0)
            env = KeyAndDoorEnv(max_steps=4, auto_forced=False, seed=0)
            actor = nn.Sequential(nn.Linear(5, 24), nn.Tanh(), nn.Linear(24, 3))
            critic = nn.Sequential(nn.Linear(5, 24), nn.Tanh(), nn.Linear(24, 1))
            opt = torch.optim.Adam(list(actor.parameters()) + list(critic.parameters()), lr=2.5e-2)
            gamma, lam, eps, vf_coef = 0.95, 0.95, 0.2, 0.5
            ent_coef = 0.15 if bug_name == "bug_flipped_entropy" else 0.02
            hist = {k: [] for k in ("mean_return", "approx_kl", "clip_fraction", "entropy", "value_loss", "explained_variance")}
            for _ in range(30):
                obs_b, act_b, mask_b, rew_b, term_b, trunc_b, val_b, lp_b, fv_b, ep_r = [], [], [], [], [], [], [], [], [], []
                o, m = env.reset(); cur = 0.0
                for _ in range(64):
                    ot, mt = torch.tensor(o, dtype=torch.float32), torch.tensor(m, dtype=torch.bool)
                    with torch.no_grad():
                        dist = Categorical(logits=actor(ot).masked_fill(~mt, -1e9))
                        a = dist.sample(); lp = dist.log_prob(a); v = critic(ot).squeeze(-1)
                    res = env.step(int(a.item())); cur += res.reward
                    with torch.no_grad():
                        fv = float(critic(torch.tensor(res.obs, dtype=torch.float32)).item()) if res.done else 0.0
                    obs_b.append(o); act_b.append(int(a.item())); mask_b.append(m); rew_b.append(res.reward)
                    term_b.append(res.terminated); trunc_b.append(res.truncated); val_b.append(float(v)); lp_b.append(float(lp)); fv_b.append(fv)
                    if res.done:
                        ep_r.append(cur); cur = 0.0; o, m = env.reset()
                    else:
                        o, m = res.obs, res.legal_mask
                with torch.no_grad():
                    last_v = float(critic(torch.tensor(o, dtype=torch.float32)).item())
                adv = gae_advantages(rew_b, val_b, term_b, trunc_b, fv_b, last_v, gamma, lam,
                                     zero_trunc_bootstrap=bug_name == "bug_zero_trunc_bootstrap")
                rets = adv + np.array(val_b, dtype=np.float32)
                ot = torch.tensor(np.array(obs_b), dtype=torch.float32); at = torch.tensor(act_b, dtype=torch.long)
                mt = torch.tensor(np.array(mask_b), dtype=torch.bool); olp = torch.tensor(lp_b, dtype=torch.float32)
                advt = torch.tensor((adv - adv.mean()) / (adv.std() + 1e-8), dtype=torch.float32); rett = torch.tensor(rets, dtype=torch.float32)
                kls, cfs, ents, vls = [], [], [], []
                for _ in range(4):
                    logits = actor(ot)
                    dist = Categorical(logits=logits) if bug_name == "bug_no_mask_recompute" else Categorical(logits=logits.masked_fill(~mt, -1e9))
                    nlp = dist.log_prob(at)
                    ref = nlp if bug_name == "bug_same_logp" else olp
                    lr_t = nlp - ref; r = torch.exp(lr_t)
                    surr = torch.minimum(r * advt, torch.clamp(r, 1 - eps, 1 + eps) * advt)
                    vl = 0.5 * ((critic(ot).squeeze(-1) - rett) ** 2).mean()
                    ent = dist.entropy().mean()
                    loss = -surr.mean() + vf_coef * vl + ((+ent_coef * ent) if bug_name == "bug_flipped_entropy" else (-ent_coef * ent))
                    opt.zero_grad(); loss.backward()
                    torch.nn.utils.clip_grad_norm_(list(actor.parameters()) + list(critic.parameters()), 0.5)
                    opt.step()
                    with torch.no_grad():
                        kls.append(float(((r - 1.0) - lr_t).mean()))
                        cfs.append(float((torch.abs(r - 1.0) > eps).float().mean()))
                        ents.append(float(ent)); vls.append(float(vl))
                vy = float(np.var(rets))
                hist["mean_return"].append(round(float(np.mean(ep_r)) if ep_r else 0.0, 4))
                hist["approx_kl"].append(round(float(np.mean(kls)), 4))
                hist["clip_fraction"].append(round(float(np.mean(cfs)), 4))
                hist["entropy"].append(round(float(np.mean(ents)), 4))
                hist["value_loss"].append(round(float(np.mean(vls)), 4))
                hist["explained_variance"].append(round(float(1.0 - np.var(rets - np.array(val_b)) / vy) if vy > 1e-8 else 0.0, 4))
            return hist

        return {"lab_type": lab, "bug": bug, "healthy": _run(None), "broken": _run(bug)}

    if lab == "rent_race":
        def _train_rr(mode):
            torch.manual_seed(1); np.random.seed(1)
            env = RentRaceSingleAgentEnv(opponent=RandomLegalBot(), learner_seat=0, reward_mode=mode, gamma=0.98, seed=1)
            actor = nn.Sequential(nn.Linear(env.obs_dim, 32), nn.Tanh(), nn.Linear(32, 2))
            critic = nn.Sequential(nn.Linear(env.obs_dim, 32), nn.Tanh(), nn.Linear(32, 1))
            opt = torch.optim.Adam(list(actor.parameters()) + list(critic.parameters()), lr=2.0e-2)
            s_rets, wrs, ep_i = [], [], 0
            for _ in range(45):
                obs_b, act_b, mask_b, rew_b, term_b, trunc_b, val_b, lp_b, fv_b, ep_r, ep_w = [], [], [], [], [], [], [], [], [], [], []
                env.learner_seat = ep_i % 2; o, m = env.reset(); cur = 0.0
                for _ in range(112):
                    if env.env.done:
                        ep_i += 1; env.learner_seat = ep_i % 2; o, m = env.reset()
                    ot, mt = torch.tensor(o, dtype=torch.float32), torch.tensor(m, dtype=torch.bool)
                    with torch.no_grad():
                        dist = Categorical(logits=actor(ot).masked_fill(~mt, -1e9))
                        a = dist.sample(); lp = dist.log_prob(a); v = critic(ot).squeeze(-1)
                    res = env.step(int(a.item())); cur += res.reward
                    with torch.no_grad():
                        fv = float(critic(torch.tensor(res.obs, dtype=torch.float32)).item()) if res.done else 0.0
                    obs_b.append(o); act_b.append(int(a.item())); mask_b.append(m); rew_b.append(res.reward)
                    term_b.append(res.terminated); trunc_b.append(res.truncated); val_b.append(float(v)); lp_b.append(float(lp)); fv_b.append(fv)
                    if res.done:
                        ep_r.append(cur); ep_w.append(1.0 if res.info["won"] else 0.0); cur = 0.0
                        ep_i += 1; env.learner_seat = ep_i % 2; o, m = env.reset()
                    else:
                        o, m = res.obs, res.legal_mask
                with torch.no_grad():
                    lv = float(critic(torch.tensor(o, dtype=torch.float32)).item())
                # Truncated games bootstrap V(s_final); only true termination zeroes the next value.
                adv = gae_advantages(rew_b, val_b, term_b, trunc_b, fv_b, lv, 0.98, 0.95)
                rets = adv + np.array(val_b, dtype=np.float32)
                ot = torch.tensor(np.array(obs_b), dtype=torch.float32); at = torch.tensor(act_b, dtype=torch.long)
                mt = torch.tensor(np.array(mask_b), dtype=torch.bool); olp = torch.tensor(lp_b, dtype=torch.float32)
                advt = torch.tensor((adv - adv.mean()) / (adv.std() + 1e-8), dtype=torch.float32); rett = torch.tensor(rets, dtype=torch.float32)
                for _ in range(3):
                    dist = Categorical(logits=actor(ot).masked_fill(~mt, -1e9))
                    r = torch.exp(dist.log_prob(at) - olp)
                    surr = torch.minimum(r * advt, torch.clamp(r, 0.8, 1.2) * advt)
                    loss = -surr.mean() + 0.5 * ((critic(ot).squeeze(-1) - rett) ** 2).mean() - 0.02 * dist.entropy().mean()
                    opt.zero_grad(); loss.backward()
                    torch.nn.utils.clip_grad_norm_(list(actor.parameters()) + list(critic.parameters()), 0.5)
                    opt.step()
                s_rets.append(round(float(np.mean(ep_r)) if ep_r else 0.0, 3))
                wrs.append(round(float(np.mean(ep_w)) if ep_w else 0.5, 3))
            return actor, s_rets, wrs

        def _eval(actor, opp, n_games=160):
            s0, s1 = [], []
            for i in range(n_games):
                seat = 0 if i < n_games // 2 else 1
                env = RentRaceSingleAgentEnv(opponent=opp, learner_seat=seat, reward_mode="sparse", seed=10_000 + i)
                o, m = env.reset(seed=10_000 + i)
                while not env.env.done:
                    with torch.no_grad():
                        a = int(torch.argmax(actor(torch.tensor(o, dtype=torch.float32)).masked_fill(~torch.tensor(m, dtype=torch.bool), -1e9)).item())
                    res = env.step(a); o, m = res.obs, res.legal_mask
                (s0 if seat == 0 else s1).append(1.0 if env.env.winner == seat else 0.0)
            aw = np.array(s0 + s1)
            p = float(aw.mean())
            ci = float(1.96 * np.sqrt(max(p * (1 - p), 1e-6) / len(aw)))
            return {"mean": round(p, 3), "ci": round(ci, 3), "seat0": round(float(np.mean(s0)), 3), "seat1": round(float(np.mean(s1)), 3)}

        actors, curves = {}, {}
        for mode in ("sparse", "naive_hoard", "potential_nw"):
            net, sr, wr = _train_rr(mode)
            actors[mode] = net
            curves[mode] = {"shaped_return": sr, "win_rate": wr}
        evals = {
            "potential_nw vs Random": _eval(actors["potential_nw"], RandomLegalBot()),
            "naive_hoard vs Random": _eval(actors["naive_hoard"], RandomLegalBot()),
            "potential_nw vs Greedy": _eval(actors["potential_nw"], GreedyBuyerBot()),
            "potential_nw vs Cautious": _eval(actors["potential_nw"], CautiousBuyerBot()),
        }
        return {"lab_type": lab, "curves": curves, "evals": evals}

    return None
