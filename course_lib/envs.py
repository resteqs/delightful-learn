"""Fast, pure-NumPy toy RL environments tailored to bridge ML/NLP -> PPO -> Slopoly.

All environments run on CPU in milliseconds, use explicit seeds, and expose a
uniform StepResult interface so the student focuses on RL concepts rather than
wrapper boilerplate.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Protocol

import numpy as np


@dataclass
class StepResult:
    """Single environment step output.

    Attributes:
        obs: Float32 observation vector.
        reward: Immediate scalar reward.
        terminated: True only for a genuine episode end (goal, bankruptcy, exit).
        truncated: True only for an artificial time/round limit cutoff.
        legal_mask: Boolean mask of legal actions in the *returned* obs state.
        info: Auxiliary metadata for visualization and debugging.
    """

    obs: np.ndarray
    reward: float
    terminated: bool
    truncated: bool
    legal_mask: np.ndarray
    info: dict = field(default_factory=dict)

    @property
    def done(self) -> bool:
        return self.terminated or self.truncated


# ---------------------------------------------------------------------------
# 1. Andy Jones Probe Suite (mirrors Slopoly #23)
# ---------------------------------------------------------------------------


class Probe1Constant:
    """1-step probe: constant obs [1.0], 1 action, constant reward +1.0.

    Tests whether the critic (value head) can fit V(s) -> +1.0.
    """

    obs_dim = 1
    n_actions = 1

    def __init__(self, seed: int = 0):
        self.rng = np.random.default_rng(seed)

    def reset(self) -> tuple[np.ndarray, np.ndarray]:
        return np.array([1.0], dtype=np.float32), np.array([True], dtype=bool)

    def step(self, action: int) -> StepResult:
        return StepResult(
            obs=np.array([1.0], dtype=np.float32),
            reward=1.0,
            terminated=True,
            truncated=False,
            legal_mask=np.array([True], dtype=bool),
            info={"probe": "P1_constant"},
        )


class Probe2ObsValue:
    """1-step probe: obs is [+1.0] or [-1.0], reward equals obs[0].

    Tests whether the critic learns a *state-dependent* value function.
    """

    obs_dim = 1
    n_actions = 1

    def __init__(self, seed: int = 0):
        self.rng = np.random.default_rng(seed)
        self._sign = 1.0

    def reset(self) -> tuple[np.ndarray, np.ndarray]:
        self._sign = float(self.rng.choice([-1.0, 1.0]))
        return np.array([self._sign], dtype=np.float32), np.array([True], dtype=bool)

    def step(self, action: int) -> StepResult:
        return StepResult(
            obs=np.array([self._sign], dtype=np.float32),
            reward=self._sign,
            terminated=True,
            truncated=False,
            legal_mask=np.array([True], dtype=bool),
            info={"probe": "P2_obs_value", "sign": self._sign},
        )


class Probe3Discounting:
    """2-step probe: step 0 gives r=0 at obs=[0], step 1 gives r=+1 at obs=[1].

    Tests discounting & temporal credit assignment:
      true V([0]) = gamma,  true V([1]) = 1.0.
    """

    obs_dim = 1
    n_actions = 1

    def __init__(self, seed: int = 0):
        self.rng = np.random.default_rng(seed)
        self._t = 0

    def reset(self) -> tuple[np.ndarray, np.ndarray]:
        self._t = 0
        return np.array([0.0], dtype=np.float32), np.array([True], dtype=bool)

    def step(self, action: int) -> StepResult:
        if self._t == 0:
            self._t = 1
            return StepResult(
                obs=np.array([1.0], dtype=np.float32),
                reward=0.0,
                terminated=False,
                truncated=False,
                legal_mask=np.array([True], dtype=bool),
                info={"probe": "P3_discount", "t": 1},
            )
        return StepResult(
            obs=np.array([1.0], dtype=np.float32),
            reward=1.0,
            terminated=True,
            truncated=False,
            legal_mask=np.array([True], dtype=bool),
            info={"probe": "P3_discount", "t": 2},
        )


class Probe4Bandit:
    """1-step 2-action bandit: action 0 -> -1, action 1 -> +1.

    Tests whether policy gradients push probability onto the higher-reward action.
    """

    obs_dim = 1
    n_actions = 2

    def __init__(self, seed: int = 0):
        self.rng = np.random.default_rng(seed)

    def reset(self) -> tuple[np.ndarray, np.ndarray]:
        return np.array([0.0], dtype=np.float32), np.array([True, True], dtype=bool)

    def step(self, action: int) -> StepResult:
        reward = 1.0 if int(action) == 1 else -1.0
        return StepResult(
            obs=np.array([0.0], dtype=np.float32),
            reward=reward,
            terminated=True,
            truncated=False,
            legal_mask=np.array([True, True], dtype=bool),
            info={"probe": "P4_bandit"},
        )


class Probe5ObsBandit:
    """1-step obs-conditioned bandit: optimal action flips with obs sign.

    obs = [-1] -> action 0 gives +1 (action 1 gives -1)
    obs = [+1] -> action 1 gives +1 (action 0 gives -1)
    Tests joint policy + value conditioning on the observation.
    """

    obs_dim = 1
    n_actions = 2

    def __init__(self, seed: int = 0):
        self.rng = np.random.default_rng(seed)
        self._sign = 1.0

    def reset(self) -> tuple[np.ndarray, np.ndarray]:
        self._sign = float(self.rng.choice([-1.0, 1.0]))
        return np.array([self._sign], dtype=np.float32), np.array([True, True], dtype=bool)

    def step(self, action: int) -> StepResult:
        best = 1 if self._sign > 0 else 0
        reward = 1.0 if int(action) == best else -1.0
        return StepResult(
            obs=np.array([self._sign], dtype=np.float32),
            reward=reward,
            terminated=True,
            truncated=False,
            legal_mask=np.array([True, True], dtype=bool),
            info={"probe": "P5_obs_bandit", "best_action": best},
        )


# ---------------------------------------------------------------------------
# 2. Key & Door (mirrors Slopoly legal masks, forced steps, truncation)
# ---------------------------------------------------------------------------


class KeyAndDoorEnv:
    """Tiny 4-state environment with legal action masks, a forced step, and timeout.

    States:
        0: Start Room    — legal: [WAIT, ADVANCE]         (UNLOCK is illegal)
        1: Narrow Bridge — legal: [ADVANCE] ONLY (forced single-action step!)
        2: Locked Door   — legal: [WAIT, UNLOCK]          (ADVANCE is illegal)
        3: Exited        — terminal state (reward +1.0)

    Actions:
        0: WAIT    (stay put, reward 0)
        1: ADVANCE (0 -> 1 grab key; 1 -> 2 cross bridge)
        2: UNLOCK  (2 -> 3 exit with reward +1.0, terminated=True)

    When `auto_forced=True`, stepping into state 1 automatically executes the
    single legal action `ADVANCE` and lands directly in state 2, while recording
    the forced transition in `info["forced_events"]` — mirroring Slopoly's
    `rules.auto_single_action`.
    """

    obs_dim = 5  # 4 one-hot state + normalized elapsed step
    n_actions = 3
    ACTION_NAMES = ("WAIT", "ADVANCE", "UNLOCK")
    STATE_NAMES = ("Start Room", "Narrow Bridge (forced)", "Locked Door", "Exited")

    def __init__(self, max_steps: int = 5, auto_forced: bool = False, seed: int = 0):
        self.max_steps = int(max_steps)
        self.auto_forced = bool(auto_forced)
        self.rng = np.random.default_rng(seed)
        self.state = 0
        self.steps = 0

    def legal_mask(self, state: int | None = None) -> np.ndarray:
        s = self.state if state is None else state
        if s == 0:
            return np.array([True, True, False], dtype=bool)
        if s == 1:
            return np.array([False, True, False], dtype=bool)
        if s == 2:
            return np.array([True, False, True], dtype=bool)
        return np.array([False, False, False], dtype=bool)

    def _obs(self) -> np.ndarray:
        vec = np.zeros(self.obs_dim, dtype=np.float32)
        vec[self.state] = 1.0
        vec[4] = min(self.steps / max(self.max_steps, 1), 1.0)
        return vec

    def reset(self) -> tuple[np.ndarray, np.ndarray]:
        self.state = 0
        self.steps = 0
        return self._obs(), self.legal_mask()

    def step(self, action: int) -> StepResult:
        action = int(action)
        mask = self.legal_mask()
        if not mask[action]:
            raise ValueError(
                f"Illegal action {action} ({self.ACTION_NAMES[action]}) in state "
                f"{self.state} ({self.STATE_NAMES[self.state]}). Legal mask: {mask.tolist()}"
            )

        prev_state = self.state
        forced_events: list[dict] = []
        reward = 0.0
        terminated = False

        if self.state == 0 and action == 1:
            self.state = 1
        elif self.state == 1 and action == 1:
            self.state = 2
        elif self.state == 2 and action == 2:
            self.state = 3
            reward = 1.0
            terminated = True
        self.steps += 1

        # Auto-advance forced single-action state if enabled
        if self.auto_forced and not terminated and self.state == 1 and self.steps < self.max_steps:
            forced_events.append(
                {
                    "from_state": 1,
                    "action": 1,
                    "action_name": self.ACTION_NAMES[1],
                    "to_state": 2,
                    "forced": True,
                }
            )
            self.state = 2
            self.steps += 1

        truncated = (not terminated) and (self.steps >= self.max_steps)
        return StepResult(
            obs=self._obs(),
            reward=reward,
            terminated=terminated,
            truncated=truncated,
            legal_mask=self.legal_mask(),
            info={
                "prev_state": prev_state,
                "state": self.state,
                "state_name": self.STATE_NAMES[self.state],
                "action": action,
                "action_name": self.ACTION_NAMES[action],
                "forced_step": prev_state == 1,
                "forced_events": forced_events,
                "elapsed_steps": self.steps,
            },
        )


# ---------------------------------------------------------------------------
# 3. 4x4 GridWorld (for M1 Tabular Value / Q-Learning visual lab)
# ---------------------------------------------------------------------------


class GridWorldEnv:
    """Clean 4x4 GridWorld for tabular DP, MC, TD, and Q-Learning."""

    n_rows = 4
    n_cols = 4
    n_states = 16
    n_actions = 4
    ACTION_NAMES = ("UP", "RIGHT", "DOWN", "LEFT")
    DELTAS = ((-1, 0), (0, 1), (1, 0), (0, -1))
    GOAL = (3, 3)
    HAZARDS = frozenset({(1, 1), (2, 3)})

    def __init__(self, step_cost: float = -0.04, slip: float = 0.0, max_steps: int = 30, seed: int = 0):
        self.step_cost = float(step_cost)
        self.slip = float(slip)
        self.max_steps = int(max_steps)
        self.rng = np.random.default_rng(seed)
        self.pos = (0, 0)
        self.steps = 0

    @staticmethod
    def pos_to_state(pos: tuple[int, int]) -> int:
        return pos[0] * 4 + pos[1]

    @staticmethod
    def state_to_pos(s: int) -> tuple[int, int]:
        return divmod(s, 4)

    def reset(self) -> int:
        self.pos = (0, 0)
        self.steps = 0
        return self.pos_to_state(self.pos)

    def step(self, action: int) -> tuple[int, float, bool, bool]:
        action = int(action)
        if self.slip > 0.0 and self.rng.random() < self.slip:
            action = int(self.rng.integers(0, self.n_actions))
        dr, dc = self.DELTAS[action]
        nr = min(max(self.pos[0] + dr, 0), self.n_rows - 1)
        nc = min(max(self.pos[1] + dc, 0), self.n_cols - 1)
        self.pos = (nr, nc)
        self.steps += 1

        if self.pos == self.GOAL:
            return self.pos_to_state(self.pos), 1.0, True, False
        if self.pos in self.HAZARDS:
            return self.pos_to_state(self.pos), -1.0, True, False
        truncated = self.steps >= self.max_steps
        return self.pos_to_state(self.pos), self.step_cost, False, truncated


# ---------------------------------------------------------------------------
# 4. 2-Player Rent Race ("Mini-Slopoly" for M5 Rewards & Evaluation)
# ---------------------------------------------------------------------------


class RentRacePlayer(Protocol):
    def act(self, obs: np.ndarray, legal_mask: np.ndarray, rng: np.random.Generator) -> int: ...


class RandomLegalBot:
    """Picks uniformly among legal actions (mirrors Slopoly random baseline)."""

    name = "RandomLegalBot"

    def act(self, obs: np.ndarray, legal_mask: np.ndarray, rng: np.random.Generator) -> int:
        legal = np.flatnonzero(legal_mask)
        return int(rng.choice(legal))


class GreedyBuyerBot:
    """Always buys if legal (mirrors a simple Slopoly scripted bot)."""

    name = "GreedyBuyerBot"

    def act(self, obs: np.ndarray, legal_mask: np.ndarray, rng: np.random.Generator) -> int:
        if legal_mask[1]:
            return 1
        return 0


class CautiousBuyerBot:
    """Buys only if keeping a cash buffer >= 5 (second scripted baseline)."""

    name = "CautiousBuyerBot"

    def act(self, obs: np.ndarray, legal_mask: np.ndarray, rng: np.random.Generator) -> int:
        # obs[0] = my_cash / 15.0, obs[6 + tile] is position; buy only when cash >= 5
        my_cash = obs[0] * 15.0
        if legal_mask[1] and my_cash >= 5.0:
            return 1
        return 0


class RentRaceEnv:
    """6-tile 2-player Mini-Monopoly ('Rent Race').

    Tiles:
        0: GO (+2 cash when passed/landed)
        1: Cheap St   (price=2, rent=1)
        2: Mid St     (price=3, rent=2)
        3: Tax        (-1 cash)
        4: High St    (price=4, rent=3)
        5: Luxury St  (price=5, rent=4)

    Each turn:
      - Current player automatically rolls 1 or 2, moves, resolves GO / Tax / Rent.
      - If bankrupt (cash < 0): game terminates immediately, other player wins.
      - If landing on an unowned property: player chooses action 0 (PASS) or 1 (BUY).
        BUY is masked out if cash < price.
      - Otherwise: turn ends automatically (forced transition) and advances to other player.
      - After `max_rounds` completed rounds (2 * max_rounds player turns):
        game truncates with standings winner by net worth (cash + owned prices).
    """

    TILE_NAMES = ("GO", "Cheap St", "Mid St", "Tax", "High St", "Luxury St")
    PRICES = (0, 2, 3, 0, 4, 5)
    RENTS = (0, 1, 2, 0, 3, 4)
    OWNABLE = (False, True, True, False, True, True)
    ACTION_NAMES = ("PASS", "BUY")
    n_actions = 2
    obs_dim = 17  # ego-centric observation vector

    def __init__(self, max_rounds: int = 18, start_cash: int = 8, seed: int = 0):
        self.max_rounds = int(max_rounds)
        self.start_cash = int(start_cash)
        self.rng = np.random.default_rng(seed)
        self.reset(seed=seed)

    def reset(self, seed: int | None = None) -> None:
        if seed is not None:
            self.rng = np.random.default_rng(seed)
        self.pos = [0, 0]
        self.cash = [self.start_cash, self.start_cash]
        self.owner = [-1] * 6
        self.current_player = 0
        self.turns = 0
        self.terminated = False
        self.truncated = False
        self.winner = -1  # 0, 1, or -2 for draw, -1 while running
        self.pending_buy = False
        self.last_events: list[str] = []
        self._advance_to_decision()

    @property
    def done(self) -> bool:
        return self.terminated or self.truncated

    def net_worth(self, player: int) -> int:
        assets = sum(self.PRICES[i] for i in range(6) if self.owner[i] == player)
        return self.cash[player] + assets

    def legal_mask(self) -> np.ndarray:
        if self.done:
            return np.array([False, False], dtype=bool)
        if not self.pending_buy:
            return np.array([True, False], dtype=bool)
        tile = self.pos[self.current_player]
        can_buy = self.cash[self.current_player] >= self.PRICES[tile]
        return np.array([True, can_buy], dtype=bool)

    def encode(self, me: int) -> np.ndarray:
        opp = 1 - me
        obs = np.zeros(self.obs_dim, dtype=np.float32)
        obs[0] = np.clip(self.cash[me] / 15.0, -1.0, 2.0)
        obs[1] = np.clip(self.cash[opp] / 15.0, -1.0, 2.0)
        obs[2] = self.pos[me] / 5.0
        obs[3] = self.pos[opp] / 5.0
        obs[4] = self.turns / max(2 * self.max_rounds, 1)
        # Ownership for the 4 ownable tiles (1, 2, 4, 5): +1 me, -1 opp, 0 bank
        for idx, tile in enumerate((1, 2, 4, 5)):
            if self.owner[tile] == me:
                obs[5 + idx] = 1.0
            elif self.owner[tile] == opp:
                obs[5 + idx] = -1.0
        # One-hot of my position (6 dims: indices 9..14)
        obs[9 + self.pos[me]] = 1.0
        # Pending tile price normalized + net worth delta
        tile = self.pos[me]
        obs[15] = self.PRICES[tile] / 5.0 if self.pending_buy else 0.0
        obs[16] = np.clip((self.net_worth(me) - self.net_worth(opp)) / 15.0, -2.0, 2.0)
        return obs

    def _check_round_limit(self) -> None:
        if self.turns >= 2 * self.max_rounds and not self.terminated:
            self.truncated = True
            nw0, nw1 = self.net_worth(0), self.net_worth(1)
            if nw0 > nw1:
                self.winner = 0
            elif nw1 > nw0:
                self.winner = 1
            else:
                self.winner = -2
            self.last_events.append(f"round_limit(nw={nw0}v{nw1}, winner={self.winner})")

    def _advance_to_decision(self) -> None:
        """Roll and resolve automatic spaces until a real buy decision or game over."""
        while not self.done:
            p = self.current_player
            opp = 1 - p
            roll = int(self.rng.integers(1, 3))  # 1 or 2 steps
            old_pos = self.pos[p]
            new_pos = (old_pos + roll) % 6
            self.pos[p] = new_pos
            if old_pos + roll >= 6:
                self.cash[p] += 2
                self.last_events.append(f"P{p}:GO(+2)")

            if new_pos == 3:
                self.cash[p] -= 1
                self.last_events.append(f"P{p}:Tax(-1)")
            elif self.OWNABLE[new_pos]:
                owner = self.owner[new_pos]
                if owner == opp:
                    rent = self.RENTS[new_pos]
                    self.cash[p] -= rent
                    self.cash[opp] += rent
                    self.last_events.append(f"P{p}:Rent({rent}->P{opp})")
                elif owner == -1 and self.cash[p] >= self.PRICES[new_pos]:
                    self.pending_buy = True
                    return  # Hand control to current_player for BUY / PASS!

            # Check bankruptcy
            if self.cash[p] < 0:
                self.terminated = True
                self.winner = opp
                self.last_events.append(f"P{p}:Bankrupt(winner=P{opp})")
                return

            # End of turn with no decision needed (forced auto-advance)
            self.turns += 1
            self.current_player = opp
            self._check_round_limit()

    def step_decision(self, action: int) -> None:
        """Apply BUY(1) or PASS(0) for current_player and advance until next decision."""
        if self.done:
            raise RuntimeError("Game is already over.")
        mask = self.legal_mask()
        action = int(action)
        if not mask[action]:
            raise ValueError(f"Illegal action {action} with mask {mask.tolist()}")

        p = self.current_player
        tile = self.pos[p]
        if action == 1 and self.pending_buy:
            self.cash[p] -= self.PRICES[tile]
            self.owner[tile] = p
            self.last_events.append(f"P{p}:BUY({self.TILE_NAMES[tile]})")
        else:
            self.last_events.append(f"P{p}:PASS({self.TILE_NAMES[tile]})")

        self.pending_buy = False
        self.turns += 1
        self.current_player = 1 - p
        self._check_round_limit()
        if not self.done:
            self._advance_to_decision()


class RentRaceSingleAgentEnv:
    """Single-learner view of RentRaceEnv against a fixed opponent.

    Automatically plays opponent decisions in between learner decisions so one
    step from the learner's viewpoint goes from learner decision -> next learner
    decision (or game end), mirroring Slopoly's #18 learner transition.

    Supported `reward_mode` values (for M5 reward design experiments):
      - 'sparse': +1 win, -1 loss, 0 draw at game end; 0 during game.
      - 'naive_hoard': +0.85 per step whenever cash >= start_cash (8) (a classic
        reward-hacking trap: encourages never buying properties and losing on net worth!).
      - 'potential_nw': sparse terminal reward + potential-based net-worth shaping
        F(s, s') = gamma * Phi(s') - Phi(s), where Phi(s) = (nw_me - nw_opp) / 20.
    """

    obs_dim = RentRaceEnv.obs_dim
    n_actions = RentRaceEnv.n_actions

    def __init__(
        self,
        opponent: RentRacePlayer | None = None,
        learner_seat: int = 0,
        reward_mode: str = "sparse",
        gamma: float = 0.99,
        max_rounds: int = 18,
        seed: int = 0,
    ):
        self.opponent = opponent if opponent is not None else RandomLegalBot()
        self.learner_seat = int(learner_seat)
        self.reward_mode = reward_mode
        self.gamma = float(gamma)
        self.rng = np.random.default_rng(seed)
        self.env = RentRaceEnv(max_rounds=max_rounds, seed=seed)

    def _phi(self) -> float:
        me = self.learner_seat
        opp = 1 - me
        return (self.env.net_worth(me) - self.env.net_worth(opp)) / 20.0

    def _play_opponent_turns(self) -> None:
        while not self.env.done and self.env.current_player != self.learner_seat:
            opp = self.env.current_player
            opp_obs = self.env.encode(opp)
            opp_mask = self.env.legal_mask()
            opp_action = self.opponent.act(opp_obs, opp_mask, self.rng)
            self.env.step_decision(opp_action)

    def reset(self, seed: int | None = None) -> tuple[np.ndarray, np.ndarray]:
        if seed is not None:
            self.rng = np.random.default_rng(seed)
        self.env.reset(seed=int(self.rng.integers(0, 1_000_000)))
        self._play_opponent_turns()
        return self.env.encode(self.learner_seat), self.env.legal_mask()

    def step(self, action: int) -> StepResult:
        phi_before = self._phi()
        self.env.last_events.clear()

        if not self.env.done:
            self.env.step_decision(action)
            self._play_opponent_turns()

        phi_after = self._phi()
        me = self.learner_seat
        terminal_r = 0.0
        if self.env.done:
            if self.env.winner == me:
                terminal_r = 1.0
            elif self.env.winner == 1 - me:
                terminal_r = -1.0
            else:
                terminal_r = 0.0

        if self.reward_mode == "sparse":
            reward = terminal_r
        elif self.reward_mode == "naive_hoard":
            # Tempting dense bonus for keeping cash >= start_cash (encourages PASSing -> loses on rent!)
            hoard_bonus = 0.85 if self.env.cash[me] >= self.env.start_cash else 0.0
            reward = terminal_r + hoard_bonus
        elif self.reward_mode == "potential_nw":
            # Potential-based shaping preserves optimal policy for terminating games
            next_phi = 0.0 if self.env.terminated else phi_after
            shaping = self.gamma * next_phi - phi_before
            reward = terminal_r + shaping
        else:
            raise ValueError(f"Unknown reward_mode: {self.reward_mode}")

        return StepResult(
            obs=self.env.encode(me),
            reward=float(reward),
            terminated=self.env.terminated,
            truncated=self.env.truncated,
            legal_mask=self.env.legal_mask(),
            info={
                "winner": self.env.winner,
                "won": self.env.winner == me,
                "draw": self.env.winner == -2,
                "turns": self.env.turns,
                "net_worth_me": self.env.net_worth(me),
                "net_worth_opp": self.env.net_worth(1 - me),
                "events": list(self.env.last_events),
            },
        )
