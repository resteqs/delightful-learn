# %% [markdown]
# # Module 2 — Policy Gradients & Invalid-Action Masking
# **Est. time:** ~2.5 h · **Slopoly:** `#19` (actor + 50-action masking), `#18` (stored `log_probs` & masks)

# %% Setup & Active Recall Warm-Up (From M0–M1)
import numpy as np
import torch
import torch.nn as nn
from torch.distributions import Categorical
import matplotlib.pyplot as plt

from course_lib.envs import Probe4Bandit, Probe5ObsBandit
from course_lib.viz import apply_brilliant_style, plot_logits_mask_entropy, PALETTE
from course_lib.quiz import zed_callout, zed_mcq, zed_poe, zed_hint, zed_obsidian_concepts
from course_lib.srs import unlock_module, zed_warmup

apply_brilliant_style()
unlock_module("M2")
zed_warmup(modules=["M0", "M1"], reveal=False, rate=None, max_cards=4)

# %% 1. REINFORCE Seen Through NLP Eyes
zed_callout(
    "REINFORCE = Cross-Entropy Weighted by Return G_t",
    "Minimizing `-(log_prob(a_t | s_t) * G_t).mean()` pushes UP probability of positive-return actions (just like cross-entropy) and pushes DOWN negative-return actions!",
    kind="bridge",
)
zed_callout(
    "Why You Cannot Reuse the Same Batch Over Multiple Epochs in Vanilla PG",
    "Unlike supervised cross-entropy (bounded ≥ 0), `-log π · G` can race to `-∞` if you keep stepping on stale samples. One update breaks the `τ ~ π_θ` assumption — which is why PPO exists (Module 4).",
    kind="warning",
)

# %% 2. Visual: Why Subtracting a Baseline Slashes Gradient Variance (edit REWARD_SHIFT!)
REWARD_SHIFT = 10.0  # <-- Try 0.0, 10.0, or 30.0 and watch the red variance explode!

rng = np.random.default_rng(0)
actions = rng.integers(0, 2, size=2000)
rewards = np.where(actions == 1, REWARD_SHIFT + 1.0, REWARD_SHIFT - 1.0)
score = np.where(actions == 1, 0.5, -0.5)
grad_no_base = score * rewards
grad_with_base = score * (rewards - rewards.mean())

fig, ax = plt.subplots(figsize=(9.5, 3.6))
ax.hist(grad_no_base, bins=30, alpha=0.55, color=PALETTE["rose"], label=f"No baseline (std={grad_no_base.std():.2f})")
ax.hist(grad_with_base, bins=30, alpha=0.75, color=PALETTE["emerald"], label=f"With baseline (std={grad_with_base.std():.2f})")
ax.axvline(0.5, color=PALETTE["slate"], ls="--", lw=2, label="True expected gradient = +0.50")
ax.set_title(f"Same Expected Gradient, Huge Variance Difference (shift = +{REWARD_SHIFT:.0f})")
ax.set_xlabel("Single-sample policy gradient"); ax.set_ylabel("Count"); ax.legend()
fig.tight_layout()
plt.show()

# %% 3. Visual Explorer: Invalid-Action Masking (-inf logits -> probs -> entropy)
# Edit LOGITS or MASK below and re-run (try making only 1 action True to see H = 0!)
LOGITS = np.array([1.2, 2.5, -0.3, 0.8])
MASK = np.array([True, False, True, True])  # <-- BUY has the highest raw logit, yet is ILLEGAL!

plot_logits_mask_entropy(LOGITS, MASK, action_names=["ROLL", "BUY", "BUILD", "END"])
plt.show()

# %% Predict -> Observe -> Explain: Forgetting Mask on PPO Recompute (#19 & #21)
zed_poe(
    gate_id="M2-POE-mask",
    prompt="During rollout collection you masked illegal actions and stored `old_log_prob = log π_masked(a|s)`. During PPO update you FORGET to apply `legal_mask`. Even with IDENTICAL weights before any step, will `new_log_prob == old_log_prob`?",
    prediction="",  # <-- Write your guess here and re-run!
    reveal_md="**NO!** Without the mask, softmax leaks probability mass onto illegal actions, shrinking `π_new(a|s)`. That makes `r = exp(new - old) < 1.0` BEFORE a single gradient step — you'll see this exact bug destroy a PPO run in Module 4!",
)

