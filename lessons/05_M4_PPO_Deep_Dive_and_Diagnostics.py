# %% [markdown]
# # Module 4 — PPO Deep Dive, Ticket `#21` Tensor Lab & Bug Hunting
# **Est. time:** ~3.5 h · **Slopoly:** **`#21` (YOUR primary ticket!)** & `#19` (pair partner)
#
# Every coding exercise uses small self-contained synthetic tensors (never `slopoly_rl/ppo.py`)
# so you build real muscle memory and can implement & explain every line of `#21` yourself!

# %% Setup & Active Recall Warm-Up (From M0–M3)
import numpy as np
import torch
import torch.nn as nn
from torch.distributions import Categorical
import matplotlib.pyplot as plt

from course_lib.envs import KeyAndDoorEnv
from course_lib.viz import (
    apply_brilliant_style,
    plot_ppo_clip,
    plot_ratio_drift_epochs,
    plot_diagnostics_dashboard,
)
from course_lib.quiz import zed_callout, zed_mcq, zed_numeric, zed_poe, zed_hint, zed_obsidian_concepts
from course_lib.srs import unlock_module, zed_warmup

apply_brilliant_style()
unlock_module("M4")
zed_warmup(modules=["M0", "M1", "M2", "M3"], reveal=False, rate=None, max_cards=4)

# %% 1. PPO Clip Bridged From RLHF Trust Regions
zed_callout(
    "PPO Clip = Trust Region (Like KL-Regularized RLHF)",
    "Ratio `r(θ) = exp(log π_new - log π_old)`. Before any gradient step, `r(θ) = 1.0`.\n"
    "Clipping `r(θ)` to `[1 - ε, 1 + ε]` flattens the surrogate so gradients drop to **0** if a minibatch tries to push the policy too far in one rollout!",
    kind="bridge",
)

# %% 2. Visual Explorer: PPO Clipped Surrogate L^CLIP(r, A) (edit EPS and R_TEST!)
EPS = 0.20      # <-- Try 0.10, 0.20, 0.35!
R_TEST = 1.30   # <-- Try 0.70, 1.00, 1.30 and watch which branch is flat (grad=0)!

plot_ppo_clip(eps=EPS, r_marker=R_TEST)
plt.show()

# %% Hand-Checks (#21 Guiding Question 1 & Suggested Step 3!)
zed_numeric(
    card_id="M4-2",
    question="Single sample: r = 1.3, A = +1.0, ε = 0.2. What is min(r·A, clip(r, 1-ε, 1+ε)·A)?",
    expected=1.2,
    answer=None,  # <-- Fill in!
    tol=1e-4,
    explanation="min(1.3, 1.2) = 1.2. Clipped branch wins -> ∂L/∂r = 0!",
    hints=[("Hint", "clip(1.3, 0.8, 1.2) = 1.2.")],
    hint_rung=0,
)
zed_numeric(
    card_id="M4-3",
    question="Now flip ONLY the advantage sign: r = 1.3, A = -1.0, ε = 0.2. What is L^CLIP?",
    expected=-1.3,
    answer=None,  # <-- Fill in!
    tol=1e-4,
    explanation="min(-1.3, -1.2) = -1.3! Unclipped branch wins -> NON-ZERO gradient pulls the bad action back down!",
    hints=[("Hint", "Between -1.3 and -1.2, which is smaller?")],
    hint_rung=0,
)

# %% Visual Proof: Epoch-by-Epoch Ratio Drift (Unclipped PG vs. PPO Clip) — edit LR!
LR = 0.12   # <-- Try 0.05 vs 0.15!
EPS_DRIFT = 0.20

torch.manual_seed(7)
obs = torch.randn(128, 4)
actions = torch.randint(0, 3, (128,))
adv = torch.randn(128)
adv = (adv - adv.mean()) / (adv.std() + 1e-8)
base = nn.Sequential(nn.Linear(4, 16), nn.Tanh(), nn.Linear(16, 3))
with torch.no_grad():
    old_logp = Categorical(logits=base(obs)).log_prob(actions)

for label, use_clip in [("Unclipped PG (ratios explode!)", False), (f"PPO Clipped (ε={EPS_DRIFT})", True)]:
    net = nn.Sequential(nn.Linear(4, 16), nn.Tanh(), nn.Linear(16, 3))
    net.load_state_dict(base.state_dict())
    opt = torch.optim.Adam(net.parameters(), lr=LR)
    epoch_ratios = []
    for _ in range(4):
        new_logp = Categorical(logits=net(obs)).log_prob(actions)
        r = torch.exp(new_logp - old_logp)
        epoch_ratios.append(r.detach().numpy())
        surr = torch.minimum(r * adv, torch.clamp(r, 1 - EPS_DRIFT, 1 + EPS_DRIFT) * adv) if use_clip else (r * adv)
        opt.zero_grad(); (-surr.mean()).backward(); opt.step()
    plot_ratio_drift_epochs(epoch_ratios, eps=EPS_DRIFT, title=label)
    plt.show()

