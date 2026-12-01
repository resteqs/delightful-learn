"""The course's atomic flashcard bank (one idea per card)."""

from __future__ import annotations

from course_lib.models import Flashcard


# Atomic cards, one per idea: an intuition, a formula, a knob or a trap
CARD_BANK: tuple[Flashcard, ...] = (
    # ==================== M0: RL Fundamentals ====================
    Flashcard(
        "M0-1", "M0", "",
        "Why is RL training data <b>non-stationary</b>, unlike a supervised dataset?",
        "The policy generates its own games.<br>Each weight update changes which states get visited next -> the data distribution shifts every iteration."
    ),
    Flashcard(
        "M0-2", "M0", "",
        "In a 2-player turn-based game, where do the <b>opponent's moves</b> live in the learner's MDP?",
        "Inside the transition dynamics \\(P(s' \\mid s, a)\\), which stay fixed only if the opponent is fixed.<br>- One learner step runs from learner decision \\(s_t\\) to the next learner decision \\(s_{t+1}\\) (or game over)."
    ),
    Flashcard(
        "M0-3", "M0", "",
        "What is the formula for the <b>discounted return</b> \\(G_t\\)?",
        "\\[G_t = \\sum_{k=0}^{T-1-t} \\gamma^k r_{t+k}\\]"
    ),
    Flashcard(
        "M0-4", "M0", "",
        "How does \\(\\gamma\\) set the <b>effective planning horizon</b>?",
        "Rough scale heuristic for \\(\\gamma \\lt 1\\): horizon \\(\\approx \\frac{1}{1 - \\gamma}\\) learner decisions, not a hard cutoff.<br>- \\(\\gamma = 0\\) -> only the immediate reward counts<br>- \\(\\gamma = 0.99\\) -> about 100 steps of lookahead"
    ),
    Flashcard(
        "M0-5", "M0", "",
        "What is the difference between <b>terminated</b> and <b>truncated</b>?",
        "<b>terminated</b> -> the game really ended (bankruptcy) -> future value = \\(0\\).<br><b>truncated</b> -> we cut it off (turn cap) -> future value is <b>not</b> 0, bootstrap \\(V(s_{\\text{final}})\\)."
    ),
    Flashcard(
        "M0-6", "M0", "",
        "Why do we fold <b>forced single-action steps</b> into the surrounding learner decision?",
        "Only 1 legal action -> \\(\\pi(a \\mid s) = 1\\) and \\(\\log \\pi = 0\\).<br>- Zero <b>direct</b> actor gradient.<br>- Their rewards still count, so they get added to that decision's reward instead of being dropped."
    ),
    Flashcard(
        "M0-7", "M0", "",
        "What are the four pieces of an <b>MDP</b> \\((\\mathcal{S}, \\mathcal{A}, P, r)\\), in Monopoly terms?",
        "- \\(\\mathcal{S}\\): the board the bot observes (positions, cash, owners, houses)<br>- \\(\\mathcal{A}\\): the 50 discrete actions, filtered by <code>legal_mask</code><br>- \\(P\\): dice plus the opponent's whole turn<br>- \\(r\\): 0 per step, \\(\\pm 1\\) at game over"
    ),
    Flashcard(
        "M0-8", "M0", "",
        "The opponent goes bankrupt on <b>its own turn</b>. What must the rollout collector still do for the learner?",
        "Close the learner's last transition with \\(r = +1\\) and <code>terminated=True</code>.<br>A learner step lasts until the learner's next decision <b>or</b> game over, whoever's turn it is."
    ),
    Flashcard(
        "M0-10", "M0", "",
        "What is the <b>exploration vs. exploitation</b> trade-off in RL?",
        "- <b>Exploit</b>: pick the best-known move right now.<br>- <b>Explore</b>: try uncertain moves to discover higher long-term rewards.<br>Pure greed gets stuck on mediocre options; pure randomness wastes turns."
    ),
    Flashcard(
        "M0-11", "M0", "",
        "What separates <b>model-free</b> RL (PPO, DQN) from <b>model-based</b> RL (AlphaZero, MCTS)?",
        "- <b>Model-free</b>: learns policies or values directly from trial-and-error experience without lookahead planning.<br>- <b>Model-based</b>: uses or learns a transition model to simulate future paths before choosing an action."
    ),
    Flashcard(
        "M0-12", "M0", "",
        "Why choose <b>PPO</b> over DQN, SAC, or AlphaZero for a discrete stochastic board game?",
        "- Stable on-policy updates work cleanly on discrete or continuous actions.<br>- Categorical logits support exact invalid-action masking (standard SAC targets continuous actions).<br>- Much faster per move than AlphaZero tree search, with no stale replay buffer like DQN."
    ),
    # ==================== M1: Value Functions & Bellman ====================
    Flashcard(
        "M1-1", "M1", "",
        "What is the definition of the <b>state-value function</b> \\(V^\\pi(s)\\)?",
        "\\[V^\\pi(s) = \\mathbb{E}_\\pi[G_t \\mid S_t = s]\\]"
    ),
    Flashcard(
        "M1-2", "M1", "",
        "What is the <b>advantage function</b> \\(A^\\pi(s, a)\\), and what does it mean?",
        "\\[A^\\pi(s, a) = Q^\\pi(s, a) - V^\\pi(s)\\]How much <b>better or worse</b> action \\(a\\) is than the policy's average move in \\(s\\)."
    ),
    Flashcard(
        "M1-3", "M1", "",
        "What is the <b>Bellman expectation equation</b> for \\(V^\\pi(s)\\)?",
        "\\[V^\\pi(s) = \\mathbb{E}_{a \\sim \\pi,\\; s' \\sim P}[r + \\gamma V^\\pi(s')]\\]"
    ),
    Flashcard(
        "M1-4", "M1", "",
        "How do <b>Monte Carlo</b> and <b>1-step TD</b> value targets trade off bias and variance?",
        "- <b>MC</b> (\\(G_t\\)) -> unbiased, high variance.<br>- <b>1-step TD</b> (\\(r_t + \\gamma V(s_{t+1})\\)) -> low variance, biased while \\(V\\) is still wrong."
    ),
    Flashcard(
        "M1-5", "M1", "",
        "Why do we compute \\(V(s_{t+1})\\) under <code>torch.no_grad()</code> in the TD critic loss?",
        "So the TD target is a fixed regression label (<b>semi-gradient TD</b>). Otherwise gradients flow through both sides of the MSE and the target chases itself."
    ),
    Flashcard(
        "M1-6", "M1", "",
        "In an actor-critic setup on a discrete board game, what does the <b>actor</b> score, and what does the <b>critic</b> score?",
        "- <b>Actor</b>: each available action, turned into probabilities by a softmax (50 Monopoly actions).<br>- <b>Critic</b>: the position, with one number \\(V(s)\\).<br>Discrete actions don't require DQN."
    ),
    Flashcard(
        "M1-7", "M1", "",
        "Why use <b>PPO</b> instead of <b>DQN</b> for 2-player Monopoly self-play?",
        "- On-policy: every update uses fresh games, so no replay buffer holds transitions from an older self-play opponent.<br>- A categorical head masks illegal actions cleanly on the logits before sampling."
    ),
    Flashcard(
        "M1-8", "M1", "",
        "In Andy Jones's <b>Probe 3</b> (\\(r_0=0, r_1=+1\\)), what are the true values \\(V(s_0)\\) and \\(V(s_1)\\)?",
        "\\(V(s_1) = 1\\)<br>\\(V(s_0) = \\gamma\\)<br>Failing Probe 3 points at a bug in discounting or value-target wiring."
    ),
    Flashcard(
        "M1-9", "M1", "",
        "What does <b>bootstrapping</b> mean in a TD target, and why is it worth it?",
        "The target \\(r + \\gamma V(s')\\) uses the critic's <b>own estimate</b> of the next state.<br>-> learns from one step instead of waiting for the game to end, at the cost of some bias."
    ),
    # ==================== M2: Policy Gradients & Masking ====================
    Flashcard(
        "M2-1", "M2", "",
        "What is the standard <b>REINFORCE</b> policy-gradient estimator used in PPO-style code?",
        "\\[\\hat{g} = \\sum_t \\nabla_\\theta \\log \\pi_\\theta(a_t \\mid s_t) \\cdot G_t\\]Convention: it drops the \\(\\gamma^t\\) factor that the exact gradient of \\(J = \\mathbb{E}[G_0]\\) has, so every visited state counts equally."
    ),
    Flashcard(
        "M2-2", "M2", "",
        "Why not run several gradient epochs on one batch with vanilla <b>REINFORCE</b>?",
        "After step 1, \\(\\pi_\\theta\\) changed, so the batch no longer comes from \\(\\pi_\\theta\\).<br>- For negative returns the loss has no lower bound, so repeated epochs push logits toward \\(\\pm\\infty\\)."
    ),
    Flashcard(
        "M2-3", "M2", "",
        "Why does subtracting an action-independent, detached <b>baseline</b> \\(b(s)\\) add <b>zero bias</b> to the policy gradient?",
        "\\[\\mathbb{E}_{a \\sim \\pi}[\\nabla_\\theta \\log \\pi_\\theta(a \\mid s) \\cdot b(s)] = b(s)\\,\\nabla_\\theta \\underbrace{\\sum_a \\pi_\\theta(a \\mid s)}_{=1} = 0\\]"
    ),
    Flashcard(
        "M2-4", "M2", "",
        "How do you implement <b>invalid-action masking</b> in a discrete policy head?",
        "<b>Replace</b> illegal logits with a huge negative constant (\\(-10^9\\)) <b>before</b> the softmax.<br>- Replacement cuts the gradient to those logits.<br>- \\(-\\infty\\) can give <code>NaN</code> entropy in some code; recent PyTorch <code>Categorical</code> clamps internally.<br>- Reject an all-false mask."
    ),
    Flashcard(
        "M2-5", "M2", "",
        "Why not run an unmasked softmax and just pick the most likely legal action afterwards?",
        "- Illegal actions keep probability mass.<br>- \\(\\log \\pi(a \\mid s)\\) and the entropy come out wrong.<br>- Gradients leak into illegal logits."
    ),
    Flashcard(
        "M2-6", "M2", "",
        "In PPO, what happens if you mask during rollout collection but <b>forget the mask</b> when recomputing log-probs in the update?",
        "When at least one illegal action had positive unmasked probability, unmasked softmax leaks mass onto it -> \\(\\log \\pi_{\\text{new}} \\lt \\log \\pi_{\\text{old}}\\) -> ratio \\(r(\\theta) \\lt 1\\) before any gradient step.<br>Fix: reuse the exact <code>legal_mask</code> saved with each transition."
    ),
    Flashcard(
        "M2-7", "M2", "",
        "What is the <b>entropy</b> \\(H(\\pi)\\) of a masked distribution with \\(1\\) legal action vs. \\(k\\) equally likely legal actions?",
        "- \\(1\\) legal action -> \\(H = 0\\)<br>- \\(k\\) uniform legal actions -> \\(H = \\ln(k)\\)"
    ),
    Flashcard(
        "M2-8", "M2", "",
        "Every return is positive and the baseline is \\(b = 0\\). What does REINFORCE do to a <b>bad move</b> it sampled?",
        "It still pushes that move <b>up</b>, only less than the good moves.<br>-> correct on average, but very noisy. Subtracting \\(b \\approx V(s)\\) makes below-average moves go down."
    ),
    Flashcard(
        "M2-9", "M2", "",
        "Why learn \\(\\pi_\\theta(a \\mid s)\\) directly instead of acting with \\(\\arg\\max_a Q(s, a)\\)?",
        "- Small weight changes give small behavior changes (an argmax can flip).<br>- Sampling explores without an \\(\\varepsilon\\) schedule.<br>- Illegal moves are masked on the logits."
    ),
    # ==================== M3: Actor-Critic & GAE ====================
    Flashcard(
        "M3-1", "M3", "",
        "What does the <b>critic</b> \\(V_\\phi(s)\\) do in actor-critic RL? Does it choose actions?",
        "It <b>never</b> chooses actions.<br>It predicts the expected return of a state, which serves as a learned baseline and bootstrap target and cuts the actor's gradient variance."
    ),
    Flashcard(
        "M3-2", "M3", "",
        "What is the formula for the <b>1-step TD residual</b> \\(\\delta_t\\)?",
        "\\[\\delta_t = r_t + \\gamma V(s_{t+1})(1 - \\text{terminated}_t) - V(s_t)\\]"
    ),
    Flashcard(
        "M3-3", "M3", "",
        "What does the <b>sign</b> of the TD residual \\(\\delta_t\\) tell you?",
        "- \\(\\delta_t \\gt 0\\) -> the move went <b>better</b> than the critic predicted.<br>- \\(\\delta_t \\lt 0\\) -> it went <b>worse</b>."
    ),
    Flashcard(
        "M3-4", "M3", "",
        "What is the backward recursion for <b>Generalized Advantage Estimation (GAE)</b>?",
        "\\[\\hat{A}_t = \\delta_t + \\gamma \\lambda (1 - \\text{done}_t) \\hat{A}_{t+1}\\]with \\(\\text{done}_t = \\text{terminated}_t \\lor \\text{truncated}_t\\)."
    ),
    Flashcard(
        "M3-5", "M3", "",
        "What does GAE become at \\(\\lambda = 0\\) and at \\(\\lambda = 1\\)?",
        "- \\(\\lambda = 0\\) -> one-step TD, \\(\\hat{A}_t = \\delta_t\\) (low variance, more bias).<br>- \\(\\lambda = 1\\) -> \\(G_t - V(s_t)\\), pure Monte Carlo <b>only</b> on a trajectory that reaches a true terminal state. A cut-off segment still includes \\(\\gamma^L V(s_{\\text{final}})\\)."
    ),
    Flashcard(
        "M3-6", "M3", "",
        "Why does GAE need <b>two masks</b> (<code>terminated</code> vs. <code>terminated | truncated</code>)?",
        "- <code>1 - terminated</code> controls the <b>bootstrap</b> \\(\\gamma V(s_{\\text{final}})\\) inside \\(\\delta_t\\): keep it on timeout, zero it on a real end.<br>- <code>1 - (terminated | truncated)</code> stops \\(\\hat{A}_{t+1}\\) from leaking across episodes."
    ),
    Flashcard(
        "M3-7", "M3", "",
        "How do you get the critic's <b>value targets (returns)</b> from GAE advantages?",
        "\\[\\text{returns}_t = \\hat{A}_t + V_{\\text{old}}(s_t)\\]This is a <b>bootstrapped \\(\\lambda\\)-target</b>: it still leans on the critic wherever the segment was cut off."
    ),
    Flashcard(
        "M3-8", "M3", "",
        "Why normalize advantages per minibatch in PPO?",
        "It keeps the policy-gradient scale steady across reward scales and training stages, so Adam's effective step size stays sane."
    ),
    Flashcard(
        "M3-9", "M3", "",
        "\\(r_t = 0\\), \\(\\gamma = 0.9\\), \\(V(s_t) = 0.40\\), \\(V(s_{t+1}) = 0.50\\), not terminal. What is \\(\\delta_t\\)?",
        "Discount the new estimate, add the reward, subtract the old estimate:<br>\\(\\delta_t = 0 + 0.9 \\cdot 0.50 - 0.40 = 0.05\\)<br>-> slightly better than expected, so this residual adds a small positive credit to that step.<br>With \\(\\lambda \\gt 0\\), GAE also adds discounted future residuals, so the final advantage can differ in size or sign."
    ),
    Flashcard(
        "M3-10", "M3", "",
        "Why does a learned critic give better credit than the raw Monte Carlo return in a long game?",
        "With MC, every \\(G_t\\) in an 80-step game is built from the same final \\(\\pm 1\\), so good and bad moves get nearly the same push.<br>The critic scores the position before and after <b>each move</b>; the TD residual gives that move its own credit -> much lower variance, some bias."
    ),
    # ==================== M4: PPO Deep Dive ====================
    Flashcard(
        "M4-1", "M4", "",
        "What is the PPO <b>probability ratio</b> \\(r_t(\\theta)\\), and what is it before the first gradient step?",
        "\\[r_t(\\theta) = \\frac{\\pi_\\theta(a_t \\mid s_t)}{\\pi_{\\text{old}}(a_t \\mid s_t)} = \\exp(\\log \\pi_\\theta - \\log \\pi_{\\text{old}})\\]Before step 1: exactly \\(1.0\\) for every sample."
    ),
    Flashcard(
        "M4-2", "M4", "",
        "What is the <b>PPO clipped surrogate objective</b> \\(L^{\\text{CLIP}}(\\theta)\\)?",
        "\\[L^{\\text{CLIP}}(\\theta) = \\mathbb{E}\\Big[\\min\\big(r_t(\\theta)\\hat{A}_t,\\; \\text{clip}(r_t(\\theta), 1-\\varepsilon, 1+\\varepsilon)\\hat{A}_t\\big)\\Big]\\]"
    ),
    Flashcard(
        "M4-3", "M4", "",
        "For \\(r = 1.3, A = +1, \\varepsilon = 0.2\\), what is \\(L^{\\text{CLIP}}\\) and its gradient \\(\\frac{\\partial L}{\\partial r}\\)?",
        "\\(L^{\\text{CLIP}} = \\min(1.3, 1.2) = 1.2\\).<br>\\(\\frac{\\partial L}{\\partial r} = 0\\) -> PPO stops over-pushing a good move within one rollout."
    ),
    Flashcard(
        "M4-4", "M4", "",
        "For \\(r = 1.3, A = -1, \\varepsilon = 0.2\\), why does \\(L^{\\text{CLIP}}\\) still have a gradient?",
        "\\(\\min(-1.3, -1.2) = -1.3\\), the unclipped branch.<br>A bad move became <b>more</b> likely (\\(r \\gt 1\\)), so we want the full gradient to pull it back down."
    ),
    Flashcard(
        "M4-5", "M4", "",
        "Why can PPO reuse one rollout for a few (\\(K\\)) minibatch epochs, and what are the limits?",
        "The ratio \\(r(\\theta)\\) corrects for small drift from the rollout policy, and clipping is a surrogate guardrail that discourages large ratio jumps.<br>- One-sided: zero gradient only on the side that already helped (\\(A \\gt 0, r \\gt 1+\\varepsilon\\) or \\(A \\lt 0, r \\lt 1-\\varepsilon\\)).<br>- Not a hard trust-region guarantee: too many epochs or a high learning rate still drift, so watch <code>approx_kl</code>."
    ),
    Flashcard(
        "M4-6", "M4", "",
        "What is the scalar <b>PPO total loss</b> that Adam minimizes? Mind the signs.",
        "\\[L_{\\text{total}} = -L^{\\text{CLIP}} + c_1 L_V - c_2 H(\\pi)\\]- minus \\(L^{\\text{CLIP}}\\) -> maximize the surrogate<br>- plus \\(L_V\\) -> minimize the critic MSE<br>- minus \\(H(\\pi)\\) -> keep exploring"
    ),
    Flashcard(
        "M4-7", "M4", "",
        "What is Schulman's <b>approx-KL</b> estimator (with \\(d = \\log \\pi_{\\text{new}} - \\log \\pi_{\\text{old}}\\), \\(r = e^d\\))?",
        "\\[\\widehat{\\text{KL}} = \\text{mean}\\big((r - 1) - d\\big) \\ge 0\\]Always non-negative, and lower variance than \\(\\text{mean}(-d)\\)."
    ),
    Flashcard(
        "M4-8", "M4", "",
        "Which bug gives <b>approx-KL = 0</b> and <b>clip fraction = 0</b> on every update while the critic loss still drops?",
        "Rounded zeros on every update are a strong red flag, so check whether <code>old_logp == new_logp</code>. A common cause: <code>old_log_probs</code> get recomputed from the live network at update time instead of using the frozen rollout log-probs -> \\(r(\\theta) \\equiv 1\\), clipping never engages.<br>- Live on both sides: the surrogate gradient is zero too.<br>- Detached live denominator: plain policy gradient with no clipping."
    ),
    Flashcard(
        "M4-9", "M4", "",
        "What is the formula for <b>explained variance</b>, and what does it miss?",
        "\\[\\text{EV} = 1 - \\frac{\\text{Var}(y - \\hat{y})}{\\text{Var}(y)}\\]It ignores a constant offset (\\(\\hat{y} + 10\\) still gives \\(\\text{EV}=1\\)), so watch <code>value_loss</code> too."
    ),
    Flashcard(
        "M4-10", "M4", "",
        "What happens if the <b>entropy coefficient</b> \\(c_2\\) is too large, or has the wrong sign (\\(+c_2 H\\))?",
        "- <b>Too large</b> -> the policy stays near-uniform random.<br>- <b>Wrong sign</b> -> the policy collapses onto one move far too early."
    ),
    Flashcard(
        "M4-11", "M4", "",
        "Roughly what do healthy <b>approx_kl</b> and <b>clip_fraction</b> look like, and what do extreme values mean?",
        "Rules of thumb: KL around 0.01-0.02, clip fraction around 0.05-0.3.<br>- Both exactly 0 -> the policy isn't moving.<br>- KL above about 0.05 -> learning rate or epoch count too high."
    ),
    # ==================== M5: Rewards & Evaluation ====================
    Flashcard(
        "M5-1", "M5", "",
        "What is <b>potential-based reward shaping</b>, and why can't the bot hack it?",
        "\\[F(s, s') = \\gamma \\Phi(s') - \\Phi(s)\\]Summed over an episode the terms telescope to \\(-\\Phi(s_0)\\) (with \\(\\Phi = 0\\) at a true terminal state) -> every plan shifts equally, so the optimal policy stays optimal.<br>Needs a fixed state-only \\(\\Phi\\) and the agent's own \\(\\gamma\\). On a timeout, keep \\(\\Phi\\) and bootstrap."
    ),
    Flashcard(
        "M5-2", "M5", "",
        "Why can't you trust <b>PPO policy loss</b> curves to tell you the bot improved?",
        "The data distribution shifts every iteration, so policy loss hovers near 0 either way.<br>Measure <b>win rate</b> against fixed bots with <b>swapped seats</b>, <b>95% CIs</b> and several seeds."
    ),
    Flashcard(
        "M5-3", "M5", "",
        "In the <b>Andy Jones probe ladder</b>, what does it mean if Probes 1–2 pass but Probe 3 fails?",
        "Critic forward/backward and observation input work. The failure <b>narrows the search</b> to discounting, transition alignment, terminal flags or forced-step folding. Trace the targets for both steps by hand."
    ),
    Flashcard(
        "M5-4", "M5", "",
        "Why evaluate a 2-player Monopoly bot with <b>swapped seats</b>?",
        "Moving first can be an edge by itself.<br>Playing every matchup equally often from both seats and averaging balances seat exposure, so the seat edge no longer favors either bot. It does not eliminate seat effects from individual games."
    ),
    Flashcard(
        "M5-5", "M5", "",
        "What is the quick 95% <b>Wald interval</b> for a win rate \\(\\hat{p}\\) over \\(n\\) independent games?",
        "\\[\\hat{p} \\pm 1.96 \\sqrt{\\frac{\\hat{p}(1 - \\hat{p})}{n}}\\]e.g. 120/200 wins -> \\(0.60 \\pm 0.068\\). Near 50% with 100 games it's about \\(\\pm 0.10\\).<br>For reports: Wilson intervals, several seeds, stratified bootstrap."
    ),
    # ==================== M6: Classical RL (Sutton & Barto) ====================
    Flashcard(
        "M6-1", "M6", "",
        "What is <b>Generalized Policy Iteration (GPI)</b> in Sutton & Barto, and where do the two processes meet?",
        "Two interacting processes, run at any granularity (full sweeps, single states, or single steps):<br>- <b>Evaluation</b> pushes \\(V\\) toward \\(V_\\pi\\) for the current policy.<br>- <b>Improvement</b> makes \\(\\pi\\) greedy with respect to the current \\(V\\).<br>They stabilize together only at the optimal pair \\(V_*, \\pi_*\\)."
    ),
    Flashcard(
        "M6-2", "M6", "",
        "How does <b>Value Iteration</b> differ from <b>Policy Iteration</b>?",
        "<b>Policy Iteration</b> runs repeated evaluation sweeps before each greedy improvement.<br><b>Value Iteration</b> fuses them into one Bellman optimality sweep (\\(\\max_a\\)) per iteration."
    ),
    Flashcard(
        "M6-3", "M6", "",
        "What does the <b>coverage assumption</b> require for off-policy Importance Sampling?",
        "Every action the target policy \\(\\pi\\) can take must have nonzero probability under the behavior policy \\(b\\):<br>\\[\\pi(a \\mid s) \\gt 0 \\implies b(a \\mid s) \\gt 0\\]"
    ),
    Flashcard(
        "M6-4", "M6", "",
        "In Cliff Walking with a fixed exploration rate (e.g. \\(\\varepsilon = 0.1\\)) during training, why does <b>SARSA</b> learn a detour away from the cliff while <b>Q-Learning</b> learns the path right beside it?",
        "<b>SARSA</b> (on-policy) backs up \\(Q(S', A')\\) for the \\(\\varepsilon\\)-greedy move it actually takes next, so the cost of occasional slips off the cliff is priced into its values and it prefers the safer path.<br><b>Q-Learning</b> (off-policy) backs up \\(\\max_a Q(S', a)\\), learning the greedy optimal edge path even though exploring on it sometimes falls off."
    ),
    Flashcard(
        "M6-5", "M6", "",
        "How does <b>Double Q-Learning</b> reduce <b>maximization bias</b>?",
        "Under noisy estimates, \\(\\mathbb{E}[\\max_a \\hat{Q}(s, a)] \\ge \\max_a \\mathbb{E}[\\hat{Q}(s, a)]\\), so the max backup tends to overestimate.<br>Double Q decouples selection and evaluation across two separately updated tables: select \\(a^* = \\arg\\max_a Q_1(S', a)\\), evaluate with \\(Q_2(S', a^*)\\), and swap roles at random.<br>The tables share episodes, so they are decoupled, not strictly independent."
    ),
    Flashcard(
        "M6-6", "M6", "",
        "What happens in episodic <b>\\(\\text{TD}(\\lambda)\\)</b> at the two extremes \\(\\lambda = 0\\) and \\(\\lambda = 1\\)?",
        "- \\(\\lambda = 0\\): 1-step TD target.<br>- \\(\\lambda = 1\\): equals the full-episode Monte Carlo return \\(G_t\\) once the episode terminates."
    ),
    Flashcard(
        "M6-7", "M6", "",
        "How does <b>Dyna-Q</b> differ from <b>Experience Replay</b>?",
        "- <b>Dyna-Q</b> records real steps in a learned tabular model \\((s, a) \\mapsto (r, s')\\) and runs planning updates by <i>querying</i> it. In vanilla deterministic Dyna-Q, a visited pair returns its recorded outcome.<br>- <b>Experience Replay</b> samples stored real transition tuples directly, with no model interface.<br>The model can later be stochastic or generalize to unseen pairs; a replay buffer cannot."
    ),
    Flashcard(
        "M6-8", "M6", "",
        "What is the <b>importance sampling ratio</b> in off-policy Monte Carlo, and how do \\(V\\) and \\(Q\\) differ?",
        "For state value \\(V(S_t)\\): \\[\\rho_{t:T-1} = \\prod_{k=t}^{T-1} \\frac{\\pi(A_k \\mid S_k)}{b(A_k \\mid S_k)}\\]For action value \\(Q(S_t, A_t)\\), the product starts at \\(k=t+1\\) (since \\(A_t\\) is already given).<br>Here \\(\\pi\\) (target) and \\(b\\) (behavior) are fixed policies. Multiplying ratios over long episodes makes variance explode, and any step with \\(\\pi(A_k \\mid S_k) = 0\\) zeroes the weight."
    ),
    Flashcard(
        "M6-9", "M6", "",
        "What is the <b>n-step SARSA</b> backup target \\(G_{t:t+n}\\)?",
        "\\[G_{t:t+n} = R_{t+1} + \\gamma R_{t+2} + \\dots + \\gamma^{n-1} R_{t+n} + \\gamma^n Q(S_{t+n}, A_{t+n})\\]Sits between 1-step TD (\\(n=1\\)) and full Monte Carlo.<br>If the episode terminates before \\(t + n\\), there is no bootstrap term and the target is the full return \\(G_t\\)."
    ),
    # ==================== M7: Evolution to Deep RL & Beyond PPO ====================
    Flashcard(
        "M7-1", "M7", "",
        "What three ingredients form Sutton & Barto's <b>Deadly Triad</b>?",
        "1. <b>Function approximation</b> (shared weights generalize across states)<br>2. <b>Bootstrapping</b> (updating toward a learned estimate)<br>3. <b>Off-policy training</b> (target distribution differs from data)<br>Together they can diverge even when reward is zero."
    ),
    Flashcard(
        "M7-2", "M7", "",
        "How do DQN's <b>Replay Buffer</b> and <b>Target Network</b> stabilize deep Q-learning?",
        "- <b>Replay Buffer</b> breaks temporal correlation and brings training closer to i.i.d. sampling.<br>- <b>Target Network</b> \\(Q_{\\theta^-}\\) freezes the bootstrap target for many steps so the target stops chasing its own tail."
    ),
    Flashcard(
        "M7-3", "M7", "",
        "How do <b>TRPO</b> and <b>PPO</b> each keep a policy update small, and what does each one's limit (\\(\\delta\\) vs. \\(\\varepsilon\\)) actually bound?",
        "- <b>TRPO</b> enforces an approximate average-KL constraint \\(\\bar{D}_{\\text{KL}} \\le \\delta\\) using Fisher-vector conjugate gradients and line search.<br>- <b>PPO</b> drops second-order math: its \\(\\varepsilon\\) clips each sample's probability ratio to \\([1-\\varepsilon, 1+\\varepsilon]\\), not the KL.<br>That clip is a first-order speed bump, not a KL guarantee, so monitor <code>approx_kl</code>."
    ),
    Flashcard(
        "M7-4", "M7", "",
        "When do <b>SAC</b> and <b>TD3</b> beat PPO, and how do they differ?",
        "Both are off-policy actor-critics with twin clipped Q-critics and replay, excelling in sample-limited continuous control.<br>- <b>TD3</b> adds delayed actor updates + target smoothing.<br>- <b>SAC</b> adds an entropy bonus \\(\\alpha \\mathcal{H}(\\pi)\\)."
    ),
    Flashcard(
        "M7-5", "M7", "",
        "How does <b>MuZero</b> go beyond <b>AlphaZero</b>, and what do <b>CQL / IQL</b> solve?",
        "- <b>MuZero</b> runs MCTS over a learned latent dynamics model without knowing game rules.<br>- <b>CQL / IQL</b> are Offline RL methods: CQL penalizes out-of-distribution Q-values; IQL fits expectiles strictly in-sample."
    ),
    Flashcard(
        "M7-6", "M7", "",
        "Classic PPO-based RLHF holds four models (Actor, Critic, Reference, Reward Model). How do <b>DPO</b> and <b>GRPO</b> each simplify it?",
        "- <b>DPO</b> drops the RL loop, Reward Model, and Critic by optimizing directly on offline <code>(chosen, rejected)</code> preference pairs.<br>- <b>GRPO</b> keeps online sampling and PPO clipping but removes the separate Critic network (saving significant memory and compute) by z-scoring the scalar rewards of \\(G\\) sampled completions per prompt.<br>Any reward with spread across the group works; a flat group (\\(\\text{std} = 0\\)) gets 0 advantage."
    ),
    Flashcard(
        "M7-7", "M7", "",
        "How does <b>GRPO</b> compute advantage \\(A_i\\) across \\(G\\) completions for one prompt?",
        "\\[A_i = \\frac{r_i - \\text{mean}(r)}{\\text{std}(r)}\\]If all \\(G\\) completions tie (\\(\\text{std}=0\\)), standard implementations set \\(A_i = 0\\) (zero reward gradient)."
    ),
    # ==================== M8: Scaling Monopoly & Self-Play ====================
    Flashcard(
        "M8-1", "M8", "",
        "Why can't a policy trained only on 2-player games play 4-player games well just by padding its fixed-size input vector?",
        "- Padded opponent slots held all-zero inputs during 2P training, so their (nonzero, random) weights got no useful gradient and are untested.<br>- Separate per-slot weights have no permutation invariance, so merely reordering opponents in the input changes the output.<br>- 4P play shifts property scarcity and pacing.<br>Fix: zero-init the new columns as a warm start, or use a seat-aware set/attention encoder, then fine-tune on mixed 2P/3P/4P tables."
    ),
    Flashcard(
        "M8-2", "M8", "",
        "A <b>seat-aware set/attention encoder</b> pools Monopoly opponents for any player count. What gives it permutation invariance, and what must each opponent token still carry?",
        "- <b>Permutation invariance over opponent inputs</b>: shared per-opponent weights \\(\\phi(\\text{opp}_j)\\) + a binary alive mask + a symmetric pool (masked mean or attention), so reordering opponent slots cannot change the output.<br>- <b>Separately</b>, each token must keep that opponent's owned properties/monopolies and relative turn order (turns until it rolls), and the encoder must see the active player count. Invariance alone does not preserve these."
    ),
    Flashcard(
        "M8-3", "M8", "",
        "In 2-player Monopoly with balanced seats, why can <b>latest-only self-play</b> stay at a 50% mirror win rate while losing general strength?",
        "In non-transitive games (Rock-Paper-Scissors cycles), updating only against your latest self can orbit counters and forget older strategies.<br>By symmetry, balanced decisive 2-player mirror games split near 50% (about \\(1/N\\) with \\(N\\) balanced players) even while worst-matchup skill drops, so the mirror score cannot reveal it."
    ),
    Flashcard(
        "M8-4", "M8", "",
        "How do <b>PFSP</b> and <b>fixed anchor bots</b> reduce self-play overfitting, and how do you check it worked?",
        "- <b>PFSP</b> samples frozen past checkpoints weighted toward opponents that still beat you (e.g. \\(p_j \\propto (1 - w_j)^p\\), with \\(w_j\\) your win rate vs. checkpoint \\(j\\)).<br>- <b>Anchor bots</b> (fixed rule-based players) keep basic counters fresh.<br>They reduce forgetting and cycling, not guarantee against it, so test on held-out lineups while rotating the focal agent through every seat."
    ),
    Flashcard(
        "M8-5", "M8", "",
        "What happens in the three core phases of one <b>PPO training iteration</b>?",
        "1. <b>Rollout</b>: \\(E\\) envs x \\(T\\) steps with frozen policy & opponents; fold forced steps; save <code>old_logp</code> and <code>legal_mask</code>.<br>2. <b>GAE</b> on that fixed-horizon chunk (episodes need not finish): bootstrap pre-reset <code>final_v</code> on timeouts and at rollout end, zero the carry across resets.<br>3. <b>Update</b>: \\(K\\) epochs of shuffled minibatches, clip grads, monitor <code>approx_kl</code> (optionally early-stop)."
    ),
    Flashcard(
        "M8-6", "M8", "",
        "With \\(E\\) parallel envs, \\(T\\) rollout steps, minibatch size \\(B\\), and \\(K\\) epochs, how many <code>optimizer.step()</code> updates run per PPO iteration?",
        "\\[\\text{updates} = \\frac{E \\cdot T}{B} \\cdot K\\]Assumes \\(B\\) divides \\(E \\cdot T\\) exactly and all \\(K\\) epochs run (no KL early stop).<br>e.g. \\(16 \\cdot 128 = 2048\\) transitions, minibatch \\(256\\) -> exactly 8 minibatches per epoch, \\(4\\) epochs -> 32 gradient updates."
    ),
)
