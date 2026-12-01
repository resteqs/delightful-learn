"""Reinforcement Learning & PPO: a nine-unit interactive curriculum.

The course builds Reinforcement Learning from first principles up to a working PPO pipeline,
classical Sutton & Barto foundations, Deep RL evolution, post-PPO methods, and N-player Monopoly scaling,
using Monopoly as a concrete running example.

Hierarchy:
  - districts : 9 thematic units, taught in the order M0, M1, M6, M2, M3, M4, M5, M7, M8 (ids stay stable for saved progress)
  - lessons   : 36 guided lessons (3-5 per unit) partitioning each unit's steps in exact order
  - steps     : interactive steps across these kinds:
      - bet           : zero-jargon everyday curiosity guess, revealed on the unit's debrief
      - story_concept : progressive ADHD-friendly micro-beats (md, callout, inline check)
      - viz           : client-side interactive SVG explorer (see ``viz_type``)
      - mcq           : active recall check (synced to Anki via ``card_id``)
      - numeric       : hand calculation (synced to Anki via ``card_id``)
      - poe           : predict, then observe and explain
      - live_lab      : PyTorch/NumPy simulation on the FastAPI backend
      - code          : PyTorch/NumPy coding exercise with isolated tests and tiered hints
      - debrief       : unit wrap-up, Obsidian concept list, Anki sync and the bet reveal

Step ids are stable keys for saved progress. New steps get suffixed ids (``m1_s1b``) so
existing ids never change meaning; the order of ``steps`` is the teaching order.

Each unit opens with a ``bet`` step carrying ``story`` and ``ack``. Its closing ``debrief``
carries ``bet_step_id``, ``bet_answer`` and ``bet_reveal_md`` so the answer stays hidden until
the unit is done. Optional ``sources`` lists ``{"label", "url", "why"}`` dicts pointing at
primary references.
"""

from __future__ import annotations

# Canonical primary references. Steps cite these by key through ``_src``.
_SOURCES: dict[str, tuple[str, str]] = {
    "su_intro": ("OpenAI Spinning Up, Part 1: Key Concepts in RL", "https://spinningup.openai.com/en/latest/spinningup/rl_intro.html"),
    "su_tax": ("OpenAI Spinning Up, Part 2: Kinds of RL Algorithms", "https://spinningup.openai.com/en/latest/spinningup/rl_intro2.html"),
    "su_pg": ("OpenAI Spinning Up, Part 3: Intro to Policy Optimization", "https://spinningup.openai.com/en/latest/spinningup/rl_intro3.html"),
    "su_ppo": ("OpenAI Spinning Up: Proximal Policy Optimization", "https://spinningup.openai.com/en/latest/algorithms/ppo.html"),
    "hf_drl": ("Hugging Face Deep RL Course, Unit 1: Introduction to Deep RL", "https://huggingface.co/learn/deep-rl-course/unit0/introduction"),
    "sutton": ("Sutton & Barto (2018): Reinforcement Learning: An Introduction (2nd ed.)", "https://incompleteideas.net/book/the-book-2nd.html"),
    "gymnasium": ("Farama Gymnasium Documentation", "https://gymnasium.farama.org/"),
    "sb3": ("Stable-Baselines3 Documentation", "https://stable-baselines3.readthedocs.io/en/master/"),
    "gym_timelimit": ("Gymnasium: Handling Time Limits", "https://gymnasium.farama.org/tutorials/gymnasium_basics/handling_time_limits/"),
    "jones": ("Andy Jones: Debugging Reinforcement Learning Systems", "https://andyljones.com/posts/rl-debugging.html"),
    "masking": ("Huang & Ontañón (2020): A Closer Look at Invalid Action Masking", "https://arxiv.org/abs/2006.14171"),
    "gae": ("Schulman et al. (2015): Generalized Advantage Estimation", "https://arxiv.org/abs/1506.02438"),
    "ppo": ("Schulman et al. (2017): Proximal Policy Optimization Algorithms", "https://arxiv.org/abs/1707.06347"),
    "ppo37": ("Huang et al. (2022): The 37 Implementation Details of PPO", "https://iclr-blog-track.github.io/2022/03/25/ppo-implementation-details/"),
    "cleanrl": ("CleanRL ppo.py", "https://github.com/vwxyzjn/cleanrl/blob/master/cleanrl/ppo.py"),
    "ng99": ("Ng, Harada & Russell (1999): Policy Invariance Under Reward Transformations", "https://people.eecs.berkeley.edu/~russell/papers/icml99-shaping.pdf"),
    "precipice": ("Agarwal et al. (2021): Deep RL at the Edge of the Statistical Precipice", "https://arxiv.org/abs/2108.13264"),
    "monopoly_eval": ("Bonjour et al. (2021): Decision Making in Monopoly using a Hybrid Deep RL Approach", "https://arxiv.org/abs/2103.00683"),
    "silver18": ("Silver et al. (2018): A general reinforcement learning algorithm that masters chess, shogi, and Go (AlphaZero)", "https://arxiv.org/abs/1712.01815"),
    "williams92": ("Williams (1992): Simple statistical gradient-following algorithms for connectionist reinforcement learning (REINFORCE)", "https://doi.org/10.1007/BF00992696"),
    "mnih15": ("Mnih et al. (2015): Human-level control through deep reinforcement learning (DQN)", "https://www.nature.com/articles/nature14236"),
    "vanhasselt16": ("van Hasselt et al. (2016): Deep Reinforcement Learning with Double Q-learning", "https://arxiv.org/abs/1509.06461"),
    "schulman15": ("Schulman et al. (2015): Trust Region Policy Optimization (TRPO)", "https://arxiv.org/abs/1502.05477"),
    "haarnoja18": ("Haarnoja et al. (2018): Soft Actor-Critic (SAC)", "https://proceedings.mlr.press/v80/haarnoja18b.html"),
    "fujimoto18": ("Fujimoto et al. (2018): Addressing Function Approximation Error in Actor-Critic Methods (TD3)", "https://arxiv.org/abs/1802.09477"),
    "schrittwieser20": ("Schrittwieser et al. (2020): Mastering Atari, Go, Chess and Shogi by Planning with a Learned Model (MuZero)", "https://arxiv.org/abs/1911.08265"),
    "hafner23": ("Hafner et al. (2023): Mastering Diverse Domains through World Models (DreamerV3)", "https://arxiv.org/abs/2301.04104"),
    "kumar20": ("Kumar et al. (2020): Conservative Q-Learning for Offline Reinforcement Learning (CQL)", "https://arxiv.org/abs/2006.04779"),
    "kostrikov21": ("Kostrikov et al. (2021): Offline Reinforcement Learning with Implicit Q-Learning (IQL)", "https://arxiv.org/abs/2110.06169"),
    "ouyang22": ("Ouyang et al. (2022): Training language models to follow instructions with human feedback (InstructGPT)", "https://arxiv.org/abs/2203.02155"),
    "rafailov23": ("Rafailov et al. (2023): Direct Preference Optimization (DPO)", "https://arxiv.org/abs/2305.18290"),
    "shao24": ("Shao et al. (2024): DeepSeekMath: Pushing the Limits of Mathematical Reasoning (GRPO)", "https://arxiv.org/abs/2402.03300"),
    "zaheer17": ("Zaheer et al. (2017): Deep Sets", "https://arxiv.org/abs/1703.06114"),
    "heinrich15": ("Heinrich et al. (2015): Fictitious Self-Play in Extensive-Form Games", "https://proceedings.mlr.press/v37/heinrich15.html"),
    "vinyals19": ("Vinyals et al. (2019): Grandmaster level in StarCraft II using multi-agent reinforcement learning (AlphaStar PFSP)", "https://www.nature.com/articles/s41586-019-1724-z"),
}


def _src(key: str, why: str) -> dict[str, str | bool]:
    label, url = _SOURCES[key]
    return {
        "label": label, "url": url, "why": why,
        "primary": key not in {"hf_drl", "su_tax", "su_pg", "su_ppo", "jones", "ppo37"},
    }


_BET_OPTIONS = ["Yes", "No", "Not sure yet"]
_DEBRIEF_PROMPT = "Close this tab and write a short note in your own words in Obsidian for each concept below."

