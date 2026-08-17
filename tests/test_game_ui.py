"""Headless checks on the Play tab's controls and the board's geometry."""

from types import SimpleNamespace

import flet as ft
import pytest

from components.game_board import (
    BOARD_H,
    BOARD_W,
    FIELD_H,
    FIELD_W,
    HAND_CARD_W,
    HAND_Y,
    LANE_X,
    STICKER_H,
    STICKER_W,
    card_face,
    drop_fraction,
    field_rect,
    hand_slot_x,
    lane_drop_target,
    point_in_rect,
    rules_slip,
    sticker_offset,
)
from game.constants import AI, COLLECTION, LEFT, PLAYER, RIGHT, SANDBOX
from game.models import MatchSetup, SquadSelection
from views.game_match_view import MatchScreen, build_game_match
from views.game_setup_view import GameSetupScreen, build_game_setup


class FakePage:
    """Enough page for control construction; no client, no event loop."""

    def __init__(self):
        self.opened = None
        self.clipboard = None
        self.tasks = []
        self.overlay = []

    def update(self):
        pass

    def open(self, control):
        self.opened = control

    def close(self, control):
        self.opened = None

    def set_clipboard(self, value):
        self.clipboard = value

    def run_task(self, func, *args):
        self.tasks.append((func, args))


class FakeNav:
    def __init__(self):
        self.setup = None
        self.left = False

    def go_match(self, setup):
        self.setup = setup

    def go_play(self):
        self.left = True


def walk(control):
    yield control
    for child in control._get_children():
        yield from walk(child)


def find_data(control, value):
    return [c for c in walk(control) if getattr(c, "data", None) == value]


# ---- geometry -------------------------------------------------------------


def test_the_board_places_both_lanes_side_by_side_inside_its_bounds():
    left = field_rect(LEFT, PLAYER)
    right = field_rect(RIGHT, PLAYER)

    assert left[0] + left[2] < right[0]
    assert right[0] + right[2] <= BOARD_W
    assert left[1] + left[3] < HAND_Y
    assert HAND_Y + STICKER_H < BOARD_H
    assert field_rect(LEFT, AI)[1] < field_rect(LEFT, PLAYER)[1]


def test_a_drop_point_becomes_a_clamped_position_inside_its_field():
    rect = field_rect(LEFT, PLAYER)
    centre = (rect[0] + rect[2] / 2, rect[1] + rect[3] / 2)

    fx, fy = drop_fraction(centre, rect)
    assert 0.4 < fx < 0.6 and 0.4 < fy < 0.6

    # A drop right on the edge still leaves the whole sticker in the lane.
    for corner in ((rect[0], rect[1]), (rect[0] + rect[2], rect[1] + rect[3])):
        fx, fy = drop_fraction(corner, rect)
        assert 0.0 <= fx <= 1.0 and 0.0 <= fy <= 1.0
        left, top = sticker_offset(rect, fx, fy)
        assert rect[0] <= left <= rect[0] + rect[2] - STICKER_W
        assert rect[1] <= top <= rect[1] + rect[3] - STICKER_H


def test_a_drop_position_survives_the_round_trip():
    rect = field_rect(RIGHT, PLAYER)
    point = (rect[0] + 100, rect[1] + 60)
    left, top = sticker_offset(rect, *drop_fraction(point, rect))
    assert abs(left - (point[0] - STICKER_W / 2)) < 1.0
    assert abs(top - (point[1] - STICKER_H / 2)) < 1.0


def test_only_open_player_fields_accept_a_drop():
    rect = field_rect(LEFT, PLAYER)
    inside = (rect[0] + 20, rect[1] + 20)
    assert lane_drop_target(inside, (LEFT, RIGHT)) == LEFT
    assert lane_drop_target(inside, (RIGHT,)) is None
    assert lane_drop_target((5, 5), (LEFT, RIGHT)) is None
    # The AI's field is not a target.
    assert not point_in_rect(inside, field_rect(LEFT, AI))