# %% 3A. Ticket #21 Tensor Exercise A — Clipped Surrogate + Zero-Grad Verification
zed_hint(
    "Hints for Exercise 4A",
    [
        ("Guiding question", "How do you compute `ratio` stably from `new_logp` and `old_logp`?"),
        ("Hint", "`ratio = torch.exp(new_logp - old_logp)`; return `(ratio, torch.minimum(ratio * adv, torch.clamp(ratio, 1-eps, 1+eps) * adv))`."),
    ],
    rung=0,
)

def toy_clipped_surrogate(new_logp, old_logp, advantages, eps=0.2):
    """Return (ratio, per_sample_surrogate) for PPO-Clip."""
    # TODO: Implement (3 lines).
    raise NotImplementedError("Fill in toy_clipped_surrogate!")

try:
    old_lp = torch.zeros(4)
    new_lp = torch.log(torch.tensor([0.7, 1.3, 0.7, 1.3])).requires_grad_(True)
    adv_t = torch.tensor([1.0, 1.0, -1.0, -1.0])
    ratio, surr = toy_clipped_surrogate(new_lp, old_lp, adv_t, eps=0.2)
    assert torch.allclose(surr, torch.tensor([0.7, 1.2, -0.8, -1.3]), atol=1e-5)
    surr.sum().backward()
    grads = new_lp.grad.detach().numpy()
    assert abs(grads[0]) > 0.1 and abs(grads[3]) > 0.1 and abs(grads[1]) < 1e-6 and abs(grads[2]) < 1e-6
    print(f"✅ Exercise 4A PASSED! surr={surr.detach().numpy().round(3)}, grads={grads.round(3)}")
except NotImplementedError:
    print("✏️ Implement toy_clipped_surrogate above, then re-run!")

# %% 3B. Ticket #21 Tensor Exercise B — Scalar Loss Signs & Global Gradient Clipping
def toy_ppo_total_loss(surrogate, values, returns, entropy, vf_coef=0.5, ent_coef=0.01):
    """Return (total_loss, policy_loss, value_loss) to MINIMIZE with Adam."""
    # TODO: Maximize surrogate (-surr.mean), minimize value MSE, maximize entropy (-ent_coef * entropy.mean)!
    raise NotImplementedError("Fill in toy_ppo_total_loss!")

try:
    surr_p = torch.tensor([0.5], requires_grad=True)
    val_p = torch.tensor([1.0], requires_grad=True)
    ent_p = torch.tensor([0.4], requires_grad=True)
    tot, pl, vl = toy_ppo_total_loss(surr_p, val_p, torch.tensor([3.0]), ent_p, vf_coef=0.5, ent_coef=0.01)
    tot.backward()
    assert surr_p.grad.item() < 0 and val_p.grad.item() < 0 and ent_p.grad.item() < 0
    w = torch.tensor([0.0, 0.0], requires_grad=True)
    w.grad = torch.tensor([3.0, 4.0])
    pre_norm = torch.nn.utils.clip_grad_norm_([w], max_norm=2.0)
    assert abs(float(pre_norm) - 5.0) < 1e-5 and torch.allclose(w.grad, torch.tensor([1.2, 1.6]), atol=1e-5)
    print("✅ Exercise 4B PASSED! All 3 loss signs & global grad clipping verified!")
except NotImplementedError:
    print("✏️ Implement toy_ppo_total_loss above, then re-run!")

# %% 3C. Ticket #21 Tensor Exercise C — Diagnostics (approx_kl, clip_fraction, explained_variance)
def toy_ppo_diagnostics(new_logp, old_logp, values, returns, eps=0.2):
    """Return dict with keys 'approx_kl', 'clip_fraction', 'explained_variance'."""
    # TODO: d = new_logp - old_logp; approx_kl = mean((exp(d)-1)-d); clip_fraction = mean(|r-1| > eps); EV = 1 - Var(y-yhat)/Var(y)
    raise NotImplementedError("Fill in toy_ppo_diagnostics!")

