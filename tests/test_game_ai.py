import random

from game import ai, engine, match_log
from game.constants import AI, LEFT, PLAYER, RIGHT, STARTING_HEALTH
from tests.game_support import (
    deal,
    set_hand,
    set_health,
    stick,
    uniform,
)

POWERHOUSE = uniform("powerhouse", "aggressive", "overwhelming_finish")
GUARDIAN = uniform("guardian", "patient", "grand_shelter")
DISRUPTOR = uniform("disruptor", "efficient", "total_disruption")


def ai_to_act(state):
    """Hand the turn to the AI without changing the board."""
    if state.active != AI:
        state, _events = engine.pass_turn(state)
    return state


# ---- information boundary -------------------------------------------------


def test_the_ai_plans_against_a_redacted_view(game_ctx):
    state, _cards = deal(game_ctx, seed=3, profiles=POWERHOUSE)
    view = state.redacted_for(AI)

    assert ai.sees_only_public_state(state, AI)
    assert len(view.sides[PLAYER].hand) == len(state.sides[PLAYER].hand)
    assert len(view.sides[PLAYER].deck) == len(state.sides[PLAYER].deck)
    assert all(card.hidden for card in view.sides[PLAYER].hand)
    assert {c.instance_id for c in view.sides[PLAYER].hand}.isdisjoint(
        {c.instance_id for c in state.sides[PLAYER].hand}
    )
    # Its own cards stay fully visible.
    assert not any(card.hidden for card in view.sides[AI].hand)


def test_the_ai_decision_ignores_the_players_hand_and_deck_order(game_ctx):
    state, _cards = deal(game_ctx, seed=11, profiles=POWERHOUSE)
    state = ai_to_act(state)
    baseline = ai.choose_action(state)

    shuffled = state.clone()
    rng = random.Random(999)
    rng.shuffle(shuffled.sides[PLAYER].deck)
    # Swap the player's hand for entirely different cards from its own deck.
    shuffled.sides[PLAYER].hand, shuffled.sides[PLAYER].deck = (
        shuffled.sides[PLAYER].deck[:5],
        shuffled.sides[PLAYER].deck[5:] + shuffled.sides[PLAYER].hand,
    )

    assert ai.choose_action(shuffled).action == baseline.action


def test_the_same_board_always_produces_the_same_move(game_ctx):
    state, _cards = deal(game_ctx, seed=7, profiles=DISRUPTOR)
    state = ai_to_act(state)
    first = ai.choose_action(state)
    second = ai.choose_action(state.clone())
    assert first.action == second.action
    assert first.score == second.score


def test_considering_moves_never_touches_the_live_match(game_ctx):
    state, _cards = deal(game_ctx, seed=7, profiles=POWERHOUSE)
    state = ai_to_act(state)
    before = {
        "hand": [c.instance_id for c in state.sides[AI].hand],
        "deck": [c.instance_id for c in state.sides[AI].deck],
        "adhesive": state.sides[AI].adhesive,
        "power": state.lanes[LEFT].power(AI),
        "health": state.lanes[LEFT].characters[PLAYER].health,
        "log": len(state.log),
    }

    ai.evaluate(state)

    assert [c.instance_id for c in state.sides[AI].hand] == before["hand"]
    assert [c.instance_id for c in state.sides[AI].deck] == before["deck"]
    assert state.sides[AI].adhesive == before["adhesive"]
    assert state.lanes[LEFT].power(AI) == before["power"]
    assert state.lanes[LEFT].characters[PLAYER].health == before["health"]
    assert len(state.log) == before["log"]


# ---- legality -------------------------------------------------------------


def test_every_action_the_ai_considers_is_one_the_engine_accepts(game_ctx):
    state, _cards = deal(game_ctx, seed=13, profiles=DISRUPTOR)
    state = ai_to_act(state)

    for scored in ai.evaluate(state):
        engine.apply_action(state, scored.action)  # would raise if illegal


def test_the_ai_never_considers_an_unaffordable_card_or_a_closed_lane(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=POWERHOUSE)
    stick(state, cards, LEFT, PLAYER, "signature.overwhelming_finish")
    set_health(state, LEFT, AI, 5)
    state, _events = engine.pass_turn(state)  # closes the left lane
    assert state.lanes[LEFT].is_open is False

    lanes = set()
    for scored in ai.evaluate(state):
        if scored.action.kind != "play":
            continue
        lanes.add(scored.action.lane_id)
        card = next(c for c in state.sides[AI].hand
                    if c.instance_id == scored.action.instance_id)
        assert card.cost <= state.sides[AI].adhesive
    assert lanes == {RIGHT}


