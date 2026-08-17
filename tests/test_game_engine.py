import pytest

from game import engine
from game.constants import (
    AI,
    CENTER,
    COLLECTION,
    LEFT,
    MAXIMUM_HAND,
    PLAYER,
    RIGHT,
    STARTING_HEALTH,
)
from game.errors import IllegalActionError
from tests.game_support import (
    deal,
    event_kinds,
    events_of,
    find_card,
    health,
    only_event,
    set_hand,
    set_health,
    stick,
    uniform,
)

FLAT = uniform("powerhouse", "aggressive", "overwhelming_finish")


# ---- setup ---------------------------------------------------------------


def test_match_starts_with_two_lanes_full_health_and_five_card_hands(game_ctx):
    state, cards = deal(game_ctx, seed=3)

    assert state.phase == "opening"
    assert sorted(state.lanes) == [LEFT, RIGHT]
    for lane in state.lanes.values():
        for side in (PLAYER, AI):
            assert lane.characters[side].health == STARTING_HEALTH
            assert lane.characters[side].shield == 0
    for side in (PLAYER, AI):
        assert len(state.sides[side].hand) == 5
        assert len(state.sides[side].deck) == 15
        assert state.sides[side].discard == []
    assert state.lanes[LEFT].characters[PLAYER].character_id == "TST_C01"
    assert state.lanes[RIGHT].characters[PLAYER].character_id == "TST_C02"
    assert state.active == PLAYER


def test_the_player_takes_the_first_turn_with_one_adhesive(game_ctx):
    state, _cards = deal(game_ctx, seed=3)
    assert state.active == PLAYER
    assert state.sides[PLAYER].personal_turn == 1
    assert state.sides[PLAYER].adhesive == state.sides[PLAYER].max_adhesive == 1
    # No draw on a first personal turn: the opening hand was just dealt.
    assert len(state.sides[PLAYER].hand) == 5
    assert state.sides[AI].personal_turn == 0


def test_the_same_seed_and_setup_deal_the_same_match(game_ctx):
    first, _ = deal(game_ctx, seed=99)
    second, _ = deal(game_ctx, seed=99)
    third, _ = deal(game_ctx, seed=100)

    def order(state, side):
        return [c.instance_id for c in state.sides[side].hand + state.sides[side].deck]

    assert order(first, PLAYER) == order(second, PLAYER)
    assert order(first, AI) == order(second, AI)
    assert order(first, PLAYER) != order(third, PLAYER)


def test_the_opening_hand_is_redrawn_once_when_it_has_no_cheap_real_card(game_ctx):
    # Search the seeds for one that triggers the protection, so the rule is
    # exercised against a genuinely dealt hand rather than a rigged one.
    for seed in range(1, 300):
        state, _cards = deal(game_ctx, seed=seed)
        redraws = events_of(state.events, "opening_hand_redrawn")
        if redraws:
            break
    else:  # pragma: no cover - the protection is common enough
        pytest.skip("no seed in range produced a protected hand")

    for redraw in redraws:
        side = redraw.data["side"]
        assert len(redraw.data["returned"]) == 5
        assert len(state.sides[side].hand) == 5
        assert len(state.sides[side].deck) == 15
        # Exactly one redraw per side, whatever the second hand looks like.
        assert len([r for r in redraws if r.data["side"] == side]) == 1


def test_a_fully_blank_collection_deck_still_deals_a_hand(game_ctx):
    """The player owns nothing, so no hand can ever satisfy the protection."""
    state, _cards = deal(game_ctx, seed=5, mode=COLLECTION)

    assert all(card.is_blank for card in state.sides[PLAYER].hand)
    assert len(state.sides[PLAYER].hand) == 5
    assert len(events_of(state.events, "opening_hand_redrawn")) == 1
    assert not any(card.is_blank for card in state.sides[AI].hand)


# ---- adhesive, drawing and passing ---------------------------------------