try:
    old_lp = torch.zeros(4)
    new_lp = torch.log(torch.tensor([0.7, 1.0, 1.3, 1.0]))
    rets = torch.tensor([1.0, 2.0, 3.0, 4.0])
    d_exact = toy_ppo_diagnostics(new_lp, old_lp, rets.clone(), rets, eps=0.2)
    assert abs(d_exact["clip_fraction"] - 0.5) < 1e-5 and d_exact["approx_kl"] > 0 and abs(d_exact["explained_variance"] - 1.0) < 1e-5
    d_const = toy_ppo_diagnostics(old_lp, old_lp, torch.full((4,), 2.5), rets, eps=0.2)
    assert abs(d_const["explained_variance"]) < 1e-5
    d_biased = toy_ppo_diagnostics(old_lp, old_lp, rets + 10.0, rets, eps=0.2)
    assert abs(d_biased["explained_variance"] - 1.0) < 1e-5
    print("✅ Exercise 4C PASSED! (Note: +10 biased values still have EV=1.0 — always pair EV with value_loss!)")
except NotImplementedError:
    print("✏️ Implement toy_ppo_diagnostics above, then re-run!")

# %% 4. "Break It On Purpose": 4 Live PPO Diagnostic Dashboards!
# Change BUG_TO_INSPECT below and re-run to inspect all 4 classic silent RL bugs!
BUG_TO_INSPECT = "bug_same_logp"  # Options: "bug_same_logp", "bug_no_mask_recompute", "bug_flipped_entropy", "bug_zero_trunc_bootstrap"

def _masked_cat(logits, mask):
    return Categorical(logits=logits.masked_fill(~mask, -1e9))

def run_toy_keydoor_ppo(bug=None, updates=35, seed=0):
    torch.manual_seed(seed); np.random.seed(seed)
    env = KeyAndDoorEnv(max_steps=4, auto_forced=False, seed=seed)
    actor = nn.Sequential(nn.Linear(5, 24), nn.Tanh(), nn.Linear(24, 3))
    critic = nn.Sequential(nn.Linear(5, 24), nn.Tanh(), nn.Linear(24, 1))
    opt = torch.optim.Adam(list(actor.parameters()) + list(critic.parameters()), lr=2.5e-2)
    gamma, lam, eps, vf_coef = 0.95, 0.95, 0.2, 0.5
    ent_coef = 0.15 if bug == "bug_flipped_entropy" else 0.02
    hist = {k: [] for k in ("mean_return", "approx_kl", "clip_fraction", "entropy", "value_loss", "explained_variance")}
    for _ in range(updates):
        obs_b, act_b, mask_b, rew_b, term_b, trunc_b, val_b, logp_b, fval_b, ep_rets = [], [], [], [], [], [], [], [], [], []
        o, m = env.reset(); ep_r = 0.0
        for _ in range(64):
            o_t, m_t = torch.tensor(o, dtype=torch.float32), torch.tensor(m, dtype=torch.bool)
            with torch.no_grad():
                dist = _masked_cat(actor(o_t), m_t); a = dist.sample(); lp = dist.log_prob(a); v = critic(o_t).squeeze(-1)
            res = env.step(int(a.item())); ep_r += res.reward
            with torch.no_grad():
                fv = float(critic(torch.tensor(res.obs, dtype=torch.float32)).item()) if res.done else 0.0
            obs_b.append(o); act_b.append(int(a.item())); mask_b.append(m); rew_b.append(res.reward)
            term_b.append(res.terminated); trunc_b.append(res.truncated); val_b.append(float(v)); logp_b.append(float(lp)); fval_b.append(fv)
            if res.done:
                ep_rets.append(ep_r); ep_r = 0.0; o, m = env.reset()
            else:
                o, m = res.obs, res.legal_mask
        with torch.no_grad():
            last_v = float(critic(torch.tensor(o, dtype=torch.float32)).item())
        T = len(rew_b); adv = np.zeros(T, dtype=np.float32); gae = 0.0
        for t in range(T - 1, -1, -1):
            done_t = term_b[t] or trunc_b[t]
            next_v = fval_b[t] if done_t else (val_b[t + 1] if t + 1 < T else last_v)
            non_term = 0.0 if (done_t if bug == "bug_zero_trunc_bootstrap" else term_b[t]) else 1.0
            delta = rew_b[t] + gamma * non_term * next_v - val_b[t]
            gae = delta + gamma * lam * (0.0 if done_t else 1.0) * gae
            adv[t] = gae
        rets = adv + np.array(val_b, dtype=np.float32)
        obs_t = torch.tensor(np.array(obs_b), dtype=torch.float32)
        act_t = torch.tensor(act_b, dtype=torch.long)
        mask_t = torch.tensor(np.array(mask_b), dtype=torch.bool)
        old_lp_t = torch.tensor(logp_b, dtype=torch.float32)
        adv_t = torch.tensor((adv - adv.mean()) / (adv.std() + 1e-8), dtype=torch.float32)
        ret_t = torch.tensor(rets, dtype=torch.float32)
        kls, cfs, ents, vls = [], [], [], []
        for _ in range(4):
            logits = actor(obs_t)
            dist = Categorical(logits=logits) if bug == "bug_no_mask_recompute" else _masked_cat(logits, mask_t)
            new_lp = dist.log_prob(act_t)
            ref_lp = new_lp if bug == "bug_same_logp" else old_lp_t
            log_r = new_lp - ref_lp; ratio = torch.exp(log_r)
            surr = torch.minimum(ratio * adv_t, torch.clamp(ratio, 1 - eps, 1 + eps) * adv_t)
            v_loss = 0.5 * ((critic(obs_t).squeeze(-1) - ret_t) ** 2).mean()
            ent = dist.entropy().mean()
            loss = -surr.mean() + vf_coef * v_loss + ((+ent_coef * ent) if bug == "bug_flipped_entropy" else (-ent_coef * ent))
            opt.zero_grad(); loss.backward()
            torch.nn.utils.clip_grad_norm_(list(actor.parameters()) + list(critic.parameters()), 0.5)
            opt.step()
            with torch.no_grad():
                kls.append(float(((ratio - 1.0) - log_r).mean()))
                cfs.append(float((torch.abs(ratio - 1.0) > eps).float().mean()))
                ents.append(float(ent)); vls.append(float(v_loss))
        var_y = float(np.var(rets))
        hist["mean_return"].append(float(np.mean(ep_rets)) if ep_rets else 0.0)
        hist["approx_kl"].append(float(np.mean(kls))); hist["clip_fraction"].append(float(np.mean(cfs)))
        hist["entropy"].append(float(np.mean(ents))); hist["value_loss"].append(float(np.mean(vls)))
        hist["explained_variance"].append(float(1.0 - np.var(rets - np.array(val_b)) / var_y) if var_y > 1e-8 else 0.0)
    return hist

