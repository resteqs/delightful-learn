# %% [markdown]
# # Module 0 — The Loop, Not the Loss
# **Est. time:** ~1.5 h · **Slopoly:** `#17` (pipeline loop), `#18` (learner transition, forced steps, 2-player turns)
#
# > **Core mental shift:** In supervised ML/NLP, you train on a fixed dataset.
# > In RL, **your model generates the dataset it trains on.**

# %% Setup
import numpy as np
import matplotlib.pyplot as plt

from course_lib.envs import KeyAndDoorEnv
from course_lib.viz import apply_brilliant_style, plot_trajectory_strip, PALETTE
from course_lib.quiz import zed_callout, zed_mcq, zed_numeric, zed_poe, zed_hint, zed_obsidian_concepts
from course_lib.srs import unlock_module

apply_brilliant_style()
unlock_module("M0")
print("Module 0 ready in Zed!")

# %% 1. Bridging From NLP to RL
zed_callout(
    "A Policy π(a | s) Is Just a Softmax Next-Token Head",
    "In an autoregressive LLM, the model reads a context and outputs a categorical distribution over the vocabulary.\n"
    "In Slopoly, a policy `π(a | s)` reads a board observation and outputs a categorical distribution over **50 discrete actions**.",
    kind="bridge",
)
zed_callout(
    "No Ground-Truth Teacher & Moving Data Distribution",
    "1. Nobody hands you the optimal action — only a delayed scalar reward `r_t` (+1 for winning 80 moves later).\n"
    "2. Updating weights changes which board states you visit next — **the dataset moves under your feet.**",
    kind="warning",
)

# %% Active Recall Check (edit choice="A" / "B" / "C" and re-run!)
zed_mcq(
    card_id="M0-1",
    question="Why is training forever on a static dataset of 10,000 random Monopoly games NOT standard on-policy RL (like PPO)?",
    options=[
        "PyTorch cannot differentiate through stored transitions.",
        "Once your policy improves, it visits completely different board states (monopolies, houses) that barely appeared in random games.",
        "Monopoly has discrete actions rather than continuous actions.",
    ],
    correct_index=1,
    explanations=[
        "PyTorch differentiates through stored batches fine (that's offline RL / BC). The core issue is distributional shift.",
        "Exactly! In on-policy RL, the state distribution depends on the current policy.",
        "Action discreteness has nothing to do with static vs. interactive data.",
    ],
    choice=None,       # <-- Change to "A", "B", or "C" and re-run!
    hint_rung=0,       # <-- Set to 1 if stuck
    hints=[("Guiding question", "What happens to the board states visited once your agent starts buying color sets instead of acting randomly?")],
)

# %% 2. Visual Trajectory Strips on KeyAndDoorEnv (forced steps + terminated vs. truncated)
def trace_key_and_door(actions, max_steps=5, auto_forced=False):
    env = KeyAndDoorEnv(max_steps=max_steps, auto_forced=auto_forced)
    env.reset()
    strip = []
    for a in actions:
        if env.state == 3 or env.steps >= max_steps:
            break
        s_name = KeyAndDoorEnv.STATE_NAMES[env.state].split(" (")[0]
        res = env.step(a)
        end_type = "terminated" if res.terminated else ("truncated" if res.truncated else None)
        strip.append({
            "state_label": s_name,
            "action_label": KeyAndDoorEnv.ACTION_NAMES[a],
            "reward": res.reward,
            "forced": res.info["forced_step"],
            "end_type": end_type if not res.info["forced_events"] else None,
        })
        for fe in res.info["forced_events"]:
            strip.append({
                "state_label": "Bridge",
                "action_label": fe["action_name"],
                "reward": 0.0,
                "forced": True,
                "end_type": end_type,
            })
    return strip

plot_trajectory_strip(trace_key_and_door([1, 1, 2], auto_forced=False), "Run A: Exit (auto_forced=False — agent sees forced Bridge)")
plt.show()
plot_trajectory_strip(trace_key_and_door([1, 2], auto_forced=True), "Run B: Exit (auto_forced=True — engine auto-steps Bridge, like Slopoly!)")
plt.show()
plot_trajectory_strip(trace_key_and_door([0, 0, 1, 1, 0], max_steps=5, auto_forced=False), "Run C: Timeout at Locked Door (TRUNCATED, not dead!)")
plt.show()

# %% Active Recall Check: Forced steps
zed_mcq(
    card_id="M0-5",
    question="Why does Slopoly skip forced single-action steps instead of storing them in the PPO rollout batch?",
    options=[
        "Forced steps always give negative reward.",
        "With only 1 legal action, π(a|s)=1, log π=0, entropy=0 — zero actor gradient signal while lengthening credit assignment.",
        "Neural networks cannot process states with 1 legal action.",
    ],
    correct_index=1,
    explanations=[
        "Forced steps can have 0, positive, or negative rewards.",
        "Exactly! Zero choice means ∇ log π(a|s) = 0, so skipping keeps trajectories shorter and cleaner for GAE.",
        "Networks can run on them, they just get zero policy-gradient learning signal.",
    ],
    choice=None,  # <-- Set "A", "B", or "C"
)