def test_adhesive_follows_the_personal_turn_number_and_caps_at_six(game_ctx):
    state, _cards = deal(game_ctx, seed=3, profiles=FLAT)
    seen = []
    while not state.finished and state.sides[PLAYER].personal_turn < 9:
        if state.active == PLAYER:
            seen.append((state.sides[PLAYER].personal_turn,
                         state.sides[PLAYER].max_adhesive))
        state, _events = engine.pass_turn(state)
    assert seen[:8] == [(1, 1), (2, 2), (3, 3), (4, 4), (5, 5), (6, 6), (7, 6), (8, 6)]


def test_unspent_adhesive_is_not_banked(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=FLAT)
    for _ in range(4):  # reach a turn with room to spare
        state, _ = engine.pass_turn(state)
    assert state.active == PLAYER
    before = state.sides[PLAYER].adhesive
    card = set_hand(state, cards, PLAYER, ["core.powerhouse.solid_placement"])[0]
    state, _ = engine.play_card(state, card.instance_id, LEFT)
    state, _ = engine.pass_turn(state)  # AI
    assert state.sides[PLAYER].adhesive == before + 1  # refilled, not accumulated


def test_a_normal_turn_draws_one_card(game_ctx):
    state, _cards = deal(game_ctx, seed=3)
    state, _ = engine.pass_turn(state)  # player turn 1
    state, events = engine.pass_turn(state)  # ai turn 1 -> player turn 2
    drawn = events_of(events, "card_drawn")
    assert len(drawn) == 1 and drawn[0].data["side"] == PLAYER
    assert len(state.sides[PLAYER].hand) == 6


def test_drawing_stops_at_the_seven_card_hand_limit(game_ctx):
    state, _cards = deal(game_ctx, seed=3)
    state.sides[PLAYER].hand = state.sides[PLAYER].hand + state.sides[PLAYER].deck[:2]
    state.sides[PLAYER].deck = state.sides[PLAYER].deck[2:]
    assert len(state.sides[PLAYER].hand) == MAXIMUM_HAND

    deck_before = len(state.sides[PLAYER].deck)
    state, _ = engine.pass_turn(state)
    state, events = engine.pass_turn(state)

    assert len(state.sides[PLAYER].hand) == MAXIMUM_HAND
    assert len(state.sides[PLAYER].deck) == deck_before  # the card stayed in the deck
    assert events_of(events, "draw_skipped")


def test_an_empty_deck_simply_draws_nothing(game_ctx):
    state, _cards = deal(game_ctx, seed=3)
    state.sides[PLAYER].deck = []
    state, _ = engine.pass_turn(state)
    state, events = engine.pass_turn(state)
    assert events_of(events, "draw_skipped")
    assert not state.finished


def test_passing_is_always_legal_and_still_resolves_both_lanes(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=FLAT)
    stick(state, cards, LEFT, PLAYER, "core.powerhouse.solid_placement")
    stick(state, cards, RIGHT, AI, "core.powerhouse.heavy_layer")

    assert any(action.kind == "pass" for action in engine.legal_actions(state))
    state, events = engine.pass_turn(state)

    strikes = {e.data["lane"]: e for e in events_of(events, "lane_strike")}
    assert strikes[LEFT].data["defender"] == AI and strikes[LEFT].data["amount"] == 2
    assert strikes[RIGHT].data["defender"] == PLAYER and strikes[RIGHT].data["amount"] == 3
    assert health(state, LEFT, AI) == 28
    assert health(state, RIGHT, PLAYER) == 27


def test_sides_alternate_one_turn_each(game_ctx):
    state, _cards = deal(game_ctx, seed=3)
    order = []
    for _ in range(6):
        order.append(state.active)
        state, _ = engine.pass_turn(state)
    assert order == [PLAYER, AI, PLAYER, AI, PLAYER, AI]


# ---- playing and lane resolution -----------------------------------------


