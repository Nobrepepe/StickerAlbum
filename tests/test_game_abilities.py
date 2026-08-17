"""Every ability operation, every authored condition, every one-lane fallback."""

import pytest

from game import engine
from game.constants import AI, CENTER, LEFT, PLAYER, RIGHT
from game.errors import IllegalActionError
from tests.game_support import (
    deal,
    events_of,
    only_event,
    set_hand,
    set_health,
    stick,
    uniform,
)

POWERHOUSE = uniform("powerhouse", "aggressive", "overwhelming_finish")
GUARDIAN = uniform("guardian", "patient", "grand_shelter")
DISRUPTOR = uniform("disruptor", "efficient", "total_disruption")
TACTICIAN = uniform("tactician", "efficient", "master_reposition")


def play(state, cards, template_id, lane=LEFT, targets=(), adhesive=6, side=PLAYER):
    card = set_hand(state, cards, side, [template_id], adhesive=adhesive)[0]
    return engine.play_card(state, card.instance_id, lane, targets)


def step_for(state, cards, template_id, lane=LEFT, adhesive=6):
    card = set_hand(state, cards, PLAYER, [template_id], adhesive=adhesive)[0]
    return card, engine.target_step(state, card.instance_id, lane)


def close_right_lane(state):
    """Leave the match in a genuine one-lane state."""
    engine._close_lane(state, state.lanes[RIGHT], PLAYER, "test")


def strength_of(state, sticker_id):
    return state.find_stuck(sticker_id).current_strength


# ---- Boost ---------------------------------------------------------------


def test_gather_force_only_grows_with_a_friendly_sticker_already_there(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=POWERHOUSE)

    alone, _events = play(state, cards, "core.powerhouse.gather_force")
    assert alone.lanes[LEFT].power(PLAYER) == 1

    state, cards = deal(game_ctx, seed=3, profiles=POWERHOUSE)
    stick(state, cards, LEFT, PLAYER, "core.powerhouse.solid_placement")  # 2
    supported, events = play(state, cards, "core.powerhouse.gather_force")
    assert supported.lanes[LEFT].power(PLAYER) == 4  # 2 + (1 + 1)
    assert only_event(events, "sticker_boosted").data["amount"] == 1


def test_gather_force_ignores_a_friendly_sticker_in_the_other_lane(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=POWERHOUSE)
    stick(state, cards, RIGHT, PLAYER, "core.powerhouse.solid_placement")

    state, _events = play(state, cards, "core.powerhouse.gather_force", lane=LEFT)

    assert state.lanes[LEFT].power(PLAYER) == 1


def test_reinforce_may_boost_another_friendly_sticker_or_skip(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=POWERHOUSE)
    ally = stick(state, cards, LEFT, PLAYER, "core.powerhouse.solid_placement")
    card, step = step_for(state, cards, "core.powerhouse.reinforce")

    assert step.candidates == (ally.instance_id,)
    assert step.optional is True and step.maximum == 1

    boosted, _ = engine.play_card(state, card.instance_id, LEFT, ((ally.instance_id,),))
    assert strength_of(boosted, ally.instance_id) == 3
    assert boosted.lanes[LEFT].power(PLAYER) == 6  # 3 + 3

    skipped, _ = engine.play_card(state, card.instance_id, LEFT, ((),))
    assert strength_of(skipped, ally.instance_id) == 2
    assert skipped.lanes[LEFT].power(PLAYER) == 5


def test_a_card_cannot_boost_itself_through_a_chosen_target(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=POWERHOUSE)
    stick(state, cards, LEFT, PLAYER, "core.powerhouse.solid_placement")
    card, step = step_for(state, cards, "core.powerhouse.reinforce")

    assert card.instance_id not in step.candidates
    with pytest.raises(IllegalActionError, match="Illegal target"):
        engine.play_card(state, card.instance_id, LEFT, ((card.instance_id,),))


def test_an_ability_with_no_legal_target_asks_for_nothing(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=POWERHOUSE)
    card, step = step_for(state, cards, "core.powerhouse.reinforce")

    assert step is None  # nothing else in the lane, so no choice at all
    resolved, _events = engine.play_card(state, card.instance_id, LEFT)
    assert resolved.lanes[LEFT].power(PLAYER) == 3
    with pytest.raises(IllegalActionError, match="More target selections"):
        engine.play_card(state, card.instance_id, LEFT, ((card.instance_id,),))