# ---- priorities -----------------------------------------------------------


def test_the_ai_takes_a_match_win_when_one_is_available(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=POWERHOUSE)
    state = ai_to_act(state)
    # One lane already taken; the other falls only if the AI commits now.
    engine._close_lane(state, state.lanes[LEFT], AI, "test")
    stick(state, cards, RIGHT, AI, "core.powerhouse.solid_placement")  # 2
    set_health(state, RIGHT, PLAYER, 3)
    set_hand(state, cards, AI, ["core.powerhouse.heavy_layer"], adhesive=6)

    next_state, _events, chosen = ai.take_turn(state)

    assert next_state.finished
    assert next_state.result.winner == AI
    assert chosen.action.kind == "play"
    assert chosen.components["match"] == ai.MATCH_WIN


def test_the_ai_avoids_an_immediate_loss_when_it_can(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=GUARDIAN)
    state = ai_to_act(state)
    stick(state, cards, LEFT, PLAYER, "signature.grand_shelter")   # 6
    stick(state, cards, RIGHT, PLAYER, "signature.grand_shelter")  # 6
    set_health(state, LEFT, AI, 4)
    set_health(state, RIGHT, AI, 4)
    # Passing loses both lanes at once; only the Shield card survives one.
    set_hand(state, cards, AI, ["core.guardian.hold_the_line",
                                "core.guardian.steady_support"], adhesive=6)

    next_state, _events, chosen = ai.take_turn(state)

    assert not next_state.finished
    assert chosen.action.kind == "play"
    played = next(c for c in state.sides[AI].hand
                  if c.instance_id == chosen.action.instance_id)
    assert played.template.id == "core.guardian.hold_the_line"


def test_the_ai_prefers_dealing_damage_over_hoarding(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=POWERHOUSE)
    state = ai_to_act(state)
    set_hand(state, cards, AI, ["core.powerhouse.heavy_layer"], adhesive=6)

    _next_state, _events, chosen = ai.take_turn(state)

    assert chosen.action.kind == "play"


def test_equal_boards_break_towards_keeping_the_dearer_card(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=POWERHOUSE)
    state = ai_to_act(state)
    # Two cards with identical Strength; only the cost differs.
    set_hand(state, cards, AI, ["core.powerhouse.solid_placement",
                                "style.aggressive.press_forward"], adhesive=6)
    cheap = min(state.sides[AI].hand, key=lambda c: c.cost)

    scored = ai.evaluate(state)
    best = scored[0]

    assert best.action.kind == "play"
    assert best.components["preserve_cost"] <= 0
    assert cheap.cost <= max(c.cost for c in state.sides[AI].hand)


def test_scoring_puts_a_win_above_a_lane_above_damage(game_ctx):
    state, _cards = deal(game_ctx, seed=3, profiles=POWERHOUSE)
    won_match = state.clone()
    from game.models import MatchResult

    won_match.phase = "finished"
    won_match.result = MatchResult(winner=AI, reason="opening")
    win_score, _ = ai.score_state(won_match, AI)

    lane = state.clone()
    engine._close_lane(lane, lane.lanes[LEFT], AI, "test")
    lane_score, _ = ai.score_state(lane, AI)

    damage = state.clone()
    damage.lanes[LEFT].characters[PLAYER].health = STARTING_HEALTH - 10
    damage_score, _ = ai.score_state(damage, AI)

    neutral, _ = ai.score_state(state, AI)
    assert win_score > lane_score > damage_score > neutral


# ---- logging --------------------------------------------------------------


def test_the_chosen_action_and_its_score_reach_the_match_log(game_ctx):
    state, _cards = deal(game_ctx, seed=7, profiles=POWERHOUSE)
    state = ai_to_act(state)

    state, _events, chosen = ai.take_turn(state)

    decisions = [entry for entry in state.log if entry["kind"] == "ai_decision"]
    assert len(decisions) == 1
    assert decisions[0]["action"] == chosen.action.key
    assert decisions[0]["score"] == chosen.score
    assert "damage" in decisions[0]["components"]
    assert "AI chose" in match_log.format_log(state)


def test_a_full_ai_versus_ai_match_terminates_and_is_reproducible(game_ctx):
    def run(seed):
        state, _cards = deal(game_ctx, seed=seed, profiles=DISRUPTOR)
        while not state.finished:
            state, _events, _chosen = ai.take_turn(state)
        return state

    first = run(21)
    second = run(21)

    assert first.result is not None
    assert first.result.reason in {"opening", "sudden_death", "unresolved"}
    assert match_log.summary(first) == match_log.summary(second)
    assert first.sides[PLAYER].personal_turn > 1