def test_hand_slots_stay_on_the_board_for_a_full_hand():
    for count in range(1, 8):
        positions = [hand_slot_x(index, count) for index in range(count)]
        assert positions == sorted(positions)
        assert positions[0] >= 0
        assert positions[-1] + HAND_CARD_W <= BOARD_W


# ---- setup screen ---------------------------------------------------------


def make_setup_screen(game_ctx):
    page, nav = FakePage(), FakeNav()
    return GameSetupScreen(page, game_ctx, nav), nav


def test_setup_prefills_two_valid_squads_and_can_start(game_ctx):
    screen, _nav = make_setup_screen(game_ctx)

    assert screen.can_start()
    assert screen.mode == SANDBOX
    player = screen.build_setup().player
    assert len({player.left, player.right, player.reserve}) == 3
    assert screen.build_setup().seed == screen.seed


def test_setup_refuses_a_squad_with_a_repeated_character(game_ctx):
    screen, nav = make_setup_screen(game_ctx)
    screen.set_choice(PLAYER, "reserve", screen.selection[PLAYER]["left"])

    assert not screen.can_start()
    assert "must be different" in screen.validation_problem()
    screen.start()
    assert nav.setup is None


def test_the_same_character_may_appear_on_both_sides(game_ctx):
    screen, nav = make_setup_screen(game_ctx)
    for role in ("left", "right", "reserve"):
        screen.set_choice(AI, role, screen.selection[PLAYER][role])

    assert screen.can_start()
    screen.start()
    assert nav.setup.player.left == nav.setup.ai.left


def test_starting_hands_the_chosen_setup_to_the_shell(game_ctx):
    screen, nav = make_setup_screen(game_ctx)
    screen.set_mode(COLLECTION)
    screen.seed_field.value = "4242"
    screen._on_seed_change(SimpleNamespace(control=screen.seed_field))
    screen.start()

    assert isinstance(nav.setup, MatchSetup)
    assert nav.setup.mode == COLLECTION
    assert nav.setup.seed == 4242


def test_an_omitted_seed_is_generated_and_shown(game_ctx):
    screen, _nav = make_setup_screen(game_ctx)
    screen.seed_field.value = ""
    screen._on_seed_change(SimpleNamespace(control=screen.seed_field))

    assert screen.seed_field.value.isdigit()
    assert int(screen.seed_field.value) == screen.seed


def test_setup_shows_profiles_and_collection_completion(game_ctx):
    game_ctx.state.add_copy("TST_001", "normal")
    game_ctx.state.add_copy("TST_002", "normal")
    screen, _nav = make_setup_screen(game_ctx)
    screen.set_mode(COLLECTION)

    texts = [c.value for c in walk(screen.root) if isinstance(c, ft.Text)]
    assert any("collected" in (text or "") for text in texts)
    option = screen.by_id[screen.selection[PLAYER]["left"]]
    assert option.profile.core in " ".join(t or "" for t in texts).lower()


def test_setup_reports_when_there_are_too_few_playable_characters(game_ctx):
    from repositories.character_repository import CharacterRepository

    game_ctx.characters = CharacterRepository(
        [c for c in game_ctx.characters.list_all()][:2]
    )
    screen, _nav = make_setup_screen(game_ctx)

    assert not screen.can_start()
    assert "three playable characters" in screen.validation_problem()


def test_build_game_setup_returns_a_mounted_screen(game_ctx):
    control = build_game_setup(FakePage(), game_ctx, FakeNav())
    assert control.data == "game-setup"
    assert isinstance(control.screen, GameSetupScreen)


# ---- match screen ---------------------------------------------------------