def test_playing_a_card_pays_adhesive_and_sticks_it(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=FLAT)
    card = set_hand(state, cards, PLAYER, ["core.powerhouse.solid_placement"],
                    adhesive=1)[0]

    state, events = engine.play_card(state, card.instance_id, LEFT, drop=(0.25, 0.75))

    played = only_event(events, "card_played")
    stuck = only_event(events, "sticker_stuck")
    assert played.data["cost"] == 1 and played.data["adhesive_left"] == 0
    assert stuck.data["drop_x"] == 0.25 and stuck.data["drop_y"] == 0.75
    assert state.lanes[LEFT].power(PLAYER) == 2
    assert state.sides[PLAYER].hand == []
    # A played card is on the board, not in the discard pile.
    assert state.sides[PLAYER].discard == []


def test_cards_from_either_starter_can_go_into_either_lane(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=FLAT)
    card = find_card(cards, PLAYER, "core.powerhouse.solid_placement", "TST_C01")
    set_hand(state, cards, PLAYER, [], adhesive=1)
    state.sides[PLAYER].hand = [card]

    state, _events = engine.play_card(state, card.instance_id, RIGHT)
    assert state.lanes[RIGHT].power(PLAYER) == 2


def test_the_engine_refuses_illegal_commands(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=FLAT)
    expensive = set_hand(state, cards, PLAYER, ["signature.overwhelming_finish"],
                         adhesive=1)[0]
    ai_card = cards.opening[AI][0]

    with pytest.raises(IllegalActionError, match="Adhesive"):
        engine.play_card(state, expensive.instance_id, LEFT)
    with pytest.raises(IllegalActionError, match="not in the acting side's hand"):
        engine.play_card(state, ai_card.instance_id, LEFT)
    with pytest.raises(IllegalActionError, match="Unknown lane"):
        engine.play_card(state, expensive.instance_id, "middle")


def test_both_open_lanes_deal_the_full_difference_every_turn(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=FLAT)
    stick(state, cards, LEFT, PLAYER, "core.powerhouse.solid_placement")   # 2
    stick(state, cards, LEFT, AI, "core.powerhouse.gather_force")          # 1
    stick(state, cards, RIGHT, AI, "signature.overwhelming_finish")        # 9
    stick(state, cards, RIGHT, PLAYER, "core.powerhouse.heavy_layer")      # 3

    state, events = engine.pass_turn(state)

    strikes = {e.data["lane"]: e.data for e in events_of(events, "lane_strike")}
    assert strikes[LEFT]["amount"] == 1 and strikes[LEFT]["defender"] == AI
    assert strikes[RIGHT]["amount"] == 6 and strikes[RIGHT]["defender"] == PLAYER
    assert health(state, LEFT, AI) == 29
    assert health(state, RIGHT, PLAYER) == 24


def test_a_tied_lane_deals_no_damage(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=FLAT)
    stick(state, cards, LEFT, PLAYER, "core.powerhouse.solid_placement")
    stick(state, cards, LEFT, AI, "core.powerhouse.solid_placement")

    state, events = engine.pass_turn(state)

    assert not events_of(events, "lane_strike")
    assert health(state, LEFT, AI) == health(state, LEFT, PLAYER) == STARTING_HEALTH


def test_shield_absorbs_before_health_and_persists(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=FLAT)
    stick(state, cards, LEFT, PLAYER, "signature.overwhelming_finish")  # 9
    set_health(state, LEFT, AI, STARTING_HEALTH, shield=4)

    state, events = engine.pass_turn(state)

    strike = only_event(events, "lane_strike").data
    assert strike["shield_absorbed"] == 4
    assert strike["health_damage"] == 5
    assert state.lanes[LEFT].characters[AI].shield == 0
    assert health(state, LEFT, AI) == 25


def test_shield_larger_than_the_strike_survives_it(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=FLAT)
    stick(state, cards, LEFT, PLAYER, "core.powerhouse.solid_placement")  # 2
    set_health(state, LEFT, AI, STARTING_HEALTH, shield=6)

    state, events = engine.pass_turn(state)

    assert only_event(events, "lane_strike").data["health_damage"] == 0
    assert state.lanes[LEFT].characters[AI].shield == 4
    assert health(state, LEFT, AI) == STARTING_HEALTH


