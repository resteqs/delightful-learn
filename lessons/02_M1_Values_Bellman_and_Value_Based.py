# %% [markdown]
# # Module 1 — Values, Bellman Equations & Value-Based RL
# **Est. time:** ~2.0 h · **Slopoly:** `#19` (critic head V(s)), `#23` (Probes 1–3)

# %% Setup & Active Recall Warm-Up (From M0!)
import numpy as np
import torch
import torch.nn as nn
import matplotlib.pyplot as plt

from course_lib.envs import GridWorldEnv, Probe1Constant, Probe2ObsValue, Probe3Discounting
from course_lib.viz import apply_brilliant_style, plot_grid_values, PALETTE
from course_lib.quiz import zed_callout, zed_mcq, zed_hint, zed_obsidian_concepts
from course_lib.srs import unlock_module, zed_warmup

apply_brilliant_style()
unlock_module("M1")
zed_warmup(modules=["M0"], reveal=False, rate=None, max_cards=3)  # <-- Set reveal=True after answering in your head!

# %% 1. Bellman Equation Bridged From Viterbi / Bellman-Ford
zed_callout(
    "Bellman Equation = Viterbi / Bellman-Ford With Expectations",
    "You already know dynamic programming optimal substructure from your Obsidian notes on **Viterbi** & **Bellman-Ford**.\n"
    "The Bellman equation is the exact same recursion for expected return: `V(s) = E[ r + γ · V(s') ]`.\n"
    "In RL, we relax values from **sampled transitions** instead of sweeping a known graph.",
    kind="bridge",
)

# %% 2. Visual Progression: Tabular Q-Learning on 4x4 GridWorld (Episodes 10 -> 50 -> 400)
def run_q_learning_snapshots(episodes=400, alpha=0.15, gamma=0.95, eps=0.2, seed=0):
    env = GridWorldEnv(step_cost=-0.04, slip=0.0, seed=seed)
    Q = np.zeros((env.n_states, env.n_actions), dtype=np.float64)
    rng = np.random.default_rng(seed)
    snaps = {}
    for ep in range(1, episodes + 1):
        s = env.reset()
        for _ in range(30):
            a = int(rng.integers(0, env.n_actions)) if rng.random() < eps else int(np.argmax(Q[s]))
            ns, r, term, trunc = env.step(a)
            target = r if term else r + gamma * np.max(Q[ns])
            Q[s, a] += alpha * (target - Q[s, a])
            s = ns
            if term or trunc:
                break
        if ep in (10, 50, 400):
            snaps[ep] = Q.copy()
    return snaps

snaps = run_q_learning_snapshots(gamma=0.95)
for ep in (10, 50, 400):
    Q = snaps[ep]
    V = np.max(Q, axis=1)
    V[GridWorldEnv.pos_to_state(GridWorldEnv.GOAL)] = 1.0
    for h in GridWorldEnv.HAZARDS:
        V[GridWorldEnv.pos_to_state(h)] = -1.0
    plot_grid_values(V, Q, title=f"Tabular Q-Learning — After {ep} Episodes (γ=0.95)")
    plt.show()

# %% 3. Visual: Monte Carlo vs. TD(0) Bias-Variance Trade-Off (edit ALPHA & re-run!)
ALPHA = 0.10   # <-- Try 0.04, 0.10, or 0.25!
N_EPS = 150

true_v = np.array([1, 2, 3, 4, 5], dtype=np.float64) / 6.0
rng = np.random.default_rng(42)
V_mc, V_td = np.full(5, 0.5), np.full(5, 0.5)
err_mc, err_td = [], []
for _ in range(N_EPS):
    s, traj = 2, []
    while True:
        ns = s + (1 if rng.random() < 0.5 else -1)
        r, done = (0.0, True) if ns < 0 else ((1.0, True) if ns > 4 else (0.0, False))
        traj.append((s, r))
        V_td[s] += ALPHA * ((r if done else r + V_td[ns]) - V_td[s])
        if done:
            break
        s = ns
    G = traj[-1][1]
    for s_t, _ in traj:
        V_mc[s_t] += ALPHA * (G - V_mc[s_t])
    err_mc.append(np.sqrt(np.mean((V_mc - true_v) ** 2)))
    err_td.append(np.sqrt(np.mean((V_td - true_v) ** 2)))

fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(11.5, 3.6))
ax1.plot(err_mc, color=PALETTE["amber"], lw=2.2, label="Monte Carlo (unbiased, noisy)")
ax1.plot(err_td, color=PALETTE["indigo"], lw=2.2, label="TD(0) (bootstrapped, lower variance)")
ax1.set_title(f"RMSE vs. True V(s) (α={ALPHA})"); ax1.set_xlabel("Episode"); ax1.set_ylabel("RMSE"); ax1.legend()
x = np.arange(5)
ax2.plot(x, true_v, "k--o", lw=2, label="True V(s)")
ax2.plot(x, V_mc, color=PALETTE["amber"], marker="s", lw=2, label="MC")
ax2.plot(x, V_td, color=PALETTE["indigo"], marker="^", lw=2, label="TD(0)")
ax2.set_title("Learned State Values"); ax2.set_xticks(x, [f"S{i}" for i in x]); ax2.legend()
fig.tight_layout()
plt.show()

# %% Active Recall Check: MC vs. TD
zed_mcq(
    card_id="M1-2",
    question="Why does TD(0) have lower variance than Monte Carlo, yet non-zero bias?",
    options=[
        "TD(0) averages over 1 random transition instead of a full noisy trajectory, but plugs in its own imperfect estimate V(s').",
        "TD(0) ignores the discount factor γ.",
        "Monte Carlo uses neural networks while TD(0) uses tables.",
    ],
    correct_index=0,
    explanations=[
        "Spot on! Bootstrapping trades multi-step noise (variance) for trusting your current V(s') (bias).",
        "Both MC and TD use γ.",
        "Both work with tables or neural networks.",
    ],
    choice=None,  # <-- Set "A", "B", or "C"
)