def test_turn_the_tide_grows_only_when_the_lane_was_behind(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=POWERHOUSE)
    stick(state, cards, LEFT, AI, "signature.overwhelming_finish")  # 9
    behind, _ = play(state, cards, "core.powerhouse.turn_the_tide")
    assert behind.lanes[LEFT].power(PLAYER) == 7  # 5 + 2

    state, cards = deal(game_ctx, seed=3, profiles=POWERHOUSE)
    stick(state, cards, LEFT, PLAYER, "signature.overwhelming_finish")
    ahead, _ = play(state, cards, "core.powerhouse.turn_the_tide")
    assert ahead.lanes[LEFT].power(PLAYER) == 14  # 9 + 5, no bonus


def test_being_level_is_neither_ahead_nor_behind(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=POWERHOUSE)
    stick(state, cards, LEFT, PLAYER, "core.powerhouse.heavy_layer")  # 3
    stick(state, cards, LEFT, AI, "core.powerhouse.heavy_layer")      # 3

    state, _events = play(state, cards, "core.powerhouse.turn_the_tide")

    assert state.lanes[LEFT].power(PLAYER) == 8  # 3 + 5, no bonus


def test_built_to_last_boosts_up_to_two_friends_and_may_stop_early(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=POWERHOUSE)
    first = stick(state, cards, LEFT, PLAYER, "core.powerhouse.solid_placement")
    second = stick(state, cards, LEFT, PLAYER, "core.powerhouse.heavy_layer")
    card, step = step_for(state, cards, "core.powerhouse.built_to_last")

    assert step.maximum == 2
    assert set(step.candidates) == {first.instance_id, second.instance_id}

    both, _ = engine.play_card(state, card.instance_id, LEFT,
                               ((first.instance_id, second.instance_id),))
    assert strength_of(both, first.instance_id) == 3
    assert strength_of(both, second.instance_id) == 4

    one, _ = engine.play_card(state, card.instance_id, LEFT, ((second.instance_id,),))
    assert strength_of(one, first.instance_id) == 2
    assert strength_of(one, second.instance_id) == 4

    third = stick(state, cards, LEFT, PLAYER, "core.powerhouse.gather_force")
    with pytest.raises(IllegalActionError, match="up to 2"):
        engine.play_card(state, card.instance_id, LEFT,
                         ((first.instance_id, second.instance_id,
                           third.instance_id),))


def test_the_same_target_cannot_be_chosen_twice(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=POWERHOUSE)
    ally = stick(state, cards, LEFT, PLAYER, "core.powerhouse.solid_placement")
    card, _step = step_for(state, cards, "core.powerhouse.built_to_last")

    with pytest.raises(IllegalActionError, match="cannot be chosen twice"):
        engine.play_card(state, card.instance_id, LEFT,
                         ((ally.instance_id, ally.instance_id),))


# ---- Shield --------------------------------------------------------------


def test_cover_cards_shield_the_allied_character_in_that_lane(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=GUARDIAN)

    state, events = play(state, cards, "core.guardian.hold_the_line", lane=RIGHT)

    shield = only_event(events, "shield_gained").data
    assert shield["amount"] == 5 and shield["lane"] == RIGHT
    assert state.lanes[RIGHT].characters[PLAYER].shield == 5
    assert state.lanes[LEFT].characters[PLAYER].shield == 0
    assert state.lanes[RIGHT].characters[AI].shield == 0


def test_shared_protection_covers_every_living_allied_character(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=GUARDIAN)

    state, events = play(state, cards, "core.guardian.shared_protection")

    assert len(events_of(events, "shield_gained")) == 2
    assert state.lanes[LEFT].characters[PLAYER].shield == 2
    assert state.lanes[RIGHT].characters[PLAYER].shield == 2


def test_shared_protection_in_a_one_lane_state_covers_only_that_character(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=GUARDIAN)
    close_right_lane(state)

    state, events = play(state, cards, "core.guardian.safe_ground")

    assert len(events_of(events, "shield_gained")) == 1
    assert state.lanes[LEFT].characters[PLAYER].shield == 4
    assert state.lanes[RIGHT].characters[PLAYER].shield == 0