def test_stuck_strength_keeps_striking_every_turn(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=FLAT)
    stick(state, cards, LEFT, PLAYER, "core.powerhouse.solid_placement")

    for expected in (28, 26, 24):
        state, _ = engine.pass_turn(state)
        assert health(state, LEFT, AI) == expected


# ---- lane closure --------------------------------------------------------


def test_a_lane_closes_when_a_character_falls_and_becomes_untargetable(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=FLAT)
    stick(state, cards, LEFT, PLAYER, "signature.overwhelming_finish")
    set_health(state, LEFT, AI, 5)

    state, events = engine.pass_turn(state)

    closed = only_event(events, "lane_closed").data
    assert closed["lane"] == LEFT and closed["winner"] == PLAYER
    assert closed["reason"] == "knockout"
    lane = state.lanes[LEFT]
    assert lane.is_open is False
    # The board stays visible: closing a lane never clears it.
    assert lane.power(PLAYER) == 9
    assert state.open_lane_ids() == (RIGHT,)


def test_a_closed_lane_takes_no_further_damage_and_rejects_plays(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=FLAT)
    stick(state, cards, LEFT, PLAYER, "signature.overwhelming_finish")
    set_health(state, LEFT, AI, 5)
    state, _ = engine.pass_turn(state)
    assert health(state, LEFT, AI) == 0

    state, _ = engine.pass_turn(state)  # ai turn
    assert health(state, LEFT, AI) == 0

    card = set_hand(state, cards, PLAYER, ["core.powerhouse.solid_placement"],
                    adhesive=1)[0]
    with pytest.raises(IllegalActionError, match="closed"):
        engine.play_card(state, card.instance_id, LEFT)
    assert all(lane == RIGHT for _card, lane in engine.legal_plays(state))


def test_cards_of_a_defeated_character_still_play_into_the_open_lane(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=FLAT)
    stick(state, cards, LEFT, AI, "signature.overwhelming_finish")
    set_health(state, LEFT, PLAYER, 5)
    state, _ = engine.pass_turn(state)
    assert state.lanes[LEFT].is_open is False

    # TST_C01 lost the left lane, but its stickers are still in the shared
    # hand and deck (design 6.2) and belong in the surviving lane.
    fallen_card = find_card(cards, PLAYER, "core.powerhouse.solid_placement", "TST_C01")
    state.sides[PLAYER].hand = [fallen_card]
    state.sides[PLAYER].adhesive = 1
    state, _ = engine.pass_turn(state)  # ai
    state, _events = engine.play_card(state, fallen_card.instance_id, RIGHT)

    assert state.lanes[RIGHT].power(PLAYER) == 2


# ---- opening outcomes ----------------------------------------------------


@pytest.mark.parametrize("left, right, winner, phase", [
    (PLAYER, PLAYER, PLAYER, "finished"),
    (AI, AI, AI, "finished"),
    (PLAYER, "draw", PLAYER, "finished"),
    ("draw", PLAYER, PLAYER, "finished"),
    (AI, "draw", AI, "finished"),
    ("draw", AI, AI, "finished"),
    (PLAYER, AI, None, "sudden_death"),
    (AI, PLAYER, None, "sudden_death"),
    ("draw", "draw", None, "sudden_death"),
])
def test_every_opening_result_from_the_design_table(game_ctx, left, right, winner, phase):
    state, _cards = deal(game_ctx, seed=3, profiles=FLAT)
    engine._close_lane(state, state.lanes[LEFT], left, "test")
    engine._close_lane(state, state.lanes[RIGHT], right, "test")

    engine._evaluate_outcome(state)

    assert state.phase == phase
    if phase == "finished":
        assert state.result.winner == winner
        assert state.result.reason == "opening"


# ---- sudden death --------------------------------------------------------


def _into_sudden_death(game_ctx, seed=3):
    state, cards = deal(game_ctx, seed=seed, profiles=FLAT)
    stick(state, cards, LEFT, PLAYER, "signature.overwhelming_finish")
    stick(state, cards, RIGHT, AI, "signature.overwhelming_finish")
    set_health(state, LEFT, AI, 5)
    set_health(state, RIGHT, PLAYER, 5)
    state, events = engine.pass_turn(state)
    return state, cards, events