def make_match(game_ctx, mode=SANDBOX, seed=3, adhesive=None):
    page, nav = FakePage(), FakeNav()
    setup = MatchSetup(
        mode=mode, seed=seed,
        player=SquadSelection("TST_C01", "TST_C02", "TST_C03"),
        ai=SquadSelection("TST_C04", "TST_C05", "TST_C06"),
    )
    screen = MatchScreen(page, game_ctx, nav, setup)
    if adhesive is not None:
        # Stand on a later turn, where any opening card is affordable.
        screen.state.sides[PLAYER].adhesive = adhesive
        screen.state.sides[PLAYER].max_adhesive = adhesive
        screen.render(update=False)
    return screen, page, nav


def test_the_board_renders_both_lanes_the_hand_and_the_opponent_panel(game_ctx):
    screen, _page, _nav = make_match(game_ctx)

    assert screen.board.width == BOARD_W and screen.board.height == BOARD_H
    assert len(find_data(screen.board, "middle-panel")) == 1
    hand_cards = [c for c in screen.board.controls
                  if str(getattr(c, "data", "")).startswith("hand-")
                  and c.data != "hand-tools"]
    assert len(hand_cards) == 5
    assert all(isinstance(c.content, ft.GestureDetector) for c in hand_cards)
    assert {c.left for c in hand_cards} == {
        hand_slot_x(i, 5) for i in range(5)
    }


def test_a_dragged_card_lands_where_it_was_dropped(game_ctx):
    screen, page, _nav = make_match(game_ctx, adhesive=6)
    card = next(c for c in screen.player.hand if c.cost <= screen.player.adhesive)
    index = screen.player.hand.index(card)
    rect = field_rect(LEFT, PLAYER)
    target = (rect[0] + 300, rect[1] + 100)

    # The drag events carry both global and card-local coordinates; the view
    # derives the board origin from them, whatever the window offset is.
    offset = (317.0, 96.0)
    start = SimpleNamespace(
        global_x=hand_slot_x(index, len(screen.player.hand)) + offset[0] + 10,
        global_y=HAND_Y + offset[1] + 10, local_x=10, local_y=10,
    )
    screen._drag_start(start, card, index, len(screen.player.hand))
    move = SimpleNamespace(
        global_x=target[0] + offset[0], global_y=target[1] + offset[1],
        local_x=target[0] - hand_slot_x(index, len(screen.player.hand)),
        local_y=target[1] - HAND_Y,
    )
    screen._drag_update(move, index, len(screen.player.hand))
    assert screen._drag_lane == LEFT

    screen._drag_end(SimpleNamespace())

    # No targets to choose for a plain card, so the play committed at once.
    task = page.tasks[-1]
    assert screen.pending is None
    state = task[1][0]
    stuck = state.lanes[LEFT].stuck[PLAYER][0]
    left, top = sticker_offset(rect, stuck.drop_x, stuck.drop_y)
    assert abs(left - (target[0] - STICKER_W / 2)) < 2.0
    assert abs(top - (target[1] - STICKER_H / 2)) < 2.0


def test_a_drop_outside_a_lane_plays_nothing(game_ctx):
    screen, page, _nav = make_match(game_ctx, adhesive=6)
    card = next(c for c in screen.player.hand if c.cost <= screen.player.adhesive)
    index = screen.player.hand.index(card)

    screen._drag_start(SimpleNamespace(global_x=0, global_y=0, local_x=0, local_y=0),
                       card, index, len(screen.player.hand))
    screen._drag_update(SimpleNamespace(global_x=5, global_y=5, local_x=5, local_y=5),
                        index, len(screen.player.hand))
    screen._drag_end(SimpleNamespace())

    assert page.tasks == []
    assert screen.state.lanes[LEFT].stuck[PLAYER] == []
    assert card in screen.player.hand


def test_click_to_place_is_available_and_uses_a_settled_position(game_ctx):
    screen, page, _nav = make_match(game_ctx, adhesive=6)
    card = next(c for c in screen.player.hand if c.cost <= screen.player.adhesive)

    screen.select_card(card.instance_id)
    assert screen.selected_id == card.instance_id
    screen.tap_lane(RIGHT)

    state = page.tasks[-1][1][0]
    stuck = state.lanes[RIGHT].stuck[PLAYER][0]
    assert 0.0 <= stuck.drop_x <= 1.0 and 0.0 <= stuck.drop_y <= 1.0


