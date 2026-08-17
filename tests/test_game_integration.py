"""The game against the app's real context, in both catalog modes."""

from types import SimpleNamespace

import pytest

from game import ai, engine
from game.constants import AI, CARDS_PER_CHARACTER, COLLECTION, PLAYER, SANDBOX
from game.deck_builder import build_match_cards, list_character_options
from game.errors import DeckError
from game.models import MatchSetup, SquadSelection
from game.profiles import ProfileResolver, derive_profile
from models.catalog import Character, Collection, Sticker
from models.rarity import RARITY_PATTERN, slot_rarity
from repositories.character_repository import CharacterRepository
from repositories.collection_repository import CollectionRepository
from repositories.sticker_repository import StickerRepository
from repositories.user_state_repository import UserStateRepository

HUB_UUIDS = [
    "1f0d4a2e-0000-4000-8000-00000000000%d" % index for index in range(8)
]


def hub_context(tmp_path, retired=(), characters=6):
    """A World Hub style catalog: hub:<characterUuid>:<slot> sticker ids."""
    collection = Collection(id="prod-1", name="Hub production", description="")
    cast, stickers = [], []
    for index in range(characters):
        uuid = HUB_UUIDS[index]
        character_id = f"hub:{uuid}"
        cast.append(Character(id=character_id, collection_id="prod-1",
                              name=f"Hub {index + 1}"))
        for slot in range(1, CARDS_PER_CHARACTER + 1):
            stickers.append(Sticker(
                id=f"hub:{uuid}:{slot}",
                collection_id="prod-1",
                character_id=character_id,
                number=index * CARDS_PER_CHARACTER + slot,
                name=f"Hub sticker {index + 1}-{slot}",
                rarity=slot_rarity(slot),
            ))
    sticker_repo = StickerRepository(stickers)
    state = UserStateRepository(tmp_path / "user_state.json",
                                known_sticker_ids=sticker_repo.all_ids())
    return SimpleNamespace(
        collections=CollectionRepository([collection]),
        characters=CharacterRepository(cast),
        stickers=sticker_repo,
        state=state,
        hub_mode=True,
        retired_sticker_ids=frozenset(),
        retired_character_ids=frozenset(retired),
    )


def squads(ctx):
    ids = [option.ref.id for option in list_character_options(ctx)][:6]
    return SquadSelection(*ids[:3]), SquadSelection(*ids[3:6])


def play_out(ctx, setup, resolver=None):
    cards = build_match_cards(ctx, setup, resolver or ProfileResolver())
    state = engine.start_match(setup, cards)
    guard = 0
    while not state.finished and guard < 500:
        state, _events, _chosen = ai.take_turn(state)
        guard += 1
    return state


# ---- World Hub mode -------------------------------------------------------


def test_hub_characters_are_playable_without_any_authored_profile(tmp_path):
    ctx = hub_context(tmp_path)
    options = list_character_options(ctx)

    assert len(options) == 6
    assert all(option.selectable for option in options)
    for option in options:
        assert option.profile == derive_profile(option.ref.id)
        assert option.profile.origin == "derived"
        assert option.ref.collection_name == "Hub production"


def test_a_hub_match_plays_from_stable_hub_ids(tmp_path):
    ctx = hub_context(tmp_path)
    player, opponent = squads(ctx)
    setup = MatchSetup(mode=SANDBOX, seed=17, player=player, ai=opponent)

    cards = build_match_cards(ctx, setup, ProfileResolver())
    assert all(card.sticker_id.startswith("hub:") for card in cards.opening[PLAYER])
    assert len(cards.opening[PLAYER]) == 20

    state = play_out(ctx, setup)
    assert state.finished
    assert state.result.reason in {"opening", "sudden_death", "unresolved"}


def test_retired_hub_characters_never_reach_squad_selection(tmp_path):
    retired = f"hub:{HUB_UUIDS[0]}"
    ctx = hub_context(tmp_path, retired=(retired,))

    options = list_character_options(ctx)
    assert retired not in {option.ref.id for option in options}

    setup = MatchSetup(
        mode=SANDBOX, seed=1,
        player=SquadSelection(retired, f"hub:{HUB_UUIDS[1]}", f"hub:{HUB_UUIDS[2]}"),
        ai=SquadSelection(f"hub:{HUB_UUIDS[3]}", f"hub:{HUB_UUIDS[4]}",
                          f"hub:{HUB_UUIDS[5]}"),
    )
    with pytest.raises(DeckError, match="retired"):
        build_match_cards(ctx, setup, ProfileResolver())


