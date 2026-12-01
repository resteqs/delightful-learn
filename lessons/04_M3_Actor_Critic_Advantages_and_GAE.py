# %% [markdown]
# # Module 3 — Actor–Critic, Advantages & GAE
# **Est. time:** ~2.5 h · **Slopoly:** `#20` (GAE & returns), `#19` (actor + critic heads)

# %% Setup & Active Recall Warm-Up (From M0–M2)
import numpy as np
import matplotlib.pyplot as plt

from course_lib.viz import apply_brilliant_style, plot_gae_weights
from course_lib.quiz import zed_callout, zed_numeric, zed_poe, zed_hint, zed_obsidian_concepts
from course_lib.srs import unlock_module, zed_warmup

apply_brilliant_style()
unlock_module("M3")
zed_warmup(modules=["M0", "M1", "M2"], reveal=False, rate=None, max_cards=4)

# %% 1. Why Both Actor and Critic?
zed_callout(
    "Actor Chooses, Critic Judges (Learned Baseline)",
    "• **Actor head** `π_θ(a | s)`: picks actions (50 logits in Slopoly).\n"
    "• **Critic head** `V_φ(s)`: outputs 1 scalar per state — never picks actions; gives the Actor a low-variance Advantage signal via TD surprise `δ_t = r_t + γ V(s_{t+1}) - V(s_t)`.",
    kind="info",
)

# %% 2. Visual Explorer: GAE(γ, λ) Decay & Episode Reset Barrier (edit GAMMA / LAM / RESET_IDX!)
GAMMA = 0.95
LAM = 0.90      # <-- Try 0.0 (pure TD(0)), 0.90 (typical PPO), and 1.0 (pure Monte Carlo)!
RESET_IDX = 4   # <-- Episode boundary! Watch the red wall block leakage from step 5..7!

sample_deltas = np.array([0.1, -0.2, 0.3, 0.9, -0.5, 0.4, 0.6, -0.3])
plot_gae_weights(gamma=GAMMA, lam=LAM, td_residuals=sample_deltas, reset_idx=RESET_IDX)
plt.show()

# %% Hand-Check: 3-Step Game GAE (mirrors Slopoly #20!)
zed_numeric(
    card_id="M3-3",
    question="3-step terminating game: r=[0, 0, +1], V=[0.2, 0.4, 0.6], γ=0.9, λ=1.0. What is GAE advantage A_0?",
    expected=0.61,
    answer=None,  # <-- Compute by hand and fill in!
    tol=1e-3,
    explanation="When λ=1.0, GAE telescopes cleanly to G_0 - V(s_0) = 0.9²·1.0 - 0.2 = 0.81 - 0.20 = 0.61!",
    hints=[
        ("Guiding question", "When λ = 1, does Σ γ^l δ_{t+l} simplify to a clean formula?"),
        ("Formula", "A_0 = G_0 - V(s_0) = δ_0 + γδ_1 + γ²δ_2."),
    ],
    hint_rung=0,
)

# %% 3. Predict -> Observe -> Explain: Termination vs. Truncation in GAE (#20!)
zed_poe(
    gate_id="M3-POE-trunc",
    prompt="In KeyAndDoorEnv, V(Door)=1.0. An episode is TRUNCATED (timeout) at the Door (r=0, V(s_final)=1.0, γ=0.9). Compare the TD target if we wrongly treat timeout as terminated vs. bootstrapping properly!",
    prediction="",  # <-- Write your guess here and re-run!
    reveal_md="**Wrong (no bootstrap):** target = `0 + 0.9·0 = 0.0` (corrupts critic!). **Correct (bootstrap on truncation):** target = `0 + 0.9·V(Door) = 0.9`, while STILL zeroing GAE carryover so the next episode doesn't leak back.",
)

# %% 4. Coding Exercise: compute_gae_toy (with terminated & truncated flags!)
zed_hint(
    "Progressive Hints for compute_gae_toy",
    [
        ("Guiding question", "Which mask multiplies `gamma * next_v` inside `delta` (`1 - terminated`), vs. which mask multiplies `gamma * lam * gae` (`1 - (terminated | truncated)`)?"),
        ("Hint", "At step t: `done_t = terminated[t] or truncated[t]`; `next_v = final_values[t] if done_t else (values[t+1] if t+1 < T else last_value)`."),
        ("Pseudocode", "`delta = r[t] + gamma * (1 - terminated[t]) * next_v - values[t]; gae = delta + gamma * lam * (1 - done_t) * gae; returns = advantages + values`"),
    ],
    rung=0,
)

# %% Exercise cell — fill in compute_gae_toy and run known-answer tests!
def compute_gae_toy(rewards, values, terminated, truncated, final_values, last_value, gamma=0.9, lam=0.95):
    """Return (advantages, returns) for a 1D rollout with explicit terminated & truncated flags."""
    # TODO: Implement backward GAE loop (10-12 lines).
    raise NotImplementedError("Fill in compute_gae_toy!")


try:
    adv1, ret1 = compute_gae_toy(
        np.array([0.0, 0.0, 1.0]), np.array([0.2, 0.4, 0.6]),
        np.array([False, False, True]), np.array([False, False, False]),
        np.array([0.0, 0.0, 99.0]), 0.0, gamma=0.9, lam=1.0,
    )
    assert np.allclose(adv1, [0.61, 0.50, 0.40], atol=1e-5) and np.allclose(ret1, [0.81, 0.90, 1.00], atol=1e-5)

    adv2, ret2 = compute_gae_toy(
        np.array([0.0, 10.0]), np.array([0.5, 0.0]),
        np.array([False, True]), np.array([True, False]),
        np.array([1.0, 0.0]), 0.0, gamma=0.9, lam=0.95,
    )
    assert np.allclose(adv2, [0.4, 10.0], atol=1e-5) and np.allclose(ret2, [0.9, 10.0], atol=1e-5)
    print("✅ Both GAE tests passed! Termination, truncation bootstrapping, and zero leakage verified!")
except NotImplementedError:
    print("✏️ Complete compute_gae_toy above, then re-run this cell!")

# %% Lock It In — Obsidian Concepts
zed_obsidian_concepts(
    [
        "Actor vs. Critic roles (choosing vs. judging)",
        "TD residual δ_t as state-value surprise",
        "Generalized Advantage Estimation GAE(γ, λ)",
        "Bootstrap mask (terminated) vs. reset-continuity mask (terminated | truncated)",
    ],
    slopoly_link="Ticket #20 (GAE & value targets)",
)
