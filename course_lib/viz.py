"""Brilliant.org-inspired visual plotting helpers for the RL & PPO course."""

from __future__ import annotations

import matplotlib.patches as patches
import matplotlib.pyplot as plt
import numpy as np

PALETTE = {
    "indigo": "#4F46E5",
    "emerald": "#10B981",
    "amber": "#F59E0B",
    "rose": "#F43F5E",
    "sky": "#0EA5E9",
    "violet": "#8B5CF6",
    "slate": "#334155",
    "muted": "#94A3B8",
    "bg": "#F8FAFC",
    "card": "#FFFFFF",
}


def apply_brilliant_style() -> None:
    """Apply clean, high-contrast, Brilliant.org-inspired matplotlib defaults."""
    plt.rcParams.update(
        {
            "figure.facecolor": PALETTE["card"],
            "axes.facecolor": PALETTE["bg"],
            "axes.edgecolor": "#CBD5E1",
            "axes.linewidth": 1.0,
            "axes.spines.top": False,
            "axes.spines.right": False,
            "axes.grid": True,
            "grid.color": "#E2E8F0",
            "grid.linewidth": 0.8,
            "font.size": 11,
            "axes.titlesize": 12.5,
            "axes.titleweight": "bold",
            "axes.labelsize": 11,
            "legend.frameon": True,
            "legend.facecolor": PALETTE["card"],
            "legend.edgecolor": "#E2E8F0",
        }
    )


def plot_trajectory_strip(steps: list[dict], title: str = "Episode Trajectory Strip") -> plt.Figure:
    """Visualize a rollout as a horizontal strip of states, actions, rewards & end badge.

    Each item in `steps` should contain:
      state_label (str), action_label (str), reward (float),
      forced (bool, optional), end_type ('terminated'|'truncated'|None, optional).
    """
    apply_brilliant_style()
    n = max(len(steps), 1)
    fig, ax = plt.subplots(figsize=(min(2.6 * n + 1.2, 14), 2.8))
    ax.set_xlim(-0.3, n + 0.4)
    ax.set_ylim(-0.6, 1.55)
    ax.axis("off")
    ax.set_title(title, loc="left", pad=10, color=PALETTE["slate"])

    for i, st in enumerate(steps):
        forced = bool(st.get("forced", False))
        face = "#FEF3C7" if forced else "#EEF2FF"
        edge = PALETTE["amber"] if forced else PALETTE["indigo"]

        box = patches.FancyBboxPatch(
            (i, 0.25),
            0.78,
            0.85,
            boxstyle="round,pad=0.06,rounding_size=0.1",
            facecolor=face,
            edgecolor=edge,
            linewidth=1.8,
        )
        ax.add_patch(box)

        tag = "FORCED" if forced else f"step {i}"
        ax.text(i + 0.39, 0.96, tag, ha="center", va="center", fontsize=8.5, fontweight="bold", color=edge)
        ax.text(i + 0.39, 0.70, st["state_label"], ha="center", va="center", fontsize=9.5, color=PALETTE["slate"])
        ax.text(
            i + 0.39,
            0.44,
            f"a: {st['action_label']}",
            ha="center",
            va="center",
            fontsize=9,
            fontweight="bold",
            color=PALETTE["slate"],
        )

        r = float(st.get("reward", 0.0))
        r_color = PALETTE["emerald"] if r > 0 else (PALETTE["rose"] if r < 0 else PALETTE["muted"])
        ax.text(i + 0.39, 0.02, f"r = {r:+.2f}", ha="center", va="center", fontsize=9.5, fontweight="bold", color=r_color)

        if i < n - 1:
            ax.annotate(
                "",
                xy=(i + 0.98, 0.67),
                xytext=(i + 0.82, 0.67),
                arrowprops={"arrowstyle": "->", "color": PALETTE["slate"], "lw": 1.6},
            )

        end_type = st.get("end_type")
        if end_type in ("terminated", "truncated"):
            badge_color = PALETTE["emerald"] if end_type == "terminated" else PALETTE["rose"]
            badge_text = "TERMINATED\n(bootstrap=0)" if end_type == "terminated" else "TRUNCATED\n(bootstrap V)"
            ax.text(
                i + 0.39,
                -0.36,
                badge_text,
                ha="center",
                va="center",
                fontsize=8.5,
                fontweight="bold",
                color="white",
                bbox={"boxstyle": "round,pad=0.25", "facecolor": badge_color, "edgecolor": "none"},
            )

    fig.tight_layout()
    return fig


