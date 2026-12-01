# %% [markdown]
# # Module 5 — Reward Design, Evaluation & Mini-Slopoly ("Rent Race")
# **Est. time:** ~2.5 h · **Slopoly:** `#20` (reward v1), `#22` (eval & bots), `#23` (probes), `#24` (wiring)

# %% Setup & Active Recall Warm-Up (From M1–M4)
import numpy as np
import torch
import torch.nn as nn
from torch.distributions import Categorical
import matplotlib.pyplot as plt

from course_lib.envs import RentRaceSingleAgentEnv, RandomLegalBot, GreedyBuyerBot, CautiousBuyerBot
from course_lib.viz import apply_brilliant_style, plot_eval_comparison, PALETTE
from course_lib.quiz import zed_mcq, zed_poe, zed_obsidian_concepts
from course_lib.srs import unlock_module, zed_warmup

apply_brilliant_style()
unlock_module("M5")
zed_warmup(modules=["M1", "M2", "M3", "M4"], reveal=False, rate=None, max_cards=5)

# %% 1. Predict -> Observe -> Explain: Reward Hacking on 2-Player Rent Race
zed_poe(
    gate_id="M5-POE-hack",
    prompt="We train 3 PPO agents on 2-player Rent Race against RandomLegalBot using: (A) 'sparse' (+1/-1 win/loss), (B) 'naive_hoard' (+0.85/step if cash >= 8), and (C) 'potential_nw' (potential-based net-worth shaping γΦ(s')-Φ(s)). Which gets the HIGHEST shaped return — and which wins FEWER real games?",
    prediction="",  # <-- Write your guess here and re-run!
    reveal_md="`naive_hoard` farms huge shaped reward by keeping cash high instead of buying streets, hurting real win rate! `potential_nw` gives dense feedback while preserving the true winning objective.",
)

# %% 2. Live Experiment: Sparse vs. Reward Hacking vs. Potential-Based Shaping
def train_rent_race_ppo(reward_mode, opponent=None, updates=55, seed=1):
    torch.manual_seed(seed); np.random.seed(seed)
    opp = opponent if opponent is not None else RandomLegalBot()
    env = RentRaceSingleAgentEnv(opponent=opp, learner_seat=0, reward_mode=reward_mode, gamma=0.98, seed=seed)
    actor = nn.Sequential(nn.Linear(env.obs_dim, 32), nn.Tanh(), nn.Linear(32, 2))
    critic = nn.Sequential(nn.Linear(env.obs_dim, 32), nn.Tanh(), nn.Linear(32, 1))
    opt = torch.optim.Adam(list(actor.parameters()) + list(critic.parameters()), lr=2.0e-2)
    gamma, lam, eps = 0.98, 0.95, 0.2
    shaped_returns, win_rates, ep_idx = [], [], 0
    for _ in range(updates):
        obs_b, act_b, mask_b, rew_b, term_b, trunc_b, val_b, lp_b, fv_b, ep_r, ep_w = [], [], [], [], [], [], [], [], [], [], []
        env.learner_seat = ep_idx % 2; o, m = env.reset(); cur_r = 0.0
        for _ in range(128):
            if env.env.done:
                ep_idx += 1; env.learner_seat = ep_idx % 2; o, m = env.reset()
            o_t, m_t = torch.tensor(o, dtype=torch.float32), torch.tensor(m, dtype=torch.bool)
            with torch.no_grad():
                dist = Categorical(logits=actor(o_t).masked_fill(~m_t, -1e9))
                a = dist.sample(); lp = dist.log_prob(a); v = critic(o_t).squeeze(-1)
            res = env.step(int(a.item())); cur_r += res.reward
            with torch.no_grad():
                fv = float(critic(torch.tensor(res.obs, dtype=torch.float32)).item()) if res.done else 0.0
            obs_b.append(o); act_b.append(int(a.item())); mask_b.append(m); rew_b.append(res.reward)
            term_b.append(res.terminated); trunc_b.append(res.truncated); val_b.append(float(v)); lp_b.append(float(lp)); fv_b.append(fv)
            if res.done:
                ep_r.append(cur_r); ep_w.append(1.0 if res.info["won"] else 0.0); cur_r = 0.0
                ep_idx += 1; env.learner_seat = ep_idx % 2; o, m = env.reset()
            else:
                o, m = res.obs, res.legal_mask
        with torch.no_grad():
            last_v = float(critic(torch.tensor(o, dtype=torch.float32)).item())
        T = len(rew_b); adv = np.zeros(T, dtype=np.float32); gae = 0.0
        for t in range(T - 1, -1, -1):
            done_t = term_b[t] or trunc_b[t]
            next_v = fv_b[t] if done_t else (val_b[t + 1] if t + 1 < T else last_v)
            delta = rew_b[t] + gamma * (0.0 if done_t else 1.0) * next_v - val_b[t]
            gae = delta + gamma * lam * (0.0 if done_t else 1.0) * gae
            adv[t] = gae
        rets = adv + np.array(val_b, dtype=np.float32)
        obs_t = torch.tensor(np.array(obs_b), dtype=torch.float32); act_t = torch.tensor(act_b, dtype=torch.long)
        mask_t = torch.tensor(np.array(mask_b), dtype=torch.bool); old_lp_t = torch.tensor(lp_b, dtype=torch.float32)
        adv_t = torch.tensor((adv - adv.mean()) / (adv.std() + 1e-8), dtype=torch.float32); ret_t = torch.tensor(rets, dtype=torch.float32)
        for _ in range(3):
            dist = Categorical(logits=actor(obs_t).masked_fill(~mask_t, -1e9))
            r = torch.exp(dist.log_prob(act_t) - old_lp_t)
            surr = torch.minimum(r * adv_t, torch.clamp(r, 1 - eps, 1 + eps) * adv_t)
            loss = -surr.mean() + 0.5 * ((critic(obs_t).squeeze(-1) - ret_t) ** 2).mean() - 0.02 * dist.entropy().mean()
            opt.zero_grad(); loss.backward()
            torch.nn.utils.clip_grad_norm_(list(actor.parameters()) + list(critic.parameters()), 0.5)
            opt.step()
        shaped_returns.append(float(np.mean(ep_r)) if ep_r else 0.0)
        win_rates.append(float(np.mean(ep_w)) if ep_w else 0.5)
    return actor, shaped_returns, win_rates