def test_a_closed_lane_rejects_placement(game_ctx):
    from game import engine

    screen, page, _nav = make_match(game_ctx, adhesive=6)
    engine._close_lane(screen.state, screen.state.lanes[LEFT], AI, "test")
    screen.render(update=False)
    card = next(c for c in screen.player.hand if c.cost <= screen.player.adhesive)

    screen.select_card(card.instance_id)
    screen.tap_lane(LEFT)

    assert page.tasks == []
    assert card in screen.player.hand
    fields = [c for c in screen.board.controls
              if isinstance(c, ft.Container) and c.top == field_rect(LEFT, PLAYER)[1]]
    assert any(field.disabled for field in fields)


def test_an_unaffordable_card_cannot_be_played(game_ctx):
    screen, page, _nav = make_match(game_ctx)
    screen.state.sides[PLAYER].adhesive = 0
    card = screen.player.hand[0]

    screen.select_card(card.instance_id)
    screen.tap_lane(LEFT)

    assert page.tasks == []


def test_targeting_highlights_candidates_and_can_be_skipped(game_ctx):
    from tests.game_support import set_hand, stick, uniform
    from game.deck_builder import build_match_cards
    from game.profiles import ProfileResolver
    from game.models import CharacterProfile

    screen, page, _nav = make_match(game_ctx)
    # Rebuild the match with a Powerhouse squad so a targeted card exists.
    profiles = uniform("powerhouse", "aggressive", "overwhelming_finish")
    resolver = ProfileResolver({
        cid: CharacterProfile(cid, *spec, "override") for cid, spec in profiles.items()
    })
    screen.cards = build_match_cards(game_ctx, screen.setup, resolver)
    from game import engine

    screen.state = engine.start_match(screen.setup, screen.cards)
    ally = stick(screen.state, screen.cards, LEFT, PLAYER,
                 "core.powerhouse.solid_placement")
    card = set_hand(screen.state, screen.cards, PLAYER,
                    ["core.powerhouse.reinforce"], adhesive=6)[0]

    screen.begin_play(card.instance_id, LEFT, (0.5, 0.5))

    assert screen.current_step is not None
    assert screen.current_step.candidates == (ally.instance_id,)
    assert find_data(screen.board, "targeting")
    assert find_data(screen.board, "pending-sticker")

    screen.toggle_target(ally.instance_id)
    assert screen.step_picks == [ally.instance_id]
    screen.confirm_targets()

    state = page.tasks[-1][1][0]
    assert state.find_stuck(ally.instance_id).current_strength == 3
    assert screen.current_step is None


def test_optional_targeting_can_be_skipped_entirely(game_ctx):
    from tests.game_support import set_hand, stick, uniform
    from game.deck_builder import build_match_cards
    from game.models import CharacterProfile
    from game.profiles import ProfileResolver
    from game import engine

    screen, page, _nav = make_match(game_ctx)
    profiles = uniform("powerhouse", "aggressive", "overwhelming_finish")
    screen.cards = build_match_cards(game_ctx, screen.setup, ProfileResolver({
        cid: CharacterProfile(cid, *spec, "override") for cid, spec in profiles.items()
    }))
    screen.state = engine.start_match(screen.setup, screen.cards)
    ally = stick(screen.state, screen.cards, LEFT, PLAYER,
                 "core.powerhouse.solid_placement")
    card = set_hand(screen.state, screen.cards, PLAYER,
                    ["core.powerhouse.reinforce"], adhesive=6)[0]

    screen.begin_play(card.instance_id, LEFT, (0.5, 0.5))
    screen.skip_targets()

    state = page.tasks[-1][1][0]
    assert state.find_stuck(ally.instance_id).current_strength == 2