def test_grand_shelter_covers_this_lane_heavily_and_the_other_lightly(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=GUARDIAN)

    two_lanes, _ = play(state, cards, "signature.grand_shelter", lane=LEFT)
    assert two_lanes.lanes[LEFT].characters[PLAYER].shield == 8
    assert two_lanes.lanes[RIGHT].characters[PLAYER].shield == 4

    close_right_lane(state)
    one_lane, events = play(state, cards, "signature.grand_shelter", lane=LEFT)
    assert one_lane.lanes[LEFT].characters[PLAYER].shield == 8
    assert one_lane.lanes[RIGHT].characters[PLAYER].shield == 0
    assert len(events_of(events, "shield_gained")) == 1


def test_wait_for_opening_only_shields_when_behind(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=GUARDIAN)
    stick(state, cards, LEFT, AI, "signature.grand_shelter")  # 6

    _behind, events = play(state, cards, "style.patient.wait_for_opening")
    # The lane strike lands in the same turn, so read the gain from the
    # event: 2 Shield went up and immediately soaked 2 of the 4 damage.
    assert only_event(events, "shield_gained").data["amount"] == 2
    assert only_event(events, "lane_strike").data["shield_absorbed"] == 2

    state, cards = deal(game_ctx, seed=3, profiles=GUARDIAN)
    level, events = play(state, cards, "style.patient.wait_for_opening")
    assert level.lanes[LEFT].characters[PLAYER].shield == 0
    assert not events_of(events, "shield_gained")


def test_prepare_and_endure_shield_the_lane(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=GUARDIAN)
    prepared, _ = play(state, cards, "style.patient.prepare")
    assert prepared.lanes[LEFT].characters[PLAYER].shield == 1

    state, cards = deal(game_ctx, seed=3, profiles=GUARDIAN)
    endured, _ = play(state, cards, "style.patient.endure")
    assert endured.lanes[LEFT].characters[PLAYER].shield == 4


# ---- Weaken --------------------------------------------------------------


def test_weaken_lowers_current_strength_and_persists(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=DISRUPTOR)
    enemy = stick(state, cards, LEFT, AI, "core.disruptor.probe")  # 2

    state, events = play(state, cards, "core.disruptor.undermine",
                         targets=((enemy.instance_id,),))

    weakened = only_event(events, "sticker_weakened").data
    assert weakened["amount"] == 2 and weakened["current_strength"] == 0
    assert state.lanes[LEFT].power(AI) == 0
    state, _ = engine.pass_turn(state)  # ai turn: the modifier stays
    assert strength_of(state, enemy.instance_id) == 0


def test_current_strength_never_falls_below_zero(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=DISRUPTOR)
    enemy = stick(state, cards, LEFT, AI, "core.disruptor.minor_interference")  # 1

    state, _ = play(state, cards, "core.disruptor.undermine",
                    targets=((enemy.instance_id,),))

    sticker = state.find_stuck(enemy.instance_id)
    assert sticker.modifier == -2
    assert sticker.current_strength == 0
    assert state.lanes[LEFT].power(AI) == 0


def test_weaken_may_be_skipped_and_cannot_reach_the_other_lane(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=DISRUPTOR)
    near = stick(state, cards, LEFT, AI, "core.disruptor.probe")
    far = stick(state, cards, RIGHT, AI, "core.disruptor.probe")
    card, step = step_for(state, cards, "core.disruptor.pressure_point")

    assert step.candidates == (near.instance_id,)
    assert far.instance_id not in step.candidates

    skipped, events = engine.play_card(state, card.instance_id, LEFT, ((),))
    assert not events_of(events, "sticker_weakened")
    assert strength_of(skipped, near.instance_id) == 2


# ---- Peel ----------------------------------------------------------------


def test_strip_away_only_reaches_weak_enemy_stickers(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=DISRUPTOR)
    weak = stick(state, cards, LEFT, AI, "core.disruptor.probe")            # 2
    strong = stick(state, cards, LEFT, AI, "core.disruptor.break_formation")  # 4
    card, step = step_for(state, cards, "core.disruptor.strip_away")

    assert step.candidates == (weak.instance_id,)
    assert strong.instance_id not in step.candidates

    state, events = engine.play_card(state, card.instance_id, LEFT,
                                     ((weak.instance_id,),))
    peeled = only_event(events, "sticker_peeled").data
    assert peeled["owner"] == AI
    assert state.find_stuck(weak.instance_id) is None
    assert [c.instance_id for c in state.sides[AI].discard] == [weak.instance_id]