def plot_grid_values(
    V: np.ndarray,
    Q: np.ndarray | None = None,
    title: str = "GridWorld State Values & Greedy Policy",
) -> plt.Figure:
    """Plot 4x4 GridWorld V(s) heatmap with optional greedy policy arrows from Q(s, a)."""
    apply_brilliant_style()
    grid = V.reshape(4, 4)
    fig, ax = plt.subplots(figsize=(5.4, 4.8))
    im = ax.imshow(grid, cmap="RdYlGn", vmin=-1.0, vmax=1.0)
    cbar = fig.colorbar(im, ax=ax, fraction=0.046, pad=0.04)
    cbar.set_label("V(s)")

    arrows = ("↑", "→", "↓", "←")
    for r in range(4):
        for c in range(4):
            s = r * 4 + c
            val = grid[r, c]
            if (r, c) == (3, 3):
                label = f"GOAL\n{val:+.2f}"
            elif (r, c) in {(1, 1), (2, 3)}:
                label = f"TRAP\n{val:+.2f}"
            else:
                arrow = arrows[int(np.argmax(Q[s]))] if Q is not None else ""
                label = f"{arrow}\n{val:+.2f}" if arrow else f"{val:+.2f}"
            txt_color = "white" if abs(val) > 0.65 else PALETTE["slate"]
            ax.text(c, r, label, ha="center", va="center", fontsize=11, fontweight="bold", color=txt_color)

    ax.set_xticks(range(4))
    ax.set_yticks(range(4))
    ax.grid(False)
    ax.set_title(title)
    fig.tight_layout()
    return fig