# %% 3. Visual Explorer: Discount Factor γ & Planning Horizon (edit params & re-run!)
GAMMAS = [0.80, 0.95, 0.99]   # <-- Edit these values and re-run to compare!
WIN_STEP = 40                 # <-- Try 10, 40, or 80!

ks = np.arange(0, 100)
fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(12, 3.8))
for g, col in zip(GAMMAS, [PALETTE["rose"], PALETTE["indigo"], PALETTE["emerald"]]):
    ax1.plot(ks, g ** ks, lw=2.4, color=col, label=f"γ={g:.2f} (horizon ≈ {1/(1-g):.0f})")
    ts = np.arange(0, WIN_STEP + 1)
    ax2.plot(ts, g ** (WIN_STEP - ts), lw=2.4, color=col, label=f"γ={g:.2f} -> G_0={g**WIN_STEP:.3f}")
ax1.axvline(WIN_STEP, color=PALETTE["slate"], ls="--", lw=1.4)
ax1.set_title("Discount Weight γ^k Across Future Steps")
ax1.set_xlabel("Steps into future (k)"); ax1.set_ylabel("Weight γ^k"); ax1.legend()
ax2.set_title(f"Discounted Return G_t for Sparse +1 Win at Step {WIN_STEP}")
ax2.set_xlabel("Decision step t"); ax2.set_ylabel("G_t"); ax2.legend()
fig.tight_layout()
plt.show()

# %% Hand-Check: Compute G_0 by hand (edit answer=... and re-run!)
zed_numeric(
    card_id="M0-4",
    question="A 3-step game has rewards [0, 0, +1] and γ = 0.9. What is G_0 at step 0?",
    expected=0.81,
    answer=None,   # <-- Type your number here!
    tol=1e-3,
    explanation="G_0 = 0 + 0.9*0 + 0.9^2 * 1 = 0.81.",
    hints=[("Formula", "G_0 = r_0 + γ·r_1 + γ²·r_2")],
    hint_rung=0,
)

# %% 4. Coding Exercise: compute_returns (with episode boundaries!)
zed_hint(
    "Progressive Hints for compute_returns",
    [
        ("Guiding question", "Is it easier to compute G_t going forward (0 -> T-1) or backward (T-1 -> 0)? Why?"),
        ("Hint", "Going backward: `G_t = r_t + gamma * G_{t+1} * (1 - done_t)`."),
        ("Concept", "Multiplying by `(1 - done_t)` resets the accumulator across episode boundaries so Episode 2 cannot leak into Episode 1."),
        ("Pseudocode", "`running = 0.0; for t in reversed(range(T)): if dones[t]: running = 0.0; running = rewards[t] + gamma * running; out[t] = running`"),
    ],
    rung=0,  # <-- Change to 1, 2, 3, or 4 ONLY if stuck!
)

# %% Exercise cell — fill in compute_returns and run to verify!
def compute_returns(rewards: np.ndarray, dones: np.ndarray, gamma: float) -> np.ndarray:
    """Compute discounted returns G_t across possibly multiple concatenated episodes."""
    # TODO: Implement backward discounted return calculation (6-8 lines).
    raise NotImplementedError("Fill in compute_returns!")


try:
    r = np.array([0.0, 0.0, 1.0, 0.0, -1.0], dtype=np.float32)
    d = np.array([False, False, True, False, True], dtype=bool)
    out = compute_returns(r, d, gamma=0.9)
    expected = np.array([0.81, 0.9, 1.0, -0.9, -1.0], dtype=np.float32)
    assert out.shape == expected.shape and np.allclose(out, expected, atol=1e-5), f"Got {out}, expected {expected}"
    print("✅ All checks passed! Episode 2's -1 did NOT leak into Episode 1!")
except NotImplementedError:
    print("✏️ Complete compute_returns above, then re-run this cell (Ctrl+Shift+Enter)!")

# %% 5. Predict -> Observe -> Explain: 2-Player Opponent Turns (#18)
zed_poe(
    gate_id="M0-POE-1",
    prompt="In Slopoly (#18), Player 0 ends their turn, and on Player 1's turn Player 1 lands on Player 0's hotel and goes bankrupt. What breaks if your collector only checks `game_over` right after Player 0's own actions?",
    prediction="",  # <-- Write your 1-2 sentence guess here and re-run!
    reveal_md="Player 0's winning transition would NEVER get the +1 reward or `terminated=True` flag! A learner transition must span until the learner's NEXT decision **or** game over (even if caused by the opponent).",
)

# %% Lock It In — Obsidian Concepts
zed_obsidian_concepts(
    [
        "Non-stationary data distribution in RL vs. Supervised ML",
        "Discounted Return G_t and effective planning horizon 1 / (1 - γ)",
        "Terminated vs. Truncated episodes",
        "Opponent-as-environment in turn-based 2-player MDPs",
    ],
    slopoly_link="Tickets #17 (loop diagram) & #18 (learner transition, forced steps)",
)