def test_passing_is_offered_and_resolves_the_board(game_ctx):
    screen, page, _nav = make_match(game_ctx)
    screen.pass_turn()
    assert page.tasks
    state = page.tasks[-1][1][0]
    assert state.active == AI


def test_the_match_log_can_be_read_and_copied(game_ctx):
    screen, page, _nav = make_match(game_ctx)
    screen.open_log()

    dialog = page.opened
    assert dialog is not None
    copy_button = next(c for c in walk(dialog)
                       if isinstance(c, ft.Text) and c.value == "COPY")
    assert copy_button is not None
    body = next(c for c in walk(dialog) if isinstance(c, ft.Text) and "seed" in (c.value or ""))
    assert str(screen.state.seed) in body.value


def test_the_board_hides_what_the_player_has_not_collected(game_ctx):
    screen, _page, _nav = make_match(game_ctx, mode=COLLECTION, seed=5)

    assert all(card.is_blank for card in screen.player.hand)
    hand_texts = [c.value for c in walk(screen.board) if isinstance(c, ft.Text)]
    assert "Missing sticker" in hand_texts
    # A blank never names or shows the sticker behind it.
    assert all(card.sticker_id is None for card in screen.player.hand)


def test_the_inspection_slip_shows_cost_strength_rules_and_source(game_ctx):
    screen, _page, _nav = make_match(game_ctx)
    card = screen.player.hand[0]

    slip = rules_slip(card, current_strength=card.strength + 2)
    texts = [c.value for c in walk(slip) if isinstance(c, ft.Text)]

    assert any(f"COST {card.cost}" == (t or "") for t in texts)
    assert any("printed" in (t or "") for t in texts)
    assert card.rules_text in texts
    assert card.template.source_label in texts


def test_card_face_marks_a_modified_strength(game_ctx):
    screen, _page, _nav = make_match(game_ctx)
    card = screen.player.hand[0]

    plain = card_face(card, STICKER_W, STICKER_H)
    boosted = card_face(card, STICKER_W, STICKER_H,
                        current_strength=card.strength + 3)

    plain_badges = [c.bgcolor for c in walk(plain) if isinstance(c, ft.Container)]
    boosted_badges = [c.bgcolor for c in walk(boosted) if isinstance(c, ft.Container)]
    assert plain_badges != boosted_badges


def test_a_match_that_cannot_start_reports_instead_of_crashing(game_ctx):
    setup = MatchSetup(
        mode=SANDBOX, seed=1,
        player=SquadSelection("TST_C01", "TST_C01", "TST_C03"),
        ai=SquadSelection("TST_C04", "TST_C05", "TST_C06"),
    )
    control = build_game_match(FakePage(), game_ctx, FakeNav(), setup)
    texts = [c.value for c in walk(control) if isinstance(c, ft.Text)]
    assert any("COULD NOT START" in (t or "") for t in texts)


def test_the_result_banner_appears_once_the_match_ends(game_ctx):
    from game.models import MatchResult

    screen, _page, _nav = make_match(game_ctx)
    screen.state.phase = "finished"
    screen.state.result = MatchResult(winner=PLAYER, reason="opening", detail="")
    screen.render(update=False)

    banner = find_data(screen.board, "result-banner")
    assert len(banner) == 1
    texts = [c.value for c in walk(banner[0]) if isinstance(c, ft.Text)]
    assert "YOU WON" in texts