DISTRICTS: list[dict] = [
    # =========================================================================
    # UNIT 1: RL Fundamentals
    # =========================================================================
    {
        "id": "M0",
        "chapter": "RL Fundamentals",
        "subtitle": "The agent loop",
        "street": "Badstraße",
        "color": "#16A34A",
        "color_lip": "#15803D",
        "est_minutes": 23,
        "story_hook": "How does software learn to win a game when nobody gives it an answer key? We step through the agent loop visually, explore the RL landscape and why PPO fits, then build discounted returns and clean episode boundaries.",
        "lessons": [
            {
                "id": "m0_l1",
                "title": "What is Reinforcement Learning?",
                "kind": "concept",
                "est_minutes": 4,
                "step_ids": ["m0_bet", "m0_s1", "m0_viz_loop", "m0_s1b", "m0_s2"],
            },
            {
                "id": "m0_l1b",
                "title": "Explore vs. Exploit & the RL Map",
                "kind": "interactive",
                "est_minutes": 5,
                "step_ids": ["m0_viz_bandit", "m0_viz_landscape"],
            },
            {
                "id": "m0_l2",
                "title": "Thinking ahead with discount γ",
                "kind": "interactive",
                "est_minutes": 4,
                "step_ids": ["m0_s3", "m0_s4"],
            },
            {
                "id": "m0_l3",
                "title": "When a game really ends",
                "kind": "concept",
                "est_minutes": 4,
                "step_ids": ["m0_s4b", "m0_s5"],
            },
            {
                "id": "m0_l4",
                "title": "Code: Discounted returns",
                "kind": "code",
                "est_minutes": 6,
                "step_ids": ["m0_s6", "m0_s7"],
            },
        ],
        "steps": [
            {
                "id": "m0_bet",
                "kind": "bet",
                "title": "Who gets credit for a win?",
                "prompt": "Suppose you finish your turn in a board game, and on the very next turn your opponent lands on your best property and goes broke. Should the move you just made get the credit for winning?",
                "options": _BET_OPTIONS,
                "ack": "Interesting pick. Keep that in mind as we trace how trial-and-error learning works.",
            },
            {
                "id": "m0_s1",
                "kind": "story_concept",
                "title": "Learning without an answer key",
                "story": "Nobody hands a beginner a cheat sheet for every situation in a game. In reinforcement learning, the agent creates its own practice data as it plays.",
                "body_md": (
                    "Think of learning to ride a bike or picking up a new board game with no guidebook. "
                    "Unlike supervised learning, nobody hands you a table of right answers in advance. "
                    "Instead, an agent tries moves, watches what happens, and adjusts from experience.\n\n"
                    "The agent's strategy is called a **policy**. "
                    "You show it the current situation, and it gives a probability for each legal move. "
                    "Whenever training nudges the policy, the agent plays differently, so the games it experiences change too.\n\n"
                    "In a game like Monopoly, a brand-new policy plays almost at random and rarely owns a color set. "
                    "Once it starts buying streets and building houses, it suddenly encounters rich mid-game boards it never saw before. "
                    "Because the current policy creates its own training set, keeping this feedback loop stable is the central challenge of RL."
                ),
                "beats": [
                    {
                        "md": (
                            "Think of learning to ride a bike or picking up a new board game with no guidebook. "
                            "Unlike supervised learning, nobody hands you a list of right answers. "
                            "Instead, an agent learns by trying moves, seeing what happens, and adjusting from its own experience."
                        ),
                    },
                    {
                        "md": (
                            "The agent's decision rule is called a **policy**. "
                            "You show it the current situation, and it returns a probability for every available move. "
                            "Each time training changes the policy, the agent plays differently and visits new situations. "
                            "**On-policy** learning uses practice from the policy being improved. **Off-policy** learning can use practice from a different policy, such as an earlier version of the agent."
                        ),
                    },
                    {
                        "check": {
                            "prompt": "Suppose a Monopoly agent starts playing better and finally builds houses. What happens to its training data next?",
                            "options": [
                                "It sees brand-new board positions with houses",
                                "It keeps training on its old random games forever",
                            ],
                            "correct": 0,
                            "feedback": [
                                "Exactly. In on-policy RL, a smarter policy reaches new situations that become its next training data.",
                                "Not in on-policy RL: once the policy improves, its old random games no longer reflect how it actually plays.",
                            ],
                        },
                    },
                    {
                        "callout": {
                            "kind": "bridge",
                            "title": "From next-token odds to move odds",
                            "body": (
                                "A language model assigns probabilities to possible next tokens. A game policy can use the same idea to assign probabilities to legal moves. "
                                "Both can use a **softmax**, a function that turns a list of scores into probabilities that add up to one."
                            ),
                        },
                    },
                    {
                        "callout": {
                            "kind": "warning",
                            "title": "Why RL data feels slippery",
                            "body": (
                                "A language model's pretraining text can stay fixed while the model improves. A game agent makes its own practice data. "
                                "What it sees changes as it learns, a property called **non-stationarity**. Consecutive moves are also related: buying a street changes what happens on the next turn."
                            ),
                        },
                    },
                    {
                        "check": {
                            "prompt": "Which pair of examples is most likely to be correlated?",
                            "options": [
                                "Two consecutive turns from one game",
                                "One turn from each of two independent games",
                            ],
                            "correct": 0,
                            "feedback": [
                                "Right. The first turn helps determine the board on the next turn.",
                                "Separate games do not share a board. Consecutive turns do.",
                            ],
                        },
                    },
                ],
                "callouts": [
                    {
                        "kind": "bridge",
                        "title": "From next-token odds to move odds",
                        "body": "An LLM reads text and runs a softmax over its vocabulary. A game policy reads the board and runs a softmax over its legal moves (about 50 discrete actions in a typical Monopoly simulator).",
                    },
                    {
                        "kind": "warning",
                        "title": "Why RL data feels slippery",
                        "body": "An LLM's pretraining text sits still while the model improves. In RL, every weight update shifts which states you visit next, so the data is non-stationary and strongly correlated.",
                    },
                ],
                "sources": [
                    _src("su_intro", "Defines policies, trajectories and the agent-environment loop."),
                ],
            },
            {
                "id": "m0_viz_loop",
                "kind": "viz",
                "viz_type": "agent_loop",
                "teach_before_viz": True,
                "title": "Step through the agent loop",
                "story": "Before we attach formal math notation, watch one decision travel around the loop from board to move and back again.",
                "body_md": (
                    "The **agent** is the decision maker. In Monopoly, it is the bot. The **environment** is the game it plays, including the board, dice, and fixed opponent. "
                    "The bot makes an **observation** of the board, chooses an **action** such as buying, and receives a **reward**, the number the game gives it as feedback."
                ),
                "sources": [
                    _src("su_intro", "The agent-environment interaction loop."),
                    _src("sutton", "Chapter 3.1: The Agent-Environment Interface."),
                ],
            },
            {
                "id": "m0_s1b",
                "kind": "story_concept",
                "title": "The five pieces of every RL loop",
                "story": "You just stepped through the cycle visually. Now let's attach the five standard RL names to the pieces you saw, using one ordinary Monopoly turn.",
                "body_md": (
                    "Picture one ordinary turn in Monopoly: you land on an unowned street priced at 60 with 180 cash in hand. "
                    "Two choices are legal, `BUY` or `DECLINE_BUY`. You pick `BUY`, no points arrive yet, the dice roll, your opponent plays their whole turn, and you face your next decision.\n\n"
                    "Every RL problem gives those five pieces the same names:\n\n"
                    "- **State** $s_t$ is the complete situation (positions, cash, streets, houses, cards). A neural network sees a fixed-length numeric **observation** built from it.\n"
                    "- **Action** $a_t$ is the chosen move (one of about 50 discrete moves, filtered by a `legal_mask`).\n"
                    "- **Reward** $r_t$ is a single feedback number after the move. In a sparse win/loss setup, it is $0$ almost everywhere, $+1$ for a win, and $-1$ for a loss.\n"
                    "- **Transition** $\\mathcal{P}(s_{t+1} \\mid s_t, a_t)$ is everything the world does until your next decision, including dice rolls and a fixed opponent's turn.\n"
                    "- **Episode** is one complete game from start to finish.\n\n"
                    "Together, $(\\mathcal{S}, \\mathcal{A}, \\mathcal{P}, r)$ form a **Markov decision process** (MDP). "
                    "The loop never changes: observe $s_t$, sample $a_t \\sim \\pi_\\theta(\\cdot \\mid s_t)$, receive $r_t$ and $s_{t+1}$, and repeat."
                ),
                "beats": [
                    {
                        "md": (
                            "Picture one ordinary turn in Monopoly: you land on an unowned street priced at 60 with 180 cash in hand. "
                            "You can either `BUY` or `DECLINE_BUY`. You pick `BUY`, no points arrive yet, the dice roll, your opponent plays their turn, and you face your next choice."
                        ),
                    },
                    {
                        "md": (
                            ""
                            "The **state** $s_t$ is the whole board. The **observation** is what the agent sees. "
                            "The **action** is the chosen move and the **reward** is its feedback. An **action mask** lists legal moves.\n\n"
                            "$$s_t = \\text{state},\\quad a_t = \\text{action},\\quad r_t = \\text{reward}$$\n\n"
                            "A **sparse** reward is mostly zero. Here we pay $+1$ for a win and $-1$ for a loss."
                        ),
                    },
                    {
                        "check": {
                            "prompt": "In a sparse win/loss Monopoly setup, what reward $r_t$ arrives right after you buy a street on turn 3?",
                            "options": [
                                "Zero, because the game is not over yet",
                                "Plus one, because buying streets is helpful",
                            ],
                            "correct": 0,
                            "feedback": [
                                "Right. In a sparse setup, almost every step returns $r_t = 0$; the $+1$ or $-1$ arrives only when someone wins or loses.",
                                "Not in a sparse setup: intermediate moves get $0$, and only the final game outcome pays $+1$ or $-1$.",
                            ],
                        },
                    },
                    {
                        "title": "Transitions, episodes and the MDP",
                        "md": (
                            "A **transition** is the change in the situation by your next decision. It includes dice rolls and a fixed opponent's turn. One complete playthrough is an **episode**.\n\n"
                            "In a **Markov decision process (MDP)**, the current state and action determine the probabilities of what happens next. Earlier turns add no information once we know them.\n\n"
                            "$$\\underbrace{s_t}_{\\text{current state}}\\;\\xrightarrow{\\ a_t\\ }\\;\\underbrace{s_{t+1}}_{\\text{next state}},\\quad \\text{with reward } r_t$$"
                        ),
                    },
                    {
                        "check": {
                            "prompt": "When playing against a fixed opponent bot, where does the opponent's turn live in our RL loop?",
                            "options": [
                                "Inside the agent's policy network",
                                "Inside the environment transition to your next choice",
                                "Outside the episode entirely",
                            ],
                            "correct": 1,
                            "feedback": [
                                "Your policy only picks your own moves, never the opponent's.",
                                "Spot on. From your agent's perspective, a fixed opponent is just part of the environment dynamics between one decision and the next.",
                                "The opponent's moves directly change the board you face next, so they happen right inside the transition.",
                            ],
                        },
                    },
                    {
                        "callout": {
                            "kind": "warning",
                            "title": "A forced move offers no choice",
                            "body": (
                                "Paying mandatory rent is part of the game even when there is no choice to make. "
                                "In our simulator, we keep the consequence and account for it between decisions. Dropping the forced move's reward would change what the agent learns."
                            ),
                        },
                    },
                ],
                "callouts": [
                    {
                        "kind": "warning",
                        "title": "Forced moves carry no direct actor gradient",
                        "body": "Sometimes only one action is legal. Then $\\pi(a \\mid s) = 1$, so $\\log \\pi = 0$ and that step's direct actor gradient is zero. Its reward still counts, so a good environment wrapper folds forced moves into the surrounding decision.",
                    },
                ],
                "sources": [
                    _src("su_intro", "States vs. observations, action spaces and the MDP tuple."),
                ],
            },
            {
                "id": "m0_s2",
                "kind": "mcq",
                "card_id": "M0-1",
                "title": "Which games can an on-policy learner use?",
                "question": "We record 10,000 games played by a random bot, then train a new policy on that file forever. Why is that not on-policy learning?",
                "options": [
                    "The games came from a different policy",
                    "The rewards came from a discrete game",
                    "The engine came from a separate process",
                ],
                "correct_index": 0,
                "explanations": [
                    "Right. Once training changes the agent, it reaches positions (color sets, houses) the random bot rarely saw. On-policy methods need fresh games from the current policy.",
                    "Discrete rewards say nothing about who played the games. An on-policy algorithm can train on a game with $\\pm 1$ rewards.",
                    "Where the simulator runs doesn't matter. Stored data fails the on-policy requirement because of who played it, not where it ran.",
                ],
                "hints": [
                    ("Guiding question", "Which board states show up when a strong policy plays, compared to a random bot that never builds houses?"),
                ],
            },
            {
                "id": "m0_viz_bandit",
                "kind": "viz",
                "viz_type": "explore_exploit",
                "teach_before_viz": True,
                "title": "Explore vs. exploit",
                "story": "Try all three machines, then see what changes when you explore less often.",
                "body_md": (
                    "Every RL agent balances **exploitation** (picking the best-known move right now) against **exploration** (trying uncertain moves to find something better). "
                    "Pull the three slot machines yourself, then slide the exploration rate $\\varepsilon$ and run a batch of pulls to see why pure greed gets stuck and pure randomness wastes turns."
                ),
                "beats": [
                    {
                        "md": (
                            "You found a decent pasta spot last night. "
                            "On night two you can **exploit** what you know by going back, or **explore** by trying a different place.\n\n"
                            "A **three-arm bandit** is the slot-machine version of that choice: three levers, three unknown payout rates. "
                            "Each lever keeps the same payout odds. Which pays most on average?"
                        ),
                    },
                    {
                        "md": (
                            "**Epsilon** is the probability that this agent explores by picking a lever at random instead of going with its current best estimate.\n\n"
                            "$$\\varepsilon = P(\\text{pick at random})$$\n\n"
                            "At $\\varepsilon=0$, it always trusts its estimate. At $\\varepsilon=1$, it always picks at random."
                        ),
                    },
                    {
                        "check": {
                            "prompt": "A 3-arm bandit agent tries each arm once and then sets exploration to zero ($\\varepsilon = 0$). What is the main risk?",
                            "options": [
                                "It locks onto a mediocre arm that got lucky on try one",
                                "It switches randomly and ignores its best estimate",
                            ],
                            "correct": 0,
                            "feedback": [
                                "Exactly. With zero exploration, one early lucky payout can trap a greedy agent in a second-rate choice forever.",
                                "That is the opposite extreme ($\\varepsilon = 1$). Pure greed sticks with its current favorite even when a better arm went unnoticed.",
                            ],
                        },
                    },
                ],
                "sources": [
                    _src("sutton", "Chapter 2: Multi-armed bandits and the exploration-exploitation dilemma."),
                    _src("hf_drl", "Intuition for exploration vs. exploitation."),
                ],
            },
            {
                "id": "m0_viz_landscape",
                "kind": "viz",
                "viz_type": "rl_landscape",
                "teach_before_viz": True,
                "title": "How game-playing agents learn",
                "story": "Try the board game and robot arm. Which way of learning makes sense in each?",
                "beats": [
                    {
                        "md": (
                            "Should your bot buy a street? It could **score** Buy and Pass and pick the higher score. "
                            "Or you could learn the **odds** of choosing Buy and Pass directly. A third option is to **simulate** a few turns before deciding.\n\n"
                            "**Model-free** methods learn from practice without a model of future moves. "
                            "**Model-based** methods use a model, such as a rules simulator, to help plan."
                        ),
                    },
                    {
                        "md": (
                            "- **Deep Q-Network (DQN)** scores each move by its predicted future reward. It can reuse earlier games.\n"
                            "- **REINFORCE** uses the rewards after a move to adjust how likely it is.\n"
                            "- **Proximal Policy Optimization (PPO)** also adjusts move probabilities. It uses fresh games and clips its training objective to discourage large updates."
                        ),
                    },
                    {
                        "md": (
                            "- **Soft Actor-Critic (SAC)** can reuse past experience. It learns a policy that aims for high rewards while keeping options open by favoring some randomness.\n"
                            "- **AlphaZero** combines a learned policy with a rules simulator. It examines selected possible continuations before choosing a move."
                        ),
                    },
                    {
                        "callout": {
                            "kind": "bridge",
                            "title": "The actor chooses. The critic scores.",
                            "body": (
                                "In an **actor-critic** method the actor proposes moves and the critic estimates how promising a position or move is. "
                                "PPO typically pairs these roles, and SAC does too. PPO is a useful starting point for our bot because we can generate fresh practice games and set the probabilities of illegal moves to zero."
                            ),
                        },
                    },
                    {
                        "fresh_page": True,
                        "check": {
                            "prompt": "Two agents face an unfamiliar board. What can a planner with a rules simulator do before it chooses a move?",
                            "options": [
                                "Simulate possible continuations and compare them",
                                "Only pick from the probabilities it already learned",
                            ],
                            "correct": 0,
                            "feedback": [
                                "Exactly. A rules simulator lets the planner examine what could follow a move before committing.",
                                "That describes acting directly from a learned policy. The planner can also look ahead.",
                            ],
                        },
                    },
                ],
                "sources": [
                    _src("ppo", "The original PPO paper and its clipped objective."),
                    _src("mnih15", "DQN learns move values and reuses experience."),
                    _src("williams92", "The original REINFORCE algorithm."),
                    _src("haarnoja18", "Why SAC rewards both good outcomes and policy randomness."),
                    _src("silver18", "How a trained policy and search work together in AlphaZero."),
                ],
            },
            {
                "id": "m0_s3",
                "kind": "viz",
                "viz_type": "gamma_horizon",
                "title": "How far ahead does γ look?",
                "page_titles": ["Adding up discounted rewards"],
                "story": "**Gamma** ($\\gamma$) is the discount factor: how much weight survives after each extra decision. Drag it to see how a win forty turns later affects the opening move.",
                "body_md": (
                    "Rewards that arrive later count for less. Write out the first three terms of the **discounted return** from step $t$:\n\n"
                    "$$G_t = r_t + \\gamma r_{t+1} + \\gamma^2 r_{t+2} + \\dots$$\n\n"
                    "Each extra step of delay multiplies the reward by one more $\\gamma$. Written as a sum up to the episode's last step $T-1$:\n"
                    "$$G_t = \\sum_{k=0}^{T-1-t} \\gamma^k r_{t+k}, \\qquad 0 \\le \\gamma \\le 1$$\n"
                    "The clock here counts **agent decisions**, not individual dice rolls. Rewards from an opponent's turn or a folded forced step are added onto that decision's $r_t$ rather than thrown away.\n\n"
                    "For $\\gamma \\lt 1$, the weights $1 + \\gamma + \\gamma^2 + \\dots$ sum to $\\frac{1}{1 - \\gamma}$, which gives a rough rule of thumb for how many steps ahead the agent looks. "
                    "Try $\\gamma = 0.9$ with a win at step 40: only about $0.015$ of the win survives. At $\\gamma = 0.99$, roughly $0.67$ still reaches the opening moves."
                ),
                "sources": [
                    _src("su_intro", "Finite-horizon and infinite-horizon discounted return."),
                ],
            },
            {
                "id": "m0_s4",
                "kind": "numeric",
                "card_id": "M0-3",
                "title": "Discounted return $G_0$",
                "question": "A 3-step episode gives rewards $[0, 0, +1]$ with $\\gamma = 0.9$. What is the discounted return $G_0$ at step 0?",
                "expected": 0.81,
                "tol": 0.005,
                "explanation": "$G_0 = 0 + 0.9 \\cdot 0 + 0.9^2 \\cdot 1 = 0.81$. The win arrives after two steps of delay, so it gets multiplied by $\\gamma^2$. Two steps already shrink the win by 19%, which shows why long board games need a $\\gamma$ close to 1.",
                "hints": [
                    ("Guiding question", "How many steps of delay separate step 0 from the reward at step 2, and which power of $\\gamma$ does that give?"),
                    ("Formula", "$G_0 = r_0 + \\gamma r_1 + \\gamma^2 r_2$."),
                ],
            },
            {
                "id": "m0_s4b",
                "kind": "story_concept",
                "title": "Game over, or just out of time?",
                "story": "A practice game can stop for two very different reasons, and mixing them up quietly teaches your agent the wrong lesson about winning positions.",
                "body_md": (
                    "Think of playing chess at a cafe. If someone gets checkmated, the game is truly **terminated**: there are no future moves left, so the future is worth $0$. "
                    "If the cafe closes at 9 PM and you pack up mid-game, the game is **truncated**: the position still had a future, you just stopped playing.\n\n"
                    "RL environments report `terminated` and `truncated` as two separate flags for this exact reason. "
                    "In long games like Monopoly, two cautious players can circle the board for hundreds of turns, so training sets a `max_steps` cutoff. "
                    "Every episode boundary resets the running return, yet only true termination says the future is worth zero. Unit 5 shows exactly where each flag enters the math.\n\n"
                    "Those flags only help when they stay aligned with the rest of each step. A rollout buffer stores arrays of shape `[T, N]`: $T$ agent steps across $N$ parallel games. "
                    "Row `t` of every array (observation, action, legal mask, old log-prob, value, reward, `terminated`, `truncated`, and final observation) must describe the exact same transition."
                ),
                "beats": [
                    {
                        "md": (
                            "Think of playing chess at a cafe. If someone gets checkmated, the game is truly **terminated**: no moves remain, so the future is worth $0$. "
                            "If the cafe closes at 9 PM and you pack up mid-game, it is **truncated**: the position still had a future, you just stopped playing."
                        ),
                    },
                    {
                        "md": (
                            "RL environments separate `terminated` and `truncated` into two flags for this reason. "
                            "In Monopoly, two cautious players can circle the board for hundreds of turns, so training sets a `max_steps` cutoff. "
                            "Both flags reset the running return, yet only true termination says the future is worth zero."
                        ),
                    },
                    {
                        "check": {
                            "prompt": "You are way ahead in a game when a 200-step training timer stops the episode. Which flag should be True?",
                            "options": [
                                "terminated",
                                "truncated",
                            ],
                            "correct": 1,
                            "feedback": [
                                "Careful: terminated means the game ended under its own rules with zero future value.",
                                "Right. A training timer cuts off recording from the outside, so it is a truncation rather than a real game over.",
                            ],
                        },
                    },
                    {
                        "title": "Keeping the rollout buffer aligned",
                        "md": (
                            "To keep training clean, a **rollout buffer** stores $T$ steps across $N$ parallel games in `[T, N]` arrays. "
                            "Row `t` across every array (observation, action, mask, log-prob, value, reward, `terminated`, `truncated`, and final observation) must describe the exact same transition. "
                            "Shifting one array by one step silently corrupts everything."
                        ),
                    },
                    {
                        "check": {
                            "prompt": "In a `[T, N]` rollout buffer, what must every array stored at index `t` describe?",
                            "options": [
                                "The exact same decision and its resulting transition",
                                "A random shuffle of transitions from earlier games",
                            ],
                            "correct": 0,
                            "feedback": [
                                "Exactly. Keeping every field aligned at row `t` guarantees rewards, masks, and log-probs match the move that produced them.",
                                "Shuffling happens only later during PPO minibatch updates, after GAE has already read each episode in exact time order.",
                            ],
                        },
                    },
                ],
                "sources": [
                    _src("gym_timelimit", "Why time-limit truncation must bootstrap instead of acting like a terminal state."),
                    _src("cleanrl", "Reference `[T, N]` rollout buffer layout."),
                ],
            },
            {
                "id": "m0_s5",
                "kind": "poe",
                "gate_id": "M0-POE-1",
                "title": "Game over on the opponent's turn",
                "prompt": "Player 0 ends its turn. On Player 1's turn, Player 1 lands on Player 0's hotel and goes bankrupt. If the rollout collector only checks `game_over` right after Player 0's own action, what breaks?",
                "reveal_md": "Player 0's winning move never receives its $+1$ reward or its `terminated=True` flag, because the game ended during the opponent's turn while the collector was not looking. One agent transition must run from your decision until your next decision **or** game over, whichever comes first, even when the game ends on someone else's turn.",
            },
            {
                "id": "m0_s6",
                "kind": "code",
                "challenge_id": "m0_returns",
                "title": "Returns across episode boundaries",
                "story": "One rollout buffer often holds several games back to back. Write `compute_returns` so the result of game 2 never leaks backward into game 1.",
                "prompt_md": (
                    "Implement `compute_returns(rewards, dones, gamma)` returning a 1D `np.ndarray` of `float32` discounted returns $G_t$. When `dones[t]` is `True`, step `t` ended an episode.\n\n"
                    "These are **observed** returns over the finite segment in the buffer, without bootstrapping from a value estimate. "
                    "That is exact for a game that truly ended. For a segment cut off by a training limit, it omits whatever the remaining steps would have earned, so it distorts the return whenever that future carries nonzero value. Unit 5 fixes this with bootstrapping."
                ),
                "starter_code": (
                    "import numpy as np\n\n"
                    "def compute_returns(\n"
                    "    rewards: np.ndarray,\n"
                    "    dones: np.ndarray,\n"
                    "    gamma: float,\n"
                    ") -> np.ndarray:\n"
                    "    \"\"\"Discounted returns G_t across concatenated episodes.\"\"\"\n"
                    "    # Write 6-8 lines here\n"
                    "    raise NotImplementedError\n"
                ),
                "hints": [
                    ("Guiding question", "Is it simpler to iterate forward (`0 -> T-1`) or backward (`T-1 -> 0`)?"),
                    ("Hint", "Going backward: `G_t = r_t + gamma * G_{t+1} * (1 - done_t)`."),
                    ("Pseudocode", "running = 0.0\nfor t in range(len(rewards) - 1, -1, -1):\n    if dones[t]: running = 0.0\n    running = rewards[t] + gamma * running\n    out[t] = running"),
                ],
            },
            {
                "id": "m0_s7",
                "kind": "debrief",
                "title": "RL Fundamentals debrief",
                "story": "You have the agent loop, explore vs. exploit, the RL map, discounted returns, and clean episode resets down. Next we zoom into the Critic half and teach an agent to score any position.",
                "obsidian_prompt": _DEBRIEF_PROMPT,
                "obsidian_concepts": [
                    "Policy generates its own data",
                    "States, actions, rewards, transitions",
                    "Exploration vs. exploitation",
                    "Model-free vs. model-based RL",
                    "Discounted return and planning horizon",
                    "Termination vs. truncation",
                    "Opponent as part of environment",
                    "Rollout transition alignment",
                ],
                "bet_step_id": "m0_bet",
                "bet_answer": "Yes",
                "bet_reveal_md": (
                    "**Yes.** In RL, one stored transition starts at your decision and runs all the way until your **next** decision or game over, whichever comes first. "
                    "Your opponent's turn happens inside that transition. When they land on your property and go broke, the collector closes your last move with $r = +1$ and `terminated=True`, "
                    "so the move that set up the win gets the credit."
                ),
                "sources": [
                    _src("su_intro", "Review of the agent loop, returns and policies."),
                    _src("gym_timelimit", "Review of terminated vs. truncated."),
                ],
            },
        ],
    },
    # =========================================================================
    # UNIT 2: Value Functions & Bellman
    # =========================================================================
    {
        "id": "M1",
        "chapter": "Value Functions & Bellman",
        "subtitle": "Scoring positions",
        "street": "Chausseestraße",
        "color": "#0284C7",
        "color_lip": "#0369A1",
        "est_minutes": 19,
        "story_hook": "Recording games is only half the puzzle. An agent also needs to judge whether a position is winning or losing, so we build value functions, explore Bellman backups, and sanity-check a critic on tiny probes.",
        "lessons": [
            {
                "id": "m1_l1",
                "title": "What is a position worth?",
                "kind": "concept",
                "est_minutes": 4,
                "step_ids": ["m1_bet", "m1_s1", "m1_s1b"],
            },
            {
                "id": "m1_l2",
                "title": "The Bellman equation in action",
                "kind": "interactive",
                "est_minutes": 4,
                "step_ids": ["m1_s1d", "m1_s1e"],
            },
            {
                "id": "m1_l3",
                "title": "Monte Carlo vs. TD learning",
                "kind": "interactive",
                "est_minutes": 5,
                "step_ids": ["m1_s2", "m1_s3", "m1_s4"],
            },
            {
                "id": "m1_l4",
                "title": "Code: Sanity-check a critic",
                "kind": "code",
                "est_minutes": 6,
                "step_ids": ["m1_s5", "m1_s6"],
            },
        ],
        "steps": [
            {
                "id": "m1_bet",
                "kind": "bet",
                "title": "Same position, two scores?",
                "prompt": "A grandmaster and a total beginner are handed the exact same board in the middle of a game. Can that single position honestly have two completely different winning scores, depending on who is playing?",
                "options": _BET_OPTIONS,
                "ack": "Hold onto that guess. We'll see what really gives a position its value in a minute.",
            },
            {
                "id": "m1_s1",
                "kind": "story_concept",
                "title": "What is a position worth?",
                "story": "Even before a game ends, strong players can glance at a board and feel whether they are ahead or in trouble. Value functions put a number on that feeling.",
                "body_md": (
                    "Imagine comparing two Monopoly boards where you hold the exact same cash: in one you control the best color set with houses, and in the other your opponent does. "
                    "You immediately know which seat you would rather take. In RL, that expected future return from state $s$ while following policy $\\pi$ is the **state value**:\n"
                    "$$V^\\pi(s) = \\mathbb{E}_\\pi[G_t \\mid S_t = s]$$\n"
                    "To measure $V^\\pi(s)$ concretely, imagine replaying the same position 100 times with the same policy and averaging the discounted returns. "
                    "With a $+1$ win and $-1$ loss reward, $+0.8$ is a high expected discounted return (a strong, likely winning position), while $-0.8$ signals likely bankruptcy. "
                    "Because later rewards are shrunk by $\\gamma$, this number is not the raw win probability: a win far in the future counts for less than $+1$.\n\n"
                    "Two details matter a lot. First, a value always belongs to a **policy** $\\pi$, so the same board can be worth much more to a strong player than to a random one. "
                    "Second, it is an **expectation** over dice rolls and opponent moves, so a single lucky game tells you very little on its own."
                ),
                "beats": [
                    {
                        "md": (
                            "In Unit 1 we mapped the RL world and saw that PPO is an **actor-critic** method. "
                            "Now we zoom into the **Critic** half first: teaching an agent to put an honest score on any board position before the game ends."
                        ),
                    },
                    {
                        "md": (
                            "Imagine comparing two board positions where you hold the exact same cash: in one you own the strongest properties, and in the other your rival does. "
                            "You immediately know which seat you want. In RL, that expected future return from state $s$ under policy $\\pi$ is the **state value**: "
                            "$$V^\\pi(s) = \\mathbb{E}_\\pi[G_t \\mid S_t = s]$$"
                        ),
                    },
                    {
                        "md": (
                            "To picture $V^\\pi(s)$ concretely, replay the exact same position 100 times with the same policy and average the discounted scores. "
                            "With $+1$ for a win and $-1$ for a loss, $+0.8$ is a high expected discounted return, typical of a strong winning position. "
                            "It is not a raw win probability, since $\\gamma$ shrinks wins that arrive late."
                        ),
                    },
                    {
                        "check": {
                            "prompt": "Two different agents start from the exact same board position. Must they have the same state value $V(s)$?",
                            "options": [
                                "Yes, because the board is identical",
                                "No, because value depends on the policy $\\pi$ playing from there",
                            ],
                            "correct": 1,
                            "feedback": [
                                "Not quite: the board is only half the story, because future moves decide who actually wins.",
                                "Exactly right. State value is always $V^\\pi(s)$: a stronger policy turns the exact same board into a higher expected return.",
                            ],
                        },
                    },
                    {
                        "callout": {
                            "kind": "misconception",
                            "title": "One lucky win does not define the value",
                            "body": (
                                "Because $V^\\pi(s)$ averages over random dice rolls and opponent responses, one single outcome tells you very little. "
                                "A dominant position can still lose to a freak roll, and a terrible position can occasionally get lucky."
                            ),
                        },
                    },
                ],
                "sources": [
                    _src("su_intro", "Definitions of on-policy value and action-value functions."),
                ],
            },
            {
                "id": "m1_s1b",
                "kind": "story_concept",
                "title": "Scoring a move: Q and the advantage",
                "story": "State value grades the whole position. To figure out which specific moves are worth repeating, we need to grade individual actions too.",
                "body_md": (
                    "The **action value** $Q^\\pi(s, a)$ asks what return you expect if you pick action $a$ right now and follow $\\pi$ afterward:\n"
                    "$$Q^\\pi(s, a) = \\mathbb{E}_\\pi[G_t \\mid S_t = s, A_t = a]$$\n"
                    "The **advantage** asks how much better that move is than what your policy usually gets in state $s$:\n"
                    "$$A^\\pi(s, a) = Q^\\pi(s, a) - V^\\pi(s)$$\n\n"
                    "Suppose you land on an unowned orange street in Monopoly where $Q(s, \\text{BUY}) = 0.60$ and $Q(s, \\text{DECLINE\\_BUY}) = 0.35$. "
                    "If your current policy buys $40\\%$ of the time and passes $60\\%$, the state value is their policy-weighted average:\n"
                    "$$V(s) = 0.4 \\cdot 0.60 + 0.6 \\cdot 0.35 = 0.45$$\n"
                    "That gives $A(s, \\text{BUY}) = +0.15$ and $A(s, \\text{DECLINE\\_BUY}) = -0.10$. "
                    "Weighted by the same policy, advantages always average to zero ($0.4 \\cdot 0.15 - 0.6 \\cdot 0.10 = 0$). "
                    "PPO multiplies every policy update by the advantage, and its critic only needs to learn $V(s)$ rather than $Q(s, a)$."
                ),
                "beats": [
                    {
                        "md": (
                            "The **action value** $Q^\\pi(s, a)$ asks what return you expect if you take move $a$ right now and follow $\\pi$ afterward. "
                            "The **advantage** measures whether that move beats what your policy normally achieves here: "
                            "$$A^\\pi(s, a) = Q^\\pi(s, a) - V^\\pi(s)$$"
                        ),
                    },
                    {
                        "md": (
                            "Suppose you land on an unowned street where $Q(s, \\text{BUY}) = 0.60$ and $Q(s, \\text{DECLINE\\_BUY}) = 0.35$. "
                            "If your policy buys $40\\%$ of the time and passes $60\\%$, the state value is their weighted average: "
                            "$$V(s) = 0.4(0.60) + 0.6(0.35) = 0.45$$"
                        ),
                    },
                    {
                        "check": {
                            "prompt": "With $V(s) = 0.45$ and $Q(s, \\text{BUY}) = 0.60$, what does the advantage $A(s, \\text{BUY}) = +0.15$ tell the agent?",
                            "options": [
                                "Pick BUY more often in this position",
                                "Pick BUY less often in this position",
                                "Keep BUY at the exact same probability",
                            ],
                            "correct": 0,
                            "feedback": [
                                "Right. A positive advantage means buying beats the policy's usual baseline here, so we want to do it more often.",
                                "Opposite direction: positive advantage says do it more, while negative advantage (-0.10 for passing) says do it less.",
                                "An advantage of zero gives BUY no direct push up or down, though softmax normalization means changes to other moves' logits can still shift its probability. Here +0.15 signals an above-average choice.",
                            ],
                        },
                    },
                    {
                        "title": "Advantages average to zero",
                        "md": (
                            "Notice a handy symmetry: weighted by the policy's own probabilities, advantages always average to zero ($0.4 \\cdot 0.15 - 0.6 \\cdot 0.10 = 0$). "
                            "Keep an eye on $A(s, a)$, because PPO multiplies every policy update by it, while its critic only needs to learn $V(s)$."
                        ),
                    },
                    {
                        "check": {
                            "prompt": "If you average $A^\\pi(s, a)$ over every move using the policy's own probabilities $\\pi(a \\mid s)$, what do you always get?",
                            "options": [
                                "Always 0, because $V(s)$ is the policy-weighted average of $Q(s, a)$",
                                "Always +1, because every policy prefers winning moves",
                            ],
                            "correct": 0,
                            "feedback": [
                                "Spot on. By definition, above-average moves and below-average moves cancel out cleanly to zero.",
                                "Remember $A = Q - V$, where $V$ is the policy's own average of $Q$, so the weighted sum always lands at zero.",
                            ],
                        },
                    },
                ],
                "sources": [
                    _src("su_intro", "Advantage function and the V-Q relationship."),
                ],
            },
            {
                "id": "m1_s1d",
                "kind": "story_concept",
                "title": "Bellman: one step plus the rest",
                "story": "Waiting 80 turns for a game to finish before updating a single guess is painfully slow. What if you could learn after just one step?",
                "body_md": (
                    "You do not need to finish an entire road trip to revise your arrival time: drive one mile, check the road ahead, and update your estimate. "
                    "The **Bellman expectation equation** does the same thing for state values, splitting today's value into the immediate reward plus the discounted value of where you land next:\n"
                    "$$V^\\pi(s) = \\mathbb{E}_{a \\sim \\pi,\\; s' \\sim \\mathcal{P}}\\big[r + \\gamma V^\\pi(s')\\big]$$\n"
                    "If you knew the exact transition probabilities $\\mathcal{P}$ for every board, you could sweep this equation across every state until the numbers stopped moving. "
                    "Real games like Monopoly are far too huge for that, so we sample one real transition $(s, a, r, s')$ and nudge $V(s)$ toward $r + \\gamma V(s')$.\n\n"
                    "Plugging your own estimate $V(s')$ into the target is called **bootstrapping**. "
                    "It sounds a bit like pulling yourself up by your own shoelaces, yet it works and lets a critic learn from every single step."
                ),
                "beats": [
                    {
                        "md": (
                            "You do not need to finish a whole road trip to revise your ETA: drive one mile, check traffic ahead, and update your guess. "
                            "The **Bellman expectation equation** splits a state's value into today's reward plus the discounted value of where you land next: "
                            "$$V^\\pi(s) = \\mathbb{E}_{a \\sim \\pi,\\; s' \\sim \\mathcal{P}}\\big[r + \\gamma V^\\pi(s')\\big]$$"
                        ),
                    },
                    {
                        "md": (
                            "If you knew the exact transition table $\\mathcal{P}$ for every state, you could sweep this equation across all states until the values stopped changing. "
                            "Games like Monopoly are far too vast for that, so we sample one real step $(s, a, r, s')$ and nudge $V(s)$ toward $r + \\gamma V(s')$."
                        ),
                    },
                    {
                        "check": {
                            "prompt": "Using your own guess $V(s')$ inside the target $r + \\gamma V(s')$ is called bootstrapping. Why is it so useful?",
                            "options": [
                                "It guarantees zero error on the very first step",
                                "It lets the critic learn from a single step without waiting for the game to end",
                            ],
                            "correct": 1,
                            "feedback": [
                                "Early on $V(s')$ is still rough, so bootstrapping actually introduces a little bias at first.",
                                "Exactly. Bootstrapping trades a bit of early bias for immediate step-by-step updates instead of waiting 80 turns for game over.",
                            ],
                        },
                    },
                    {
                        "callout": {
                            "kind": "bridge",
                            "title": "You have seen this recursion before",
                            "body": (
                                "Classic algorithms like Bellman-Ford and Viterbi build a full answer out of smaller overlapping subproblems. "
                                "The Bellman equation uses that exact same recursive idea, just with an expectation over random dice rolls and opponent moves in the middle."
                            ),
                        },
                    },
                    {
                        "check": {
                            "prompt": "One move pays +2. The next state is valued at +6, and γ = 0.5. What target do you use?",
                            "options": [
                                "+4, by halving the reward and the forecast together",
                                "+5, by halving only the next-state forecast",
                                "+7, by halving only the immediate reward",
                            ],
                            "correct": 1,
                            "feedback": [
                                "The immediate +2 is already in hand. Discount only the future.",
                                "Yes. The target is 2 + 0.5 × 6 = 5.",
                                "Keep the immediate +2 whole. The next-state +6 is what gets discounted.",
                            ],
                        },
                    },
                ],
                "callouts": [
                    {
                        "kind": "bridge",
                        "title": "You have seen this recursion before",
                        "body": "Viterbi and Bellman-Ford both build an answer out of answers to smaller subproblems. The Bellman equation does the same thing, with an expectation over dice rolls in the middle.",
                    },
                ],
                "sources": [
                    _src("su_intro", "Bellman equations for V and Q."),
                ],
            },
            {
                "id": "m1_s1e",
                "kind": "viz",
                "viz_type": "bellman_backup",
                "title": "Watch a value back up",
                "page_titles": ["The board in this playground"],
                "story": "Three squares: Go, a safe street, and a street with your opponent's hotel. Slide the risk, then run Bellman sweeps to watch the values settle.",
                "body_md": (
                    "From **Go** you always move to **Safe Street**. From Safe Street, with probability $p$ you land on the **Hotel Trap**; otherwise you slip past and win ($+1$). "
                    "On the Hotel Trap you pay rent you cannot afford and lose ($-1$).\n\n"
                    "- **Bellman sweep** applies $V(s) \\leftarrow \\mathbb{E}[r + \\gamma V(s')]$ to every square at once. Count how many sweeps Go needs before it stops changing.\n"
                    "- **Sample TD step** plays one real move from Safe Street and nudges $V$ toward the single target $r + \\gamma V(s')$ with step size $\\alpha$. One sample jumps around, while many samples average out to the Bellman target.\n\n"
                    "Find the risk $p$ where Safe Street flips from good to bad, then adjust $\\gamma$ to see whether that tipping point moves."
                ),
            },
            {
                "id": "m1_s2",
                "kind": "live_lab",
                "lab_type": "gridworld",
                "title": "Q-learning & MC vs. TD(0)",
                "story": "Now try a 4x4 grid with a `+1.0` goal and no map. Watch values ripple backward from the goal, one step of experience at a time.",
                "body_md": (
                    "Q-learning applies the Bellman idea to action values and always bootstraps from the best next move:\n"
                    "$$Q(s, a) \\leftarrow Q(s, a) + \\alpha\\big[r + \\gamma \\max_{a'} Q(s', a') - Q(s, a)\\big]$$\n"
                    "Run the lab and compare the value grid at episode 10 and episode 400. "
                    "Then inspect the second panel: TD(0) tracks the true $V(s)$ with noticeably less wobble than Monte Carlo."
                ),
            },
            {
                "id": "m1_s3",
                "kind": "mcq",
                "card_id": "M1-4",
                "title": "MC vs. TD: bias and variance",
                "question": "Why can a one-step TD target be biased early in training?",
                "options": [
                    "It uses a sampled full-episode return",
                    "It uses a learned next-state value",
                    "It uses a fixed terminal reward",
                ],
                "correct_index": 1,
                "explanations": [
                    "That describes the Monte Carlo target. A full sampled return is unbiased, though much noisier.",
                    "Right. The target $r_t + \\gamma V(s_{t+1})$ plugs in the critic's own estimate. Early on that estimate is wrong, so the target is biased too, in exchange for carrying only one step of randomness.",
                    "A real terminal reward comes straight from the environment and adds no bias. The learned estimate is what introduces bias.",
                ],
                "hints": [
                    ("Guiding question", "In the TD(0) target $r_t + \\gamma V(s_{t+1})$, which part comes from the game and which part comes from the network?"),
                ],
            },
            {
                "id": "m1_s4",
                "kind": "mcq",
                "card_id": "M1-6",
                "title": "What the actor scores",
                "question": "In an actor-critic setup on a discrete board game, what does the actor score?",
                "options": [
                    "The critic scores each available action",
                    "The actor scores every future board",
                    "The actor scores each available action",
                ],
                "correct_index": 2,
                "explanations": [
                    "In this architecture, the critic scores the **position** with a single number, $V(s)$. It never ranks individual moves.",
                    "Scoring positions is the critic's job, and it evaluates only the current state rather than enumerating future boards.",
                    "Right. The actor gives each legal action a score, and a softmax turns those scores into move probabilities.",
                ],
            },
            {
                "id": "m1_s5",
                "kind": "code",
                "challenge_id": "m1_td_critic",
                "title": "Andy Jones probes 1-3",
                "story": "Before trusting a critic on a complex board game, sanity-check it on Andy Jones's tiny Probes 1 to 3. If it cannot learn a constant $+1$, it will never learn Monopoly.",
                "prompt_md": (
                    "Implement `td_critic_loss(critic, obs, rewards, next_obs, dones, gamma)` returning the scalar MSE loss between `critic(obs)` and the **detached** 1-step TD target $r + \\gamma (1 - \\text{done}) V(s')$. "
                    "The probes test a constant $+1$, an observation-dependent $\\pm 1$, and 2-step discounting where $V(s_0) = \\gamma$.\n\n"
                    "In Probes 1 to 3, `dones` are **true-terminal** flags, so zeroing the bootstrap is right. "
                    "Watch tensor shapes carefully: `critic(obs)` returns `[B, 1]` while `rewards` is `[B]`. Subtracting them directly broadcasts to a `[B, B]` matrix and produces a silently wrong loss."
                ),
                "starter_code": (
                    "import torch\n"
                    "import torch.nn as nn\n\n"
                    "def td_critic_loss(\n"
                    "    critic: nn.Module,\n"
                    "    obs: torch.Tensor,\n"
                    "    rewards: torch.Tensor,\n"
                    "    next_obs: torch.Tensor,\n"
                    "    dones: torch.Tensor,\n"
                    "    gamma: float = 0.9,\n"
                    ") -> torch.Tensor:\n"
                    "    \"\"\"MSE between V(obs) and the detached 1-step TD target.\"\"\"\n"
                    "    # Write 5-6 lines here\n"
                    "    raise NotImplementedError\n"
                ),
                "hints": [
                    ("Guiding question", "Should gradients flow through `critic(next_obs)` inside the TD target?"),
                    ("Hint", "Wrap the target computation in `with torch.no_grad():` (semi-gradient TD) and drop the trailing dimension with `.squeeze(-1)`."),
                    ("Pseudocode", "with torch.no_grad():\n    targets = rewards + gamma * (1.0 - dones) * critic(next_obs).squeeze(-1)\npreds = critic(obs).squeeze(-1)\nreturn ((preds - targets) ** 2).mean()"),
                ],
                "sources": [
                    _src("jones", "Probe environments 1 to 5 for isolating RL bugs."),
                ],
            },
            {
                "id": "m1_s6",
                "kind": "debrief",
                "title": "Value Functions debrief",
                "story": "Your critic passes Probes 1 to 3 cleanly. Next, Unit 3 (Classical RL: Sutton & Barto) shows how these same Bellman ideas solve small problems with exact lookup tables, before Unit 4 builds an actor that learns move probabilities and blocks illegal moves.",
                "obsidian_prompt": _DEBRIEF_PROMPT,
                "obsidian_concepts": [
                    "State value of a position",
                    "Action value and advantage",
                    "Bellman expectation equation",
                    "Bootstrapping and semi-gradient TD",
                    "Monte Carlo vs. TD trade-off",
                    "Actor and critic outputs",
                ],
                "bet_step_id": "m1_bet",
                "bet_answer": "Yes",
                "bet_reveal_md": (
                    "**Yes.** A state value is always $V^\\pi(s)$, and the policy $\\pi$ matters enormously. "
                    "It averages the discounted outcomes from that board **when that specific player keeps playing**. "
                    "A grandmaster (or a Monopoly agent that builds houses aggressively) converts the exact same position into far more wins than a beginner, so their honest scores are completely different."
                ),
                "sources": [
                    _src("su_intro", "Review of value functions and Bellman equations."),
                    _src("jones", "Review of the probe ladder."),
                ],
            },
        ],
    },
    # =========================================================================
    # UNIT 3: Classical RL (Sutton & Barto 2nd Ed.)
    # =========================================================================
    {
        "id": "M6",
        "chapter": "Classical RL (Sutton & Barto)",
        "subtitle": "Tables, DP & control",
        "street": "Westendstraße",
        "color": "#B78B19",
        "color_lip": "#0284C7",
        "est_minutes": 23,
        "story_hook": "Before neural networks, RL solved small problems with exact lookup tables. We trace Sutton and Barto's classical core: dynamic programming, off-policy importance sampling, SARSA vs. Q-Learning, eligibility traces, and Dyna-Q planning.",
        "lessons": [
            {
                "id": "m6_l1",
                "title": "Generalized Policy Iteration & DP",
                "kind": "interactive",
                "est_minutes": 5,
                "step_ids": ["m6_bet", "m6_s1", "m6_viz_dp", "m6_s1b"],
            },
            {
                "id": "m6_l2",
                "title": "MC Control & Importance Sampling",
                "kind": "concept",
                "est_minutes": 5,
                "step_ids": ["m6_s2a", "m6_s2b", "m6_s2c"],
            },
            {
                "id": "m6_l3",
                "title": "SARSA, Q-Learning & Maximization Bias",
                "kind": "interactive",
                "est_minutes": 5,
                "step_ids": ["m6_s3a", "m6_viz_cliff", "m6_s3b", "m6_s3c"],
            },
            {
                "id": "m6_l4",
                "title": "n-Step SARSA & Eligibility Traces",
                "kind": "concept",
                "est_minutes": 4,
                "step_ids": ["m6_s4a", "m6_s4b", "m6_s4c"],
            },
            {
                "id": "m6_l5",
                "title": "Planning & Learning: Dyna-Q",
                "kind": "review",
                "est_minutes": 4,
                "step_ids": ["m6_s5a", "m6_s5b", "m6_s5c", "m6_s6"],
            },
        ],
        "steps": [
            {
                "id": "m6_bet",
                "kind": "bet",
                "title": "Planning at your desk",
                "prompt": "Suppose you already hold a complete map of every road, toll, and traffic-light probability in town. Can you compute the fastest route from every intersection at your desk without driving a single car?",
                "options": _BET_OPTIONS,
                "ack": "Nice instinct. Let's test what happens when you hold the full rulebook versus learning only by driving.",
            },
            {
                "id": "m6_s1",
                "kind": "story_concept",
                "title": "Generalized Policy Iteration: Policy vs. Value Iteration",
                "story": "Unit 2 gave you value functions and the Bellman equation. Now we put them to work on small tables, where every update is visible by hand.",
                "body_md": (
                    "In Sutton and Barto Chapter 4, you assume a complete model of the environment $\\mathcal{P}(s', r \\mid s, a)$ on a small tabular state space. "
                    "Rather than waiting for episodes, **Dynamic Programming (DP)** sweeps across all states in memory.\n\n"
                    "Almost every RL algorithm shares one core pattern called **Generalized Policy Iteration (GPI)**: two forces push toward each other until neither can improve. "
                    "**Policy Evaluation** updates $V(s)$ toward the true value $V_\\pi(s)$ under the current policy, while **Policy Improvement** makes $\\pi(s)$ greedy with respect to $V$.\n\n"
                    "**Policy Iteration** alternates full evaluation sweeps with greedy improvement steps: evaluate until $V$ settles, flip the arrows, repeat. "
                    "**Value Iteration** fuses both steps into one Bellman optimality sweep $V_{k+1}(s) = \\max_a \\sum_{s',r} p(s',r\\mid s,a)[r + \\gamma V_k(s')]$ so values and implied greedy arrows update together."
                ),
                "beats": [
                    {
                        "md": (
                            "Picture a small board with nine squares. You can keep one score per square in a table and watch exactly which score changes as you improve the moves. "
                            "When you know the rules, you can compute those changes before you play. That way of solving a problem one linked piece at a time is **dynamic programming (DP)**."
                        ),
                    },
                    {
                        "md": (
                            "Almost every RL method rests on **Generalized Policy Iteration (GPI)**. "
                            "One step (**Policy Evaluation**) updates state values $V(s)$ to match the current policy $\\pi$. "
                            "The other (**Policy Improvement**) makes $\\pi(s)$ greedy toward those updated values until both stabilize."
                        ),
                    },
                    {
                        "md": (
                            "Picture one worked cycle on a 3x3 grid: if your policy marches straight into a trap, evaluation assigns negative values along that path. "
                            "Greedy improvement then flips those arrows away from the trap, and the next evaluation propagates higher scores back from the goal."
                        ),
                    },
                    {
                        "check": {
                            "prompt": "How does Value Iteration differ from running full Policy Iteration?",
                            "options": [
                                "Value Iteration deletes the discount factor gamma so future rewards stop decaying across sweeps",
                                "Value Iteration fuses max_a improvement directly into each value sweep instead of waiting for full evaluation first",
                            ],
                            "correct": 1,
                            "feedback": [
                                "Discounting stays the same; Value Iteration simply folds the max over actions right into every sweep.",
                                "Right. Value Iteration takes one Bellman optimality backup per sweep, combining evaluation and greedy improvement.",
                            ],
                        },
                    },
                    {
                        "callout": {
                            "kind": "bridge",
                            "title": "Why Monopoly cannot run exact DP",
                            "body": (
                                "DP touches every state in a table on each sweep. "
                                "A 3x3 grid has 9 states, whereas Monopoly has more reachable board configurations than atoms in a room, forcing us to sample trajectories and generalize with function approximators."
                            ),
                        },
                    },
                ],
                "sources": [
                    _src("sutton", "Chapter 4: Dynamic Programming (Policy Evaluation, Policy Iteration, Value Iteration, GPI)."),
                ],
            },
            {
                "id": "m6_viz_dp",
                "kind": "viz",
                "viz_type": "dp_iteration",
                "title": "Sweep values and flip arrows by hand",
                "page_titles": ["Sweep, then improve"],
                "story": "Test GPI directly on a 3x3 grid (-0.04 per move, +1.0 Goal, -1.0 Trap, gamma = 0.9). Watch Policy Iteration separate evaluation from arrow flips, then switch to Value Iteration.",
                "body_md": (
                    "Click **Sweep values** to update estimates under the current arrows, then click **Improve arrows** to re-aim the arrows greedily. "
                    "Click any tile to inspect its exact one-step action lookahead."
                ),
                "sources": [
                    _src("sutton", "Sections 4.1–4.4: Policy Iteration and Value Iteration."),
                ],
            },
            {
                "id": "m6_s1b",
                "kind": "numeric",
                "card_id": "M6-2",
                "title": "Hand-check one Value Iteration backup",
                "question": "On the 3x3 grid (`step reward = -0.04`, `gamma = 0.9`), tile `(0, 1)` holds `V = 1.0` next to the terminal Goal (`V(Goal) = 0`, entry reward `+1.0`). Tile `(0, 0)` can move Right into `(0, 1)` (`r = -0.04`) or Down into `(1, 0)` where `V = 0.0`. What is `V(0, 0)` after one Bellman optimality sweep?",
                "expected": 0.86,
                "tol": 0.01,
                "explanation": "Moving Right gives `-0.04 + 0.9 * 1.0 = 0.86`, while moving Down gives `-0.04 + 0.9 * 0.0 = -0.04`. Taking the maximum over actions yields `0.86`.",
                "hints": [
                    ("Guiding question", "Which neighbor offers the larger `r + gamma * V(next)` value: Right or Down?"),
                    ("Formula", "`V_new(s) = max_a (r + gamma * V(s')) = -0.04 + 0.9 * 1.0`."),
                ],
            },
            {
                "id": "m6_s2a",
                "kind": "story_concept",
                "title": "MC Control & Off-Policy Importance Sampling",
                "story": "When you lose the exact rulebook P, you must learn from real episodes. That immediately raises a question: can you learn a smart strategy while watching someone else play?",
                "body_md": (
                    "In Sutton and Barto Chapter 5, **Monte Carlo (MC) Control** estimates action values $Q(s, a)$ by averaging returns from each $(s, a)$ visit to the end of complete episodes. "
                    "Consider one short episode where you pass on a bad street (`a = PASS`) in state `s` and later win `+1.0`: `Q(s, PASS)` nudges up toward `+1.0`. Once `Q(s, PASS) > Q(s, BUY)`, your $\\varepsilon$-greedy policy switches to pick `PASS` with probability $1 - \\varepsilon + \\varepsilon / |\\mathcal{A}|$.\n\n"
                    "In **off-policy** learning, a **target policy** $\\pi$ (the strategy you want to evaluate or improve) learns from trajectories generated by a different **behavior policy** $b$ (such as an exploratory policy or logged games).\n\n"
                    "Two rules govern off-policy MC. First, **coverage** requires $\\pi(a \\mid s) > 0 \\implies b(a \\mid s) > 0$: if $b$ never tries an action $\\pi$ wants, no data exists to evaluate it. "
                    "Second, we reweight returns by the **importance sampling ratio**. When predicting $V(S_t)$ from step $t$, $\\rho_{t:T-1} = \\prod_{k=t}^{T-1} \\frac{\\pi(A_k \\mid S_k)}{b(A_k \\mid S_k)}$; when estimating action value $Q(S_t, A_t)$ conditioned on taking $A_t$, the product starts at $k = t + 1$: $\\rho_{t+1:T-1} = \\prod_{k=t+1}^{T-1} \\frac{\\pi(A_k \\mid S_k)}{b(A_k \\mid S_k)}$. "
                    "With fixed $\\pi$ and $b$, ordinary importance sampling is unbiased yet can suffer huge variance. "
                    "Weighted importance sampling divides by $\\sum \\rho$, trading a small finite-sample bias for much lower variance while staying consistent (the bias vanishes as episodes accumulate). "
                    "A ratio of exactly zero appears whenever the target policy would never take a logged move, $\\pi(A_k \\mid S_k) = 0$."
                ),
                "beats": [
                    {
                        "md": (
                            "Without a transition model $\\mathcal{P}$, **Monte Carlo Control** learns $Q(s, a)$ by averaging episode returns from each `(s, a)` visit onward. "
                            "Suppose after passing on a weak street in state `s` you win `+1.0`: once `Q(s, PASS) > Q(s, BUY)`, your $\\varepsilon$-greedy policy switches its greedy choice to `PASS`."
                        ),
                    },
                    {
                        "md": (
                            "Now split who plays from who learns. **Off-policy** learning evaluates a **target policy** $\\pi$ using games played by a separate **behavior policy** $b$. "
                            "For that transfer to stay valid, **coverage** must hold: whenever $\\pi(a \\mid s) > 0$, behavior $b(a \\mid s)$ must also be strictly positive."
                        ),
                    },
                    {
                        "md": (
                            "With fixed $\\pi$ and $b$, we reweight returns by $\\rho_{t:T-1} = \\prod_{k=t}^{T-1} \\frac{\\pi(A_k \\mid S_k)}{b(A_k \\mid S_k)}$, starting at $k=t+1$ for $Q(S_t, A_t)$. "
                            "Ordinary averaging is unbiased yet noisy. Weighted averaging divides by $\\sum \\rho$, accepting a small finite-sample bias for much lower variance while staying consistent."
                        ),
                    },
                    {
                        "check": {
                            "prompt": "Why does multiplying ratios across a 40-move episode make off-policy Monte Carlo variance explode?",
                            "options": [
                                "Each move multiplies pi/b again, so rare agreeing paths spike while any move with pi = 0 zeroes the weight",
                                "Monte Carlo methods forbid rewards from appearing at the final step of an episode",
                            ],
                            "correct": 0,
                            "feedback": [
                                "Exactly. Multiplying 40 ratios creates extreme weights on rare trajectories, and a single logged move the target never takes, pi(a|s) = 0, sends the whole weight to zero. That motivates per-step TD bootstrapping.",
                                "Monte Carlo actually works naturally with terminal rewards; the instability comes from multiplying per-step importance ratios.",
                            ],
                        },
                    },
                ],
                "sources": [
                    _src("sutton", "Sections 5.4–5.7: On-Policy MC Control, Off-Policy Prediction via Importance Sampling, Coverage."),
                ],
            },
            {
                "id": "m6_s2b",
                "kind": "numeric",
                "card_id": "M6-8",
                "title": "Compute an importance sampling ratio",
                "question": "Over a 2-step tail of an episode, the target policy puts probability `0.9` on each chosen move while the exploratory behavior policy puts `0.5` on each move. What is the importance sampling ratio `rho = prod (pi / b)` for those two steps?",
                "expected": 3.24,
                "tol": 0.02,
                "explanation": "Each step contributes `0.9 / 0.5 = 1.8`. Multiplying across two steps gives `1.8 * 1.8 = 3.24`. Imagine multiplying factors like `1.8` across 50 Monopoly decisions: that variance is a major reason per-step TD methods are usually preferred over full-trajectory importance sampling, though trajectory IS is still used in some off-policy evaluation settings.",
                "hints": [
                    ("Guiding question", "What is the single-step ratio `pi(a|s) / b(a|s)` here?"),
                    ("Formula", "`rho = (0.9 / 0.5) * (0.9 / 0.5)`."),
                ],
            },
            {
                "id": "m6_s2c",
                "kind": "mcq",
                "card_id": "M6-3",
                "title": "Coverage in off-policy learning",
                "question": "Your deterministic target policy always chooses `BUILD` in state `s`, while your logged behavior policy had `BUILD` turned off (`b(BUILD | s) = 0`). Can importance sampling evaluate `pi` from those logs?",
                "options": [
                    "Yes, because weighted importance sampling smoothly replaces missing actions",
                    "No, coverage fails: the logs hold no BUILD samples, so any estimate is biased",
                    "Yes, as long as the terminal reward is bounded between -1 and +1",
                ],
                "correct_index": 1,
                "explanations": [
                    "Weighted importance sampling reduces variance when weights are finite; it cannot invent outcomes for actions never sampled.",
                    "Right. Coverage requires `pi(a|s) > 0 => b(a|s) > 0`. Because `b` never took `BUILD`, no logged step ever divides by zero; instead the trajectories `pi` cares about are simply missing, so the estimate is biased and the logs contain zero evidence about what `BUILD` returns.",
                    "Bounded rewards never fix missing action coverage in the logged dataset.",
                ],
            },
            {
                "id": "m6_s3a",
                "kind": "story_concept",
                "title": "SARSA, Q-Learning & Maximization Bias",
                "story": "Instead of waiting for an episode to end and multiplying ratios, TD control bootstraps after a single step. One tiny change in the target completely changes how safely an agent acts.",
                "body_md": (
                    "**SARSA** (on-policy TD control) updates toward the action $A'$ the agent *actually samples next* under its exploratory policy: "
                    "$Q(S, A) \\leftarrow Q(S, A) + \\alpha[R + \\gamma Q(S', A') - Q(S, A)]$. "
                    "**Expected SARSA** averages over $\\sum_a \\pi(a \\mid S') Q(S', a)$ instead of sampling one $A'$, cutting variance while remaining on-policy when $\\pi$ is the behavior policy.\n\n"
                    "**Q-Learning** (off-policy TD control) instead backs up the greedy maximum $R + \\gamma \\max_a Q(S', a)$ regardless of which exploratory move the agent takes next. "
                    "In Sutton and Barto's Cliff Walking puzzle, that single difference splits their paths: SARSA notices occasional $\\varepsilon$-greedy slips and walks a safe detour, while Q-Learning learns the risky cliff-edge shortcut.\n\n"
                    "Yet taking $\\max_a \\hat{Q}$ over noisy estimates causes **maximization bias**: in general $\\mathbb{E}[\\max_a \\hat{Q}(s,a)] \\ge \\max_a \\mathbb{E}[\\hat{Q}(s,a)]$. "
                    "Suppose a state has two true-value `0` moves whose noisy estimates happen to read `+0.3` and `-0.2`: $\\max$ picks `+0.3`, and averaged over many such draws the max sits above the true `0`. "
                    "**Double Q-Learning** reduces this bias by maintaining two separately updated tables: pick $a^* = \\arg\\max_a Q_1(S', a)$, then evaluate it with $Q_2(S', a^*)$. "
                    "The tables share training episodes, so they are decoupled rather than strictly statistically independent, yet that is enough to stop one table's lucky noise from grading itself."
                ),
                "beats": [
                    {
                        "md": (
                            "**SARSA** is **on-policy** TD control: after moving from $(S, A)$ to $S'$ and sampling your real next move $A'$, you update toward $R + \\gamma Q(S', A')$. "
                            "Replacing $Q(S', A')$ with the policy-weighted average $\\sum_a \\pi(a \\mid S') Q(S', a)$ gives **Expected SARSA**, removing next-action sample noise."
                        ),
                    },
                    {
                        "md": (
                            "**Q-Learning** is **off-policy** TD control: instead of backing up the move you actually sample next, it backs up the greedy best move $R + \\gamma \\max_a Q(S', a)$. "
                            "In Cliff Walking, SARSA prices in its own exploration slips and detours safely, while Q-Learning learns the razor-thin cliff edge."
                        ),
                    },
                    {
                        "md": (
                            "Taking $\\max_a \\hat{Q}$ carries a subtle trap called **maximization bias**. "
                            "If ten moves all have true value `0` but noisy unbiased estimates fluctuate around `0`, their maximum is usually positive. "
                            "In general $\\mathbb{E}[\\max_a \\hat{Q}(s,a)] \\ge \\max_a \\mathbb{E}[\\hat{Q}(s,a)]$, so the backup overestimates."
                        ),
                    },
                    {
                        "callout": {
                            "kind": "info",
                            "title": "How Double Q-Learning cuts bias",
                            "body": (
                                "Keep two separately updated tables $Q_1$ and $Q_2$. Use $Q_1$ only to choose $a^* = \\arg\\max_a Q_1(S', a)$, and use $Q_2(S', a^*)$ to estimate its value, swapping roles randomly each step. "
                                "They learn from the same episodes, so they are decoupled rather than truly independent, but one table's lucky noise no longer grades itself."
                            ),
                        },
                    },
                    {
                        "check": {
                            "prompt": "Your policy explores and picks a move worth 1. The best available move is worth 4. Which next-state value does Q-learning use?",
                            "options": [
                                "1, the value of the move the policy sampled",
                                "4, the value of the best available move",
                            ],
                            "correct": 1,
                            "feedback": [
                                "That is the sampled-action target used by SARSA.",
                                "Yes. Q-learning uses the greedy target even when the behavior policy explores.",
                            ],
                        },
                    },
                ],
                "sources": [
                    _src("sutton", "Sections 6.4–6.7: SARSA, Q-Learning, Expected SARSA, Maximization Bias & Double Q-Learning."),
                ],
            },
            {
                "id": "m6_viz_cliff",
                "kind": "viz",
                "viz_type": "sarsa_vs_q",
                "title": "Cliff Walking: Expected SARSA vs. Q-Learning",
                "page_titles": ["What the cliff costs"],
                "story": "Drag the exploration slider to see how the routes respond. Then open the comparison controls and choose Test without exploration.",
                "body_md": (
                    "Each step costs `-1`, and stepping off the cliff costs `-100` and sends you back to Start. "
                    "The visualizer solves converged Expected SARSA backups vs. Q-Learning cleanly across epsilon so you can inspect both the safe detour and frozen greedy test scores."
                ),
                "sources": [
                    _src("sutton", "Example 6.6: Cliff Walking (SARSA / Expected SARSA vs. Q-Learning)."),
                ],
            },
            {
                "id": "m6_s3b",
                "kind": "poe",
                "gate_id": "M6-POE-cliff",
                "title": "What happens when exploration turns off?",
                "prompt": "Both agents just finished training at `epsilon = 0.10`: Expected SARSA learned the safe upper detour, and Q-Learning learned the cliff-edge path. Now freeze both Q-tables (open the comparison controls and choose Test without exploration in the visualizer) and evaluate at `epsilon_test = 0.00`. Which agent earns the better average score during testing?",
                "reveal_md": "At `epsilon_test = 0.00` (no random slips left), **Q-Learning** scores higher (`-11.0` vs `-13.0` on the 4x10 grid) because it walks the shorter cliff edge safely, whereas Expected SARSA keeps taking the cautious detour it learned to survive `epsilon = 0.10`. During training with `epsilon = 0.10`, Expected SARSA earned the higher average return (`-18.3` vs `-37.7`) because it avoided falling off the cliff.",
            },
            {
                "id": "m6_s3c",
                "kind": "mcq",
                "card_id": "M6-5",
                "title": "Taming noisy max estimates",
                "question": "A Monopoly state has several nearly tied `BUILD` options whose Q-estimates are noisy. Standard Q-Learning keeps picking an inflated action value. Why does Double Q-Learning help?",
                "options": [
                    "It drops the discount factor to zero whenever two actions have similar values",
                    "It forces the behavior policy to take uniform random moves forever",
                    "It splits action selection and value evaluation across two decoupled tables",
                ],
                "correct_index": 2,
                "explanations": [
                    "Changing the discount factor alters the planning horizon, not single-step maximization bias.",
                    "Double Q-Learning works with decaying epsilon-greedy policies just like standard Q-Learning.",
                    "Right. Under noise, `E[max_a Q(s,a)] >= max_a E[Q(s,a)]`. Selecting `a* = argmax_a Q1(s', a)` and evaluating `Q2(s', a*)` with a separately updated table stops positive noise in `Q1` from inflating its own backup target. The tables share episodes, so they are decoupled rather than strictly independent.",
                ],
            },
            {
                "id": "m6_s4a",
                "kind": "story_concept",
                "title": "n-Step SARSA & Eligibility Traces",
                "story": "One-step TD updates fast with high bias, while Monte Carlo waits until the end with high variance. Sutton and Barto Chapters 7 and 12 connect both ends into one smooth slider.",
                "body_md": (
                    "Instead of bootstrapping after 1 step or waiting for the whole episode, **n-step SARSA** looks $n$ real rewards ahead before bootstrapping: "
                    "$G_{t:t+n} = R_{t+1} + \\gamma R_{t+2} + \\dots + \\gamma^{n-1} R_{t+n} + \\gamma^n Q(S_{t+n}, A_{t+n})$. "
                    "If the episode terminates before $t + n$, the bootstrap term disappears and the target is simply the full return $G_t$.\n\n"
                    "Why stop at a single $n$? In an episodic task ending at step $T$, the **$\\lambda$-return** $G_t^\\lambda$ averages truncated $n$-step returns ($n = 1 \\dots T-t-1$) with weights $(1 - \\lambda)\\lambda^{n-1}$ and places the remaining weight $\\lambda^{T-t-1}$ onto the full terminal return $G_t$, so all weights sum to $1$. "
                    "When $\\lambda = 0$, it equals 1-step TD; when $\\lambda = 1$, all earlier terms vanish and only $\\lambda^{T-t-1} G_t = G_t$ remains.\n\n"
                    "Looking backward online, **eligibility traces** $e_t(s)$ keep a decaying memory of recently visited states ($e_t(s) = \\gamma \\lambda e_{t-1}(s) + \\mathbf{1}(s = S_t)$) so a surprise reward credits recent decisions immediately. "
                    "In exact offline updates (or the small-step-size limit when estimates change online), the backward trace view matches the forward $\\lambda$-return, and that exact geometric mixture directly inspired **GAE($\\gamma, \\lambda$)** in Unit 5."
                ),
                "beats": [
                    {
                        "md": (
                            "1-step SARSA bootstraps immediately, while Monte Carlo waits until game over. "
                            "**n-step SARSA** sits in between: it sums $n$ real rewards before adding $\\gamma^n Q(S_{t+n}, A_{t+n})$, trading off bias and variance. "
                            "If the episode terminates before $n$ steps, there is nothing to bootstrap, so the target falls back to the full return $G_t$."
                        ),
                    },
                    {
                        "md": (
                            "Instead of picking one $n$, the episodic **$\\lambda$-return** weights horizons $n < T-t$ by $(1-\\lambda)\\lambda^{n-1}$ and puts the remaining $\\lambda^{T-t-1}$ weight on the terminal return $G_t$ so weights sum to $1$. "
                            "At $\\lambda = 0$ you recover 1-step TD; at $\\lambda = 1$, only $G_t$ remains."
                        ),
                    },
                    {
                        "md": (
                            "Rather than waiting for the future, **eligibility traces** $e_t(s)$ work backward in real time: visiting a state raises its trace, which decays by $\\gamma\\lambda$ each step. "
                            "When a big TD error arrives, every recently visited state gets updated in proportion to its trace."
                        ),
                    },
                    {
                        "callout": {
                            "kind": "bridge",
                            "title": "From TD(lambda) directly to GAE",
                            "body": (
                                "In offline updates (or small step sizes when values shift online), backward eligibility traces match forward lambda-returns. "
                                "In Unit 5, GAE applies this exact same exponential decay (gamma * lambda) across TD errors delta_t to estimate PPO advantages."
                            ),
                        },
                    },
                    {
                        "check": {
                            "prompt": "You reach a terminal state two transitions into a three-step SARSA target. What goes into that target?",
                            "options": [
                                "The two observed rewards, discounted as usual",
                                "The two observed rewards and a reset-state value",
                            ],
                            "correct": 0,
                            "feedback": [
                                "Right. A true ending leaves no next-state value to add.",
                                "The reset starts a fresh episode. Its state value belongs to that episode.",
                            ],
                        },
                    },
                ],
                "sources": [
                    _src("sutton", "Chapters 7 & 12: n-Step Bootstrapping and Eligibility Traces (TD(lambda))."),
                ],
            },
            {
                "id": "m6_s4b",
                "kind": "numeric",
                "card_id": "M6-9",
                "title": "Compute a 2-step SARSA target",
                "question": "An agent sees rewards `r_1 = 0.0` and `r_2 = -1.0` across two steps (`gamma = 0.9`), and then selects an action with `Q(S_2, A_2) = 2.0`. What is the 2-step SARSA target `G_{0:2}`?",
                "expected": 0.72,
                "tol": 0.01,
                "explanation": "`G_{0:2} = r_1 + gamma * r_2 + gamma^2 * Q(S_2, A_2) = 0 + 0.9 * (-1.0) + 0.81 * 2.0 = -0.90 + 1.62 = 0.72`.",
                "hints": [
                    ("Guiding question", "Which power of `gamma` multiplies `r_2` versus `Q(S_2, A_2)`?"),
                    ("Formula", "`G_{0:2} = r_1 + gamma * r_2 + gamma^2 * Q(S_2, A_2)`."),
                ],
            },
            {
                "id": "m6_s4c",
                "kind": "mcq",
                "card_id": "M6-6",
                "title": "Two extremes of TD(lambda)",
                "question": "In an episodic game that ends cleanly at termination, what do lambda = 0 and lambda = 1 correspond to in forward TD(lambda)?",
                "options": [
                    "lambda = 0 ignores all future rewards, and lambda = 1 freezes the Q-table",
                    "lambda = 0 gives 1-step TD, and lambda = 1 matches the full Monte Carlo return",
                    "lambda = 0 turns off exploration, and lambda = 1 removes the discount factor",
                ],
                "correct_index": 1,
                "explanations": [
                    "Bootstrapping horizon is controlled by `lambda`, whereas `gamma` controls reward discounting.",
                    "Right. At `lambda = 0` all weight sits on `n = 1` (1-step TD), while at `lambda = 1` the remaining terminal weight `1.0` lands on the true terminal Monte Carlo return.",
                    "Exploration rate `epsilon` and discount `gamma` are independent of the trace parameter `lambda`.",
                ],
            },
            {
                "id": "m6_s5a",
                "kind": "story_concept",
                "title": "Planning & Learning Together: Dyna-Q",
                "story": "When real games take milliseconds per move, you can burn lots of samples. When real moves cost money or time, Sutton and Barto Chapter 8 adds a lightweight simulator inside the agent.",
                "body_md": (
                    "**Dyna-Q** unifies learning and planning in one loop. On each real step $(S, A, R, S')$, the agent does three things: "
                    "1) updates $Q(S, A)$ directly from the real experience, "
                    "2) stores $(S, A) \\mapsto (R, S')$ inside a learned **tabular model**, and "
                    "3) samples $n$ previously seen pairs from that model to run $n$ **simulated planning Q-updates**.\n\n"
                    "Be careful not to confuse **Dyna-Q** with **Experience Replay**. Experience Replay samples stored real transition tuples directly. "
                    "Vanilla deterministic Dyna-Q instead queries its learned tabular model; for a visited deterministic transition that model simply returns the recorded outcome, so the two look alike there. "
                    "The difference is the interface: a model can be queried, generalized, or made stochastic, which previews modern model-based RL like MuZero and Dreamer."
                ),
                "beats": [
                    {
                        "md": (
                            "When real environment steps are scarce or slow, **Dyna-Q** does extra thinking between moves. "
                            "After each real step $(S, A, R, S')$, it updates $Q(S, A)$, writes the transition into a learned **model**, and runs $n$ simulated planning updates from that model."
                        ),
                    },
                    {
                        "md": (
                            "Notice the key distinction from **Experience Replay**. "
                            "Experience Replay samples stored real transition tuples directly. Vanilla Dyna-Q queries a learned tabular model $(S, A) \\mapsto (R, S')$, which for a visited deterministic transition returns the recorded outcome, but can be extended to predict and simulate."
                        ),
                    },
                    {
                        "check": {
                            "prompt": "Why does Dyna-Q still depend on occasional real exploration even with n = 50 planning steps per move?",
                            "options": [
                                "Simulated Q-updates ignore the discount factor gamma unless a real step runs alongside them",
                                "Planning can only propagate what the learned model already knows and cannot discover changed shortcuts on its own",
                            ],
                            "correct": 1,
                            "feedback": [
                                "Simulated updates use the exact same Bellman rule and gamma; the bottleneck is model coverage and freshness.",
                                "Spot on. If the world changes or a better path was never tried, planning on a stale model just reinforces old habits.",
                            ],
                        },
                    },
                ],
                "sources": [
                    _src("sutton", "Chapter 8: Planning and Learning with Tabular Methods (Dyna-Q, Dyna-Q+)."),
                ],
            },
            {
                "id": "m6_s5b",
                "kind": "poe",
                "gate_id": "M6-POE-dyna",
                "title": "The stale-model trap",
                "prompt": "Midway through training, a new shortcut opens in a maze (or your Monopoly opponent switches from greedy buying to hoarding cash), while your Dyna-Q agent keeps running `n = 50` planning updates per real step using its old model. How does raising `n` affect the stale transitions before real exploration updates them?",
                "reveal_md": "On those stale transitions, raising `n` creates more chances per real move to sample outdated model entries, reinforcing old Q-values along those branches until real experience overwrites them (though unaffected branches stay valid). Sutton and Barto's **Dyna-Q+** counters this by adding a small exploration bonus to actions not tried in real life for a long time, which encourages the agent to re-explore and makes discovering the change more likely (though not guaranteed).",
            },
            {
                "id": "m6_s5c",
                "kind": "mcq",
                "card_id": "M6-7",
                "title": "Model-based Dyna vs. Experience Replay",
                "question": "Which statement cleanly separates classical Dyna-Q from DQN's Experience Replay?",
                "options": [
                    "Dyna-Q queries a learned transition/reward model for planning steps, while Experience Replay samples stored real transitions",
                    "Dyna-Q requires a deep neural network, while Experience Replay only works with tabular lookup tables",
                    "Dyna-Q only updates at episode termination, while Experience Replay updates online before taking actions",
                ],
                "correct_index": 0,
                "explanations": [
                    "Right. Dyna-Q queries a learned model `(s, a) -> (r, s')` for planning updates, whereas Experience Replay samples stored real transition tuples directly. In vanilla deterministic tabular Dyna-Q the model returns the recorded outcome for a visited pair, so the distinction is the model interface, which can later predict or generalize.",
                    "Both work in tabular or function-approximation settings; the difference is whether a dynamics model is learned.",
                    "Both Dyna-Q and Experience Replay update step-by-step using TD targets.",
                ],
            },
            {
                "id": "m6_s6",
                "kind": "debrief",
                "title": "Classical RL debrief",
                "story": "You now hold the full Sutton and Barto tabular toolkit: GPI, importance sampling, SARSA vs. Q-Learning, eligibility traces, and Dyna-Q planning.",
                "obsidian_prompt": _DEBRIEF_PROMPT,
                "obsidian_concepts": [
                    "Generalized Policy Iteration",
                    "Policy vs. Value Iteration",
                    "Coverage & Importance Sampling",
                    "SARSA vs. Q-Learning",
                    "n-Step Returns & Traces",
                    "Dyna-Q vs. Experience Replay",
                ],
                "bet_step_id": "m6_bet",
                "bet_answer": "Yes",
                "bet_reveal_md": (
                    "**Yes.** When you already hold the complete transition and reward model $\\mathcal{P}(s', r \\mid s, a)$ on a small tabular state space, Dynamic Programming (Policy Iteration and Value Iteration) solves for optimal values and routes purely through Bellman sweeps in memory without taking a single real step. "
                    "Once the model is unknown or the state space explodes (like Monopoly), we drop exact sweeps for sampling and function approximation."
                ),
                "sources": [
                    _src("sutton", "Review of Sutton & Barto Chapters 4–8."),
                ],
            },
        ],
    },
    # =========================================================================
    # UNIT 4: Policy Gradients & Masking
    # =========================================================================
    {
        "id": "M2",
        "chapter": "Policy Gradients & Masking",
        "subtitle": "Learning which moves to make",
        "street": "Seestraße",
        "color": "#E11D48",
        "color_lip": "#BE123C",
        "est_minutes": 19,
        "story_hook": "Now we teach an agent to learn move probabilities directly with policy gradients, calm down noisy rewards using baselines, and block illegal moves cleanly.",
        "lessons": [
            {
                "id": "m2_l1",
                "title": "Learning move probabilities directly",
                "kind": "concept",
                "est_minutes": 4,
                "step_ids": ["m2_bet", "m2_s0", "m2_s1"],
            },
            {
                "id": "m2_l2",
                "title": "Baselines: cutting noisy rewards",
                "kind": "interactive",
                "est_minutes": 5,
                "step_ids": ["m2_s1b", "m2_s1c", "m2_s5"],
            },
            {
                "id": "m2_l3",
                "title": "Blocking illegal moves cleanly",
                "kind": "interactive",
                "est_minutes": 4,
                "step_ids": ["m2_s2", "m2_s3"],
            },
            {
                "id": "m2_l4",
                "title": "Code: Masked policies",
                "kind": "code",
                "est_minutes": 6,
                "step_ids": ["m2_s4", "m2_s6"],
            },
        ],
        "steps": [
            {
                "id": "m2_bet",
                "kind": "bet",
                "title": "Removing your favorite option",
                "prompt": "You are picking dinner from three places: pizza (your favorite), tacos, and sushi. If the pizza shop is closed tonight, does your chance of picking tacos go up even though tacos did not get any tastier, assuming you still choose among the remaining open options?",
                "options": _BET_OPTIONS,
                "ack": "Nice. That tiny intuition is going to save us from a nasty bug later in this unit.",
            },
            {
                "id": "m2_s0",
                "kind": "story_concept",
                "title": "Why learn move probabilities directly?",
                "story": "Instead of scoring every move's value and taking a hard maximum, a policy network learns the probability of each move directly.",
                "body_md": (
                    "Think of how a basketball player adjusts their game: rather than switching overnight from never shooting three-pointers to shooting nothing else, they smoothly tune how often they take the shot. "
                    "A **policy network** with weights $\\theta$ works the same way. It outputs one raw preference score (a **logit**) per action, turns those scores into probabilities with a **softmax**, and makes a **categorical draw** to sample an action from $\\pi_\\theta(a \\mid s)$.\n\n"
                    "Learning $\\pi_\\theta(a \\mid s)$ directly suits discrete games (like a Monopoly environment with about 50 actions) for three concrete reasons:\n\n"
                    "1. **Small changes stay smooth.** Nudging weights shifts probabilities gently instead of causing an abrupt $\\arg\\max$ flip from `BUY` to `DECLINE_BUY`.\n"
                    "2. **Exploration comes built in.** Sampling from $\\pi$ naturally tries alternative moves without tuning a separate $\\varepsilon$-greedy schedule.\n"
                    "3. **Masking illegal moves is one line.** Simply replace illegal logits with a huge negative constant before softmax.\n\n"
                    "The only catch is getting a gradient of expected returns when game rules and dice rolls are not differentiable. The next step shows the trick that solves it."
                ),
                "beats": [
                    {
                        "md": (
                            "Unit 2 built value functions, the **Critic** half of actor-critic RL, and Unit 3 stored them in lookup tables. "
                            "Monopoly has far too many boards for a table, so we now cross to the **Actor** half of our RL map: a neural policy $\\pi_\\theta(a \\mid s)$ that learns move probabilities directly."
                        ),
                    },
                    {
                        "md": (
                            "Think of a basketball player tuning how often they pass versus shoot instead of flipping between extremes overnight. "
                            "A **policy network** works the same way: it outputs one raw score (a **logit**) per action, turns them into probabilities via **softmax**, and samples an action from $\\pi_\\theta(a \\mid s)$."
                        ),
                    },
                    {
                        "md": (
                            "Learning $\\pi_\\theta(a \\mid s)$ directly beats taking a hard $\\arg\\max_a Q(s, a)$ in three ways. "
                            "Weight updates shift probabilities smoothly, sampling explores naturally without an $\\varepsilon$-greedy schedule, and blocking illegal moves takes one clean line before the softmax."
                        ),
                    },
                    {
                        "check": {
                            "prompt": "Suppose a network outputs raw logits for 50 actions. What does the softmax layer turn them into?",
                            "options": [
                                "Exact future dollar values for each move",
                                "Positive move probabilities that add up to 1",
                            ],
                            "correct": 1,
                            "feedback": [
                                "Future values are what $Q(s, a)$ predicts; logits are unnormalized preferences.",
                                "Correct. Softmax exponentiates each logit and divides by the total so the agent can sample cleanly.",
                            ],
                        },
                    },
                    {
                        "callout": {
                            "kind": "bridge",
                            "title": "One puzzle left to solve",
                            "body": (
                                "To train this network with gradient descent, we need the gradient of expected game returns with respect to $\\theta$. "
                                "Because game rules and dice rolls are not differentiable, the next step introduces a neat calculus trick that avoids differentiating the reward."
                            ),
                        },
                    },
                ],
                "sources": [
                    _src("su_pg", "Stochastic categorical policies and why we optimize them directly."),
                ],
            },
            {
                "id": "m2_s1",
                "kind": "story_concept",
                "title": "REINFORCE as weighted cross-entropy",
                "story": "If you have ever trained a classifier with cross-entropy loss, you already understand the heart of policy gradients.",
                "body_md": (
                    "Training a policy follows one clean idea: reinforce moves that led to good outcomes, and steer away from moves that ended poorly. "
                    "To raise the expected game return $J(\\theta) = \\mathbb{E}_{\\tau \\sim \\pi_\\theta}[G_0]$, the **policy gradient theorem** gives its exact gradient:\n"
                    "$$\\nabla_\\theta J(\\theta) = \\mathbb{E}_{\\tau \\sim \\pi_\\theta}\\Big[\\sum_t \\gamma^t\\, \\nabla_\\theta \\log \\pi_\\theta(a_t \\mid s_t) \\cdot G_t\\Big]$$\n"
                    "In practical REINFORCE and PPO code, we drop the $\\gamma^t$ in front so late-game moves still get full-strength updates:\n"
                    "$$\\hat{g} = \\sum_t \\nabla_\\theta \\log \\pi_\\theta(a_t \\mid s_t) \\cdot G_t$$\n"
                    "Here $\\nabla_\\theta \\log \\pi_\\theta(a_t \\mid s_t)$ points in the direction that makes action $a_t$ more likely, while $G_t$ sets the strength and sign of that push.\n\n"
                    "In PyTorch, you simply minimize $-\\log \\pi_\\theta(a_t \\mid s_t) \\cdot G_t$, which is standard cross-entropy on the agent's own moves weighted by how well the game went. "
                    "The identity $\\nabla \\pi = \\pi \\nabla \\log \\pi$ (the **log-derivative trick**) is why we never differentiate the simulator or reward."
                ),
                "beats": [
                    {
                        "md": (
                            "Training a policy follows one intuitive rule: reinforce moves that led to good outcomes, and discourage moves that ended poorly. "
                            "The **policy gradient theorem** turns that into an exact gradient for expected return $J(\\theta)$: "
                            "$$\\nabla_\\theta J(\\theta) = \\mathbb{E}_{\\tau \\sim \\pi_\\theta}\\Big[\\sum_t \\gamma^t\\, \\nabla_\\theta \\log \\pi_\\theta(a_t \\mid s_t) \\cdot G_t\\Big]$$"
                        ),
                    },
                    {
                        "md": (
                            "In real REINFORCE and PPO code, we drop the $\\gamma^t$ in front so late-game moves still learn strongly: "
                            "$$\\hat{g} = \\sum_t \\nabla_\\theta \\log \\pi_\\theta(a_t \\mid s_t) \\cdot G_t$$ "
                            "Here $\\nabla_\\theta \\log \\pi_\\theta$ pushes action $a_t$ upward, while $G_t$ sets the size and sign of that push."
                        ),
                    },
                    {
                        "check": {
                            "prompt": "Why do practical REINFORCE and PPO loops drop the $\\gamma^t$ factor in front of each step's gradient?",
                            "options": [
                                "So late-game decisions still receive full-strength updates",
                                "Because late-game moves never affect who wins the game",
                            ],
                            "correct": 0,
                            "feedback": [
                                "Right. Without dropping $\\gamma^t$, a move at turn 80 would shrink by $\\gamma^{80}$ and barely train at all.",
                                "Late-game decisions often decide the game directly, which is exactly why we keep their gradients at full strength.",
                            ],
                        },
                    },
                    {
                        "title": "The log-derivative trick in code",
                        "md": (
                            "In PyTorch, you simply minimize $-\\log \\pi_\\theta(a_t \\mid s_t) \\cdot G_t$: standard cross-entropy on the agent's own actions, weighted by how well the game went. "
                            "The identity $\\nabla \\pi = \\pi \\nabla \\log \\pi$ (the **log-derivative trick**) is why we never have to differentiate the game simulator."
                        ),
                    },
                    {
                        "check": {
                            "prompt": "If an action leads to a negative return ($G_t < 0$), what does the REINFORCE update do to that move's probability?",
                            "options": [
                                "Pushes its probability up",
                                "Pushes its probability down",
                                "Leaves its probability unchanged",
                            ],
                            "correct": 1,
                            "feedback": [
                                "That happens when $G_t > 0$. A negative return flips the sign of the push.",
                                "Right. Multiplying the log-probability gradient by a negative $G_t$ steers the network away from repeating that move.",
                                "Only a return of exactly zero leaves the move unpushed.",
                            ],
                        },
                    },
                    {
                        "callout": {
                            "kind": "warning",
                            "title": "Why vanilla REINFORCE cannot reuse a batch",
                            "body": (
                                "For a move with negative return, the loss $|G_t| \\log \\pi$ has no lower bound: taking multiple epochs on the same games drives its logits toward $-\\infty$ on stale data. "
                                "PPO in Unit 6 exists specifically to make multi-epoch reuse safe."
                            ),
                        },
                    },
                ],
                "callouts": [
                    {
                        "kind": "warning",
                        "title": "Why vanilla REINFORCE cannot reuse a batch",
                        "body": "For a move with negative return, the loss $|G_t| \\log \\pi$ has no lower bound. Training several epochs on the same games sends logits flying toward $\\pm\\infty$ on stale data. PPO in Unit 6 fixes this.",
                    },
                ],
                "sources": [
                    _src("su_pg", "Derivation of the policy gradient and the log-derivative trick."),
                ],
            },
            {
                "id": "m2_s1b",
                "kind": "story_concept",
                "title": "Baselines: compare to the usual",
                "story": "Scoring 85 on a test feels great if the class average is 70, and disappointing if the average is 95. Policy gradients need that same point of reference.",
                "body_md": (
                    "Imagine a game where every outcome scores between $+2$ and $+3$. Plain REINFORCE sees positive numbers everywhere, so it pushes **every** sampled move upward. "
                    "Good moves only win out because they get pushed slightly harder than mediocre ones, which creates high variance and sluggish learning.\n\n"
                    "The fix is comparing each return against what you normally expect from that state by subtracting a **baseline** $b(s_t)$:\n"
                    "$$\\hat{g} = \\sum_t \\nabla_\\theta \\log \\pi_\\theta(a_t \\mid s_t)\\,\\big(G_t - b(s_t)\\big)$$\n"
                    "Now better-than-usual moves get pushed up and worse-than-usual moves get pushed down.\n\n"
                    "Why does that stay unbiased? Because given state $s$, the baseline's expected contribution to the gradient is zero:\n"
                    "$$\\mathbb{E}_{a \\sim \\pi}\\big[\\nabla_\\theta \\log \\pi_\\theta(a \\mid s)\\, b(s)\\big] = b(s)\\,\\nabla_\\theta \\sum_a \\pi_\\theta(a \\mid s) = b(s)\\,\\nabla_\\theta 1 = 0$$\n"
                    "That holds as long as $b(s)$ depends only on the state (never on the chosen action) and is detached from the actor's gradient. "
                    "Setting $b(s) = V(s)$ turns $G_t - V(s_t)$ directly into an advantage estimate, setting up Unit 5."
                ),
                "beats": [
                    {
                        "md": (
                            "Imagine a game where every score lands between $+2$ and $+3$. "
                            "Plain REINFORCE sees positive numbers everywhere, so it pushes **every** sampled move up! "
                            "Good moves only win out by getting pushed slightly harder than mediocre ones, making gradients noisy and slow."
                        ),
                    },
                    {
                        "check": {
                            "prompt": "When every episode return is positive ($+2$ to $+3$) and you use no baseline, what happens to a bad move that gets sampled?",
                            "options": [
                                "Its probability gets pushed down right away",
                                "Its probability still gets pushed up, just less than a great move",
                            ],
                            "correct": 1,
                            "feedback": [
                                "Without a baseline, a return of $+2$ is still positive, so REINFORCE pushes that move upward rather than down.",
                                "Exactly right. Subtracting a baseline around the average flips below-average moves negative so gradients stop fighting each other.",
                            ],
                        },
                    },
                    {
                        "title": "Subtracting a baseline",
                        "md": (
                            "The fix is comparing each outcome against what you normally expect here by subtracting a **baseline** $b(s_t)$: "
                            "$$\\hat{g} = \\sum_t \\nabla_\\theta \\log \\pi_\\theta(a_t \\mid s_t)\\,\\big(G_t - b(s_t)\\big)$$ "
                            "Now better-than-usual moves get pushed up and worse-than-usual moves get pushed down."
                        ),
                    },
                    {
                        "md": (
                            "Subtracting $b(s)$ adds zero bias because $\\mathbb{E}_{a \\sim \\pi}[\\nabla_\\theta \\log \\pi_\\theta(a \\mid s)\\, b(s)] = b(s)\\nabla_\\theta 1 = 0$, provided $b(s)$ depends only on the state (never the action) and is detached from the actor. "
                            "Choosing $b(s) = V(s)$ turns $G_t - V(s_t)$ directly into an advantage estimate."
                        ),
                    },
                    {
                        "check": {
                            "prompt": "Can you safely use a baseline $b(s, a)$ that depends on which action the agent picked?",
                            "options": [
                                "No, an action-dependent baseline adds bias to the gradient",
                                "Yes, since extra action detail always lowers the variance further",
                            ],
                            "correct": 0,
                            "feedback": [
                                "Spot on. The baseline must depend only on state $s$ (never action $a$) so its expected gradient contribution stays strictly zero.",
                                "Careful: if $b$ changes with $a$, you cannot pull it outside the sum over actions, so the gradient becomes biased.",
                            ],
                        },
                    },
                ],
                "sources": [
                    _src("su_pg", "Expected grad-log-prob lemma and baselines."),
                ],
            },
            {
                "id": "m2_s1c",
                "kind": "viz",
                "viz_type": "policy_baseline",
                "title": "Turn the baseline knob",
                "page_titles": ["Reading the gradient arrows"],
                "story": "Here buying earns about 3 and passing earns about 2, so plain REINFORCE likes both. Slide the baseline and watch the gradient arrows stop arguing.",
                "body_md": (
                    "Each arrow is the gradient on the `BUY` logit from one sampled game. "
                    "With $b = 0$, every `DECLINE_BUY` game still pushes toward declining, even though declining is the worse move. "
                    "Slide $b$ toward the average return $\\mathbb{E}[R]$ and watch the arrows line up.\n\n"
                    "Notice two means as you drag: the analytic mean $\\mathbb{E}[g]$ never moves, because the baseline adds zero in expectation, while the sample spread shrinks dramatically. "
                    "That tighter cluster is what \"unbiased, lower variance\" looks like."
                ),
            },
            {
                "id": "m2_s5",
                "kind": "live_lab",
                "lab_type": "probes_4_5",
                "title": "REINFORCE on probes 4 & 5",
                "story": "Time to test a real policy network trained with REINFORCE and a baseline on two tiny bandit probes.",
                "body_md": (
                    "`Probe4Bandit` has one fixed right answer, while `Probe5ObsBandit` makes the right answer depend on the observation. "
                    "Verify that Probe 5 learns action 0 when `obs = -1` and action 1 when `obs = +1`; if it fails, the actor is ignoring its input."
                ),
                "sources": [
                    _src("jones", "Probes 4 and 5 isolate the actor."),
                ],
            },
            {
                "id": "m2_s2",
                "kind": "viz",
                "viz_type": "action_masking",
                "title": "Invalid-action masking & entropy",
                "page_titles": ["How masking moves probability"],
                "story": "In a board game like Monopoly, the actor outputs scores for all 50 moves even though only 2 to 4 are legal right now. Toggle legality and drag the logits to see probabilities and entropy $H(\\pi)$ react.",
                "body_md": (
                    "Masking replaces each illegal logit with a large negative constant, then runs softmax over the result. "
                    "Because the legal moves share all of the probability mass, removing one option raises the others even though their own logits stay put.\n\n"
                    "Leave only one legal move enabled (a forced step) and entropy drops to $H = 0$. Enable two moves with equal logits and you get $H = \\ln 2 \\approx 0.693$."
                ),
                "sources": [
                    _src("masking", "Shows masking keeps a valid policy gradient and why it beats penalties."),
                ],
            },
            {
                "id": "m2_s3",
                "kind": "poe",
                "gate_id": "M2-POE-mask",
                "title": "The masking recompute bug",
                "prompt": "During rollout collection you masked illegal actions and stored `old_log_prob = log π_masked(a | s)`. During the PPO update you forget to pass `legal_mask` when recomputing `new_log_prob`. With identical weights, before any gradient step, and in a state where at least one illegal action had positive unmasked probability, will `new_log_prob == old_log_prob`?",
                "reveal_md": "No. Without the mask, softmax leaks probability onto illegal actions too, shrinking $\\pi_{\\text{new}}(a \\mid s)$ whenever at least one illegal action had positive unmasked probability (which, with finite logits, is essentially always). You get `new_log_prob < old_log_prob` and a ratio $r(\\theta) \\lt 1$ before taking a single gradient step. The update must reuse the **exact** legal mask saved with each transition, and Unit 6 lets you watch this bug live.",
            },
            {
                "id": "m2_s4",
                "kind": "code",
                "challenge_id": "m2_masked_cat",
                "title": "Build a masked categorical",
                "story": "Write `masked_categorical(logits, legal_mask)` so illegal moves get probability 0 and zero gradient, with clean finite entropy even on forced single-action turns.",
                "prompt_md": (
                    "Implement `masked_categorical(logits, legal_mask)` returning a `torch.distributions.Categorical` whose illegal actions have probability 0 and receive zero gradient.\n\n"
                    "Three details to keep in mind:\n\n"
                    "- **Replacing** an illegal logit with a constant like `-1e9` severs the gradient to that logit because the output no longer depends on it, and its probability underflows to 0 in `float32`.\n"
                    "- Using `-inf` instead can trigger `0 * -inf = NaN` in hand-written entropy formulas. A finite negative constant avoids that trap cleanly.\n"
                    "- A row with **no** legal actions is an upstream bug, since softmax over an empty set is undefined."
                ),
                "starter_code": (
                    "import torch\n"
                    "from torch.distributions import Categorical\n\n"
                    "def masked_categorical(\n"
                    "    logits: torch.Tensor,\n"
                    "    legal_mask: torch.Tensor,\n"
                    ") -> Categorical:\n"
                    "    \"\"\"Categorical with zero probability on illegal actions.\"\"\"\n"
                    "    # Write 2 lines here\n"
                    "    raise NotImplementedError\n"
                ),
                "hints": [
                    ("Guiding question", "Softmax turns logits into probabilities. What logit value would give an illegal action (almost exactly) zero probability, and does the output still depend on the original logit once you replace it?"),
                    ("Hint", "Change the logits, not the probabilities. Replace the logits of illegal actions with a very large negative finite number, then build the distribution from those logits. Look up `Tensor.masked_fill`, and note that `legal_mask` is `True` where an action is allowed."),
                    ("Pseudocode", "masked_logits = logits, with every position where legal_mask is False set to a huge negative constant\nreturn a Categorical built from masked_logits"),
                ],
                "sources": [
                    _src("masking", "Gradient behavior of masked logits."),
                    _src("ppo37", "Invalid action masking as a PPO implementation detail."),
                ],
            },
            {
                "id": "m2_s6",
                "kind": "debrief",
                "title": "Policy Gradients debrief",
                "story": "Your actor now learns from baselines and strictly respects legal moves. Next we pair it with a critic for much sharper per-move credit.",
                "obsidian_prompt": _DEBRIEF_PROMPT,
                "obsidian_concepts": [
                    "Policy-based vs. value-based methods",
                    "Policy gradient theorem",
                    "Baseline subtraction",
                    "Invalid-action masking",
                    "Mask recompute trap",
                    "Entropy of masked distributions",
                ],
                "bet_step_id": "m2_bet",
                "bet_answer": "Yes",
                "bet_reveal_md": (
                    "**Yes**, assuming you still choose among the remaining open options. Probabilities across your remaining choices always have to sum to 1. "
                    "Just like a closed pizza shop sends more of your appetite to tacos and sushi, softmax divides each exponentiated logit by the total over **legal** moves only. "
                    "Masking out an illegal move removes its slice from the denominator, raising every remaining move's probability even though its own logit never budged. That is also why PPO updates must reuse the exact saved legal mask."
                ),
                "sources": [
                    _src("su_pg", "Review of the policy gradient and baselines."),
                    _src("masking", "Review of invalid action masking."),
                ],
            },
        ],
    },
    # =========================================================================
    # UNIT 5: Actor-Critic & GAE
    # =========================================================================
    {
        "id": "M3",
        "chapter": "Actor-Critic & GAE",
        "subtitle": "Better advantages",
        "street": "Berliner Straße",
        "color": "#EA580C",
        "color_lip": "#C2410C",
        "est_minutes": 16,
        "story_hook": "Waiting until the end of an 80-turn game for feedback makes learning slow and noisy. We pair an actor with a critic and use Generalized Advantage Estimation to balance bias and variance.",
        "lessons": [
            {
                "id": "m3_l1",
                "title": "Pairing an Actor with a Critic",
                "kind": "concept",
                "est_minutes": 5,
                "step_ids": ["m3_bet", "m3_s1", "m3_s1b", "m3_s1c"],
            },
            {
                "id": "m3_l2",
                "title": "Balancing bias & variance with GAE",
                "kind": "interactive",
                "est_minutes": 5,
                "step_ids": ["m3_s2", "m3_s3", "m3_s4"],
            },
            {
                "id": "m3_l3",
                "title": "Code: GAE across episodes",
                "kind": "code",
                "est_minutes": 6,
                "step_ids": ["m3_s5", "m3_s6"],
            },
        ],
        "steps": [
            {
                "id": "m3_bet",
                "kind": "bet",
                "title": "Called off at the buzzer",
                "prompt": "Imagine you are crushing a friend at a board game and one turn away from winning, when everyone has to pack up because it is midnight. Should a learning agent treat that midnight cutoff the same way as losing the game?",
                "options": _BET_OPTIONS,
                "ack": "Fair guess. We'll turn that exact distinction into code before this unit is over.",
            },
            {
                "id": "m3_s1",
                "kind": "story_concept",
                "title": "Actor and critic, side by side",
                "story": "Waiting until the final whistle of a 90-minute match to give a player one thumbs-up makes it hard to tell which passes actually worked. Adding a critic fixes that.",
                "body_md": (
                    "Think of a coach watching a match from the sideline. Actor-critic splits the work into two heads, usually sharing one neural network trunk:\n\n"
                    "- The **actor** $\\pi_\\theta(a \\mid s)$ is the player choosing moves.\n"
                    "- The **critic** $V_\\phi(s)$ never picks a move; it predicts the expected return from each position.\n\n"
                    "Why pair them up? Suppose you win a Monopoly game after 80 decisions. Under plain Monte Carlo, every move's weight comes from that same final $+1$, so a panicked bad mortgage on turn 30 receives nearly the same push as the smart street buy on turn 12.\n\n"
                    "With a critic, we score the board **before and after each move**. If buying a street raises the critic's forecast right away, that move gets immediate positive credit no matter how the dice bounce 50 turns later. "
                    "You pay a little early bias while the critic is still learning, in exchange for dramatically lower variance."
                ),
                "beats": [
                    {
                        "md": (
                            "The actor picks legal moves, and the critic predicts how much reward the game still holds. Combining both lets an agent use the critic's forecast to work out which moves went better or worse than expected."
                        ),
                    },
                    {
                        "md": (
                            "Think of a coach watching a match from the sideline. "
                            "The **actor** $\\pi_\\theta(a \\mid s)$ is the player choosing moves, while the **critic** $V_\\phi(s)$ never touches the ball and predicts the expected discounted return from each position (with $\\pm 1$ rewards, a winning forecast shrunk by $\\gamma$, not a raw win probability). "
                            "In code, both usually share one backbone network."
                        ),
                    },
                    {
                        "md": (
                            "Suppose you win a Monopoly game after 80 turns. "
                            "With plain Monte Carlo, every move's update comes from that same final $+1$. "
                            "A panicked bad mortgage on turn 30 gets almost the exact same upward push as the smart street buy on turn 12, so separating them takes thousands of games."
                        ),
                    },
                    {
                        "title": "The critic grades every move",
                        "md": (
                            "A critic grades the board **before and after every single move** with the TD error $\\delta_t = r_t + \\gamma V(s_{t+1}) - V(s_t)$: immediate reward $r_t$ plus the discounted new forecast, minus the old one. "
                            "If buying a street lifts that forecast, the move earns credit right away, whatever the dice do 50 turns later."
                        ),
                    },
                    {
                        "check": {
                            "prompt": "What is the main benefit of grading each move with a critic instead of waiting for the end of an 80-turn game?",
                            "options": [
                                "Each move gets lower-variance credit right away instead of sharing one noisy final score",
                                "The critic completely eliminates all approximation bias from step one",
                            ],
                            "correct": 0,
                            "feedback": [
                                "Exactly. Local step-by-step feedback separates great moves from lucky mistakes much faster.",
                                "Other way around: a learned critic actually introduces some early bias, in exchange for dramatically lower variance.",
                            ],
                        },
                    },
                ],
                "sources": [
                    _src("gae", "Motivation for critic-based advantage estimates."),
                ],
            },
            {
                "id": "m3_s1b",
                "kind": "story_concept",
                "title": "The TD residual and λ",
                "story": "The critic's surprise after one move has a name, $\\delta_t$. Generalized Advantage Estimation blends short-term surprises with longer lookahead using one knob, $\\lambda$.",
                "body_md": (
                    "Start from the critic's prediction $V(s_t)$. After taking a move, compare what actually arrived ($r_t$ plus the discounted value of the next state) against that old prediction:\n"
                    "$$\\delta_t = r_t + \\gamma V(s_{t+1})(1 - \\text{terminated}_t) - V(s_t)$$\n"
                    "$\\delta_t \\gt 0$ means the move turned out better than predicted; $\\delta_t \\lt 0$ means worse. On its own, $\\delta_t$ is a low-variance 1-step advantage estimate.\n\n"
                    "**Generalized Advantage Estimation (GAE)** blends 1-step, 2-step, and $n$-step lookaheads smoothly using a decay $\\lambda \\in [0, 1]$, computed backward through the rollout:\n"
                    "$$\\hat{A}_t = \\delta_t + \\gamma \\lambda (1 - \\text{done}_t)\\, \\hat{A}_{t+1}$$\n"
                    "- $\\lambda = 0$ gives pure 1-step TD ($\\hat{A}_t = \\delta_t$).\n"
                    "- $\\lambda = 1$ telescopes to Monte Carlo $G_t - V(s_t)$ **only** when the game reaches a true terminal state; if stopped early by a timeout or buffer end, it keeps the bootstrap $\\gamma^L V(s_{\\text{final}})$.\n"
                    "- $\\lambda = 0.95$ is the standard PPO default. The critic then trains on $\\text{returns}_t = \\hat{A}_t + V_{\\text{old}}(s_t)$."
                ),
                "beats": [
                    {
                        "md": (
                            "After a move, compare what actually happened ($r_t$ plus the discounted value of the next state) against what the critic predicted beforehand: "
                            "$$\\delta_t = r_t + \\gamma V(s_{t+1})(1 - \\text{terminated}_t) - V(s_t)$$ "
                            "Positive $\\delta_t$ means a pleasant surprise; negative means worse than expected."
                        ),
                    },
                    {
                        "check": {
                            "prompt": "Suppose the critic predicted $V(s_t) = 0.60$, you earn $r_t = 0$, and the board worsens so $\\gamma V(s_{t+1}) = 0.45$. What is the sign of $\\delta_t$?",
                            "options": [
                                "Negative, telling the actor this move went worse than expected",
                                "Positive, telling the actor to repeat this move more often",
                            ],
                            "correct": 0,
                            "feedback": [
                                "Right. $\\delta_t = 0 + 0.45 - 0.60 = -0.15$, so the actor gets an immediate signal to steer away from that choice.",
                                "Check the subtraction: $0.45 - 0.60 = -0.15$, which is negative because the new board looks worse than expected.",
                            ],
                        },
                    },
                    {
                        "title": "GAE blends the lookaheads",
                        "md": (
                            "Trusting only 1 step leans heavily on the critic, while waiting for game over brings back full-game noise. "
                            "**Generalized Advantage Estimation (GAE)** blends every $n$-step lookahead using a knob $\\lambda \\in [0, 1]$, computed backward through the buffer: "
                            "$$\\hat{A}_t = \\delta_t + \\gamma \\lambda (1 - \\text{done}_t)\\, \\hat{A}_{t+1}$$"
                        ),
                    },
                    {
                        "md": (
                            "Setting $\\lambda = 0$ gives pure 1-step TD ($\\hat{A}_t = \\delta_t$). "
                            "Setting $\\lambda = 1$ recovers Monte Carlo $G_t - V(s_t)$ whenever an episode truly terminates. "
                            "Most PPO runs pick $\\lambda = 0.95$ and train the critic toward $\\text{returns}_t = \\hat{A}_t + V_{\\text{old}}(s_t)$."
                        ),
                    },
                    {
                        "check": {
                            "prompt": "In GAE, which flag stops bootstrapping inside $\\delta_t$, and which flag stops advantages from leaking into the next game?",
                            "options": [
                                "terminated stops bootstrapping; any done flag stops leakage",
                                "truncated stops bootstrapping; terminated stops leakage",
                                "terminated stops both bootstrapping and leakage",
                            ],
                            "correct": 0,
                            "feedback": [
                                "Nailed it. True termination zeroes future value, while any episode boundary (terminated or truncated) resets the GAE carry.",
                                "Watch out: a timeout (truncation) still has real future value, so you keep its bootstrap while resetting the carry.",
                                "If you only reset the carry on terminated, advantages from Game 2 would leak backward into a truncated Game 1.",
                            ],
                        },
                    },
                    {
                        "callout": {
                            "kind": "misconception",
                            "title": "Why lambda = 1 is not always pure Monte Carlo",
                            "body": (
                                "When a rollout buffer stops mid-game or hits a training timeout, even $\\lambda = 1$ still includes the critic's bootstrapped value $\\gamma^L V(s_{\\text{final}})$. "
                                "It only reduces to pure Monte Carlo $G_t - V(s_t)$ when the episode reaches a true terminal state."
                            ),
                        },
                    },
                ],
                "sources": [
                    _src("gae", "Defines the TD residual, GAE(γ, λ) and its two limits."),
                ],
            },
            {
                "id": "m3_s1c",
                "kind": "numeric",
                "card_id": "M3-9",
                "title": "One TD residual by hand",
                "question": "You buy a street. Before the move the critic said $V(s_t) = 0.40$. There's no reward this step, $\\gamma = 0.9$, and the critic rates the new position $V(s_{t+1}) = 0.50$. What is $\\delta_t$?",
                "expected": 0.05,
                "tol": 0.005,
                "explanation": "$\\delta_t = 0 + 0.9 \\cdot 0.50 - 0.40 = 0.05$. Even though the new position is rated $0.10$ higher, discounting shrinks it to $0.45$, so the move beats the old estimate by $+0.05$. On its own, this single positive residual adds a small positive credit to that `BUY` step. Multi-step GAE ($\\lambda \\gt 0$) also sums discounted future residuals $(\\gamma\\lambda)^l \\delta_{t+l}$, so the final advantage for this step can end up larger, smaller, or even negative.",
                "hints": [
                    ("Guiding question", "The game didn't end. Does the $\\gamma V(s_{t+1})$ term stay in?"),
                    ("Formula", "$\\delta_t = r_t + \\gamma V(s_{t+1}) - V(s_t)$."),
                ],
            },
            {
                "id": "m3_s2",
                "kind": "viz",
                "viz_type": "gae_weights",
                "title": "GAE($\\gamma, \\lambda$) & the reset wall",
                "page_titles": ["Weights stop at the episode wall"],
                "story": "Slide $\\lambda$ from `0.0` (one-step TD) to `1.0` (Monte Carlo when the episode truly terminates; a timeout or buffer end still keeps a bootstrap), and move the reset wall to see how episode boundaries cut off future residuals.",
                "body_md": "Each future residual $\\delta_{t+l}$ gets weight $(\\gamma \\lambda)^l$ up to an episode boundary (`terminated` or `truncated`). Keep the residual through the final transition of the current episode, and drop all residuals from the next game.",
            },
            {
                "id": "m3_s3",
                "kind": "numeric",
                "card_id": "M3-5",
                "title": "3-step GAE by hand",
                "question": "A 3-step game that terminates has rewards $[0, +1, 0]$, critic predictions $V = [0.1, 0.3, 0.5]$, $\\gamma = 0.8$ and $\\lambda = 1.0$. What is the GAE advantage $\\hat{A}_0$ at step 0?",
                "expected": 0.70,
                "tol": 0.005,
                "explanation": "Because the game reaches a true terminal state, $\\lambda = 1$ telescopes to the Monte Carlo advantage: $G_0 - V(s_0) = (0 + 0.8 \\cdot 1 + 0.8^2 \\cdot 0) - 0.1 = 0.80 - 0.10 = 0.70$. You can also verify via residuals: $\\delta = [0.14, 1.10, -0.50]$, and $0.14 + 0.8(1.10) + 0.64(-0.50) = 0.70$.",
                "hints": [
                    ("Guiding question", "When $\\lambda = 1$ and the game really ends, what does the telescoping sum of $\\gamma^l \\delta_{t+l}$ simplify to?"),
                    ("Formula", "$\\hat{A}_0 = G_0 - V(s_0) = \\delta_0 + \\gamma \\delta_1 + \\gamma^2 \\delta_2$."),
                ],
            },
            {
                "id": "m3_s4",
                "kind": "poe",
                "gate_id": "M3-POE-trunc",
                "title": "Terminated vs. truncated masks",
                "prompt": "An agent is one move away from winning when `max_steps` triggers a timeout (`truncated=True, terminated=False, r=0, γ=0.9`). The critic values the pre-reset next state (the board just before the reset) at `V(s_{t+1}) = 1.0`. What happens to the TD target if you treat that timeout as `terminated=True`?",
                "reveal_md": "The bootstrap vanishes, so the target drops to $0 + 0.9 \\cdot 0 = 0.0$ and the critic falsely learns that a nearly won position is worthless. Use `(1 - terminated)` for bootstrapping ($0 + 0.9 \\cdot 1.0 = 0.9$) and `(1 - (terminated | truncated))` to stop GAE from carrying over into the next episode.",
            },
            {
                "id": "m3_s5",
                "kind": "code",
                "challenge_id": "m3_gae",
                "title": "GAE with clean reset boundaries",
                "story": "Write `compute_gae_toy` so `terminated` blocks bootstrapping, while `truncated` bootstraps `final_values[t]` without leaking across episodes.",
                "prompt_md": "Return `(advantages, returns)` as 1D `np.ndarray`s (`float32`). `final_values[t]` holds $V(s_{\\text{final}})$ when step `t` ended an episode; `last_value` holds $V(s_T)$ after the buffer.",
                "starter_code": (
                    "import numpy as np\n\n"
                    "def compute_gae_toy(\n"
                    "    rewards: np.ndarray,\n"
                    "    values: np.ndarray,\n"
                    "    terminated: np.ndarray,\n"
                    "    truncated: np.ndarray,\n"
                    "    final_values: np.ndarray,\n"
                    "    last_value: float,\n"
                    "    gamma: float = 0.9,\n"
                    "    lam: float = 0.95,\n"
                    ") -> tuple[np.ndarray, np.ndarray]:\n"
                    "    # Write 10-12 lines here\n"
                    "    raise NotImplementedError\n"
                ),
                "hints": [
                    ("Guiding question", "Which flag controls `non_terminal` (inside $\\delta_t$) and which controls `non_reset` (multiplying `gae`)?"),
                    ("Hint", "`done_t = terminated[t] or truncated[t]`; `next_v = final_values[t] if done_t else (values[t+1] if t+1 < T else last_value)`."),
                    ("Pseudocode", "delta = rewards[t] + gamma * (1 - terminated[t]) * next_v - values[t]\ngae = delta + gamma * lam * (1 - done_t) * gae\nadv[t] = gae\nreturns = adv + values"),
                ],
                "sources": [
                    _src("gym_timelimit", "Bootstrapping on truncation."),
                    _src("cleanrl", "Reference backward GAE loop."),
                ],
            },
            {
                "id": "m3_s6",
                "kind": "debrief",
                "title": "Actor-Critic & GAE debrief",
                "story": "Your advantages are now clean, low-variance, and properly bounded across episodes. Next comes the PPO update itself and the vital signs that keep it honest.",
                "obsidian_prompt": _DEBRIEF_PROMPT,
                "obsidian_concepts": [
                    "Actor and critic roles",
                    "Per-move credit from a critic",
                    "TD residual",
                    "GAE bias-variance trade-off",
                    "Termination vs. truncation in GAE",
                ],
                "bet_step_id": "m3_bet",
                "bet_answer": "No",
                "bet_reveal_md": (
                    "**No.** Packing up at midnight (truncation) only stopped our recording, not the game's momentum. "
                    "Both endings stop the GAE carry so residuals from the next game never leak backward. "
                    "They differ on future value: truly losing zeroes the future, whereas a midnight timeout keeps the critic's bootstrap $\\gamma V(s_{\\text{final}})$ so the agent still learns that the winning board was great."
                ),
                "sources": [
                    _src("gae", "Review of GAE."),
                    _src("gym_timelimit", "Review of truncation bootstrapping."),
                ],
            },
        ],
    },
    # =========================================================================
    # UNIT 6: PPO Deep Dive
    # =========================================================================
    {
        "id": "M4",
        "chapter": "PPO Deep Dive",
        "subtitle": "The clipped update",
        "street": "Parkstraße",
        "color": "#4F46E5",
        "color_lip": "#3730A3",
        "is_boss": True,
        "est_minutes": 24,
        "story_hook": "Now we assemble PPO itself: reusing rollouts safely with clipped objectives, wiring the three loss terms with the right signs, and hunting four silent bugs using training diagnostics.",
        "lessons": [
            {
                "id": "m4_l1",
                "title": "Why PPO clips big policy jumps",
                "kind": "interactive",
                "est_minutes": 5,
                "step_ids": ["m4_bet", "m4_s1", "m4_s2", "m4_s3"],
            },
            {
                "id": "m4_l2",
                "title": "Watching drift & coding the clip",
                "kind": "code",
                "est_minutes": 6,
                "step_ids": ["m4_s4", "m4_s5"],
            },
            {
                "id": "m4_l3",
                "title": "PPO's three loss terms & vital signs",
                "kind": "code",
                "est_minutes": 7,
                "step_ids": ["m4_s5b", "m4_s6", "m4_s6b", "m4_s7"],
            },
            {
                "id": "m4_l4",
                "title": "Diagnosing silent PPO bugs",
                "kind": "review",
                "est_minutes": 6,
                "step_ids": ["m4_s8", "m4_s9", "m4_s10"],
            },
        ],
        "steps": [
            {
                "id": "m4_bet",
                "kind": "bet",
                "title": "Can a speed bump stop every jump?",
                "prompt": "Suppose you train a player by telling it: once a move becomes 20% more likely than before, stop rewarding any further increase on that example. Could a single round of training still push that move more than 20% higher?",
                "options": _BET_OPTIONS,
                "ack": "Good instinct. You'll get to watch this happen live in a minute.",
            },
            {
                "id": "m4_s1",
                "kind": "story_concept",
                "title": "Reusing a rollout safely",
                "story": "Simulating thousands of games is expensive, so we want several training passes per rollout without letting the policy veer off a cliff.",
                "body_md": (
                    "Every PPO iteration collects a **rollout** of transitions from the current policy, then freezes `old_log_probs`, advantages, and value targets. "
                    "Next, it runs $K$ **epochs** (often 4), shuffling the rollout into **minibatches** for multiple gradient steps while those frozen rollout numbers stay fixed.\n\n"
                    "To measure how far the updated policy has moved from the rollout policy, PPO computes the **probability ratio**:\n"
                    "$$r_t(\\theta) = \\frac{\\pi_\\theta(a_t \\mid s_t)}{\\pi_{\\text{old}}(a_t \\mid s_t)} = \\exp(\\log\\pi_\\theta - \\log\\pi_{\\text{old}})$$\n"
                    "Before the first gradient step, $r_t = 1.0$ everywhere. If buying a street climbs from $20\\%$ to $26\\%$, then $r = 0.26 / 0.20 = 1.3$.\n\n"
                    "PPO maximizes the pessimistic **clipped surrogate objective**:\n"
                    "$$L^{\\text{CLIP}}(\\theta) = \\mathbb{E}\\Big[\\min\\big(r_t(\\theta)\\hat{A}_t,\\; \\text{clip}(r_t(\\theta), 1-\\varepsilon, 1+\\varepsilon)\\hat{A}_t\\big)\\Big]$$\n"
                    "With $\\varepsilon = 0.2$ and positive advantage, once $r$ passes $1.2$, that sample's curve flattens so its gradient drops to zero. "
                    "Because other samples in the minibatch, the entropy bonus, and critic updates through shared weights still move parameters, clipping slows drift rather than placing a hard ceiling on ratios."
                ),
                "beats": [
                    {
                        "md": (
                            "You've played a batch of practice games. When you train on the same games repeatedly, a move that looked good initially can end up much more likely. "
                            "**Proximal Policy Optimization (PPO)** limits the extra credit the training score gives for some of these big changes."
                        ),
                    },
                    {
                        "md": (
                            "A **rollout** is a recorded sequence of observations, actions, and rewards collected while the policy plays. PPO starts by recording this practice, then freezing `old_log_probs`, advantages, and value targets. "
                            "Next, we run $K$ **epochs** (often 4), shuffling the batch into **minibatches** for multiple updates while those frozen rollout numbers stay fixed."
                        ),
                    },
                    {
                        "md": (
                            "To measure how far the updated policy has drifted from the one that played the games, PPO tracks the **probability ratio**: "
                            "$$r_t(\\theta) = \\frac{\\pi_\\theta(a_t \\mid s_t)}{\\pi_{\\text{old}}(a_t \\mid s_t)} = \\exp(\\log\\pi_\\theta - \\log\\pi_{\\text{old}})$$ "
                            "It is Unit 3's one-step importance sampling ratio, with the rollout policy as $b$. "
                            "It starts at $1.0$. If buying a street rises from $20\\%$ to $26\\%$, $r = 1.3$."
                        ),
                    },
                    {
                        "check": {
                            "prompt": "Right before the very first gradient step on a fresh rollout, what must the probability ratio $r_t(\\theta)$ equal for every sample?",
                            "options": [
                                "Exactly 0.0, because no updates have run yet",
                                "Exactly 1.0, because the new and rollout policies match",
                            ],
                            "correct": 1,
                            "feedback": [
                                "Wait: a ratio of $0.0$ would mean $\\pi_\\theta = 0$. When $\\log \\pi_\\theta = \\log \\pi_{\\text{old}}$, $\\exp(0) = 1.0$.",
                                "Spot on. Before step 1, $\\pi_\\theta$ and $\\pi_{\\text{old}}$ are identical, so $r_t = \\exp(0) = 1.0$ everywhere.",
                            ],
                        },
                    },
                    {
                        "title": "The clipped surrogate",
                        "md": (
                            "PPO maximizes the pessimistic **clipped surrogate**: "
                            "$$L^{\\text{CLIP}}(\\theta) = \\mathbb{E}\\Big[\\min\\big(r_t(\\theta)\\hat{A}_t,\\; \\text{clip}(r_t(\\theta), 1-\\varepsilon, 1+\\varepsilon)\\hat{A}_t\\big)\\Big]$$ "
                            "With $\\varepsilon = 0.2$ and positive advantage, once $r$ crosses $1.2$, that sample's curve goes flat and its gradient drops to zero."
                        ),
                    },
                    {
                        "check": {
                            "prompt": "With $\\varepsilon = 0.2$, a move had a negative advantage ($\\hat{A} < 0$), and an update accidentally made it MORE likely ($r = 1.3$). Does PPO clip its gradient to zero?",
                            "options": [
                                "Yes, because r is outside [0.8, 1.2]",
                                "No, the gradient stays active to pull the bad move back down",
                            ],
                            "correct": 1,
                            "feedback": [
                                "Not quite! Look at the $\\min$: for negative $A$, $1.3 \\cdot (-1) = -1.3$ is smaller than $1.2 \\cdot (-1) = -1.2$, so the unclipped branch wins.",
                                "Spot on. PPO clipping is one-sided: it flattens helpful over-pushes, while keeping full gradient strength to undo harmful mistakes.",
                            ],
                        },
                    },
                    {
                        "callout": {
                            "kind": "bridge",
                            "title": "Like the KL penalty in RLHF, acting as a speed bump",
                            "body": (
                                "LLM alignment (RLHF) uses a KL penalty to keep a model close to its reference policy. "
                                "PPO's clipped surrogate plays a similar role as a soft guardrail: it discourages large ratio jumps per sample but is not a hard trust region. Other samples, entropy, and shared critic weights still nudge parameters, so watch `approx_kl` too."
                            ),
                        },
                    },
                ],
                "callouts": [
                    {
                        "kind": "bridge",
                        "title": "The same job as the KL penalty in RLHF",
                        "body": "RLHF keeps an LLM close to its reference model with a KL penalty. PPO keeps the new policy close to the rollout policy with one-sided clipping: the gradient drops to 0 only once the ratio moves past the bound in the helpful direction.",
                    },
                ],
                "sources": [
                    _src("ppo", "Original clipped surrogate objective."),
                    _src("su_ppo", "Readable walkthrough of PPO-Clip and its limits."),
                ],
            },
            {
                "id": "m4_s2",
                "kind": "viz",
                "viz_type": "ppo_clip",
                "title": "Asymmetric $L^{\\mathrm{CLIP}}(r, A)$",
                "page_titles": ["Which side gets flattened"],
                "story": "Drag $\\varepsilon$ and the ratio $r$ across both panels ($A = +1$ and $A = -1$) to see why PPO clipping is one-sided.",
                "body_md": "With $A = +1$, PPO flattens the **right** side ($r > 1 + \\varepsilon$) so a good move is not over-pushed. With $A = -1$, it flattens the **left** side ($r < 1 - \\varepsilon$) and keeps the full gradient active if a bad move accidentally becomes more likely.",
            },
            {
                "id": "m4_s3",
                "kind": "numeric",
                "card_id": "M4-3",
                "title": "Clipped surrogate by hand",
                "question": "For a single sample with $r = 0.7$, $A = -1.0$ and $\\varepsilon = 0.2$, what is $\\min(rA, \\text{clip}(r, 1-\\varepsilon, 1+\\varepsilon)A)$?",
                "expected": -0.8,
                "tol": 0.001,
                "explanation": "$\\text{clip}(0.7, 0.8, 1.2) = 0.8$, so $\\min(-0.7, -0.8) = -0.8$. The flat clipped branch won, meaning $\\partial L / \\partial r = 0$ for this sample because the bad move is already more than $\\varepsilon$ less likely. Compare $A = +1.0$ at the same ratio: $\\min(0.7, 0.8) = 0.7$ stays unclipped so the gradient pulls the good move back up.",
                "hints": [
                    ("Guiding question", "With $A \\lt 0$, which branch of the $\\min$ is smaller once the ratio drops below $1 - \\varepsilon$?"),
                    ("Hint", "First compute $\\text{clip}(0.7, 0.8, 1.2)$, then multiply both branches by $A$ before taking the minimum."),
                ],
            },
            {
                "id": "m4_s4",
                "kind": "live_lab",
                "lab_type": "ppo_epoch_drift",
                "title": "4-epoch ratio drift",
                "story": "Compare an unclipped policy gradient against PPO across 4 minibatch epochs on the exact same rollout.",
                "body_md": "Run the PyTorch comparison and watch how `clipfrac` and the ratio histograms evolve from epoch 1 to epoch 4. The unclipped run spreads out wildly, while PPO keeps ratios tight (yet notice a few samples still drift past $1 \\pm \\varepsilon$, since clipping slows drift rather than forbidding it).",
            },
            {
                "id": "m4_s5",
                "kind": "code",
                "challenge_id": "m4_clip",
                "title": "Clipped surrogate & zero-grad check",
                "story": "Your surrogate should return `[0.7, 1.2, -0.8, -1.3]` on `r = [0.7, 1.3, 0.7, 1.3]` with `A = [+1, +1, -1, -1]`, with exact zero gradient on indices 1 and 2.",
                "prompt_md": "Implement `toy_clipped_surrogate(new_logp, old_logp, advantages, eps=0.2)` returning `(ratio, per_sample_surrogate)`.",
                "starter_code": (
                    "import torch\n\n"
                    "def toy_clipped_surrogate(\n"
                    "    new_logp: torch.Tensor,\n"
                    "    old_logp: torch.Tensor,\n"
                    "    advantages: torch.Tensor,\n"
                    "    eps: float = 0.2,\n"
                    ") -> tuple[torch.Tensor, torch.Tensor]:\n"
                    "    # Write 3-4 lines here\n"
                    "    raise NotImplementedError\n"
                ),
                "hints": [
                    ("Guiding question", "You only have log-probabilities. How can you get the ratio $\\pi_{new} / \\pi_{old}$ without dividing two tiny probabilities?"),
                    ("Hint", "PPO compares two candidate objectives per sample: the plain ratio-weighted advantage, and the same thing with the ratio clamped to $[1-\\varepsilon, 1+\\varepsilon]$. It keeps the more pessimistic (smaller) one, element-wise."),
                    ("Pseudocode", "ratio = exp(difference of log-probs)\nunclipped = ratio * A\nclipped = clamp(ratio to [1 - eps, 1 + eps]) * A\nsurrogate = element-wise minimum of the two\nreturn ratio, surrogate"),
                ],
                "sources": [
                    _src("cleanrl", "Reference implementation of the clipped policy loss."),
                ],
            },
            {
                "id": "m4_s5b",
                "kind": "story_concept",
                "title": "Three loss terms, three signs",
                "story": "An optimizer like Adam only knows how to make one single scalar smaller. PPO packs three distinct goals into that number, so every sign has to point the right way.",
                "body_md": (
                    "Because Adam **minimizes**, anything we want to grow enters with a minus sign:\n"
                    "$$L_{\\text{total}} = -L^{\\text{CLIP}} + c_1 L_V - c_2 H(\\pi_\\theta)$$\n"
                    "- The clipped surrogate $L^{\\text{CLIP}}$ should go **up**, so it gets a minus.\n"
                    "- The value error $L_V = \\tfrac{1}{2}\\,\\mathbb{E}\\big[(V_\\phi(s) - \\text{returns})^2\\big]$ should go **down**, so it gets $+c_1$ (commonly $0.5$).\n"
                    "- Entropy $H(\\pi_\\theta)$ should stay healthy so the agent keeps exploring, so it gets $-c_2$ (commonly $0.01$).\n\n"
                    "Production PPO loops add a few practical habits: normalizing advantages per minibatch so scales stay steady, clipping global gradient norms (often to $0.5$) before `optimizer.step()`, and orthogonal initialization with a tiny actor head gain ($0.01$) so early policies start near uniform. "
                    "Value clipping, learning-rate annealing, and KL early stopping are optional extras; plain MSE for $L_V$ is a solid default."
                ),
                "beats": [
                    {
                        "md": (
                            "Because Adam **minimizes**, anything we want to grow enters with a minus sign: "
                            "$$L_{\\text{total}} = -L^{\\text{CLIP}} + c_1 L_V - c_2 H(\\pi_\\theta)$$ "
                            "We maximize the surrogate ($-L^{\\text{CLIP}}$), minimize squared critic error $L_V = \\tfrac{1}{2}\\mathbb{E}[(V_\\phi(s)-\\text{returns})^2]$ ($+c_1 \\approx 0.5$), and preserve exploration entropy ($-c_2 \\approx 0.01$)."
                        ),
                    },
                    {
                        "md": (
                            "Standard PPO loops add three stability habits around that loss: normalizing advantages per minibatch so update scales stay steady, clipping global gradient norms (often at $0.5$) before `optimizer.step()`, and using orthogonal initialization with a small actor head gain ($0.01$) so early policies start near uniform."
                        ),
                    },
                    {
                        "check": {
                            "prompt": "Suppose you accidentally write $+ c_2 H(\\pi_\\theta)$ instead of $- c_2 H(\\pi_\\theta)$ in a minimized loss. What will Adam do?",
                            "options": [
                                "Push entropy up, so the agent explores even more widely",
                                "Push entropy toward zero, so the policy collapses too early",
                            ],
                            "correct": 1,
                            "feedback": [
                                "Watch the sign: minimizing $+H$ drives entropy down instead of keeping it up.",
                                "Exactly. Minimizing positive entropy actively punishes exploration, causing premature collapse without throwing a single error.",
                            ],
                        },
                    },
                    {
                        "callout": {
                            "kind": "warning",
                            "title": "Optional knobs vs. silent sign bugs",
                            "body": (
                                "Value clipping, learning-rate annealing, and KL early stopping are optional tools (plain MSE is a great starting point for $L_V$). "
                                "A flipped sign in $L_{\\text{total}}$, though, never crashes: it just trains your critic to be wrong or collapses your policy silently."
                            ),
                        },
                    },
                ],
                "callouts": [
                    {
                        "kind": "warning",
                        "title": "A flipped sign never crashes",
                        "body": "Flip the entropy sign and the policy collapses onto one move far too early. Flip the value sign and the critic learns to be wrong on purpose. Both run without an error message, which is why the next exercise tests every sign.",
                    },
                ],
                "sources": [
                    _src("ppo37", "Initialization gains, advantage normalization, value clipping and annealing."),
                    _src("cleanrl", "Reference combined loss with clip_coef, vf_coef and ent_coef."),
                ],
            },
            {
                "id": "m4_s6",
                "kind": "code",
                "challenge_id": "m4_loss",
                "title": "Combined loss signs",
                "story": "Now wire up the combined PPO loss. The automated checks verify all three signs: `-L_clip`, `+c1*L_V`, and `-c2*H`.",
                "prompt_md": "Implement `toy_ppo_total_loss(surrogate, values, returns, entropy, vf_coef=0.5, ent_coef=0.01)` returning `(total_loss, policy_loss, value_loss)` for Adam **minimization**.",
                "starter_code": (
                    "import torch\n\n"
                    "def toy_ppo_total_loss(\n"
                    "    surrogate: torch.Tensor,\n"
                    "    values: torch.Tensor,\n"
                    "    returns: torch.Tensor,\n"
                    "    entropy: torch.Tensor,\n"
                    "    vf_coef: float = 0.5,\n"
                    "    ent_coef: float = 0.01,\n"
                    ") -> tuple[torch.Tensor, torch.Tensor, torch.Tensor]:\n"
                    "    # Write 3-4 lines here\n"
                    "    raise NotImplementedError\n"
                ),
                "hints": [
                    ("Guiding question", "Adam minimizes `total_loss`. Which of the three terms do you want bigger, which smaller, and what sign does that imply for each?"),
                    ("Hint", "The policy term is the negated mean surrogate. The value term is half the mean squared error between predicted values and returns. Entropy is a bonus you want to keep high, scaled by its coefficient."),
                    ("Pseudocode", "policy_loss = minus the mean surrogate\nvalue_loss = half the mean squared error between values and returns\ntotal = policy_loss + (value coefficient * value_loss) with the entropy bonus subtracted, scaled by its coefficient\nreturn total, policy_loss, value_loss"),
                ],
            },
            {
                "id": "m4_s6b",
                "kind": "story_concept",
                "title": "Reading PPO's vital signs",
                "story": "An RL script can burn compute and print smooth numbers while learning nothing at all. Four dashboard metrics tell you right away whether the machinery is healthy.",
                "body_md": (
                    "Four logged numbers tell you most of what you need (treat these ranges as practical rules of thumb, not rigid laws):\n\n"
                    "- **`approx_kl`** tracks how far one iteration moved the policy. Around $0.01$ to $0.02$ is typical; exact $0$ means nothing is updating, while values above $0.05$ suggest the learning rate or epoch count is too high.\n"
                    "- **`clip_fraction`** is the share of samples whose ratio left $[1-\\varepsilon, 1+\\varepsilon]$. Roughly $0.05$ to $0.3$ is typical; at $0$, clipping never engages.\n"
                    "- **`explained_variance`** measures how well $V(s)$ explains return variance ($1$ means the errors have zero variance relative to returns, though a constant offset can remain; $0$ equals guessing the mean; negative is worse than a constant) and should climb during training.\n"
                    "- **Entropy** should fall slowly; a sudden crash toward $0$ signals premature policy collapse.\n\n"
                    "None of these numbers equals win rate. They verify that the optimization machinery works, and you will implement the first three next."
                ),
                "beats": [
                    {
                        "md": (
                            "Two metrics track how hard each update moves the policy. "
                            "**`approx_kl`** measures policy shift per iteration (around $0.01$ to $0.02$ is typical; $0$ means nothing is changing, above $0.05$ hints at excessive learning rate or epochs). "
                            "**`clip_fraction`** tracks how many ratios left $[1-\\varepsilon, 1+\\varepsilon]$ (roughly $0.05$ to $0.3$)."
                        ),
                    },
                    {
                        "md": (
                            "Two more metrics watch the critic and exploration. "
                            "**`explained_variance`** checks how well $V(s)$ tracks returns ($1$ means errors have zero variance, though a constant offset can remain; $0$ matches guessing the mean; negative is worse) and should climb. "
                            "**Entropy** should drop gradually rather than crashing to $0$."
                        ),
                    },
                    {
                        "check": {
                            "prompt": "Your training log prints approx_kl = 0.0000 and clip_fraction = 0.0000 across all four epochs. What does that signal?",
                            "options": [
                                "A strong red flag: check whether old_logp == new_logp",
                                "Ultra-stable learning that has already converged to the optimum",
                            ],
                            "correct": 0,
                            "feedback": [
                                "Spot on. Rounded zeros on every epoch are a strong red flag that `new_logp` and `old_logp` are not diverging, so check whether `old_logp == new_logp`, often a rollout log-prob bug.",
                                "Zero KL means the ratio is stuck at 1.0 everywhere, which is a classic red flag rather than stability.",
                            ],
                        },
                    },
                    {
                        "callout": {
                            "kind": "misconception",
                            "title": "Healthy vital signs are not win rate",
                            "body": (
                                "Clean KL, clip fraction, explained variance, and entropy confirm that your optimization machinery is alive. "
                                "They say nothing on their own about whether the agent actually plays well yet, so always track real game outcomes separately."
                            ),
                        },
                    },
                    {
                        "check": {
                            "prompt": "The PPO update metrics look steady. Which measurement tells you how often the agent actually wins?",
                            "options": [
                                "The clip fraction on a fresh training batch",
                                "The explained variance on a fresh training batch",
                                "The win rate on held-out evaluation games",
                            ],
                            "correct": 2,
                            "feedback": [
                                "Clip fraction describes policy updates. It never records a win or loss.",
                                "Explained variance compares value estimates with returns. It does not give the share of games won.",
                                "Yes. Record wins in separate evaluation games and divide by the number of games.",
                            ],
                        },
                    },
                ],
                "sources": [
                    _src("ppo37", "Which diagnostics to log and how approx_kl is computed."),
                    _src("jones", "Reading RL training curves for bugs."),
                ],
            },
            {
                "id": "m4_s7",
                "kind": "code",
                "challenge_id": "m4_diag",
                "title": "PPO diagnostics: KL, clip fraction, EV",
                "story": "Implement three PPO health metrics: Schulman's `approx_kl` $= \\text{mean}((r-1)-d)$, `clip_fraction`, and `explained_variance` $= 1 - \\text{Var}(y-\\hat{y})/\\text{Var}(y)$.",
                "prompt_md": "Implement `toy_ppo_diagnostics(new_logp, old_logp, values, returns, eps=0.2)` returning a dict with float keys `'approx_kl'`, `'clip_fraction'` and `'explained_variance'`.",
                "starter_code": (
                    "import torch\n\n"
                    "def toy_ppo_diagnostics(\n"
                    "    new_logp: torch.Tensor,\n"
                    "    old_logp: torch.Tensor,\n"
                    "    values: torch.Tensor,\n"
                    "    returns: torch.Tensor,\n"
                    "    eps: float = 0.2,\n"
                    ") -> dict[str, float]:\n"
                    "    # Write 6-8 lines here\n"
                    "    raise NotImplementedError\n"
                ),
                "hints": [
                    ("Guiding question", "If the policy hasn't changed at all, what should each metric read? What if the critic predicts the returns perfectly, or predicts a constant?"),
                    ("Hint", "The two policy metrics start from the log-ratio $d = \\log\\pi_{new} - \\log\\pi_{old}$ and the ratio $r = e^d$; `clip_fraction` asks what share of samples have a ratio further than $\\varepsilon$ from 1. Explained variance ignores log-probs entirely: it uses only `values` $\\hat{y}$ and `returns` $y$, via $1 - \\mathrm{Var}(y - \\hat{y}) / \\mathrm{Var}(y)$. Decide what to return when $\\mathrm{Var}(y) = 0$."),
                    ("Pseudocode", "d = log-ratio; r = exp(d)\napprox_kl = mean of ((r - 1) - d)\nclip_fraction = share of samples with |r - 1| > eps\nev = 1 - var(returns - values) / var(returns)   (population variance; guard against var = 0)\nreturn the three as Python floats"),
                ],
                "sources": [
                    _src("cleanrl", "Reference approx_kl, clipfrac and explained_variance."),
                ],
            },
            {
                "id": "m4_s8",
                "kind": "live_lab",
                "lab_type": "ppo_bug_lab",
                "title": "Diagnosing 4 silent PPO bugs",
                "story": "Each scenario plants a real PPO bug that throws zero exceptions while stalling training. Compare the healthy run (green) against the broken run (red).",
                "body_md": "Inspect each scenario (`bug_same_logp`, `bug_no_mask_recompute`, `bug_flipped_entropy`, `bug_zero_trunc_bootstrap`) and note which vital sign exposes the bug first.",
                "sources": [
                    _src("jones", "Silent RL bugs and how to localize them."),
                ],
            },
            {
                "id": "m4_s9",
                "kind": "mcq",
                "card_id": "M4-8",
                "title": "Diagnostic check: flat KL & clip fraction",
                "question": "Across four PPO epochs, both approx_kl and clip_fraction print 0.0000. Which bug makes every ratio equal 1?",
                "options": [
                    "Both terms read live log probabilities",
                    "Each term reads different saved actions",
                    "Only one term uses legal masks",
                ],
                "correct_index": 0,
                "explanations": [
                    "Right. Two versions of this bug print identical zeros: if both sides stay live with gradients, `new_logp - new_logp == 0` kills the actor gradient completely; if the denominator is recomputed live and detached each step, the ratio resets to 1 every time so clipping never engages. Either way, check where `old_log_probs` come from.",
                    "What matters is the log-probs, not the action IDs themselves: reading different saved actions makes `new_logp` and `old_logp` differ, and any difference sends ratios away from 1 and KL above 0.",
                    "Again, look at the log-probs: a mask mismatch makes `new_logp` differ from (smaller than) `old_logp` whenever an illegal action had positive unmasked probability, so ratios fall below 1 and KL turns positive.",
                ],
            },
            {
                "id": "m4_s10",
                "kind": "debrief",
                "title": "PPO Deep Dive debrief",
                "story": "You have verified every equation, loss sign, and vital sign behind PPO. Three units remain: Unit 7 (Rewards & Evaluation) covers honest reward design and fair tests, Unit 8 (Deep RL Beyond PPO) maps what came after, and Unit 9 (Scaling & Self-Play Capstone) takes Monopoly to more players.",
                "obsidian_prompt": _DEBRIEF_PROMPT,
                "obsidian_concepts": [
                    "PPO importance ratio",
                    "Asymmetric clipped surrogate",
                    "Multi-epoch rollout reuse",
                    "PPO loss terms and signs",
                    "Gradient-norm clipping",
                    "PPO training diagnostics",
                ],
                "bet_step_id": "m4_bet",
                "bet_answer": "Yes",
                "bet_reveal_md": (
                    "**Yes.** Clipping only flattens the gradient on a single sample once its ratio crosses $1 + \\varepsilon$ in the helpful direction. "
                    "Other samples in the minibatch, the entropy bonus, and critic updates flowing through shared weights can still nudge that move's probability more than $20\\%$ higher. "
                    "Clipping acts like a speed bump rather than a brick wall, which is why we monitor `approx_kl` and `clip_fraction`."
                ),
                "sources": [
                    _src("ppo", "Review of the PPO objective."),
                    _src("ppo37", "Review of implementation details."),
                    _src("cleanrl", "A full single-file PPO to read end to end."),
                ],
            },
        ],
    },
    # =========================================================================
    # UNIT 7: Rewards & Evaluation
    # =========================================================================
    {
        "id": "M5",
        "chapter": "Rewards & Evaluation",
        "subtitle": "Shaping and fair tests",
        "street": "Schlossallee",
        "color": "#0D9488",
        "color_lip": "#0F766E",
        "est_minutes": 15,
        "story_hook": "A clean PPO loop is only as trustworthy as its rewards and benchmarks. We protect against reward hacking with potential-based shaping and measure real strength honestly in a 2-player tournament.",
        "lessons": [
            {
                "id": "m5_l1",
                "title": "Reward shaping without hacking",
                "kind": "interactive",
                "est_minutes": 5,
                "step_ids": ["m5_bet", "m5_s1", "m5_s1b", "m5_s2"],
            },
            {
                "id": "m5_l2",
                "title": "Fair evaluation: seats & intervals",
                "kind": "interactive",
                "est_minutes": 5,
                "step_ids": ["m5_s2b", "m5_s2c", "m5_s3"],
            },
            {
                "id": "m5_l3",
                "title": "The debugging ladder & evaluation check",
                "kind": "review",
                "est_minutes": 5,
                "step_ids": ["m5_s4", "m5_s5"],
            },
        ],
        "steps": [
            {
                "id": "m5_bet",
                "kind": "bet",
                "title": "Paying for good habits",
                "prompt": "Suppose a coach wants players to save money for big purchases, so the coach pays a small cash bonus every single turn a player keeps money in the bank. Could that helpful bonus actually teach a player to lose games on purpose?",
                "options": _BET_OPTIONS,
                "ack": "Hold that thought. We're about to see how easily a well-meaning bonus can backfire.",
            },
            {
                "id": "m5_s1",
                "kind": "story_concept",
                "title": "Reward ladder & reward hacking",
                "story": "Pay a student $5 per page written and you will get ten pages of fluff. RL agents exploit sloppy rewards with the exact same enthusiasm.",
                "body_md": (
                    "Every RL designer climbs a three-rung reward ladder:\n\n"
                    "1. **Sparse terminal reward** ($+1$ win, $-1$ loss). Completely honest, yet slow to learn from because feedback arrives so late.\n"
                    "2. **Naive dense bonuses**, like paying a small bonus every turn you hold cash. Easy to code, yet they invite **reward hacking**, where the agent farms bonuses instead of winning.\n"
                    "3. **Potential-based shaping** (Ng, Harada, and Russell, 1999). Pick a state potential $\\Phi(s)$, such as net worth, and add $F(s, s') = \\gamma \\Phi(s') - \\Phi(s)$ to each step.\n\n"
                    "Why does potential-based shaping stay honest? Summed across an episode, every middle term cancels out:\n"
                    "$$\\sum_{t=0}^{T-1} \\gamma^t F(s_t, s_{t+1}) = \\gamma^T \\Phi(s_T) - \\Phi(s_0)$$\n"
                    "With $\\Phi(s_{\\text{terminal}}) = 0$ at true game over, every complete strategy shifts by the exact same constant $-\\Phi(s_0)$, so the optimal strategy stays optimal.\n\n"
                    "This guarantee requires three conditions: $\\Phi$ depends only on the state and stays fixed during training, $F$ uses the exact same $\\gamma$ as the agent, and every true terminal state uses $\\Phi = 0$. "
                    "At a training timeout (truncation), keep $\\Phi(s_{\\text{final}})$ and bootstrap normally instead of zeroing it."
                ),
                "beats": [
                    {
                        "md": (
                            "Unit 7 sits right after the PPO engine on our RL map, which now runs from rollouts and GAE to clipped updates and vital signs. "
                            "Here we build the outer guardrails that make real projects succeed: honest **rewards** and trustworthy **evaluation**."
                        ),
                    },
                    {
                        "md": (
                            "Every RL designer faces a trade-off. **Sparse terminal rewards** ($+1$ win, $-1$ loss) are completely honest, yet slow because feedback arrives so late. "
                            "Adding **naive dense bonuses** (like points every turn you hold cash) gives faster feedback, yet invites **reward hacking**, where the agent farms bonuses and loses."
                        ),
                    },
                    {
                        "md": (
                            "Can you get dense step-by-step feedback without distorting the winning strategy? "
                            "Yes, with **potential-based shaping** (Ng, Harada, and Russell, 1999). "
                            "Pick a state score $\\Phi(s)$, such as net worth in Monopoly, and add $F(s, s') = \\gamma \\Phi(s') - \\Phi(s)$ to every step."
                        ),
                    },
                    {
                        "title": "Why shaping terms cancel",
                        "md": (
                            "Sum those shaping bonuses across a full episode and every middle term cancels cleanly: "
                            "$$\\sum_{t=0}^{T-1} \\gamma^t F(s_t, s_{t+1}) = \\gamma^T \\Phi(s_T) - \\Phi(s_0)$$ "
                            "With $\\Phi(s_{\\text{terminal}}) = 0$ at real game over, every strategy shifts by the same constant $-\\Phi(s_0)$, preserving the best plan."
                        ),
                    },
                    {
                        "check": {
                            "prompt": "When a training episode hits a max_steps timeout (truncation), should you set its final potential $\\Phi(s_{\\text{final}})$ to 0?",
                            "options": [
                                "Yes, treat every end of recording exactly like a true game over",
                                "No, keep $\\Phi(s_{\\text{final}})$ so the timeout adds no fake bonus",
                            ],
                            "correct": 1,
                            "feedback": [
                                "Careful: zeroing $\\Phi$ at an arbitrary timer cutoff hands the agent a fake drop or jump based on when recording stopped.",
                                "Exactly right. Only true terminal states get $\\Phi = 0$; at a timeout you keep $\\Phi(s_{\\text{final}})$ and bootstrap normally.",
                            ],
                        },
                    },
                    {
                        "callout": {
                            "kind": "warning",
                            "title": "Three rules for honest potential shaping",
                            "body": (
                                "Ng et al.'s policy-invariance theorem holds only when $\\Phi(s)$ depends solely on the state (staying fixed during training), "
                                "$F$ uses the exact same $\\gamma$ as the agent, and every true terminal state uses the same terminal potential ($\\Phi = 0$)."
                            ),
                        },
                    },
                ],
                "sources": [
                    _src("ng99", "Proof that potential-based shaping preserves optimal policies, and its conditions."),
                ],
            },
            {
                "id": "m5_s1b",
                "kind": "viz",
                "viz_type": "reward_shaping",
                "title": "Watch shaping flip the plan",
                "page_titles": ["Two bonuses to compare"],
                "story": "Compare two five-step plans: buy a street and win, or hoard your cash and lose. Switch the reward scheme and see which plan the agent prefers.",
                "body_md": (
                    "**Naive cash bonus** pays $c$ on every step where you hold at least 8 cash. Push $c$ upward and the hoarding plan overtakes the winning plan, even though it loses the game.\n\n"
                    "**Potential shaping** uses $\\Phi(s) = k \\cdot \\text{net worth} / 10$ and adds $F = \\gamma\\Phi(s') - \\Phi(s)$. "
                    "Drag $k$ as high as you like: the shaping terms sum to the exact same $-\\Phi(s_0)$ on both plans, so the winning plan always stays on top."
                ),
            },
            {
                "id": "m5_s2",
                "kind": "poe",
                "gate_id": "M5-POE-hack",
                "title": "Sparse vs. hoard vs. potential shaping",
                "prompt": "We train 3 PPO agents on 2-player Rent Race (a tiny 6-tile Monopoly arena) using `sparse`, `naive_hoard` (+0.85/step when cash ≥ 8) and `potential_nw` (potential-based net worth). Which one can post the highest training reward curve while still winning fewer real games?",
                "reveal_md": "`naive_hoard` can post the highest shaped training return while winning fewer real games than `sparse`. Run the upcoming lab to see the gap on your seeds. Because the three setups use different reward scales, you can never compare shaped returns directly: always judge agents by seat-swapped win rate with confidence intervals against fixed bots.",
            },
            {
                "id": "m5_s2b",
                "kind": "story_concept",
                "title": "Fair tests: seats, samples and self-play",
                "story": "Your trained agent wins 58 of 100 test games. Before celebrating, ask who moved first and how much coin-flip luck fits into 100 games.",
                "body_md": (
                    "Three evaluation traps show up in almost every game-playing RL project.\n\n"
                    "**Seat advantage.** In turn-based games, moving first is often a head start (in Monopoly, seat 0 reaches unowned streets first). "
                    "If your agent always sits in seat 0, part of its win rate belongs to the chair. Play every matchup equally often from both seats and average: that balances seat exposure so the seat edge favors neither bot, even though individual games still feel it.\n\n"
                    "**Small samples.** Win rates are noisy coin-flip estimates. With $n$ games and win rate $\\hat{p}$, the Wald standard error is $\\sqrt{\\hat{p}(1 - \\hat{p}) / n}$, giving a rough 95% interval of $\\hat{p} \\pm 1.96 \\cdot \\text{SE}$. "
                    "Near $50\\%$ with 100 games, that margin is $\\pm 10$ percentage points, so 58/100 proves nothing yet. "
                    "For serious reports, use Wilson intervals and stratified bootstrapping across multiple independent training seeds (Agarwal et al., 2021).\n\n"
                    "**Self-play mirrors.** In a 2-player game with balanced seats and decisive outcomes (no draws), an agent playing a copy of itself splits roughly $50\\%$ by symmetry no matter how strong both copies get. "
                    "Always benchmark against **fixed** opponents (a random legal-move bot, a greedy buyer bot, a cautious buyer bot) and frozen older checkpoints."
                ),
                "beats": [
                    {
                        "md": (
                            "In almost any turn-based game, moving first gives a head start (in Monopoly, seat 0 reaches unowned streets first). "
                            "If your agent always sits in seat 0, part of its win rate belongs to the chair, not the policy. "
                            "Evaluating every matchup equally often from both seats and averaging balances seat exposure, so the chair's edge no longer favors either bot."
                        ),
                    },
                    {
                        "check": {
                            "prompt": "Why do fair board-game benchmarks evaluate every matchup equally from Seat 0 and Seat 1?",
                            "options": [
                                "To balance first-mover exposure evenly across both agents",
                                "To double the batch size during PPO gradient updates",
                            ],
                            "correct": 0,
                            "feedback": [
                                "Right. Swapped seats balance seat exposure: the turn-order edge still exists in each game, but it no longer favors either agent in the average.",
                                "Seat swapping happens during held-out evaluation to balance first-player exposure, not to change training batches.",
                            ],
                        },
                    },
                    {
                        "title": "How noisy is a win rate?",
                        "md": (
                            "Win rates are noisy coin-flip estimates. Over $n$ games with win rate $\\hat{p}$, a quick 95% confidence interval is $\\hat{p} \\pm 1.96\\sqrt{\\hat{p}(1-\\hat{p})/n}$. "
                            "Near $50\\%$ across 100 games, that margin is $\\pm 10$ points, so 58/100 proves nothing yet! "
                            "For serious reports, use Wilson intervals and multi-seed bootstrapping."
                        ),
                    },
                    {
                        "md": (
                            "Finally, never judge progress by win rate against yourself. "
                            "In a 2-player game with balanced seats and decisive outcomes, an agent playing a copy of itself wins roughly $50\\%$ by symmetry, however strong both copies become. "
                            "Always benchmark against **fixed** opponents (a random legal-move bot, a greedy buyer bot, a cautious buyer bot) and older checkpoints."
                        ),
                    },
                    {
                        "check": {
                            "prompt": "Your self-play agent's win rate against itself stays stuck at 50% for ten hours. Does that mean training failed?",
                            "options": [
                                "Not necessarily: with balanced seats, equal copies split about 50/50",
                                "Yes, a truly learning agent should climb steadily toward 100%",
                            ],
                            "correct": 0,
                            "feedback": [
                                "Spot on. With balanced seats and decisive games, 2-player self-play win rate hovers near 50% by design; fixed opponents and older checkpoints show whether skill is truly rising.",
                                "Think about symmetry: when you play your exact twin, both players improve together and still split about half the games.",
                            ],
                        },
                    },
                ],
                "sources": [
                    _src("precipice", "Interval estimates over seeds instead of point estimates."),
                    _src("monopoly_eval", "Evaluating Monopoly agents against fixed baseline bots."),
                ],
            },
            {
                "id": "m5_s2c",
                "kind": "numeric",
                "card_id": "M5-5",
                "title": "How wide is the interval?",
                "question": "Your bot wins 120 of 200 seat-swapped games against a greedy buyer bot. Using the normal approximation, what is the half-width $1.96 \\cdot \\sqrt{\\hat{p}(1-\\hat{p})/n}$ of the 95% confidence interval?",
                "expected": 0.068,
                "tol": 0.003,
                "explanation": "$\\hat{p} = 0.6$ and $\\text{SE} = \\sqrt{0.6 \\cdot 0.4 / 200} \\approx 0.0346$, giving a half-width of $1.96 \\cdot 0.0346 \\approx 0.068$. The interval runs roughly from $0.53$ to $0.67$, staying above $0.50$ so the edge is likely real for this checkpoint (whereas 50 games at 60% would span $\\pm 0.14$ and prove nothing).",
                "hints": [
                    ("Guiding question", "What is $\\hat{p}$ here?"),
                    ("Formula", "$\\text{SE} = \\sqrt{\\hat{p}(1-\\hat{p})/n}$, then multiply by $1.96$."),
                ],
            },
            {
                "id": "m5_s3",
                "kind": "live_lab",
                "lab_type": "rent_race",
                "title": "2-player Rent Race tournament",
                "story": "Train PPO on 2-player Rent Race under all three reward setups, then evaluate on held-out games with swapped seats against a random legal-move bot, a greedy buyer bot, and a cautious buyer bot.",
                "body_md": "Compare the seat 0 and seat 1 win rates, and inspect which confidence intervals overlap. That evidence explains why reliable evaluation suites require seat swaps and 95% intervals.",
                "sources": [
                    _src("precipice", "Why single-seed comparisons mislead."),
                ],
            },
            {
                "id": "m5_s4",
                "kind": "mcq",
                "card_id": "M5-3",
                "title": "The probe debugging ladder",
                "question": "Probes 1 and 2 pass, but Probe 3 (two-step discounted reward) predicts the wrong value on step 0. What should you check first?",
                "options": [
                    "Compare learned values across both observations",
                    "Trace discounted targets across both steps",
                    "Compare action probabilities across both observations",
                ],
                "correct_index": 1,
                "explanations": [
                    "The wrong value on step 0 is the symptom you already saw; comparing values again won't pinpoint where the target drifted.",
                    "Right. Print the target for step 0 and step 1 by hand and compare with $V(s_0) = \\gamma$. That immediately narrows the bug down to discounting, transition alignment, terminal flags, or forced-step folding.",
                    "Probe 3 has only a single action, so action probabilities cannot explain a value error. Probes 4 and 5 isolate the actor.",
                ],
            },
            {
                "id": "m5_s5",
                "kind": "debrief",
                "title": "Rewards & Evaluation debrief",
                "story": "You have completed the core PPO stack, from the trial-and-error loop through GAE and clipped updates to honest evaluation. Unit 8 looks beyond PPO at DQN, SAC, offline RL, and RLHF, and Unit 9 scales Monopoly to self-play as the capstone.",
                "obsidian_prompt": _DEBRIEF_PROMPT,
                "obsidian_concepts": [
                    "Reward hacking",
                    "Potential-based reward shaping",
                    "Seat-swapped evaluation",
                    "Confidence intervals for win rate",
                    "Probe-environment debugging ladder",
                ],
                "bet_step_id": "m5_bet",
                "bet_answer": "Yes",
                "bet_reveal_md": (
                    "**Yes.** A naive cash bonus pays out every single turn a player hoards money. Over a long game those turn-by-turn payments pile up faster than the win reward at the end, so a player can score more points by stalling and losing than by investing and winning. "
                    "Potential-based shaping $\\gamma\\Phi(s') - \\Phi(s)$ fixes this because its step bonuses telescope to the exact same constant $-\\Phi(s_0)$ on every complete game."
                ),
                "sources": [
                    _src("ng99", "Review of potential-based shaping."),
                    _src("precipice", "Review of honest evaluation."),
                    _src("jones", "Review of the probe ladder."),
                ],
            },
        ],
    },
    # =========================================================================
    # UNIT 8: Evolution to Deep RL & Beyond PPO
    # =========================================================================
    {
        "id": "M7",
        "chapter": "Deep RL Evolution & Beyond PPO",
        "subtitle": "From Deadly Triad to GRPO",
        "street": "Kurfürstendamm",
        "color": "#EC4899",
        "color_lip": "#BE185D",
        "est_minutes": 21,
        "story_hook": "How did tabular RL survive the leap to Monopoly-scale neural networks, and what lies beyond PPO? We trace the Deadly Triad, DQN and TRPO/PPO, continuous and world-model methods (SAC, TD3, MuZero), Offline RL, and RLHF/DPO/GRPO.",
        "lessons": [
            {
                "id": "m7_l1",
                "title": "Why Tables Break & The Deadly Triad",
                "kind": "concept",
                "est_minutes": 5,
                "step_ids": ["m7_bet", "m7_s1", "m7_s1b", "m7_s1c"],
            },
            {
                "id": "m7_l2",
                "title": "Taming Both Branches: DQN & Trust Regions",
                "kind": "concept",
                "est_minutes": 5,
                "step_ids": ["m7_s2", "m7_s2b"],
            },
            {
                "id": "m7_l3",
                "title": "Beyond PPO I: SAC, TD3, MuZero & Offline RL",
                "kind": "concept",
                "est_minutes": 5,
                "step_ids": ["m7_s3", "m7_s3b"],
            },
            {
                "id": "m7_l4",
                "title": "Beyond PPO II: RLHF, DPO & GRPO",
                "kind": "review",
                "est_minutes": 6,
                "step_ids": ["m7_s4", "m7_s4b", "m7_s4c", "m7_s4d", "m7_s5"],
            },
        ],
        "steps": [
            {
                "id": "m7_bet",
                "kind": "bet",
                "title": "Chasing your neighbor's rumor",
                "prompt": "You price two empty lots, a small one and a big one, with one shared rule of thumb: a single price-per-square-meter number. You keep correcting the small lot's guess toward a slightly discounted copy of the big lot's guess, which uses that same number, and you almost never re-check the big lot against a real sale. Could your guesses spiral upward forever, even though no real sale ever happens?",
                "options": _BET_OPTIONS,
                "ack": "Hold onto that intuition. In Sutton and Barto Chapter 11, that exact feedback loop has a famous name.",
            },
            {
                "id": "m7_s1",
                "kind": "story_concept",
                "title": "Function Approximation & The Deadly Triad",
                "story": "A Monopoly board has more reachable states than a lookup table could ever store. Replacing tables with shared weights solves memory, yet introduces a famous instability.",
                "body_md": (
                    "In tabular RL, changing $V(s_1)$ never touches $V(s_2)$. Once you replace the table with a **parameterized function** $\\hat{v}(s; w)$ (a linear dot product or neural net), updating $w$ for one state shifts estimates for many other states too.\n\n"
                    "When you train **on-policy** with linear semi-gradient TD, updates stay bounded because the state distribution matches the target policy. "
                    "Danger strikes only when three ingredients combine into Sutton and Barto's **Deadly Triad**:\n\n"
                    "1. **Function approximation** (shared weights generalize across states),\n"
                    "2. **Bootstrapping** (updating toward your own moving estimate), and\n"
                    "3. **Off-policy training** (updating states under a target distribution different from the data you actually sampled).\n\n"
                    "Put all three together and semi-gradient TD no longer minimizes a fixed objective: repeated updates can amplify $w$ without bound even when every reward is zero!"
                ),
                "beats": [
                    {
                        "md": (
                            "Unit 8 joins Unit 3's lookup tables to Unit 6's PPO on our RL map. A table update leaves every other entry alone, but Monopoly needs a shared **function approximator** $\\hat{v}(s; w)$ that generalizes across boards. "
                            "Next we meet the Deadly Triad, DQN, trust regions, and the post-PPO frontier."
                        ),
                    },
                    {
                        "md": (
                            "Wait: why didn't linear semi-gradient TD explode right away? "
                            "Because **on-policy** semi-gradient TD visits states in exact proportion to the policy it evaluates, keeping updates bounded and convergent under standard step sizes."
                        ),
                    },
                    {
                        "md": (
                            "Instability can erupt when three ingredients meet at once, forming Sutton and Barto's **Deadly Triad**: "
                            "**function approximation** + **bootstrapping** + **off-policy training**. "
                            "Together, updating state A can push up state B, which can pull state A even higher on the next sweep, so the weights can diverge (it is a risk, not a certainty)."
                        ),
                    },
                    {
                        "check": {
                            "prompt": "Which change removes the Deadly Triad immediately?",
                            "options": [
                                "Using full Monte Carlo returns instead of bootstrapping (or switching to on-policy sampling)",
                                "Making the neural network wider with extra hidden layers",
                            ],
                            "correct": 0,
                            "feedback": [
                                "Right. Removing any one of the three triad ingredients (function approx, bootstrapping, or off-policy) eliminates that classic divergence mechanism.",
                                "A wider network actually increases capacity for shared weight coupling and does not break the triad.",
                            ],
                        },
                    },
                ],
                "sources": [
                    _src("sutton", "Chapters 9–11: On-Policy Prediction with Approximation and The Deadly Triad (Section 11.3)."),
                ],
            },
            {
                "id": "m7_s1b",
                "kind": "poe",
                "gate_id": "M7-POE-triad",
                "title": "On-policy control vs. repeated off-policy divergence",
                "prompt": "Both setups use the **same 2-state chain** (`s1 -> s2 -> terminal`, `phi(s1)=1, phi(s2)=2, r=0, gamma=0.99`) starting at `w = 10` (`alpha = 0.1`). Setup A runs **on-policy** updates across the chain (`s1 -> s2` and `s2 -> terminal` visited in equal proportion). Setup B is the extreme **off-policy** case: every one of its 50 updates uses the repeated `s1 -> s2` transition, and `s2 -> terminal` gets zero weight. After 50 iterations (in A, one iteration applies both transitions once), what happens to `w` in Setup A vs. Setup B?",
                "reveal_md": "On the exact same chain, **Setup A** stays bounded and pulls `w` cleanly toward `0`: applying `s1 -> s2` (`w_mid = 1.098w`) then `s2 -> terminal` (`w_new = 0.6 * w_mid`) sequentially contracts to `0.6588w` per pair (or `0.698w` as a summed batch step). After 50 pairs that is about `10 * 0.6588^50`, roughly `9e-9`. **Setup B** updates only on `s1 -> s2`, where target `0.99 * 2w = 1.98w > w`, so each update multiplies `w` by exactly `1.098` (`10 -> 10.98 -> 12.06 -> ...`), reaching `10 * 1.098^50`, about `1072`, despite zero reward, and it keeps growing without bound.",
            },
            {
                "id": "m7_s1c",
                "kind": "numeric",
                "card_id": "M7-1",
                "title": "One step inside a Deadly-Triad spiral",
                "question": "In Setup B above (`phi(s1)=1, phi(s2)=2, r=0, gamma=0.99, alpha=0.1`), start at `w = 10.0`. What is `w` after one semi-gradient TD update `w <- w + alpha * (r + gamma * V(s2) - V(s1)) * phi(s1)`?",
                "expected": 10.98,
                "tol": 0.01,
                "explanation": "`V(s1) = 10`, `V(s2) = 20`, so the TD error is `0 + 0.99 * 20 - 10 = +9.8`. Adding `0.1 * 9.8 * 1 = +0.98` sends `w` from `10.0` up to `10.98` (and the next step reaches `12.06`), showing how off-policy bootstrapping with shared weights can diverge.",
                "hints": [
                    ("Guiding question", "What are `V(s1) = w * 1` and `V(s2) = w * 2` when `w = 10`?"),
                    ("Formula", "`w_new = 10 + 0.1 * (0 + 0.99 * 20 - 10) * 1`."),
                ],
            },
            {
                "id": "m7_s2",
                "kind": "story_concept",
                "title": "How Deep RL Tamed Both Branches",
                "story": "Deep RL evolved along two distinct tracks: stabilizing off-policy value networks (DQN) and stabilizing direct policy updates (TRPO to PPO).",
                "body_md": (
                    "**Branch 1: Value-Based Deep RL (DQN -> Double DQN).** Mnih et al. (2015) got Q-networks working on Atari pixels with two practical stabilizers against correlation and Deadly-Triad chasing: an **Experience Replay** buffer that shuffles past transitions into mini-batches, and a **Frozen Target Network** $Q_{\\theta^-}$ copied only every few thousand steps so targets stop moving on every gradient step. "
                    "Shortly after, **Double DQN** (van Hasselt et al., 2016) reduced maximization bias by picking $\\arg\\max_a Q_\\theta(s', a)$ with the live network while evaluating it with $Q_{\\theta^-}$.\n\n"
                    "**Branch 2: Policy-Gradient Trust Regions (REINFORCE -> TRPO -> PPO).** Vanilla policy gradients suffered catastrophic collapses when one large update wrecked the policy and poisoned the next rollout. "
                    "**TRPO** (Schulman et al., 2015) prevented collapse by enforcing an approximate **average-KL** constraint $\\bar{D}_{\\text{KL}}(\\pi_{\\theta_{\\text{old}}} \\parallel \\pi_\\theta) \\le \\delta$ via Fisher-vector products and conjugate gradients. "
                    "**PPO** (2017) kept that trust-region spirit with simple first-order ratio clipping, which is why PPO became the workhorse for board-game agents like this one."
                ),
                "beats": [
                    {
                        "md": (
                            "**Value-based Deep RL** needed two breakthroughs for **DQN** (2015) to stabilize. "
                            "An **Experience Replay** buffer breaks correlation between consecutive frames, while a **Frozen Target Network** $Q_{\\theta^-}$ stops the bootstrap target from moving on every single gradient step."
                        ),
                    },
                    {
                        "md": (
                            "Even with replay and a target network, taking $\\max_a Q_{\\theta^-}(s', a)$ still inherits maximization bias. "
                            "**Double DQN** (2016) reduces that overestimation by choosing $\\arg\\max_a Q_\\theta(s', a)$ with the online net and evaluating it with $Q_{\\theta^-}$."
                        ),
                    },
                    {
                        "md": (
                            "Meanwhile, the **policy-gradient branch** hit a different wall: one oversized gradient step ruins the policy, which then collects terrible rollouts. "
                            "**TRPO** (2015) solved this by constraining the approximate **average KL divergence** between old and new policies using second-order Fisher-vector conjugate gradients."
                        ),
                    },
                    {
                        "title": "PPO swaps the solver for a clip",
                        "md": (
                            "**PPO** (2017) traded TRPO's second-order solver for a first-order clipped objective. "
                            "TRPO's $\\delta$ bounds average KL; PPO's $\\varepsilon$ instead clips each sample's probability ratio to $[1-\\varepsilon, 1+\\varepsilon]$. "
                            "That ratio clip is a speed bump, not a KL guarantee, so `approx_kl` still needs watching."
                        ),
                    },
                    {
                        "check": {
                            "prompt": "Why did TRPO compute Fisher-vector products and conjugate gradients instead of just taking a larger Adam step?",
                            "options": [
                                "To eliminate the need for any rollouts or environment rewards during training",
                                "To limit the average KL change in action probabilities rather than raw weight distance",
                            ],
                            "correct": 1,
                            "feedback": [
                                "TRPO is still an on-policy algorithm that collects fresh environment rollouts every iteration.",
                                "Right. Equal Euclidean steps in parameter space can cause wildly different probability shifts; KL measures policy change directly.",
                            ],
                        },
                    },
                ],
                "sources": [
                    _src("mnih15", "DQN: Experience Replay and Frozen Target Network."),
                    _src("vanhasselt16", "Double DQN: decoupling action selection and evaluation to reduce maximization bias."),
                    _src("schulman15", "TRPO: average-KL trust region policy optimization."),
                    _src("ppo", "PPO: clipped first-order surrogate replacing TRPO's second-order constraint."),
                ],
            },
            {
                "id": "m7_s2b",
                "kind": "mcq",
                "card_id": "M7-2",
                "title": "Matching Deep RL fixes to failures",
                "question": "In DQN, you notice that training batches only contain consecutive transitions from the current game and Q-targets shift after every single step. Which pair directly fixes those two problems?",
                "options": [
                    "Clipped advantage ratios for decorrelated batches, plus GAE lambda for stable targets",
                    "Double Q action selection for decorrelated batches, plus entropy bonuses for stable targets",
                    "Experience Replay for decorrelated batches, plus a Frozen Target Network for stable targets",
                ],
                "correct_index": 2,
                "explanations": [
                    "PPO clipping and GAE belong to on-policy policy optimization rather than DQN's off-policy stabilization.",
                    "Double DQN reduces maximization bias, and entropy bonuses encourage exploration; neither decorrelates sequential frames.",
                    "Right. Replay mixes past transitions across games to break correlation, while the frozen target network pauses target movement between syncs.",
                ],
            },
            {
                "id": "m7_s3",
                "kind": "story_concept",
                "title": "Beyond PPO I: SAC, TD3, MuZero & Offline RL",
                "story": "PPO is dependable, yet it is far from the whole modern toolkit. When data is scarce, rules are hidden, or simulators are unavailable, other methods pull ahead.",
                "body_md": (
                    "**1. Sample-Efficient Off-Policy Actor-Critics (TD3 & SAC).** When every environment step is expensive (like physical robotics), on-policy PPO wastes data by discarding old rollouts. "
                    "**TD3** stabilizes continuous off-policy actors using twin clipped Q-critics, delayed policy updates, and target action smoothing. "
                    "**SAC** (Soft Actor-Critic) pairs twin Q-critics and replay with a **maximum-entropy objective** ($r + \\alpha \\mathcal{H}(\\pi)$), rewarding high-entropy exploration automatically.\n\n"
                    "**2. Search & Learned World Models (AlphaZero, MuZero, Dreamer).** **AlphaZero** combines a policy/value net with MCTS lookahead when you hold an exact simulator. "
                    "**MuZero** drops the rulebook requirement by learning a latent dynamics model $(r, v, p)$ purely to plan MCTS in hidden space, while **Dreamer** trains actor-critic policies inside imagined latent rollouts.\n\n"
                    "**3. Offline RL (CQL & IQL).** When you cannot touch any environment and must train solely from fixed logs, standard Q-learning overestimates unseen actions. "
                    "**CQL** adds a conservative penalty pushing down Q-values on out-of-distribution actions, whereas **IQL** uses asymmetric expectile regression to fit state values strictly from in-sample dataset actions without ever querying unseen ones."
                ),
                "beats": [
                    {
                        "md": (
                            "Because PPO throws away rollouts after each update, robotics and costly simulators turn to off-policy replay actor-critics. "
                            "**TD3** stabilizes continuous control via twin clipped critics, delayed actor updates, and target smoothing."
                        ),
                    },
                    {
                        "md": (
                            "**SAC** (Soft Actor-Critic) goes a step further by maximizing both return and **policy entropy** $\\alpha \\mathcal{H}(\\pi(\\cdot \\mid s))$. "
                            "Reusing a replay buffer while staying stochastic makes SAC far more sample-efficient than PPO on continuous tasks."
                        ),
                    },
                    {
                        "md": (
                            "When lookahead planning matters, **AlphaZero** pairs neural priors with MCTS using exact game rules. "
                            "**MuZero** plans via MCTS over a learned latent dynamics model without knowing the rules, and **Dreamer** trains policies inside imagined latent world-model rollouts."
                        ),
                    },
                    {
                        "title": "Offline RL learns from logs",
                        "md": (
                            "Finally, **Offline RL** learns from static logs with zero simulator access. "
                            "**CQL** penalizes Q-values on unseen out-of-distribution (OOD) actions, while **IQL** fits values via expectile regression strictly over in-sample actions so OOD moves are never queried."
                        ),
                    },
                    {
                        "check": {
                            "prompt": "How do CQL and IQL differ when preventing Offline RL overestimation on unseen actions?",
                            "options": [
                                "CQL explicitly pushes down OOD Q-values, while IQL avoids querying OOD actions via in-sample expectiles",
                                "CQL runs online MCTS rollouts at test time, while IQL requires PPO clipping ratios",
                            ],
                            "correct": 0,
                            "feedback": [
                                "Right. CQL adds a conservative OOD penalty to Q-learning, whereas IQL keeps value estimation completely in-sample.",
                                "Neither uses MCTS or PPO clipping. Both are designed for learning from offline logged data (they can still be fine-tuned online afterward if a simulator later appears).",
                            ],
                        },
                    },
                ],
                "sources": [
                    _src("fujimoto18", "TD3: twin clipped critics and delayed policy updates."),
                    _src("haarnoja18", "SAC: maximum-entropy off-policy actor-critic."),
                    _src("schrittwieser20", "MuZero: MCTS planning with a learned latent model."),
                    _src("hafner23", "DreamerV3: world-model imagination across domains."),
                    _src("kumar20", "CQL: conservative Q-value penalty for offline RL."),
                    _src("kostrikov21", "IQL: in-sample expectile value learning without querying OOD actions."),
                ],
            },
            {
                "id": "m7_s3b",
                "kind": "mcq",
                "card_id": "M7-5",
                "title": "Choosing the right post-PPO method",
                "question": "You want to learn an optimal treatment policy purely from ten years of static hospital records, with no simulator and no way to test risky new actions live. Which family fits that constraint best?",
                "options": [
                    "Standard on-policy PPO with GAE",
                    "Offline RL such as CQL or IQL",
                    "AlphaZero with MCTS tree search",
                ],
                "correct_index": 1,
                "explanations": [
                    "On-policy PPO requires fresh environment rollouts from the current policy, which is impossible without a simulator or live trials.",
                    "Right. Offline RL methods are designed to learn from static logged data while guarding against optimistic estimates on actions missing from the dataset, which is exactly the constraint here.",
                    "AlphaZero requires an exact simulator to expand future states during MCTS lookahead.",
                ],
            },
            {
                "id": "m7_s4",
                "kind": "story_concept",
                "title": "Beyond PPO II: RLHF, DPO & GRPO",
                "story": "In modern language and reasoning models, PPO ran into a memory bottleneck: keeping a separate Critic model as big as the LLM itself is expensive. That sparked DPO and GRPO.",
                "body_md": (
                    "Classic **RLHF** (Ouyang et al., 2022) fine-tunes an LLM with **PPO**, requiring up to **four** giant models in memory: the trainable **Actor** $\\pi_\\theta$, a **Critic** $V_\\phi$, a frozen **Reference** $\\pi_{\\text{ref}}$ for the $\\beta D_{\\text{KL}}(\\pi_\\theta \\parallel \\pi_{\\text{ref}})$ guardrail, and a **Reward Model**.\n\n"
                    "**DPO** (Direct Preference Optimization, Rafailov et al., 2023) removes the RL rollout loop, Reward Model, and Critic altogether. By algebraically solving for the optimal KL-constrained policy, DPO turns preference pairs $(y_w, y_l)$ into a direct classification-style loss on log-probability ratios.\n\n"
                    "For verifiable reasoning tasks (math, code), **GRPO** (Group Relative Policy Optimization, introduced in DeepSeekMath, Shao et al., 2024, and used in DeepSeek-R1) keeps PPO's clipped ratio while **dropping the Critic network**. "
                    "For each prompt, GRPO samples a group of $G$ completions, scores each with $r_i$, and computes a group-normalized advantage $A_i = \\frac{r_i - \\text{mean}(r)}{\\text{std}(r)}$ (with the standard convention that if all $G$ rewards tie so $\\text{std}(r) = 0$, the advantages are $0$, zeroing the reward-advantage gradient while any standalone KL penalty still acts separately)."
                ),
                "beats": [
                    {
                        "md": (
                            "Classic **RLHF** tunes a language model with **PPO**, holding up to **four** models in memory: the trainable Actor, a Critic estimating token values, a frozen Reference policy $\\pi_{\\text{ref}}$ for KL regularization, and a Reward Model."
                        ),
                    },
                    {
                        "md": (
                            "**DPO** (2023) asks: why train a Reward Model and run PPO at all when you only have pairwise preferences? "
                            "DPO reparameterizes the optimal KL-regularized policy to optimize directly on `(chosen, rejected)` log-probability ratios with zero RL loop or Critic."
                        ),
                    },
                    {
                        "md": (
                            "When you have an exact verifier (math answers or unit tests), **GRPO** (DeepSeekMath, 2024; DeepSeek-R1) keeps PPO's clipped policy ratio *while dropping the Critic network*. "
                            "Instead of predicting a value baseline, it samples $G$ completions for the same prompt and scores each against the group."
                        ),
                    },
                    {
                        "title": "GRPO's group advantage",
                        "md": (
                            "Each completion $i$ gets a z-scored group advantage: "
                            "$$A_i = \\frac{r_i - \\text{mean}(r)}{\\text{std}(r)}$$ "
                            "If all $G$ completions tie (for example `[1, 1, 1, 1]`), standard implementations set $A_i = 0$ so flat groups generate zero reward gradient (separate from any KL penalty)."
                        ),
                    },
                    {
                        "check": {
                            "prompt": "A GRPO group earns rewards [1, 1, 1, 1]. What do the reward-based advantages look like?",
                            "options": [
                                "Each completion gets the same positive advantage",
                                "Each completion gets zero advantage from reward",
                            ],
                            "correct": 1,
                            "feedback": [
                                "Advantage compares completions within the group. Here every reward equals the group mean.",
                                "Right. The rewards cannot rank these completions. A separate KL penalty can still contribute.",
                            ],
                        },
                    },
                ],
                "sources": [
                    _src("ouyang22", "InstructGPT: PPO-based RLHF with Actor, Critic, Reference, and Reward Model."),
                    _src("rafailov23", "DPO: closed-form preference optimization without an RL loop or Critic."),
                    _src("shao24", "DeepSeekMath: Group Relative Policy Optimization (GRPO) dropping the Critic."),
                ],
            },
            {
                "id": "m7_s4b",
                "kind": "numeric",
                "card_id": "M7-7",
                "title": "Compute a GRPO group advantage",
                "question": "For one math prompt, GRPO samples `G = 4` completions with verifier scores `[3, 1, 0, 0]`. Using population standard deviation `std(r) = sqrt(mean((r - mean)^2))`, what is the normalized advantage `A_1` for the first completion (`r_1 = 3`)?",
                "expected": 1.633,
                "tol": 0.02,
                "explanation": "The group mean is `(3 + 1 + 0 + 0) / 4 = 1.0`. Squared deviations are `[4, 0, 1, 1]`, giving variance `6 / 4 = 1.5` and `std = sqrt(1.5) = 1.2247`. Thus `A_1 = (3 - 1.0) / 1.2247 = 1.633`.",
                "hints": [
                    ("Guiding question", "What are the mean and population standard deviation of `[3, 1, 0, 0]`?"),
                    ("Formula", "`mean = 1.0`, `std = sqrt((2^2 + 0^2 + (-1)^2 + (-1)^2) / 4) = sqrt(1.5)`."),
                ],
            },
            {
                "id": "m7_s4c",
                "kind": "poe",
                "gate_id": "M7-POE-grpo",
                "title": "When every completion in the group ties",
                "prompt": "GRPO samples `G = 4` completions on an easy prompt and all four pass (`[1, 1, 1, 1]`), then samples 4 completions on an impossible prompt and all four fail (`[0, 0, 0, 0]`). What happens to the policy update on those two prompts?",
                "reveal_md": "With `std(r) = 0`, standard implementations set every advantage to **0**, so the clipped policy gradient on both prompts vanishes (aside from any standalone KL penalty). GRPO only extracts a learning signal from groups whose rewards actually spread out. Pass/fail is just one case: any scalar reward with spread across the group works, such as partial-credit scores. That is why reasoning pipelines filter or curriculum-schedule prompts toward the Goldilocks zone.",
            },
            {
                "id": "m7_s4d",
                "kind": "mcq",
                "card_id": "M7-6",
                "title": "PPO vs. DPO vs. GRPO",
                "question": "You want online RL with a verifiable grader that scores each sampled completion, PPO-style clipped updates, and no separate learned Critic network. Which method matches?",
                "options": [
                    "GRPO (Group Relative Policy Optimization)",
                    "DPO (Direct Preference Optimization)",
                    "Classic 4-model PPO RLHF",
                ],
                "correct_index": 0,
                "explanations": [
                    "Right. GRPO keeps online sampling and PPO clipping while replacing the learned Critic with a group baseline across G completions per prompt. Removing the separate critic network saves significant memory and compute.",
                    "DPO works offline on fixed `(chosen, rejected)` preference pairs without online rollouts or a verifier loop.",
                    "Classic RLHF uses a full learned Critic network alongside the Actor, Reference, and Reward models.",
                ],
            },
            {
                "id": "m7_s5",
                "kind": "debrief",
                "title": "Deep RL Evolution debrief",
                "story": "You have connected classical tables to Deep RL, seen how DQN and trust regions tamed instability, and mapped what lies beyond PPO.",
                "obsidian_prompt": _DEBRIEF_PROMPT,
                "obsidian_concepts": [
                    "The Deadly Triad",
                    "Replay Buffer & Target Network",
                    "TRPO Average-KL vs. PPO Clipping",
                    "SAC, TD3, MuZero & Offline RL",
                    "RLHF, DPO & GRPO",
                ],
                "bet_step_id": "m7_bet",
                "bet_answer": "Yes",
                "bet_reveal_md": (
                    "**Yes.** Two ingredients make it spiral: a shared rule of thumb (shared features), so fixing the small lot also raises the big lot, and asymmetric re-checking, so the big lot is almost never corrected against reality. "
                    "Ordinary symmetric averaging of two guesses could not spiral, but shared-weight bootstrapping on off-policy data (the Deadly Triad) can diverge even when every real reward is zero. "
                    "Freezing target networks and decorrelating updates via replay buffers (or keeping updates on-policy with trust regions) breaks that feedback spiral."
                ),
                "sources": [
                    _src("sutton", "Chapter 11: Off-policy approximation and the Deadly Triad."),
                    _src("shao24", "Review of DeepSeekMath GRPO."),
                ],
            },
        ],
    },
    # =========================================================================
    # UNIT 9: Scaling Monopoly: N Players, Self-Play & Training Loop
    # =========================================================================
    {
        "id": "M8",
        "chapter": "Scaling Monopoly & Self-Play",
        "subtitle": "N players, pools & updates",
        "street": "Rathausplatz",
        "color": "#6366F1",
        "color_lip": "#4338CA",
        "est_minutes": 21,
        "story_hook": "How do you grow a 2-player Monopoly bot to 3- and 4-player tables without starting from zero, prevent self-play from overfitting to itself, and orchestrate the full PPO training loop?",
        "lessons": [
            {
                "id": "m8_l1",
                "title": "Expanding 2 Players to N Players",
                "kind": "code",
                "est_minutes": 6,
                "step_ids": ["m8_bet", "m8_s1", "m8_s1b", "m8_s1c", "m8_s1d"],
            },
            {
                "id": "m8_l2",
                "title": "Self-Play Without Overfitting",
                "kind": "interactive",
                "est_minutes": 5,
                "step_ids": ["m8_s2", "m8_viz_selfplay", "m8_s2b", "m8_s2c"],
            },
            {
                "id": "m8_l3",
                "title": "Inside One Full PPO Training Iteration",
                "kind": "concept",
                "est_minutes": 5,
                "step_ids": ["m8_s3", "m8_s3b", "m8_s3c"],
            },
            {
                "id": "m8_l4",
                "title": "Scaling Checklist & Course Capstone",
                "kind": "review",
                "est_minutes": 5,
                "step_ids": ["m8_s4", "m8_s5"],
            },
        ],
        "steps": [
            {
                "id": "m8_bet",
                "kind": "bet",
                "title": "Adding two more players",
                "prompt": "Suppose you train a card-game bot to watch one opponent across the table. If two more friends sit down to play a 4-player match, can that bot play strongly right away without any architecture or training changes?",
                "options": _BET_OPTIONS,
                "ack": "Great instinct to test. Let's check what breaks in both the input wiring and the game strategy.",
            },
            {
                "id": "m8_s1",
                "kind": "story_concept",
                "title": "From 2 Players to N Players Without Starting Over",
                "story": "Teams often debug a game agent with 2 players, then want 3 or 4 at the table. Here is what breaks when the player count grows, and two ways to bridge the gap.",
                "body_md": (
                    "Picture a Monopoly bot trained only on 2-player games. Its input vector has room for exactly one opponent: that player's cash, board position, and owned streets. "
                    "When a third and fourth player sit down, their information has no slot, so the bot plays as if they were not at the table.\n\n"
                    "As an implementation note, a Python board-game engine built 2-player-first often shows this exact pattern: its state reserves 4 seat slots, while its reset function rejects other player counts and its observation encoder hardcodes a single opponent.\n\n"
                    "**Do you have to retrain from scratch?** Not necessarily, if you use one of two transfer paths:\n\n"
                    "1. **Extend an existing 2P MLP checkpoint (Zero-Init Warm-Start):** Pad input slots to 4 players and zero-initialize the new opponent input columns. New zero columns contribute nothing, so step-0 outputs on 2P inputs stay exactly the same **only when the original 2P feature coordinates (order and scaling) stay unchanged**, giving a warm start before fine-tuning. (This is in the spirit of Net2Wider, a function-preserving trick for widening a trained network without changing its outputs.)\n"
                    "2. **Design for variable $N$ from Day 1 (Seat-Aware Set / Attention Encoders):** Encode each active opponent with shared weights $\\phi(\\text{opp}_j)$, apply a binary alive/present mask, and pool (`mean`/self-attention). That gives **permutation invariance over opponent inputs**: reordering opponent slots cannot change the output. Invariance is a separate property from what each token carries. Crucially for Monopoly, each opponent token must retain **owner identity** (which opponent owns which properties and color monopolies), **turn order** (turns until `opp_j` rolls next), and **active player count**, so pooling never scrambles who holds a hotel.\n\n"
                    "Even if a set/attention encoder runs zero-shot on 3 or 4 players without shape errors, 4-player Monopoly changes property scarcity, house shortages, and survival pacing. Treat `2P -> mixed 2P/3P/4P tables` as a **testable curriculum fine-tuning plan** rather than expecting peak 4P skill for free."
                ),
                "beats": [
                    {
                        "md": (
                            "Unit 9 is the capstone of our RL map: scaling one PPO agent from 2 players to full tables. "
                            "Picture a Monopoly bot whose fixed input has one slot for a single opponent's cash, position, and streets. "
                            "When two more friends join, their information has nowhere to go, so the bot simply ignores them."
                        ),
                    },
                    {
                        "md": (
                            "Suppose you trained a two-player **multilayer perceptron (MLP)**, a neural network with fully connected layers. Can you reuse its weights at a larger table? "
                            "You can pad the input to 4 slots and **zero-initialize** the new opponent columns. Those columns contribute nothing at step 0, so outputs on 2P inputs stay identical **only if** the original 2P coordinates keep their order and scaling."
                        ),
                    },
                    {
                        "md": (
                            "Better yet, design a **seat-aware set or attention encoder** (DeepSets / Transformer tokens) from Day 1. "
                            "A shared encoder $\\phi(\\text{opp}_j)$, a binary active mask, and a symmetric pool handle 2, 3, or 4 players with one weight shape. That buys **permutation invariance over opponent inputs**: shuffling opponent slots cannot change the output."
                        ),
                    },
                    {
                        "title": "Encoding who owns what",
                        "md": (
                            "Invariance is not the whole job. A naive unordered bag of opponent cash and positions forgets **who owns which color group** and **who rolls next**. "
                            "A seat-aware encoding puts per-opponent ownership, relative turn order, and player count inside each token, so pooling keeps them."
                        ),
                    },
                    {
                        "callout": {
                            "kind": "warning",
                            "title": "Why warm-start fine-tuning still beats zero-shot",
                            "body": (
                                "Even when a set or attention encoder executes cleanly on 4 players, 4-player Monopoly shifts scarcity, house supply, and bankruptcy survival. "
                                "Frame 2P -> mixed 2P/3P/4P tables as a testable transfer curriculum rather than expecting zero-shot mastery."
                            ),
                        },
                    },
                    {
                        "check": {
                            "prompt": "You reorder opponents before pooling. How can the model still tell who rolls next?",
                            "options": [
                                "Include relative turn order in each opponent token",
                                "Use the number of active opponent tokens as turn order",
                            ],
                            "correct": 0,
                            "feedback": [
                                "Yes. Reordering the tokens leaves the turn-order feature attached to the right player.",
                                "The count tells you how many opponents are active. It cannot identify whose turn comes next.",
                            ],
                        },
                    },
                ],
                "sources": [
                    _src("zaheer17", "Deep Sets: permutation-invariant functions over variable-sized sets."),
                    _src("monopoly_eval", "Multi-player Monopoly state representation and evaluation."),
                ],
            },
            {
                "id": "m8_s1b",
                "kind": "poe",
                "gate_id": "M8-POE-nplayer",
                "title": "Padding an MLP vs. reordering input slots",
                "prompt": "You train a fixed 4-slot MLP exclusively on 2-player games where opponent slots 2 and 3 stay all zeros, then drop it into a 4-player game (or keep the exact same board and turn order, yet reorder opponent 1 and opponent 2 inside the input tensor). Why does the policy misfire?",
                "reveal_md": "Slots 2 and 3 never received gradient signal during 2-player training, so their first-layer weights inject untested noise the moment nonzero opponent features appear. Worse, for a fixed-slot MLP with nonzero slot weights and no built-in permutation invariance, separate slot weights `W_opp1` and `W_opp2` depend on slot index: reordering opponent 1 and opponent 2 in the input tensor changes logits even when the real board and turn order never changed (unlike physically swapping table seats, which legitimately alters who rolls first).",
            },
            {
                "id": "m8_s1c",
                "kind": "numeric",
                "card_id": "M8-2",
                "title": "Check masked pooling across variable N",
                "question": "In a 3-player game (the table seats at most 4 players, so 3 opponent slots exist), two opponents are active with embeddings `[2.0, 0.0]` and `[0.0, 4.0]`, and slot 3 is empty (`mask = [True, True, False]`). What is the **first coordinate** of the `masked_mean_pool` output?",
                "expected": 1.0,
                "tol": 0.01,
                "explanation": "Summing active opponents gives `[2.0 + 0.0, 0.0 + 4.0] = [2.0, 4.0]`, and dividing by `mask.sum() = 2` (NOT `3`) gives `[1.0, 2.0]`. Dividing by `3` instead would shrink embeddings artificially whenever fewer players sit at the table.",
                "hints": [
                    ("Guiding question", "How many opponents are active in `mask = [True, True, False]`?"),
                    ("Formula", "`sum(active_embeds, axis=0) / mask.sum()` on coordinate 0."),
                ],
            },
            {
                "id": "m8_s1d",
                "kind": "code",
                "challenge_id": "m8_set_encoder",
                "title": "Code: Permutation-invariant N-player pool",
                "story": "Write `masked_mean_pool(opp_embeds, opp_mask)` in NumPy so one encoder handles 2, 3, or 4 players symmetrically without leaking empty seats.",
                "prompt_md": "Given `opp_embeds` of shape `(..., n_slots, d)` and boolean `opp_mask` of shape `(..., n_slots)`, return the mean over `True` slots along axis `-2` with shape `(..., d)` (returning `0.0` safely if a row has zero active opponents).",
                "starter_code": (
                    "import numpy as np\n\n"
                    "def masked_mean_pool(opp_embeds: np.ndarray, opp_mask: np.ndarray) -> np.ndarray:\n"
                    "    \"\"\"Average opponent embeddings over active seats only.\"\"\"\n"
                    "    # TODO: multiply by opp_mask[..., None], sum over axis=-2, divide safely by active count\n"
                    "    raise NotImplementedError\n"
                ),
                "hints": [
                    ("Guiding question", "What shape does `opp_mask[..., None].astype(np.float32)` have relative to `opp_embeds`?"),
                    ("Formula", "Zero inactive slots with `opp_embeds * m`, sum on `axis=-2`, and divide by `np.maximum(m.sum(axis=-2), 1.0)`."),
                    (
                        "Skeleton",
                        "```python\n"
                        "m = opp_mask[..., None].astype(np.float32)\n"
                        "total = (opp_embeds * m).sum(axis=-2)\n"
                        "denom = np.maximum(m.sum(axis=-2), 1.0)\n"
                        "return (total / denom).astype(np.float32)\n"
                        "```",
                    ),
                ],
            },
            {
                "id": "m8_s2",
                "kind": "story_concept",
                "title": "Self-Play Without Overfitting to Yourself",
                "story": "Playing only against your newest weights feels clever until your bot develops blind spots that a simple baseline beats effortlessly.",
                "body_md": (
                    "In **naive latest-only self-play**, the learner only faces its own latest weights. Even in 2-player games, strategies are often **non-transitive** (like Rock-Paper-Scissors: Aggressive Buying beats Cautious Saving, Trap-Building beats Aggressive Buying, Cautious Saving beats Trap-Building). "
                    "Chasing only your current mirror invites **cycling**, **catastrophic forgetting** of old counters, and **brittle private conventions**, while mirror win rate sits flat at `50%` (in 2-player games with balanced seats and decisive outcomes; with $N$ balanced players it sits near $1/N$).\n\n"
                    "Three tools reduce self-play overfitting (they lower the risk of forgetting and cycling rather than guaranteeing it away):\n\n"
                    "1. **Historical Checkpoint Pools (FSP & PFSP):** Freeze periodic snapshots $\\pi_{\\theta_0}, \\dots, \\pi_{\\theta_k}$ in a pool. Uniform **Fictitious Self-Play (FSP)** matches against the historical mixture; **Prioritized FSP (PFSP)** (Vinyals et al., 2019) weights opponents by how badly you perform against them, e.g. $p_j \\propto (1 - w_j)^p$ or $w_j(1 - w_j)$.\n"
                    "2. **Fixed Anchor Bots + Exploiters:** Mix a steady share of fixed rule-based bots (a random legal-move bot, a greedy buyer bot, a cautious buyer bot) into rollouts (or train dedicated exploiter agents) so the policy is far less likely to forget how to punish basic styles.\n"
                    "3. **Held-Out Lineup x Seat Evaluation:** Never stop at a single Elo number. Benchmark checkpoints across **held-out opponent lineups x every seat**, rotating the focal agent (the checkpoint being evaluated) through seats 0 to N-1, with confidence intervals."
                ),
                "beats": [
                    {
                        "md": (
                            "Playing only against your newest clone invites **self-play overfitting**. "
                            "When strategies form Rock-Paper-Scissors cycles, chasing your mirror can make you forget old counters and settle into brittle quirks, while 2-player self-play win rate stays near `50%` (balanced seats, decisive games; about $1/N$ with $N$ players)."
                        ),
                    },
                    {
                        "md": (
                            "**Fictitious Self-Play (FSP)** reduces forgetting by saving frozen snapshots of past policies into a growing pool. "
                            "**Prioritized FSP (PFSP)** goes further: it samples past opponents with probability $p_j \\propto (1 - w_j)^p$, focusing practice on checkpoints that still beat you."
                        ),
                    },
                    {
                        "md": (
                            "Pair that pool with **fixed anchor bots** (a random legal-move bot, a greedy buyer bot, a cautious buyer bot) mixed into rollouts, plus optional **exploiter agents** whose only job is to hunt blind spots in your main policy. Together they reduce forgetting and cycling, though no mix guarantees it."
                        ),
                    },
                    {
                        "callout": {
                            "kind": "info",
                            "title": "Held-out lineup x seat sweeps",
                            "body": (
                                "Even Elo on a closed pool can hide non-transitive blind spots. "
                                "In 2P and 4P Monopoly, evaluate checkpoints across fixed held-out opponent lineups, rotating the focal agent through every seat 0 to N-1, with confidence intervals."
                            ),
                        },
                    },
                    {
                        "check": {
                            "prompt": "Your bot wins about half its games against its newest clone. Which test is more likely to reveal a weakness?",
                            "options": [
                                "Play more matches against that same clone",
                                "Rotate seats against a held-out opponent lineup",
                            ],
                            "correct": 1,
                            "feedback": [
                                "More mirror matches sharpen the estimate for that matchup. They still miss strategies the clone never plays.",
                                "Yes. Held-out opponents test unfamiliar strategies, and rotating seats helps control for seat advantage.",
                            ],
                        },
                    },
                ],
                "sources": [
                    _src("heinrich15", "Fictitious Self-Play (FSP) preventing cycling via historical mixtures."),
                    _src("vinyals19", "AlphaStar: Prioritized Fictitious Self-Play (PFSP), exploiters, and league training."),
                ],
            },
            {
                "id": "m8_viz_selfplay",
                "kind": "viz",
                "viz_type": "self_play_pool",
                "title": "Self-Play Cycling vs. Checkpoint Pool",
                "page_titles": ["Reading the matchup corners"],
                "story": "Watch an illustrative fixed Rock-Paper-Scissors Monopoly meta. Toggle Checkpoint Pool and PFSP Anchor Bots independently, then step training forward.",
                "body_md": (
                    "Each corner shows your live win rate against one fixed archetype (`Greedy`, `Trap-Hunter`, `Cautious`). "
                    "Notice how the 2-player `Self-play win rate` stays near `50%` (balanced seats, decisive games) even while `Worst matchup` collapses in latest-only play!"
                ),
                "sources": [
                    _src("heinrich15", "Historical checkpoint mixtures stabilizing non-transitive games."),
                    _src("vinyals19", "PFSP opponent weighting."),
                ],
            },
            {
                "id": "m8_s2b",
                "kind": "poe",
                "gate_id": "M8-POE-anchor",
                "title": "Why keep simple rule bots in the training mix?",
                "prompt": "Your Monopoly PPO agent has trained via self-play for 10 million steps and beats every recent checkpoint cleanly. Yet when tested against a greedy buyer bot (which buys every street it lands on), it loses 60% of games. How could a tiny share of fixed anchor bots in training reduce that risk?",
                "reveal_md": "Pure self-play drifted into a narrow meta where neither mirror ever played hyper-aggressive street buying, so the agent forgot how to counter a greedy buyer bot. Keeping 10–20% rollouts against fixed anchor bots (and PFSP over early checkpoints) helps keep basic defenses sharp throughout training. It reduces this kind of forgetting rather than guaranteeing it never happens, so keep testing against held-out bots.",
            },
            {
                "id": "m8_s2c",
                "kind": "mcq",
                "card_id": "M8-3",
                "title": "Diagnosing non-transitive self-play",
                "question": "In 2-player Monopoly with balanced seats, your self-play agent's win rate against itself sits at 50%, yet its win rate against older frozen checkpoints swings up and down from 75% to 25% every few hours. What is happening?",
                "options": [
                    "The discount factor gamma is too close to 1.0; reduce gamma to 0.50 immediately",
                    "Strategy cycling and forgetting in latest-only self-play; add PFSP checkpoint pools and anchors",
                    "The action mask is dropping legal moves; replace -inf masking with post-hoc penalties",
                ],
                "correct_index": 1,
                "explanations": [
                    "Lowering `gamma` makes the agent myopic in Monopoly and does not address non-transitive opponent shifts.",
                    "Right. Cycling occurs when the agent continuously rotates around a non-transitive strategy loop, forgetting how to beat earlier checkpoints. The 50% mirror score is expected in balanced 2-player play; PFSP pools and anchors reduce (not eliminate) the cycling.",
                    "Invalid-action `-inf` masking enforces game legality and does not cause cyclic forgetting across opponent styles.",
                ],
            },
            {
                "id": "m8_s3",
                "kind": "story_concept",
                "title": "Inside One Full PPO Training Iteration",
                "story": "How do model weights actually update? One PPO iteration alternates cleanly between a frozen rollout phase, advantage calculation, and minibatch gradient steps.",
                "body_md": (
                    "Every PPO training iteration runs four coordinated stages:\n\n"
                    "**1. Frozen Rollout Collection (`torch.no_grad()`):** Run $E$ parallel environments for $T$ learner decisions each. Both the behavior policy $\\pi_{\\theta_{\\text{old}}}$ and sampled opponent checkpoints stay **frozen** during the rollout so transition dynamics stay stationary within the batch. Forced single-action steps are folded, and learner-decision discounting $\\gamma$ applies across those folded rewards while storing `(obs, mask, action, logp_old, reward, terminated, truncated, value_old)`.\n\n"
                    "**2. Pre-Reset Bootstrap & GAE Carry Masks:** At the end of the rollout (and on any mid-rollout timeout), compute a **pre-reset bootstrap value** `final_v` before the env resets. Use `(1 - terminated)` for bootstrapping so timeouts keep future value while true bankruptcy zeros it, and `(1 - (terminated | truncated))` as the **GAE carry mask** across resets to produce advantages $\\hat{A}_t$ and value targets $R_t = \\hat{A}_t + V_{\\text{old}}(s_t)$.\n\n"
                    "**3. Minibatch Optimization (`K` epochs x `M` minibatches):** Flatten the $E \\times T$ transitions, shuffle indices, and loop `K` epochs over minibatches. Normalize advantages per minibatch, recompute masked `logp_new`, `value_new`, and `entropy`, optimize $L^{\\text{CLIP}} - c_1 L^{\\text{VF}} + c_2 H$, clip gradient norm, call `optimizer.step()`, and monitor `approx_kl`.\n\n"
                    "**4. Pool Sync & Held-Out Eval:** Periodically snapshot $\\theta$ into the PFSP checkpoint pool and benchmark across held-out bot lineups x swapped seats."
                ),
                "beats": [
                    {
                        "md": (
                            "**Stage 1 (Frozen Rollout):** Collect $T$ learner decisions across $E$ parallel games with `torch.no_grad()`. "
                            "Keep both the behavior policy and opponent pool checkpoints **frozen** for the whole rollout, folding forced moves and storing `(obs, legal_mask, action, logp_old, reward, term, trunc, value_old)`."
                        ),
                    },
                    {
                        "md": (
                            "**Stage 2 (GAE & Masks):** Before any reset overwrites the board, evaluate `final_v` on the pre-reset state. "
                            "Bootstrap with `(1 - terminated)`, stop GAE carry across resets with `(1 - (terminated | truncated))`, and set $R_t = \\hat{A}_t + V_{\\text{old}}(s_t)$."
                        ),
                    },
                    {
                        "md": (
                            "**Stage 3 (Minibatch Updates):** Flatten the $E \\times T$ batch, shuffle into minibatches, and run `K` epochs. "
                            "Each minibatch recomputes masked `logp_new`, normalizes advantages, clips gradients, steps Adam, and checks `approx_kl`."
                        ),
                    },
                    {
                        "title": "Stage 4: snapshot and evaluate",
                        "md": (
                            "**Stage 4 (Pool Snapshot & Eval):** Periodically push a frozen copy of $\\theta$ into your opponent archive, update PFSP win-rate estimates, and run held-out lineup x seat benchmarks."
                        ),
                    },
                    {
                        "check": {
                            "prompt": "A time limit resets a game while play could still continue. Which board supplies the bootstrap value?",
                            "options": [
                                "The final board reached just before the reset",
                                "The first board dealt immediately after the reset",
                            ],
                            "correct": 0,
                            "feedback": [
                                "Right. Use the final board to estimate the unfinished trajectory and stop GAE carry at the reset.",
                                "The newly dealt board belongs to another trajectory. Save the previous final board before resetting.",
                            ],
                        },
                    },
                ],
                "sources": [
                    _src("ppo37", "Complete vectorized PPO rollout, GAE, minibatch shuffling, and update loop."),
                    _src("cleanrl", "Reference CleanRL PPO iteration structure."),
                ],
            },
            {
                "id": "m8_s3b",
                "kind": "numeric",
                "card_id": "M8-6",
                "title": "Count optimizer steps per PPO iteration",
                "question": "Your trainer runs `E = 16` parallel Monopoly environments for `T = 128` learner decisions each, splits the rollout batch into exactly `8` minibatches of size `256` per epoch, and runs all `K = 4` PPO epochs (no KL early stopping). How many `optimizer.step()` updates happen in one PPO iteration?",
                "expected": 32,
                "tol": 0.1,
                "explanation": "The rollout buffer holds `16 * 128 = 2048` transitions. Dividing by minibatch size `256` gives `8` minibatches per epoch, and running `4` epochs executes `8 * 4 = 32` gradient updates before collecting the next fresh rollout.",
                "hints": [
                    ("Guiding question", "How many transitions sit in the buffer (`E * T`), and how many minibatches fit in one epoch?"),
                    ("Formula", "`(E * T / minibatch_size) * K`."),
                ],
            },
            {
                "id": "m8_s3c",
                "kind": "mcq",
                "card_id": "M8-5",
                "title": "Why PPO waits to update until rollout end",
                "question": "Why does PPO collect `E x T` transitions with frozen behavior and opponent policies first, then shuffle into minibatches for `K` epochs?",
                "options": [
                    "Because PyTorch cannot backpropagate gradients unless at least 2,048 transitions exist in memory",
                    "To guarantee that off-policy transitions stay valid across hundreds of thousands of updates",
                    "To keep rollout data well-defined relative to old_logp, estimate GAE cleanly, and break time-step correlation",
                ],
                "correct_index": 2,
                "explanations": [
                    "PyTorch computes gradients on any batch size; batching and shuffling exist for GAE over the rollout chunk and stable clipped updates.",
                    "PPO is on-policy and discards the rollout buffer right after its `K` epochs rather than reusing it indefinitely.",
                    "Right. Freezing the behavior policy keeps `old_logp` consistent for `r(theta) = pi_new / pi_old`. GAE then runs on the fixed-horizon rollout chunk, bootstrapping from `final_v` at timeouts and at the end of the rollout, so episodes need not be complete. Shuffling minibatches breaks sequential correlation.",
                ],
            },
            {
                "id": "m8_s4",
                "kind": "mcq",
                "card_id": "M8-4",
                "title": "Capstone: designing a 4-player Monopoly trainer",
                "question": "You are ready to scale a Monopoly agent from 2-player PPO to 4-player games. Which architecture and training plan avoids starting from scratch AND resists self-play blind spots?",
                "options": [
                    "Seat-aware set encoder, 2P -> mixed 2P/3P/4P curriculum, PFSP pool + anchor bots, held-out lineups x all seats",
                    "A fixed 2P encoder padded with unmasked zeros, trained purely against the latest checkpoint and judged by 50% mirror win rate",
                    "A lookup Q-table indexed by full 4-player board tuples, trained with unweighted off-policy Monte Carlo importance sampling",
                ],
                "correct_index": 0,
                "explanations": [
                    "Right. Seat-aware entity/set encoding generalizes across player counts without losing owner/turn links, curriculum fine-tuning handles 4P scarcity, PFSP + anchors reduce cycling and forgetting, and lineup x seat evaluation (rotating the focal agent through every seat) gives honest progress.",
                    "Unmasked zero padding breaks symmetry and skips 4P adaptation, while latest-only play plus a 50% mirror win rate (expected by symmetry in balanced 2-player games) invites silent cycling.",
                    "Monopoly states are astronomically too large for tables, and long-horizon importance sampling explodes in variance.",
                ],
            },
            {
                "id": "m8_s5",
                "kind": "debrief",
                "title": "Scaling & Course Capstone debrief",
                "story": "Congratulations! You now know classical Sutton and Barto foundations, how Deep RL and post-PPO methods evolved, and how to scale a multi-player game agent safely.",
                "obsidian_prompt": _DEBRIEF_PROMPT,
                "obsidian_concepts": [
                    "Seat-aware set & attention encoders",
                    "Zero-init warm-start transfer",
                    "Non-transitive self-play cycling",
                    "PFSP checkpoint pools & anchor bots",
                    "Full PPO Rollout-GAE-Minibatch iteration",
                ],
                "bet_step_id": "m8_bet",
                "bet_answer": "No",
                "bet_reveal_md": (
                    "**No.** A fixed 2-player MLP lacks input slots, seat-permutation invariance, and experience with 4-player property scarcity and house shortages. "
                    "Designing a seat-aware set or attention encoder (or warm-starting with zero-initialized new columns when old features stay identical) lets you transfer weights into a mixed `2P/3P/4P` curriculum instead of starting over."
                ),
                "sources": [
                    _src("zaheer17", "Review of permutation-invariant set encoding."),
                    _src("vinyals19", "Review of PFSP and league evaluation."),
                    _src("ppo37", "Review of the full vectorized PPO training loop."),
                ],
            },
        ],
    },
]