# %% 4. Myth Buster: Clearing Up Your Obsidian Note on the 3 RL Families
zed_callout(
    "The 3 RL Families Are About WHAT You Learn — NOT Discrete vs. Continuous!",
    "1. **Value-based (Q-Learning, DQN):** learns only `Q(s, a)` and acts greedily via `argmax_a Q(s, a)`.\n"
    "2. **Policy-based (REINFORCE):** learns `π_θ(a | s)` directly — works for **discrete** (50 Monopoly actions, LLM tokens) AND continuous!\n"
    "3. **Actor-Critic (A2C, PPO):** learns **both** `π_θ(a | s)` and `V_φ(s)`.\n\n"
    "**Why PPO over DQN for Slopoly?** Stochastic policies (2-player mixed strategies), exact `-inf` invalid-action masking on logits, and stable on-policy updates during self-play.",
    kind="misconception",
)

# %% Active Recall Check: RL Families
zed_mcq(
    card_id="M1-3",
    question="Slopoly has 50 discrete actions with a legal_mask and 2-player self-play. Which statement is TRUE?",
    options=[
        "We must use DQN because the 50 actions are discrete.",
        "Actor-Critic PPO works natively on discrete 50-action spaces via a masked categorical softmax head.",
        "In PPO, the critic outputs Q(s,a) for all 50 actions and picks the argmax.",
    ],
    correct_index=1,
    explanations=[
        "That's the exact myth we just busted! Softmax policy heads handle discrete spaces natively.",
        "Correct! Just like an LLM's vocabulary head over discrete tokens.",
        "In PPO, the critic outputs a single scalar V(s) and NEVER picks actions.",
    ],
    choice=None,  # <-- Set "A", "B", or "C"
)

# %% 5. Coding Exercise: Fit a PyTorch Critic on Andy Jones Probes 1–3 (#23)
zed_hint(
    "Progressive Hints for td_critic_loss",
    [
        ("Guiding question", "Should gradients flow through `V(next_obs)` inside the TD target `r + gamma * (1 - done) * V(next_obs)`?"),
        ("Hint", "Compute the target inside `with torch.no_grad():` so it acts as a fixed regression label, then return MSE `((preds - targets) ** 2).mean()`."),
        ("Pseudocode", "`with torch.no_grad(): targets = rewards + gamma * (1 - dones) * critic(next_obs).squeeze(-1); preds = critic(obs).squeeze(-1); return ((preds - targets)**2).mean()`"),
    ],
    rung=0,  # <-- Change to 1, 2, or 3 if stuck
)

# %% Exercise cell — fill in td_critic_loss and run Probes 1–3!
def td_critic_loss(critic, obs, rewards, next_obs, dones, gamma=0.9):
    """Return scalar MSE loss between V(obs) and detached 1-step TD target."""
    # TODO: Implement detached TD target and MSE loss (5-6 lines).
    raise NotImplementedError("Fill in td_critic_loss!")


try:
    torch.manual_seed(0)
    gamma = 0.9
    for name, env_cls, checks in [
        ("Probe 1 (constant)", Probe1Constant, [(np.array([[1.0]], np.float32), 1.0)]),
        ("Probe 2 (obs-sign)", Probe2ObsValue, [(np.array([[1.0]], np.float32), 1.0), (np.array([[-1.0]], np.float32), -1.0)]),
        ("Probe 3 (discount)", Probe3Discounting, [(np.array([[0.0]], np.float32), gamma), (np.array([[1.0]], np.float32), 1.0)]),
    ]:
        env = env_cls(seed=0)
        critic = nn.Sequential(nn.Linear(1, 32), nn.Tanh(), nn.Linear(32, 1))
        opt = torch.optim.Adam(critic.parameters(), lr=3e-2)
        for _ in range(180):
            o_l, r_l, no_l, d_l = [], [], [], []
            o, _ = env.reset()
            for _ in range(16):
                res = env.step(0)
                o_l.append(o); r_l.append(res.reward); no_l.append(res.obs); d_l.append(float(res.terminated))
                o = env.reset()[0] if res.done else res.obs
            loss = td_critic_loss(critic, torch.tensor(np.array(o_l)), torch.tensor(r_l, dtype=torch.float32),
                                  torch.tensor(np.array(no_l)), torch.tensor(d_l, dtype=torch.float32), gamma=gamma)
            opt.zero_grad(); loss.backward(); opt.step()
        with torch.no_grad():
            for x_np, expected in checks:
                pred = float(critic(torch.tensor(x_np)).item())
                assert abs(pred - expected) < 0.08, f"{name} failed: V={pred:.3f}, expected {expected:.3f}"
        print(f"✅ {name} PASSED!")
except NotImplementedError:
    print("✏️ Complete td_critic_loss above, then re-run this cell to test Probes 1–3!")

# %% Lock It In — Obsidian Concepts
zed_obsidian_concepts(
    [
        "V(s), Q(s,a), and Advantage A(s,a) = Q(s,a) - V(s)",
        "Bellman equation as sampled Dynamic Programming",
        "Monte Carlo vs. Temporal Difference bias-variance trade-off",
        "Value-based vs. Policy-based vs. Actor-Critic (why PPO fits discrete Monopoly)",
    ],
    slopoly_link="Tickets #19 (critic head) & #23 (Probes 1–3)",
)