def plot_logits_mask_entropy(
    logits: np.ndarray,
    mask: np.ndarray,
    action_names: list[str] | None = None,
    title: str = "Invalid Action Masking: Logits -> Masked Probabilities -> Entropy",
) -> plt.Figure:
    """Side-by-side comparison of raw logits, unmasked vs masked probs, and entropy."""
    apply_brilliant_style()
    logits = np.asarray(logits, dtype=np.float64)
    mask = np.asarray(mask, dtype=bool)
    n = len(logits)
    names = action_names if action_names is not None else [f"a{i}" for i in range(n)]

    def softmax(x: np.ndarray) -> np.ndarray:
        z = x - np.max(x)
        e = np.exp(z)
        return e / np.sum(e)

    raw_probs = softmax(logits)
    masked_logits = np.where(mask, logits, -1e9)
    masked_probs = np.where(mask, softmax(masked_logits), 0.0)
    if masked_probs.sum() > 0:
        masked_probs = masked_probs / masked_probs.sum()

    def entropy(p: np.ndarray) -> float:
        nz = p[p > 1e-12]
        return float(-np.sum(nz * np.log(nz)))

    h_raw = entropy(raw_probs)
    h_masked = entropy(masked_probs)
    n_legal = int(mask.sum())
    h_max_legal = float(np.log(max(n_legal, 1)))

    fig, axes = plt.subplots(1, 3, figsize=(13.0, 3.8))
    x = np.arange(n)

    # Panel 1: Raw logits
    colors_raw = [PALETTE["indigo"] if m else PALETTE["muted"] for m in mask]
    axes[0].bar(x, logits, color=colors_raw, edgecolor="white")
    axes[0].axhline(0, color=PALETTE["slate"], lw=0.8)
    axes[0].set_xticks(x, names)
    axes[0].set_title("1. Raw Network Logits")
    axes[0].set_ylabel("logit")
    for i, m in enumerate(mask):
        if not m:
            axes[0].text(i, logits[i] + (0.15 if logits[i] >= 0 else -0.25), "ILLEGAL", ha="center", fontsize=8, color=PALETTE["rose"], fontweight="bold")

    # Panel 2: Probabilities
    w = 0.38
    axes[1].bar(x - w / 2, raw_probs, width=w, label="Unmasked", color="#CBD5E1")
    axes[1].bar(x + w / 2, masked_probs, width=w, label="Masked (-inf)", color=PALETTE["emerald"])
    axes[1].set_xticks(x, names)
    axes[1].set_ylim(0, 1.08)
    axes[1].set_title("2. Action Probabilities")
    axes[1].set_ylabel("probability")
    axes[1].legend(fontsize=9)
    for i, p in enumerate(masked_probs):
        axes[1].text(i + w / 2, p + 0.02, f"{p:.2f}", ha="center", fontsize=8.5, fontweight="bold", color=PALETTE["slate"])

    # Panel 3: Entropy comparison
    bars = axes[2].bar(
        ["Unmasked H", "Masked H", f"Max H ({n_legal} legal)"],
        [h_raw, h_masked, h_max_legal],
        color=[PALETTE["muted"], PALETTE["indigo"], PALETTE["sky"]],
    )
    axes[2].set_ylim(0, max(h_raw, h_max_legal, 0.5) * 1.25)
    axes[2].set_title("3. Policy Entropy (nats)")
    for b, val in zip(bars, [h_raw, h_masked, h_max_legal]):
        axes[2].text(b.get_x() + b.get_width() / 2, val + 0.03, f"{val:.3f}", ha="center", fontweight="bold", fontsize=9.5)

    fig.suptitle(title, fontweight="bold", y=1.02)
    fig.tight_layout()
    return fig


def plot_gae_weights(
    gamma: float,
    lam: float,
    td_residuals: np.ndarray,
    reset_idx: int | None = None,
) -> plt.Figure:
    """Visualize how GAE weights future TD residuals by (gamma * lambda)^lag and stops at resets."""
    apply_brilliant_style()
    td = np.asarray(td_residuals, dtype=np.float64)
    T = len(td)
    lags = np.arange(T)
    weights = (gamma * lam) ** lags
    if reset_idx is not None and 0 <= reset_idx < T:
        weights_effective = np.where(lags <= reset_idx, weights, 0.0)
    else:
        weights_effective = weights

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(11.5, 3.6))

    ax1.bar(lags, weights_effective, color=PALETTE["indigo"], alpha=0.85, label="Effective weight")
    if reset_idx is not None and reset_idx < T - 1:
        ax1.bar(lags[reset_idx + 1 :], weights[reset_idx + 1 :], color=PALETTE["rose"], alpha=0.25, hatch="//", label="Blocked by reset!")
        ax1.axvline(reset_idx + 0.5, color=PALETTE["rose"], ls="--", lw=2, label="Episode boundary")
    ax1.set_title(f"GAE Weights (γ={gamma:.2f}, λ={lam:.2f}) -> (γλ)^lag")
    ax1.set_xlabel("Lookahead lag l")
    ax1.set_ylabel("Weight on δ_{t+l}")
    ax1.set_ylim(0, 1.12)
    ax1.legend(fontsize=9)

    contrib = weights_effective * td
    colors = [PALETTE["emerald"] if c >= 0 else PALETTE["rose"] for c in contrib]
    ax2.bar(lags, td, color="#CBD5E1", alpha=0.65, width=0.55, label="Raw TD residual δ_{t+l}")
    ax2.bar(lags, contrib, color=colors, width=0.32, label="Weighted contribution")
    ax2.axhline(0, color=PALETTE["slate"], lw=0.8)
    if reset_idx is not None and reset_idx < T - 1:
        ax2.axvline(reset_idx + 0.5, color=PALETTE["rose"], ls="--", lw=2)
    ax2.set_title(f"Contribution to A_0  (Sum A_0 = {contrib.sum():+.3f})")
    ax2.set_xlabel("Step l")
    ax2.set_ylabel("Value")
    ax2.legend(fontsize=9)

    fig.tight_layout()
    return fig


