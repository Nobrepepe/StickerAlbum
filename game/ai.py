"""The opponent.

The AI plans against a redacted copy of the match: it sees its own hand,
the complete public board, and nothing but counts where the player's hand
and deck should be. It enumerates every legal action through the same
engine API the player uses, simulates each one all the way through ability
resolution and both-lane damage, and keeps the best-scoring result.

Weights are fixed and documented. There are no difficulty levels, no
personalities, and no deliberate mistakes in v0.1.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from game import engine
from game.constants import SIDES, STARTING_HEALTH
from game.models import Action, MatchState

# Scoring weights, in the design's priority order (18.2). Match outcomes
# dominate lane outcomes, which dominate damage, which outweighs preserving
# the AI's own Health and Shield, which outweighs raw lane advantage.
MATCH_WIN = 1_000_000.0
MATCH_LOSS = -1_000_000.0
MATCH_DRAW = -2_000.0  # better than losing, worse than a match still alive
LANE_WON = 1_000.0
LANE_LOST = -1_000.0
DAMAGE_DEALT = 10.0
OWN_HEALTH = 8.0
OWN_SHIELD = 4.0
ENEMY_SHIELD = -2.0
LANE_ADVANTAGE = 2.0
# Only ever a tie-breaker: when two actions leave identical boards, keep the
# more expensive card in hand.
CARD_PRESERVATION = -0.1


@dataclass(frozen=True)
class ScoredAction:
    action: Action
    score: float
    components: dict = field(default_factory=dict)

    def explain(self) -> str:
        parts = ", ".join(
            f"{name}={value:g}" for name, value in sorted(self.components.items())
            if value
        )
        return f"{self.action.key} -> {self.score:g} [{parts or 'flat'}]"


def score_state(state: MatchState, side: str) -> tuple[float, dict]:
    """Score a resolved board from `side`'s point of view."""
    opponent = state.opponent_of(side)
    components: dict[str, float] = {}

    if state.finished and state.result is not None:
        if state.result.winner == side:
            components["match"] = MATCH_WIN
        elif state.result.winner is None:
            components["match"] = MATCH_DRAW
        else:
            components["match"] = MATCH_LOSS

    lanes_won = sum(1 for lane in state.lanes.values()
                    if not lane.is_open and lane.winner == side)
    lanes_lost = sum(1 for lane in state.lanes.values()
                     if not lane.is_open and lane.winner == opponent)
    if lanes_won:
        components["lanes_won"] = lanes_won * LANE_WON
    if lanes_lost:
        components["lanes_lost"] = lanes_lost * LANE_LOST

    damage = 0.0
    own_health = 0.0
    own_shield = 0.0
    enemy_shield = 0.0
    advantage = 0.0
    for lane in state.open_lanes():
        damage += STARTING_HEALTH - lane.characters[opponent].health
        own_health += lane.characters[side].health
        own_shield += lane.characters[side].shield
        enemy_shield += lane.characters[opponent].shield
        advantage += lane.power(side) - lane.power(opponent)

    components["damage"] = damage * DAMAGE_DEALT
    components["own_health"] = own_health * OWN_HEALTH
    components["own_shield"] = own_shield * OWN_SHIELD
    components["enemy_shield"] = enemy_shield * ENEMY_SHIELD
    components["advantage"] = advantage * LANE_ADVANTAGE

    return sum(components.values()), components


def evaluate(state: MatchState, side: str | None = None) -> tuple[ScoredAction, ...]:
    """Score every legal action, best first.

    Simulation runs on copies, so nothing here can reach the live match.
    """
    side = side or state.active
    view = state.redacted_for(side)
    scored: list[ScoredAction] = []

    for action in engine.legal_actions(view):
        outcome, _events = engine.apply_action(view, action)
        score, components = score_state(outcome, side)
        if action.kind == "play":
            card = next(c for c in view.sides[side].hand
                        if c.instance_id == action.instance_id)
            components["preserve_cost"] = card.cost * CARD_PRESERVATION
            score += components["preserve_cost"]
        scored.append(ScoredAction(action=action, score=score, components=components))

    # Ties break on the action's stable description, never on enumeration
    # order, so the same board always produces the same move.
    scored.sort(key=lambda s: (-s.score, s.action.key))
    return tuple(scored)


def choose_action(state: MatchState, side: str | None = None) -> ScoredAction:
    options = evaluate(state, side)
    if not options:  # pragma: no cover - the match is over
        raise ValueError("No legal action available")
    return options[0]


def take_turn(state: MatchState, side: str | None = None):
    """Choose and play one action, recording why it was chosen."""
    from game.match_log import record_ai_decision

    chosen = choose_action(state, side)
    next_state, events = engine.apply_action(state, chosen.action)
    record_ai_decision(next_state, chosen)
    return next_state, events, chosen


def sees_only_public_state(state: MatchState, side: str) -> bool:
    """Sanity check used by the tests: the view the AI plans against must
    contain no readable opponent card."""
    view = state.redacted_for(side)
    opponent = view.opponent_of(side)
    return all(
        card.hidden
        for zone in (view.sides[opponent].hand, view.sides[opponent].deck)
        for card in zone
    ) and all(side_id in SIDES for side_id in view.sides)