def test_weakening_a_sticker_brings_it_into_peel_range(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=DISRUPTOR)
    target = stick(state, cards, LEFT, AI, "core.disruptor.break_formation",
                   modifier=-2)  # 4 - 2 = 2
    _card, step = step_for(state, cards, "core.disruptor.strip_away")
    assert step.candidates == (target.instance_id,)


def test_break_formation_filters_on_printed_cost(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=DISRUPTOR)
    cheap = stick(state, cards, LEFT, AI, "core.disruptor.pressure_point")  # cost 3
    dear = stick(state, cards, LEFT, AI, "core.disruptor.strip_away")       # cost 4
    _card, step = step_for(state, cards, "core.disruptor.break_formation")

    assert step.candidates == (cheap.instance_id,)
    assert dear.instance_id not in step.candidates


def test_total_disruption_can_peel_any_enemy_sticker_in_the_lane(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=DISRUPTOR)
    big = stick(state, cards, LEFT, AI, "signature.total_disruption")  # 5
    _card, step = step_for(state, cards, "signature.total_disruption")
    assert big.instance_id in step.candidates


def test_a_peeled_sticker_loses_its_modifiers_and_never_touches_inventory(game_ctx):
    game_ctx.state.add_copy("TST_001", "normal", 3)
    before = game_ctx.state.to_payload()
    state, cards = deal(game_ctx, seed=3, profiles=DISRUPTOR)
    target = stick(state, cards, LEFT, AI, "core.disruptor.probe", modifier=-1)

    state, _events = play(state, cards, "core.disruptor.strip_away",
                          targets=((target.instance_id,),))

    assert state.find_stuck(target.instance_id) is None
    assert game_ctx.state.to_payload() == before
    # Nothing in v0.1 returns a peeled card to play.
    assert target.instance.instance_id in {c.instance_id for c in state.sides[AI].discard}


# ---- Draw ----------------------------------------------------------------


def test_efficient_cards_draw_and_respect_the_hand_limit(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=DISRUPTOR)
    set_hand(state, cards, PLAYER, ["style.efficient.find_the_right_piece"],
             adhesive=6)
    card = state.sides[PLAYER].hand[0]

    state, events = engine.play_card(state, card.instance_id, LEFT)
    assert len(events_of(events, "card_drawn")) == 2
    assert len(state.sides[PLAYER].hand) == 2

    state, cards = deal(game_ctx, seed=3, profiles=DISRUPTOR)
    full = set_hand(state, cards, PLAYER, ["style.efficient.fresh_option"],
                    adhesive=6)[0]
    state.sides[PLAYER].hand = [full] + state.sides[PLAYER].deck[:6]
    state.sides[PLAYER].deck = state.sides[PLAYER].deck[6:]

    state, events = engine.play_card(state, full.instance_id, LEFT)
    assert len(state.sides[PLAYER].hand) == 7  # 6 left after playing, +1 drawn
    assert len(events_of(events, "card_drawn")) == 1


def test_drawing_from_an_empty_deck_does_nothing(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=DISRUPTOR)
    card = set_hand(state, cards, PLAYER, ["style.efficient.keep_options_open"],
                    adhesive=6)[0]
    state.sides[PLAYER].deck = []

    state, events = engine.play_card(state, card.instance_id, LEFT)

    assert not events_of(events, "card_drawn")
    assert events_of(events, "draw_skipped")


# ---- Move and one-lane fallbacks -----------------------------------------


def test_pull_across_moves_a_friendly_sticker_into_this_lane(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=TACTICIAN)
    friend = stick(state, cards, RIGHT, PLAYER, "core.tactician.flexible_footing",
                   modifier=2)
    card, step = step_for(state, cards, "core.tactician.pull_across")
    assert step.candidates == (friend.instance_id,)

    state, events = engine.play_card(state, card.instance_id, LEFT,
                                     ((friend.instance_id,),))

    moved = only_event(events, "sticker_moved").data
    assert moved["from"] == RIGHT and moved["to"] == LEFT
    assert state.lanes[RIGHT].power(PLAYER) == 0
    # Modifiers and play sequence survive the move.
    assert strength_of(state, friend.instance_id) == 4
    assert state.find_stuck(friend.instance_id).sequence == friend.sequence
    assert state.lanes[LEFT].power(PLAYER) == 5  # 1 + 4