def plot_ppo_clip(eps: float = 0.2, r_marker: float | None = None) -> plt.Figure:
    """Plot PPO clipped surrogate L^CLIP(r, A) for A = +1 and A = -1."""
    apply_brilliant_style()
    r = np.linspace(0.3, 1.7, 300)
    r_clip = np.clip(r, 1.0 - eps, 1.0 + eps)

    fig, axes = plt.subplots(1, 2, figsize=(11.5, 4.1), sharey=False)
    for ax, A, subtitle in zip(
        axes,
        [+1.0, -1.0],
        ["Positive Advantage (A = +1): 'Do this MORE'", "Negative Advantage (A = -1): 'Do this LESS'"],
    ):
        unclipped = r * A
        clipped = r_clip * A
        surrogate = np.minimum(unclipped, clipped)

        ax.axvspan(1.0 - eps, 1.0 + eps, color="#E0E7FF", alpha=0.55, label=f"Trust band [1-ε, 1+ε]")
        ax.axvline(1.0, color=PALETTE["muted"], ls=":", lw=1.2)
        ax.plot(r, unclipped, ls="--", color=PALETTE["muted"], lw=1.8, label="Unclipped: r · A")
        ax.plot(r, clipped, ls=":", color=PALETTE["amber"], lw=2.0, label="Clipped: clip(r) · A")
        ax.plot(r, surrogate, color=PALETTE["indigo"] if A > 0 else PALETTE["rose"], lw=3.0, label="PPO min(...)")

        # Highlight zero-gradient flat zone
        if A > 0:
            ax.annotate("Flat! Grad = 0\n(stops over-pushing)", xy=(1.0 + eps + 0.22, 1.0 + eps), xytext=(1.15, 0.72),
                        arrowprops={"arrowstyle": "->", "color": PALETTE["slate"]}, fontsize=9, fontweight="bold")
        else:
            ax.annotate("Flat! Grad = 0\n(stops over-crushing)", xy=(1.0 - eps - 0.22, -(1.0 - eps)), xytext=(0.35, -1.35),
                        arrowprops={"arrowstyle": "->", "color": PALETTE["slate"]}, fontsize=9, fontweight="bold")

        if r_marker is not None:
            y_val = float(min(r_marker * A, np.clip(r_marker, 1 - eps, 1 + eps) * A))
            ax.scatter([r_marker], [y_val], s=95, zorder=6, color=PALETTE["emerald"], edgecolor="white", lw=1.5)
            ax.text(r_marker + 0.03, y_val, f"({r_marker:.2f}, {y_val:+.2f})", fontsize=9, fontweight="bold", color=PALETTE["emerald"])

        ax.set_title(subtitle)
        ax.set_xlabel("Probability ratio r(θ) = π_new(a|s) / π_old(a|s)")
        ax.set_ylabel("Objective to MAXIMIZE")
        ax.legend(fontsize=8.5, loc="best")

    fig.suptitle(f"PPO Clipped Surrogate Objective (ε = {eps:.2f})", fontweight="bold", y=1.02)
    fig.tight_layout()
    return fig