def test_sudden_death_shows_one_central_lane_and_keeps_the_history(game_ctx):
    from tests.game_support import stick, uniform
    from game.constants import CENTER
    from game.deck_builder import build_match_cards
    from game.models import CharacterProfile
    from game.profiles import ProfileResolver
    from game import engine

    screen, _page, _nav = make_match(game_ctx)
    profiles = uniform("powerhouse", "aggressive", "overwhelming_finish")
    screen.cards = build_match_cards(game_ctx, screen.setup, ProfileResolver({
        cid: CharacterProfile(cid, *spec, "override") for cid, spec in profiles.items()
    }))
    screen.state = engine.start_match(screen.setup, screen.cards)
    stick(screen.state, screen.cards, LEFT, PLAYER, "signature.overwhelming_finish")
    stick(screen.state, screen.cards, RIGHT, AI, "signature.overwhelming_finish")
    screen.state.lanes[LEFT].characters[AI].health = 3
    screen.state.lanes[RIGHT].characters[PLAYER].health = 3
    screen.state, _events = engine.pass_turn(screen.state)
    assert screen.state.phase == "sudden_death"

    screen.render(update=False)

    assert screen._visible_lanes() == (CENTER,)
    assert len(find_data(screen.board, "history-left")) == 1
    assert len(find_data(screen.board, "history-right")) == 1
    assert LANE_X[CENTER] > LANE_X[LEFT]


@pytest.mark.parametrize("mode", [SANDBOX, COLLECTION])
def test_a_whole_match_can_be_driven_through_the_screen(game_ctx, mode):
    """Play the match the way the view does: player commands, AI replies."""
    from game import ai as game_ai
    from game import engine

    screen, page, _nav = make_match(game_ctx, mode=mode, seed=9)
    guard = 0
    while not screen.state.finished and guard < 400:
        guard += 1
        if screen.state.active == PLAYER:
            page.tasks.clear()
            played = False
            for card in list(screen.player.hand):
                if card.cost > screen.player.adhesive:
                    continue
                for lane in screen._open_player_lanes():
                    screen.select_card(card.instance_id)
                    screen.tap_lane(lane)
                    if screen.pending is not None:
                        screen.skip_targets()
                    if page.tasks:
                        screen.state = page.tasks[-1][1][0]
                        played = True
                        break
                if played:
                    break
            if not played:
                screen.pass_turn()
                screen.state = page.tasks[-1][1][0]
        else:
            screen.state, _events, _chosen = game_ai.take_turn(screen.state)
        screen.render(update=False)

    assert screen.state.finished
    assert screen.state.result is not None
    assert find_data(screen.board, "result-banner")


def test_a_missing_art_file_still_names_a_collected_sticker(game_ctx):
    """The seed catalog ships without artwork; a Sandbox card must still
    read as itself rather than as something uncollected."""
    screen, _page, _nav = make_match(game_ctx)
    card = screen.player.hand[0]
    assert card.revealed and card.image is None

    texts = [c.value for c in walk(card_face(card, STICKER_W, STICKER_H))
             if isinstance(c, ft.Text)]
    assert card.name in texts
    assert "Uncollected" not in texts


def test_dragging_never_rebuilds_the_card_being_dragged(game_ctx):
    """Rebuilding the board mid-drag replaces the control the gesture
    belongs to, and Flutter then cancels the drag — so a drag must only
    move the ghost and the lane highlights."""
    screen, _page, _nav = make_match(game_ctx, adhesive=6)
    card = screen.player.hand[0]
    index = 0
    count = len(screen.player.hand)
    before = list(screen.board.controls)
    hand_control = next(c for c in before if c.data == f"hand-{card.instance_id}")

    screen._drag_start(
        SimpleNamespace(global_x=hand_slot_x(index, count) + 10, global_y=HAND_Y + 10,
                        local_x=10, local_y=10),
        card, index, count)
    rect = field_rect(RIGHT, PLAYER)
    screen._drag_update(
        SimpleNamespace(global_x=rect[0] + 40, global_y=rect[1] + 40,
                        local_x=rect[0] + 40 - hand_slot_x(index, count),
                        local_y=rect[1] + 40 - HAND_Y),
        index, count)

    assert screen.board.controls == before
    assert next(c for c in screen.board.controls
                if c.data == f"hand-{card.instance_id}") is hand_control
    ghost = next(c for c in screen.board.controls if c.data == "drag-ghost")
    assert ghost.visible is True
    assert screen._drag_lane == RIGHT
    assert screen._fields[RIGHT].border.top.width == 2

    screen._drag_end(SimpleNamespace())
    assert ghost.visible is False