def test_a_hub_sticker_whose_slot_contradicts_its_id_is_reported(tmp_path):
    from dataclasses import replace

    ctx = hub_context(tmp_path)
    stickers = []
    for sticker in ctx.stickers.list_by_collection("prod-1"):
        if sticker.id == f"hub:{HUB_UUIDS[0]}:1":
            sticker = replace(sticker, id=f"hub:{HUB_UUIDS[0]}:7")
        stickers.append(sticker)
    ctx.stickers = StickerRepository(stickers)

    broken = next(o for o in list_character_options(ctx)
                  if o.ref.id == f"hub:{HUB_UUIDS[0]}")
    assert broken.selectable is False
    assert "declares slot 7" in broken.problem


# ---- legacy catalog mode --------------------------------------------------


def test_the_legacy_catalog_plays_the_same_way(game_ctx):
    player, opponent = squads(game_ctx)
    setup = MatchSetup(mode=SANDBOX, seed=23, player=player, ai=opponent)

    state = play_out(game_ctx, setup)

    assert state.finished
    assert state.setup.mode == SANDBOX
    assert [c.sticker_id for c in state.cards.opening[PLAYER]][0].startswith("TST_")


def test_collection_mode_follows_the_real_inventory(game_ctx):
    for sticker_id in ("TST_001", "TST_005", "TST_010"):
        game_ctx.state.add_copy(sticker_id, "normal")
    game_ctx.state.add_copy("TST_002", "foil", 2)

    player, opponent = squads(game_ctx)
    setup = MatchSetup(mode=COLLECTION, seed=5, player=player, ai=opponent)
    cards = build_match_cards(game_ctx, setup, ProfileResolver())

    real = {c.sticker_id for c in cards.opening[PLAYER] if not c.is_blank}
    assert real == {"TST_001", "TST_002", "TST_005", "TST_010"}
    assert next(c for c in cards.opening[PLAYER]
                if c.sticker_id == "TST_002").foil is True


# ---- the promise that matters ---------------------------------------------


def test_a_whole_match_leaves_every_scrap_of_progress_untouched(game_ctx):
    game_ctx.state.add_copy("TST_001", "normal", 3)
    game_ctx.state.add_copy("TST_002", "foil")
    game_ctx.state.add_savings(2500)
    game_ctx.state.state.vice_points = 12
    game_ctx.state.set_placement("TST_001", "normal")
    before = game_ctx.state.to_payload()

    player, opponent = squads(game_ctx)
    for mode in (SANDBOX, COLLECTION):
        state = play_out(game_ctx, MatchSetup(mode=mode, seed=31,
                                              player=player, ai=opponent))
        assert state.finished
        # Cards really were played out of the hand during that match.
        assert any(lane.all_stuck() for lane in state.lanes.values())
        assert game_ctx.state.to_payload() == before


def test_the_match_log_holds_no_user_state(game_ctx):
    game_ctx.state.add_savings(9999)
    player, opponent = squads(game_ctx)
    state = play_out(game_ctx, MatchSetup(mode=SANDBOX, seed=3,
                                          player=player, ai=opponent))

    from game.match_log import format_log

    text = format_log(state)
    assert "9999" not in text
    assert "total_saved" not in text
    assert "vice" not in text.lower()


def test_the_shell_opens_setup_first_and_only_then_a_match(game_ctx):
    from main import AppShell

    calls = []
    page = SimpleNamespace(update=lambda: calls.append("update"))
    ctx = SimpleNamespace(
        summary=SimpleNamespace(home_summary=lambda: SimpleNamespace(
            unique_owned=0, total_applied=0, completed_collections=0,
            total_collections=1, total_saved=0)),
        settings=SimpleNamespace(state=SimpleNamespace(creator_enabled=False)),
        collections=game_ctx.collections,
        characters=game_ctx.characters,
        stickers=game_ctx.stickers,
        state=game_ctx.state,
        hub_mode=False,
        retired_character_ids=frozenset(),
    )
    shell = AppShell(page, ctx)

    assert "play" in shell._tabs
    shell.go_play()
    assert shell.selected_key == "play"
    assert shell.content.content.data == "game-setup"

    setup = shell.content.content.screen.build_setup()
    shell.go_match(setup)
    assert shell.content.content.data == "game-match"
    assert shell.content.content.screen.state.phase == "opening"


def test_rarity_pattern_stays_the_albums_own(game_ctx):
    # The game reads the album's slot pattern; it must not fork its own.
    assert RARITY_PATTERN == ("common", "common", "common", "uncommon",
                              "uncommon", "uncommon", "rare", "rare",
                              "epic", "legendary")
    options = list_character_options(game_ctx)
    assert all(option.selectable for option in options)