def test_pull_across_falls_back_to_growing_itself_in_one_lane(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=TACTICIAN)
    close_right_lane(state)

    state, events = play(state, cards, "core.tactician.pull_across")

    assert only_event(events, "sticker_boosted").data["amount"] == 1
    assert state.lanes[LEFT].power(PLAYER) == 2


def test_send_across_pushes_a_friendly_sticker_out_of_this_lane(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=TACTICIAN)
    friend = stick(state, cards, LEFT, PLAYER, "core.tactician.flexible_footing")

    state, _events = play(state, cards, "core.tactician.send_across",
                          targets=((friend.instance_id,),))

    assert state.lanes[RIGHT].power(PLAYER) == 2
    assert state.lanes[LEFT].power(PLAYER) == 2  # only the card itself


def test_send_across_falls_back_to_plus_one(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=TACTICIAN)
    close_right_lane(state)
    state, _events = play(state, cards, "core.tactician.send_across")
    assert state.lanes[LEFT].power(PLAYER) == 3  # 2 + 1


def test_redirect_moves_an_enemy_sticker_or_weakens_it_in_one_lane(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=TACTICIAN)
    enemy = stick(state, cards, LEFT, AI, "core.tactician.flexible_footing")

    moved, _ = play(state, cards, "core.tactician.redirect",
                    targets=((enemy.instance_id,),))
    assert moved.lanes[LEFT].power(AI) == 0
    assert moved.lanes[RIGHT].power(AI) == 2

    close_right_lane(state)
    weakened, events = play(state, cards, "core.tactician.redirect",
                            targets=((enemy.instance_id,),))
    assert only_event(events, "sticker_weakened").data["amount"] == 1
    assert weakened.lanes[LEFT].power(AI) == 1


def test_concentrate_gathers_up_to_two_stickers_or_grows_by_two(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=TACTICIAN)
    first = stick(state, cards, RIGHT, PLAYER, "core.tactician.flexible_footing")
    second = stick(state, cards, RIGHT, PLAYER, "core.tactician.send_across")
    card, step = step_for(state, cards, "core.tactician.concentrate")

    assert step.maximum == 2
    assert set(step.candidates) == {first.instance_id, second.instance_id}

    gathered, _ = engine.play_card(state, card.instance_id, LEFT,
                                   ((first.instance_id, second.instance_id),))
    assert gathered.lanes[RIGHT].power(PLAYER) == 0
    assert gathered.lanes[LEFT].power(PLAYER) == 8  # 4 + 2 + 2

    close_right_lane(state)
    alone, _ = play(state, cards, "core.tactician.concentrate")
    assert alone.lanes[LEFT].power(PLAYER) == 6  # 4 + 2


def test_rearrange_can_move_either_sides_stickers_but_never_itself(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=TACTICIAN)
    mine = stick(state, cards, RIGHT, PLAYER, "core.tactician.flexible_footing")
    theirs = stick(state, cards, LEFT, AI, "core.tactician.flexible_footing")
    card, step = step_for(state, cards, "core.tactician.rearrange_the_board")

    assert set(step.candidates) == {mine.instance_id, theirs.instance_id}
    assert card.instance_id not in step.candidates
    assert step.maximum == 2

    state, _events = engine.play_card(state, card.instance_id, LEFT,
                                      ((mine.instance_id, theirs.instance_id),))
    assert state.lanes[LEFT].power(PLAYER) == 7  # 5 + 2
    assert state.lanes[RIGHT].power(AI) == 2
    assert state.lanes[LEFT].power(AI) == 0


def test_master_reposition_moves_up_to_three_or_grows_by_three(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=TACTICIAN)
    a = stick(state, cards, RIGHT, PLAYER, "core.tactician.flexible_footing")
    b = stick(state, cards, RIGHT, PLAYER, "core.tactician.send_across")
    c = stick(state, cards, RIGHT, AI, "core.tactician.flexible_footing")
    card, step = step_for(state, cards, "signature.master_reposition")

    assert step.maximum == 3
    state, _events = engine.play_card(
        state, card.instance_id, LEFT,
        ((a.instance_id, b.instance_id, c.instance_id),),
    )
    assert state.lanes[RIGHT].power(PLAYER) == 0
    assert state.lanes[RIGHT].power(AI) == 0
    assert state.lanes[LEFT].power(PLAYER) == 10  # 6 + 2 + 2
    assert state.lanes[LEFT].power(AI) == 2

    state, cards = deal(game_ctx, seed=3, profiles=TACTICIAN)
    close_right_lane(state)
    alone, _ = play(state, cards, "signature.master_reposition")
    assert alone.lanes[LEFT].power(PLAYER) == 9  # 6 + 3