healthy_hist = run_toy_keydoor_ppo(bug=None, seed=0)
broken_hist = run_toy_keydoor_ppo(bug=BUG_TO_INSPECT, seed=0)
plot_diagnostics_dashboard(healthy_hist, broken_hist, broken_label=BUG_TO_INSPECT, title=f"Diagnostic Autopsy — {BUG_TO_INSPECT}")
plt.show()

# %% Active Recall Check: Diagnosing a Broken PPO Run
zed_mcq(
    card_id="M4-6",
    question="value_loss drops and explained_variance hits 0.7, YET approx_kl = 0.0000 and clip_fraction = 0.0000 every update, and win rate never moves. Prime suspect?",
    options=[
        "Discount factor γ is too high.",
        "old_log_probs equals live new_log_probs (not frozen during collection), making r(θ) ≡ 1 and zeroing the actor gradient!",
        "Entropy coefficient c2 is too large.",
    ],
    correct_index=1,
    explanations=[
        "γ affects GAE credit assignment, not whether r(θ) moves away from 1.",
        "NAILED IT! Exact signature of Bug 1: critic learns, actor stays frozen with KL=0 and clip_fraction=0.",
        "Large c2 still moves the policy (non-zero KL).",
    ],
    choice=None,  # <-- Set "A", "B", or "C"
)

# %% Ticket #21 Readiness POE Gate
zed_poe(
    gate_id="M4-POE-21",
    prompt="In 2-3 sentences, explain why `explained_variance ≈ 0.0` is dangerous for PPO even if the actor's clipped loss looks fine.",
    prediction="",  # <-- Write your explanation here and re-run!
    reveal_md="If `explained_variance ≈ 0`, the critic is no better than predicting a constant. That makes GAE advantages heavily biased (if λ<1) or extremely noisy (if λ≈1), feeding garbage credit assignment into the actor!",
)

# %% Lock It In — Obsidian Concepts
zed_obsidian_concepts(
    [
        "PPO importance ratio r(θ) & asymmetric clipped surrogate L^CLIP (A>0 vs A<0)",
        "Why PPO allows K minibatch epochs on one rollout batch",
        "PPO total loss signs (-L_clip + c1*L_V - c2*H) & global gradient clipping",
        "Reading PPO diagnostics: approx_kl, clip_fraction, explained_variance, entropy",
    ],
    slopoly_link="Ticket #21 (YOUR primary implementation ticket!) & pair #19",
)