# Which lesson teaches each flashcard, keyed by that lesson's first step id (stable across reorders).
# A card unlocks once any step of its lesson is done, and is offered at the end of that lesson.
# "step" rows come from a step's card_id; "auto" rows were matched by text and need a human check.
CARD_LESSON_FIRST_STEP: dict[str, str] = {
    "M0-1": "m0_bet",  # step: What is Reinforcement Learning?
    "M0-2": "m0_bet",  # auto: What is Reinforcement Learning?
    "M0-3": "m0_s3",  # step: Thinking ahead with discount γ
    "M0-4": "m0_s3",  # auto: Thinking ahead with discount γ
    "M0-5": "m0_s4b",  # auto: When a game really ends
    "M0-6": "m0_bet",  # auto: What is Reinforcement Learning?
    "M0-7": "m0_bet",  # auto: What is Reinforcement Learning?
    "M0-8": "m0_s4b",  # auto: When a game really ends
    "M0-10": "m0_viz_bandit",  # auto: Explore vs. Exploit & the RL Map
    "M0-11": "m0_viz_bandit",  # auto: Explore vs. Exploit & the RL Map
    "M0-12": "m0_viz_bandit",  # auto: Explore vs. Exploit & the RL Map
    "M1-1": "m1_bet",  # auto: What is a position worth?
    "M1-2": "m1_bet",  # auto: What is a position worth?
    "M1-3": "m1_s1d",  # auto: The Bellman equation in action
    "M1-4": "m1_s2",  # step: Monte Carlo vs. TD learning
    "M1-5": "m1_s5",  # auto: Code: Sanity-check a critic
    "M1-6": "m1_s2",  # step: Monte Carlo vs. TD learning
    "M1-7": "m1_bet",  # auto: What is a position worth?
    "M1-8": "m1_s5",  # auto: Code: Sanity-check a critic
    "M1-9": "m1_s1d",  # auto: The Bellman equation in action
    "M2-1": "m2_bet",  # auto: Learning move probabilities directly
    "M2-2": "m2_bet",  # auto: Learning move probabilities directly
    "M2-3": "m2_bet",  # auto: Learning move probabilities directly
    "M2-4": "m2_s4",  # auto: Code: Masked policies
    "M2-5": "m2_s2",  # auto: Blocking illegal moves cleanly
    "M2-6": "m2_s2",  # auto: Blocking illegal moves cleanly
    "M2-7": "m2_s4",  # auto: Code: Masked policies
    "M2-8": "m2_s1b",  # auto: Baselines: cutting noisy rewards
    "M2-9": "m2_bet",  # auto: Learning move probabilities directly
    "M3-1": "m3_bet",  # auto: Pairing an Actor with a Critic
    "M3-2": "m3_bet",  # auto: Pairing an Actor with a Critic
    "M3-3": "m3_bet",  # auto: Pairing an Actor with a Critic
    "M3-4": "m3_bet",  # auto: Pairing an Actor with a Critic
    "M3-5": "m3_s2",  # step: Balancing bias & variance with GAE
    "M3-6": "m3_bet",  # auto: Pairing an Actor with a Critic
    "M3-7": "m3_bet",  # auto: Pairing an Actor with a Critic
    "M3-8": "m3_bet",  # auto: Pairing an Actor with a Critic
    "M3-9": "m3_bet",  # step: Pairing an Actor with a Critic
    "M3-10": "m3_bet",  # auto: Pairing an Actor with a Critic
    "M4-1": "m4_bet",  # auto: Why PPO clips big policy jumps
    "M4-2": "m4_bet",  # auto: Why PPO clips big policy jumps
    "M4-3": "m4_bet",  # step: Why PPO clips big policy jumps
    "M4-4": "m4_bet",  # auto: Why PPO clips big policy jumps
    "M4-5": "m4_bet",  # auto: Why PPO clips big policy jumps
    "M4-6": "m4_s5b",  # auto: PPO's three loss terms & vital signs
    "M4-7": "m4_s5b",  # auto: PPO's three loss terms & vital signs
    "M4-8": "m4_s8",  # step: Diagnosing silent PPO bugs
    "M4-9": "m4_s5b",  # auto: PPO's three loss terms & vital signs
    "M4-10": "m4_s5b",  # auto: PPO's three loss terms & vital signs
    "M4-11": "m4_s5b",  # auto: PPO's three loss terms & vital signs
    "M5-1": "m5_bet",  # auto: Reward shaping without hacking
    "M5-2": "m5_s2b",  # auto: Fair evaluation: seats & intervals
    "M5-3": "m5_s4",  # step: The debugging ladder & evaluation check
    "M5-4": "m5_s2b",  # auto: Fair evaluation: seats & intervals
    "M5-5": "m5_s2b",  # step: Fair evaluation: seats & intervals
    "M6-1": "m6_bet",  # auto: Generalized Policy Iteration & DP
    "M6-2": "m6_bet",  # step: Generalized Policy Iteration & DP
    "M6-3": "m6_s2a",  # step: MC Control & Importance Sampling
    "M6-4": "m6_s3a",  # auto: SARSA, Q-Learning & Maximization Bias
    "M6-5": "m6_s3a",  # step: SARSA, Q-Learning & Maximization Bias
    "M6-6": "m6_s4a",  # step: n-Step SARSA & Eligibility Traces
    "M6-7": "m6_s5a",  # step: Planning & Learning: Dyna-Q
    "M6-8": "m6_s2a",  # step: MC Control & Importance Sampling
    "M6-9": "m6_s4a",  # step: n-Step SARSA & Eligibility Traces
    "M7-1": "m7_bet",  # step: Why Tables Break & The Deadly Triad
    "M7-2": "m7_s2",  # step: Taming Both Branches: DQN & Trust Regions
    "M7-3": "m7_s2",  # auto: Taming Both Branches: DQN & Trust Regions
    "M7-4": "m7_s3",  # auto: Beyond PPO I: SAC, TD3, MuZero & Offline RL
    "M7-5": "m7_s3",  # step: Beyond PPO I: SAC, TD3, MuZero & Offline RL
    "M7-6": "m7_s4",  # step: Beyond PPO II: RLHF, DPO & GRPO
    "M7-7": "m7_s4",  # step: Beyond PPO II: RLHF, DPO & GRPO
    "M8-1": "m8_bet",  # auto: Expanding 2 Players to N Players
    "M8-2": "m8_bet",  # step: Expanding 2 Players to N Players
    "M8-3": "m8_s2",  # step: Self-Play Without Overfitting
    "M8-4": "m8_s4",  # step: Scaling Checklist & Course Capstone
    "M8-5": "m8_s3",  # step: Inside One Full PPO Training Iteration
    "M8-6": "m8_s3",  # step: Inside One Full PPO Training Iteration
}
