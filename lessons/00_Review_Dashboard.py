# %% [markdown]
# # Slopoly RL & PPO Course — Zed Dashboard & Spaced Repetition
#
# Open any file in `lessons/` inside **Zed**, put your cursor in a `# %%` cell,
# and press **`Ctrl+Shift+Enter`** (`repl: run`) to execute it inline!
#
# ### Course Roadmap
# - `01_M0_The_Loop_Not_The_Loss.py` (~1.5h) — Agent-env loop, returns, γ, forced steps, truncation (`#17`, `#18`)
# - `02_M1_Values_Bellman_and_Value_Based.py` (~2.0h) — V, Q, Bellman DP, MC vs TD, Q-Learning, Probes 1-3 (`#19`, `#23`)
# - `03_M2_Policy_Gradients_and_Masking.py` (~2.5h) — REINFORCE, baselines, `-inf` action masking, Probes 4-5 (`#19`, `#18`)
# - `04_M3_Actor_Critic_Advantages_and_GAE.py` (~2.5h) — Actor vs Critic, TD residual δ, GAE(λ), truncation bootstrap (`#20`)
# - `05_M4_PPO_Deep_Dive_and_Diagnostics.py` (~3.5h) — **Deepest module (YOUR ticket `#21`!)**: ratio, clip, tensor lab & 4 bug dashboards
# - `06_M5_Rewards_Evaluation_and_Mini_Slopoly.py` (~2.5h) — Reward hacking vs potential shaping, 2-player Rent Race eval (`#20`, `#22`, `#23`, `#24`)
#
# **Daily 5-minute Spaced Repetition:** Run `uv run rl-review` in Zed's built-in terminal!

# %% Check your SM-2 spaced repetition progress
from course_lib.srs import zed_dashboard, zed_warmup, CARD_BANK, load_srs_state

zed_dashboard()

# %% Inline active-recall review (edit reveal=True, then rate="good" / "again" / "hard" / "easy")
state = load_srs_state()
unlocked = sorted({c.module for c in CARD_BANK if state[c.card_id].unlocked})
zed_warmup(modules=unlocked, reveal=False, rate=None, max_cards=4)
