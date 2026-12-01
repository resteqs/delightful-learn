"""Isolated PyTorch code-challenge test harnesses for the course (toy envs only)."""

from __future__ import annotations


# ---------------------------------------------------------------------------
# Isolated PyTorch Code Challenge Test Harnesses (toy envs ONLY — honors AGENTS.md!)
# ---------------------------------------------------------------------------

CHALLENGE_TESTS: dict[str, tuple[str, int, str]] = {
    "m0_returns": (
        """
# CHECK: Returns a float ndarray of the right shape
import numpy as np
r = np.array([0.0, 0.0, 1.0, 0.0, -1.0], dtype=np.float32)
d = np.array([False, False, True, False, True], dtype=bool)
out = compute_returns(r, d, gamma=0.9)
expected = np.array([0.81, 0.9, 1.0, -0.9, -1.0], dtype=np.float32)
assert isinstance(out, np.ndarray), "Must return a numpy ndarray"
assert out.shape == expected.shape, f"Expected shape {expected.shape}, got {out.shape}"
# CHECK: Discounted returns reset at episode boundaries
assert np.allclose(out, expected, atol=1e-5), f"Got {out.tolist()}, expected {expected.tolist()}"
print("Episode 1: [0.81, 0.90, 1.00] | Episode 2: [-0.90, -1.00] — zero leakage!")
""",
        35,
        "compute_returns PASSED — zero episode leakage!",
    ),
    "m1_td_critic": (
        """
# CHECK: Critic fits Probes 1-3
import numpy as np, torch, torch.nn as nn
from course_lib.envs import Probe1Constant, Probe2ObsValue, Probe3Discounting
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
        for x_np, exp in checks:
            pred = float(critic(torch.tensor(x_np)).item())
            assert abs(pred - exp) < 0.08, f"{name} failed: V({x_np[0,0]})={pred:.3f}, expected {exp:.3f}"
    print(f"PASSED: {name}")
""",
        40,
        "Probes 1–3 Critic Fit PASSED!",
    ),
    "m2_masked_cat": (
        """
# CHECK: Illegal action gets probability 0
import math, numpy as np, torch
logits = torch.tensor([[0.0, 10.0, 0.0]], requires_grad=True)
mask = torch.tensor([[True, False, True]])
dist = masked_categorical(logits, mask)
assert torch.allclose(dist.probs, torch.tensor([[0.5, 0.0, 0.5]]), atol=1e-6), f"Got probs {dist.probs}"
# CHECK: Entropy over 2 legal actions is ln 2
assert torch.allclose(dist.entropy(), torch.tensor([math.log(2.0)], dtype=torch.float32), atol=1e-5), f"Got entropy {dist.entropy()}"
# CHECK: Single legal action has finite zero entropy
dist_one = masked_categorical(torch.tensor([[1.0, 2.0, 3.0]]), torch.tensor([[False, True, False]]))
assert torch.allclose(dist_one.entropy(), torch.tensor([0.0]), atol=1e-5), f"Single-action entropy: {dist_one.entropy()}"
# CHECK: No gradient flows into the illegal logit
(-dist.log_prob(torch.tensor([0])).mean()).backward()
assert abs(logits.grad[0, 1].item()) < 1e-6, f"Gradient leaked into illegal logit: {logits.grad}"
print("All 4 checks passed: probs=[0.5, 0.0, 0.5], H(2)=0.693, H(1)=0.000, illegal_grad=0.0!")
""",
        40,
        "Airtight Invalid-Action Masking PASSED!",
    ),
    "m3_gae": (
        """
# CHECK: Terminating episode (Test 1)
import numpy as np
adv1, ret1 = compute_gae_toy(
    np.array([0.0, 0.0, 1.0]), np.array([0.2, 0.4, 0.6]),
    np.array([False, False, True]), np.array([False, False, False]),
    np.array([0.0, 0.0, 99.0]), 0.0, gamma=0.9, lam=1.0,
)
assert np.allclose(adv1, [0.61, 0.50, 0.40], atol=1e-5), f"Test 1 adv wrong: {adv1}"
assert np.allclose(ret1, [0.81, 0.90, 1.00], atol=1e-5), f"Test 1 ret wrong: {ret1}"
# CHECK: Truncation bootstrap without leakage (Test 2)
adv2, ret2 = compute_gae_toy(
    np.array([0.0, 10.0]), np.array([0.5, 0.0]),
    np.array([False, True]), np.array([True, False]),
    np.array([1.0, 0.0]), 0.0, gamma=0.9, lam=0.95,
)
assert np.allclose(adv2, [0.4, 10.0], atol=1e-5), f"Test 2 truncation/leakage failed: {adv2}"
assert np.allclose(ret2, [0.9, 10.0], atol=1e-5), f"Test 2 returns failed: {ret2}"
print("Test 1 (terminating) & Test 2 (truncation bootstrap + zero leakage) PASSED!")
""",
        45,
        "GAE Termination & Truncation Tests PASSED!",
    ),
    "m4_clip": (
        """
# CHECK: Clipped surrogate values
import torch
old_lp = torch.zeros(4)
new_lp = torch.log(torch.tensor([0.7, 1.3, 0.7, 1.3])).requires_grad_(True)
adv = torch.tensor([1.0, 1.0, -1.0, -1.0])
ratio, surr = toy_clipped_surrogate(new_lp, old_lp, adv, eps=0.2)
expected = torch.tensor([0.7, 1.2, -0.8, -1.3])
assert torch.allclose(surr, expected, atol=1e-5), f"Got {surr.tolist()}, expected {expected.tolist()}"
# CHECK: Zero-gradient zones only on the clipped side
surr.sum().backward()
g = new_lp.grad.detach().numpy()
assert abs(g[0]) > 0.1 and abs(g[3]) > 0.1, f"Expected non-zero grads on idx 0 & 3, got {g}"
assert abs(g[1]) < 1e-6 and abs(g[2]) < 1e-6, f"Expected ZERO grads on clipped idx 1 & 2, got {g}"
print(f"surr = {surr.detach().numpy().round(3).tolist()} | grads = {g.round(3).tolist()} — exact zero-grad zones!")
""",
        45,
        "Boss Code 4A (PPO Clipped Surrogate) PASSED!",
    ),
    "m4_loss": (
        """
# CHECK: Policy, value and entropy loss signs
import torch
surr_p = torch.tensor([0.5], requires_grad=True)
val_p = torch.tensor([1.0], requires_grad=True)
ent_p = torch.tensor([0.4], requires_grad=True)
tot, pl, vl = toy_ppo_total_loss(surr_p, val_p, torch.tensor([3.0]), ent_p, vf_coef=0.5, ent_coef=0.01)
tot.backward()
assert surr_p.grad.item() < 0, f"Policy loss sign flipped! grad={surr_p.grad.item()}"
assert val_p.grad.item() < 0, f"Value loss sign flipped! grad={val_p.grad.item()}"
assert ent_p.grad.item() < 0, f"Entropy sign flipped! grad={ent_p.grad.item()}"
# CHECK: Gradient-norm clipping
w = torch.tensor([0.0, 0.0], requires_grad=True)
w.grad = torch.tensor([3.0, 4.0])
pre_norm = float(torch.nn.utils.clip_grad_norm_([w], max_norm=2.0))
assert abs(pre_norm - 5.0) < 1e-5 and torch.allclose(w.grad, torch.tensor([1.2, 1.6]), atol=1e-5)
print("All 3 loss signs verified + grad norm [3, 4] (norm 5.0) -> [1.2, 1.6] at cap 2.0!")
""",
        45,
        "Boss Code 4B (PPO Loss Signs & Grad Clipping) PASSED!",
    ),
    "m4_diag": (
        """
# CHECK: Clip fraction, approx KL and exact-fit EV
import torch
old_lp = torch.zeros(4)
new_lp = torch.log(torch.tensor([0.7, 1.0, 1.3, 1.0]))
rets = torch.tensor([1.0, 2.0, 3.0, 4.0])
d1 = toy_ppo_diagnostics(new_lp, old_lp, rets.clone(), rets, eps=0.2)
assert abs(d1["clip_fraction"] - 0.5) < 1e-5, f"clip_fraction={d1['clip_fraction']}"
assert d1["approx_kl"] > 0.0, f"approx_kl={d1['approx_kl']}"
assert abs(d1["explained_variance"] - 1.0) < 1e-5, f"EV={d1['explained_variance']}"
# CHECK: Explained variance edge cases
d2 = toy_ppo_diagnostics(old_lp, old_lp, torch.full((4,), 2.5), rets, eps=0.2)
assert abs(d2["explained_variance"]) < 1e-5, f"EV for constant pred should be 0, got {d2['explained_variance']}"
d3 = toy_ppo_diagnostics(old_lp, old_lp, rets + 10.0, rets, eps=0.2)
assert abs(d3["explained_variance"] - 1.0) < 1e-5
print(f"approx_kl={d1['approx_kl']:.4f}, clip_fraction={d1['clip_fraction']:.2f}, EV(exact)=1.0, EV(const)=0.0, EV(biased+10)=1.0!")
""",
        45,
        "Boss Code 4C (PPO Vital Signs) PASSED!",
    ),
    "m8_set_encoder": (
        """
# CHECK: Permutation invariance across 2 active opponents and 1 masked slot
import numpy as np
feats = np.array([[2.0, 0.0], [0.0, 4.0], [99.0, -99.0]], dtype=np.float32)
mask = np.array([True, True, False], dtype=bool)
out1 = masked_mean_pool(feats, mask)
assert np.allclose(out1, [1.0, 2.0], atol=1e-6), f"Expected [1.0, 2.0], got {out1}"
perm = np.array([1, 0, 2])
out2 = masked_mean_pool(feats[perm], mask[perm])
assert np.allclose(out1, out2, atol=1e-6), f"Not permutation invariant: {out1} vs {out2}"
# CHECK: Variable active count and batched inputs
feats3 = np.array([[3.0, 6.0], [0.0, 0.0], [3.0, 6.0]], dtype=np.float32)
mask3 = np.array([True, True, True], dtype=bool)
out3 = masked_mean_pool(feats3, mask3)
assert np.allclose(out3, [2.0, 4.0], atol=1e-6), f"Expected [2.0, 4.0], got {out3}"
batch_f = np.stack([feats, feats3], axis=0)
batch_m = np.stack([mask, mask3], axis=0)
batch_out = masked_mean_pool(batch_f, batch_m)
assert batch_out.shape == (2, 2) and np.allclose(batch_out[0], [1.0, 2.0], atol=1e-6), f"Batch failed: {batch_out}"
# CHECK: All-masked seats return finite zeros cleanly
out_zero = masked_mean_pool(feats, np.array([False, False, False], dtype=bool))
assert np.allclose(out_zero, [0.0, 0.0], atol=1e-6) and np.isfinite(out_zero).all(), f"All-masked failed: {out_zero}"
print("All 3 checks passed: masked_mean_pool is permutation-invariant, batch-safe, and finite!")
""",
        45,
        "Permutation-Invariant N-Player Pool PASSED!",
    ),
}