def test_moves_cannot_reach_into_or_out_of_a_closed_lane(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=TACTICIAN)
    stranded = stick(state, cards, RIGHT, PLAYER, "core.tactician.flexible_footing")
    close_right_lane(state)

    card, step = step_for(state, cards, "core.tactician.rearrange_the_board")
    assert step is None  # the fallback branch has no chosen target at all

    with pytest.raises(IllegalActionError):
        engine.play_card(state, card.instance_id, LEFT, ((stranded.instance_id,),))


# ---- Aggressive conditions ------------------------------------------------


def test_exploit_lead_only_grows_when_already_ahead(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=POWERHOUSE)
    stick(state, cards, LEFT, PLAYER, "core.powerhouse.solid_placement")
    ahead, _ = play(state, cards, "style.aggressive.exploit_lead")
    assert ahead.lanes[LEFT].power(PLAYER) == 6  # 2 + 3 + 1

    state, cards = deal(game_ctx, seed=3, profiles=POWERHOUSE)
    stick(state, cards, LEFT, AI, "core.powerhouse.solid_placement")
    level, _ = play(state, cards, "style.aggressive.exploit_lead")
    assert level.lanes[LEFT].power(PLAYER) == 3


def test_commit_reads_the_opposing_characters_health_before_the_play(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=POWERHOUSE)
    set_health(state, LEFT, AI, 15)
    wounded, _ = play(state, cards, "style.aggressive.commit")
    assert wounded.lanes[LEFT].power(PLAYER) == 7  # 5 + 2

    state, cards = deal(game_ctx, seed=3, profiles=POWERHOUSE)
    set_health(state, LEFT, AI, 16)
    healthy, _ = play(state, cards, "style.aggressive.commit")
    assert healthy.lanes[LEFT].power(PLAYER) == 5


def test_a_signature_with_no_ability_just_sticks(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=POWERHOUSE)
    state, events = play(state, cards, "signature.overwhelming_finish")
    assert state.lanes[LEFT].power(PLAYER) == 9
    assert not events_of(events, "sticker_boosted")


# ---- Ordering ------------------------------------------------------------


def test_the_ability_resolves_completely_before_lane_damage(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=POWERHOUSE)
    stick(state, cards, LEFT, AI, "core.powerhouse.heavy_layer")  # 3

    state, events = play(state, cards, "core.powerhouse.turn_the_tide")

    kinds = [e.kind for e in events]
    assert kinds.index("sticker_boosted") < kinds.index("lane_power")
    assert kinds.index("lane_power") < kinds.index("lane_strike")
    # 7 vs 3: the boost is part of the strike that follows it.
    assert only_event(events, "lane_strike").data["amount"] == 4


def test_targets_are_offered_in_play_order(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=POWERHOUSE)
    first = stick(state, cards, LEFT, PLAYER, "core.powerhouse.heavy_layer")
    second = stick(state, cards, LEFT, PLAYER, "core.powerhouse.solid_placement")
    _card, step = step_for(state, cards, "core.powerhouse.built_to_last")
    assert step.candidates == (first.instance_id, second.instance_id)


def test_sudden_death_uses_the_one_lane_fallbacks(game_ctx):
    state, cards = deal(game_ctx, seed=3, profiles=TACTICIAN)
    stick(state, cards, LEFT, PLAYER, "signature.master_reposition")
    stick(state, cards, RIGHT, AI, "signature.master_reposition")
    set_health(state, LEFT, AI, 5)
    set_health(state, RIGHT, PLAYER, 5)
    state, _events = engine.pass_turn(state)
    assert state.phase == "sudden_death"

    state, events = play(state, cards, "core.tactician.pull_across", lane=CENTER)

    assert only_event(events, "sticker_boosted").data["amount"] == 1
    assert state.lanes[CENTER].power(PLAYER) == 2