trained_actors, curves = {}, {}
for mode in ("sparse", "naive_hoard", "potential_nw"):
    act_net, s_ret, wr = train_rent_race_ppo(mode, seed=1)
    trained_actors[mode] = act_net
    curves[mode] = (s_ret, wr)

fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(12.2, 4.0))
colors = {"sparse": PALETTE["indigo"], "naive_hoard": PALETTE["rose"], "potential_nw": PALETTE["emerald"]}
for mode, (s_ret, wr) in curves.items():
    ax1.plot(s_ret, color=colors[mode], lw=2.2, label=mode)
    ax2.plot(wr, color=colors[mode], lw=2.2, label=mode)
ax1.set_title("Shaped Training Return (What Optimizer Sees)"); ax1.set_xlabel("Update"); ax1.legend()
ax2.axhline(0.5, color=PALETTE["muted"], ls="--")
ax2.set_title("TRUE Win Rate vs. RandomLegalBot (Ground Truth!)"); ax2.set_xlabel("Update"); ax2.set_ylim(0, 1.05); ax2.legend()
fig.tight_layout()
plt.show()

# %% 3. Proper Held-Out Evaluation (#22): Fixed Baselines, Swapped Seats & 95% CIs
def evaluate_actor(actor, opponent, n_games=200, base_seed=10_000):
    wins_s0, wins_s1 = [], []
    for i in range(n_games):
        seat = 0 if i < n_games // 2 else 1
        env = RentRaceSingleAgentEnv(opponent=opponent, learner_seat=seat, reward_mode="sparse", seed=base_seed + i)
        o, m = env.reset(seed=base_seed + i)
        while not env.env.done:
            with torch.no_grad():
                logits = actor(torch.tensor(o, dtype=torch.float32)).masked_fill(~torch.tensor(m, dtype=torch.bool), -1e9)
                a = int(torch.argmax(logits).item())
            res = env.step(a); o, m = res.obs, res.legal_mask
        (wins_s0 if seat == 0 else wins_s1).append(1.0 if env.env.winner == seat else 0.0)
    all_w = np.array(wins_s0 + wins_s1)
    p = float(all_w.mean())
    ci95 = float(1.96 * np.sqrt(max(p * (1.0 - p), 1e-6) / len(all_w)))
    return p, ci95, float(np.mean(wins_s0)), float(np.mean(wins_s1))

results = {}
for name, net, opp in [
    ("potential_nw vs Random", trained_actors["potential_nw"], RandomLegalBot()),
    ("naive_hoard vs Random", trained_actors["naive_hoard"], RandomLegalBot()),
    ("potential_nw vs Greedy", trained_actors["potential_nw"], GreedyBuyerBot()),
    ("potential_nw vs Cautious", trained_actors["potential_nw"], CautiousBuyerBot()),
]:
    p, ci, s0, s1 = evaluate_actor(net, opp, n_games=200)
    results[name] = (p, ci)
    print(f"{name:26s} -> {p*100:5.1f}% ± {ci*100:4.1f}%  (Seat 0: {s0*100:4.1f}%, Seat 1: {s1*100:4.1f}%)")

plot_eval_comparison(results, title="Mini-Slopoly Held-Out Eval (200 Games, Swapped Seats)")
plt.show()

# %% Active Recall Check: Reward Design
zed_mcq(
    card_id="M5-1",
    question="Someone proposes giving +0.1 reward every time the Slopoly agent buys a property so it learns faster. Safest response?",
    options=[
        "Always add +0.1 — denser rewards always make RL better.",
        "Start with sparse win/loss (#20 v1) as an honest baseline; if dense signal is needed, use potential-based shaping F = γΦ(s') - Φ(s) and judge strictly by held-out win rate!",
        "Remove the win/loss reward so it focuses on buying.",
    ],
    correct_index=1,
    explanations=[
        "Naive bonuses can trigger reward hacking (buying right before rent -> bankruptcy).",
        "Spot on! Honest sparse baseline first; potential-based shaping if needed; held-out win rate with swapped seats & 95% CI as truth.",
        "Removing win/loss destroys the actual Monopoly objective.",
    ],
    choice=None,  # <-- Set "A", "B", or "C"
)

# %% Lock It In — Obsidian Concepts
zed_obsidian_concepts(
    [
        "Reward hacking vs. potential-based reward shaping F(s,s') = γΦ(s') - Φ(s)",
        "Why PPO policy loss curves lie — fixed baselines, seat swapping & 95% CIs",
        "Andy Jones probe-environment debugging ladder (Probes 1–5)",
        "End-to-end Slopoly PPO pipeline & interface boundaries (#17–#24)",
    ],
    slopoly_link="Tickets #20 (reward v1), #22 (evaluation), #23 (probes), #24 (pipeline)",
)