def plot_ratio_drift_epochs(epoch_ratios: list[np.ndarray], eps: float = 0.2, title: str = "Policy Ratio Drift Across PPO Epochs") -> plt.Figure:
    """Plot histogram of importance ratios r(theta) across epochs on one frozen rollout."""
    apply_brilliant_style()
    k = len(epoch_ratios)
    fig, axes = plt.subplots(1, k, figsize=(min(3.0 * k, 14), 3.3), sharey=True)
    if k == 1:
        axes = [axes]
    for idx, (ax, ratios) in enumerate(zip(axes, epoch_ratios), start=1):
        ratios = np.asarray(ratios)
        ax.axvspan(1.0 - eps, 1.0 + eps, color="#E0E7FF", alpha=0.55)
        ax.axvline(1.0, color=PALETTE["slate"], ls="--", lw=1.2)
        ax.hist(ratios, bins=20, range=(0.4, 1.6), color=PALETTE["indigo"], alpha=0.82, edgecolor="white")
        clip_frac = float(np.mean(np.abs(ratios - 1.0) > eps))
        ax.set_title(f"Epoch {idx}\nclipfrac={clip_frac:.2f}")
        ax.set_xlabel("r(θ)")
    axes[0].set_ylabel("Count")
    fig.suptitle(title, fontweight="bold", y=1.05)
    fig.tight_layout()
    return fig


def plot_diagnostics_dashboard(
    healthy: dict[str, list[float]],
    broken: dict[str, list[float]],
    broken_label: str = "Broken Run",
    title: str = "PPO Health Dashboard: Healthy vs. Broken",
) -> plt.Figure:
    """Plot matched-seed PPO diagnostics comparing a healthy run against a broken run."""
    apply_brilliant_style()
    metrics = [
        ("mean_return", "Episode Return (truth!)"),
        ("approx_kl", "Approx KL (target ~0.005–0.03)"),
        ("clip_fraction", "Clip Fraction (healthy ~0.05–0.30)"),
        ("entropy", "Policy Entropy"),
        ("value_loss", "Value Loss"),
        ("explained_variance", "Explained Variance (target -> 1)"),
    ]
    fig, axes = plt.subplots(2, 3, figsize=(13.2, 6.8))
    for ax, (key, label) in zip(axes.flat, metrics):
        if key in healthy:
            ax.plot(healthy[key], color=PALETTE["emerald"], lw=2.3, label="Healthy")
        if key in broken:
            ax.plot(broken[key], color=PALETTE["rose"], lw=2.3, ls="--", label=broken_label)
        ax.set_title(label, fontsize=11)
        ax.set_xlabel("Update")
        ax.legend(fontsize=8.5)
    fig.suptitle(title, fontweight="bold", fontsize=13.5, y=1.01)
    fig.tight_layout()
    return fig


def plot_eval_comparison(results: dict[str, tuple[float, float]], title: str = "Win Rate vs. Baselines (95% CI)") -> plt.Figure:
    """Plot win rates with 95% confidence interval error bars."""
    apply_brilliant_style()
    labels = list(results.keys())
    means = [results[k][0] for k in labels]
    cis = [results[k][1] for k in labels]

    fig, ax = plt.subplots(figsize=(8.0, 3.8))
    x = np.arange(len(labels))
    colors = [PALETTE["indigo"], PALETTE["sky"], PALETTE["emerald"], PALETTE["amber"]][: len(labels)]
    bars = ax.bar(x, means, yerr=cis, capsize=6, color=colors, alpha=0.88, edgecolor="white")
    ax.axhline(0.5, color=PALETTE["muted"], ls="--", lw=1.2, label="50% even match")
    ax.set_xticks(x, labels)
    ax.set_ylim(0.0, 1.08)
    ax.set_ylabel("Win rate")
    ax.set_title(title)
    for b, m, ci in zip(bars, means, cis):
        ax.text(b.get_x() + b.get_width() / 2, min(m + ci + 0.03, 1.02), f"{m*100:.1f}% ± {ci*100:.1f}%", ha="center", fontsize=9.5, fontweight="bold")
    ax.legend(fontsize=9)
    fig.tight_layout()
    return fig