# %% 4. Coding Exercise: masked_categorical
zed_hint(
    "Progressive Hints for masked_categorical",
    [
        ("Guiding question", "What value in `masked_fill(~legal_mask, ...)` drives `exp(logit)` to 0 without creating `NaN` in entropy `0 * -inf`?"),
        ("Hint", "Use `logits.masked_fill(~legal_mask, -1e9)` and return `Categorical(logits=masked_logits)`."),
    ],
    rung=0,
)

# %% Exercise cell — fill in masked_categorical and verify all 4 checks!
def masked_categorical(logits: torch.Tensor, legal_mask: torch.Tensor) -> Categorical:
    """Return Categorical distribution with zero probability & zero gradient on illegal actions."""
    # TODO: Implement masked_categorical (2 lines).
    raise NotImplementedError("Fill in masked_categorical!")


try:
    logits = torch.tensor([[0.0, 10.0, 0.0]], requires_grad=True)
    mask = torch.tensor([[True, False, True]])
    dist = masked_categorical(logits, mask)
    assert torch.allclose(dist.probs, torch.tensor([[0.5, 0.0, 0.5]]), atol=1e-6)
    assert torch.allclose(dist.entropy(), torch.tensor([np.log(2.0)]), atol=1e-5)
    dist_one = masked_categorical(torch.tensor([[1.0, 2.0, 3.0]]), torch.tensor([[False, True, False]]))
    assert torch.allclose(dist_one.entropy(), torch.tensor([0.0]), atol=1e-5)
    (-dist.log_prob(torch.tensor([0])).mean()).backward()
    assert abs(logits.grad[0, 1].item()) < 1e-6
    print("✅ All 4 masking checks passed! Illegal action got prob=0 and grad=0.")
except NotImplementedError:
    print("✏️ Implement masked_categorical above, then re-run this cell!")

# %% Visual Demo: REINFORCE + Baseline Solving Probes 4 & 5
def train_reinforce_probe(env_cls, steps=160, lr=0.08, seed=0):
    torch.manual_seed(seed)
    env = env_cls(seed=seed)
    net = nn.Sequential(nn.Linear(1, 16), nn.Tanh(), nn.Linear(16, 2))
    opt = torch.optim.Adam(net.parameters(), lr=lr)
    hist_r = []
    for _ in range(steps):
        log_ps, rs = [], []
        for _ in range(16):
            obs, _ = env.reset()
            dist = Categorical(logits=net(torch.tensor(obs)))
            a = dist.sample()
            res = env.step(int(a.item()))
            log_ps.append(dist.log_prob(a)); rs.append(res.reward)
        r_t = torch.tensor(rs, dtype=torch.float32)
        loss = -(torch.stack(log_ps) * (r_t - r_t.mean())).mean()
        opt.zero_grad(); loss.backward(); opt.step()
        hist_r.append(float(np.mean(rs)))
    return hist_r, net

h4, _ = train_reinforce_probe(Probe4Bandit)
h5, net5 = train_reinforce_probe(Probe5ObsBandit)
fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(11.5, 3.5))
ax1.plot(h4, color=PALETTE["indigo"], lw=2, label="Probe 4 (bandit)")
ax1.plot(h5, color=PALETTE["emerald"], lw=2, label="Probe 5 (obs-conditioned)")
ax1.axhline(1.0, color=PALETTE["muted"], ls="--", label="Optimal (+1)")
ax1.set_title("REINFORCE + Baseline on Probes 4 & 5"); ax1.set_xlabel("Update"); ax1.set_ylabel("Mean Reward"); ax1.legend()
with torch.no_grad():
    p_neg = torch.softmax(net5(torch.tensor([-1.0])), dim=-1).numpy()
    p_pos = torch.softmax(net5(torch.tensor([+1.0])), dim=-1).numpy()
x = np.arange(2)
ax2.bar(x - 0.18, p_neg, width=0.35, color=PALETTE["sky"], label="obs=-1 (best: a0)")
ax2.bar(x + 0.18, p_pos, width=0.35, color=PALETTE["amber"], label="obs=+1 (best: a1)")
ax2.set_xticks(x, ["Action 0", "Action 1"]); ax2.set_ylim(0, 1.1); ax2.set_title("Probe 5 Learned Policy"); ax2.legend()
fig.tight_layout()
plt.show()

# %% Lock It In — Obsidian Concepts
zed_obsidian_concepts(
    [
        "Policy Gradient Theorem (log-derivative trick / score function)",
        "Baseline subtraction: zero bias, huge variance reduction",
        "Invalid-action logit masking (-inf before softmax) & re-applying mask on recompute",
        "Entropy of a masked categorical distribution",
    ],
    slopoly_link="Tickets #19 (network & masking) & #18 (stored old log_probs + masks)",
)