def test_a_split_opening_starts_a_fresh_central_sudden_death(game_ctx):
    state, cards, events = _into_sudden_death(game_ctx)

    assert state.phase == "sudden_death"
    assert events_of(events, "sudden_death_started")
    assert state.lanes[LEFT].is_open is False and state.lanes[RIGHT].is_open is False
    # The opening lanes stay as an inactive record.
    assert state.lanes[LEFT].power(PLAYER) == 9

    center = state.lanes[CENTER]
    assert center.is_open
    assert center.characters[PLAYER].character_id == "TST_C03"
    assert center.characters[AI].character_id == "TST_C06"
    assert center.characters[PLAYER].health == STARTING_HEALTH
    assert center.characters[PLAYER].shield == 0

    for side in (PLAYER, AI):
        assert len(state.sides[side].hand) == 5
        assert len(state.sides[side].deck) == 5
        assert {c.character_id for c in state.sides[side].hand} <= {
            "TST_C03" if side == PLAYER else "TST_C06"
        }


def test_sudden_death_restarts_the_adhesive_curve_at_three(game_ctx):
    state, _cards, _events = _into_sudden_death(game_ctx)

    assert state.active == PLAYER
    assert state.sides[PLAYER].personal_turn == 1
    assert state.sides[PLAYER].adhesive == 3
    # No draw on the first sudden-death turn either: the hand was just dealt.
    assert len(state.sides[PLAYER].hand) == 5

    seen = []
    while not state.finished and state.sides[PLAYER].personal_turn < 6:
        if state.active == PLAYER:
            seen.append(state.sides[PLAYER].max_adhesive)
        state, _ = engine.pass_turn(state)
    assert seen[:5] == [3, 4, 5, 6, 6]


def test_only_the_central_lane_resolves_in_sudden_death(game_ctx):
    state, cards, _events = _into_sudden_death(game_ctx)
    left_health = health(state, LEFT, AI)
    stick(state, cards, CENTER, PLAYER, "core.powerhouse.solid_placement")

    state, events = engine.pass_turn(state)

    lanes = {e.data["lane"] for e in events_of(events, "lane_strike")}
    assert lanes == {CENTER}
    assert health(state, LEFT, AI) == left_health


def test_the_first_reserve_to_fall_loses_the_match(game_ctx):
    state, cards, _events = _into_sudden_death(game_ctx)
    stick(state, cards, CENTER, PLAYER, "signature.overwhelming_finish")
    set_health(state, CENTER, AI, 5)

    state, events = engine.pass_turn(state)

    assert state.finished
    assert state.result.winner == PLAYER
    assert state.result.reason == "sudden_death"
    assert only_event(events, "match_ended").data["winner"] == PLAYER


# ---- exhaustion and stalemate --------------------------------------------


def test_empty_decks_alone_do_not_end_a_lane(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=FLAT)
    stick(state, cards, LEFT, PLAYER, "core.powerhouse.solid_placement")
    for side in (PLAYER, AI):
        state.sides[side].deck = []

    state, _ = engine.pass_turn(state)

    assert state.lanes[LEFT].is_open
    assert health(state, LEFT, AI) == 28


def test_a_tied_lane_nobody_can_change_is_decided_on_health(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=FLAT)
    for side in (PLAYER, AI):
        state.sides[side].deck = []
        state.sides[side].hand = []
    stick(state, cards, LEFT, PLAYER, "core.powerhouse.solid_placement")
    stick(state, cards, LEFT, AI, "core.powerhouse.solid_placement")
    stick(state, cards, RIGHT, PLAYER, "signature.overwhelming_finish")
    set_health(state, LEFT, PLAYER, 20)
    set_health(state, LEFT, AI, 12)

    state, events = engine.pass_turn(state)

    closed = {e.data["lane"]: e.data for e in events_of(events, "lane_closed")}
    assert closed[LEFT]["reason"] == "stalemate"
    assert closed[LEFT]["winner"] == PLAYER


def test_a_tied_lane_with_equal_health_is_a_drawn_lane(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=FLAT)
    for side in (PLAYER, AI):
        state.sides[side].deck = []
        state.sides[side].hand = []
    stick(state, cards, LEFT, PLAYER, "core.powerhouse.solid_placement")
    stick(state, cards, LEFT, AI, "core.powerhouse.solid_placement")
    stick(state, cards, RIGHT, PLAYER, "core.powerhouse.solid_placement")
    stick(state, cards, RIGHT, AI, "core.powerhouse.solid_placement")

    state, _events = engine.pass_turn(state)

    assert state.phase == "sudden_death"  # both lanes drawn
    assert state.lanes[LEFT].winner == "draw"


def test_a_blank_only_hand_cannot_prevent_a_stalemate(game_ctx):
    state, cards = deal(game_ctx, seed=5, mode=COLLECTION)
    for side in (PLAYER, AI):
        state.sides[side].deck = []
    state.sides[AI].hand = []
    assert all(card.is_blank for card in state.sides[PLAYER].hand)
    stick(state, cards, LEFT, PLAYER, "blank.missing_slot")
    set_health(state, LEFT, PLAYER, 25)
    set_health(state, LEFT, AI, 11)

    state, events = engine.pass_turn(state)

    assert {e.data["lane"] for e in events_of(events, "lane_closed")} >= {LEFT}
    assert state.lanes[LEFT].winner == PLAYER


def test_a_playable_card_in_hand_keeps_a_tied_lane_alive(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=FLAT)
    for side in (PLAYER, AI):
        state.sides[side].deck = []
    set_hand(state, cards, PLAYER, ["core.powerhouse.solid_placement"])
    state.sides[AI].hand = []
    stick(state, cards, LEFT, PLAYER, "core.powerhouse.heavy_layer")
    stick(state, cards, LEFT, AI, "core.powerhouse.heavy_layer")

    state, events = engine.pass_turn(state)

    assert not events_of(events, "lane_closed")
    assert state.lanes[LEFT].is_open


def test_an_endless_board_stops_at_the_turn_limit_instead_of_looping(game_ctx):
    state, _cards = deal(game_ctx, seed=3, profiles=FLAT)
    for side in (PLAYER, AI):
        state.sides[side].deck = []
        # Cards that could change a lane, so the stalemate rule never fires.
        state.sides[side].hand = [
            c for c in _cards_for(state, side) if c.template.cost >= 5
        ][:2]

    while not state.finished:
        state, _ = engine.pass_turn(state)

    assert state.result.winner is None
    assert state.result.reason == "unresolved"


def _cards_for(state, side):
    return list(state.cards.opening[side])


# ---- events and log ------------------------------------------------------


def test_commands_return_ordered_events_and_never_mutate_the_old_state(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=FLAT)
    card = set_hand(state, cards, PLAYER, ["core.powerhouse.solid_placement"],
                    adhesive=1)[0]
    before = state

    after, events = engine.play_card(state, card.instance_id, LEFT)

    assert before.lanes[LEFT].power(PLAYER) == 0
    assert after.lanes[LEFT].power(PLAYER) == 2
    assert before.sides[PLAYER].hand and not after.sides[PLAYER].hand
    kinds = event_kinds(events)
    assert kinds.index("card_played") < kinds.index("sticker_stuck")
    assert kinds.index("sticker_stuck") < kinds.index("lane_power")
    assert kinds[-1] == "turn_started"


def test_the_log_records_the_seed_deck_order_and_every_event(game_ctx):
    state, _cards = deal(game_ctx, seed=42)
    setup_entry = state.log[0]

    assert setup_entry["kind"] == "setup"
    assert setup_entry["seed"] == 42
    assert setup_entry["squads"][PLAYER]["left"] == "TST_C01"
    assert setup_entry["profiles"]["TST_C01"]["core"]
    shuffles = [e for e in state.log if e.get("event") == "deck_shuffled"]
    assert len(shuffles) == 2
    assert len(shuffles[0]["data"]["order"]) == 20
