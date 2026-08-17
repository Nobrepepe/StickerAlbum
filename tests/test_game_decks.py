import pytest

from game.constants import AI, COLLECTION, PLAYER, SANDBOX
from game.deck_builder import (
    build_match_cards,
    character_slots,
    list_character_options,
    owned_slot_count,
)
from game.errors import DeckError
from game.models import MatchSetup, SquadSelection
from game.profiles import ProfileResolver, derive_profile
from game.templates import default_library


def setup_for(mode=SANDBOX, seed=7):
    return MatchSetup(
        mode=mode,
        seed=seed,
        player=SquadSelection("TST_C01", "TST_C02", "TST_C03"),
        ai=SquadSelection("TST_C04", "TST_C05", "TST_C06"),
    )


def test_character_slots_map_the_ten_stickers_in_rarity_order(game_ctx):
    slots = character_slots(game_ctx, "TST_C01")
    assert sorted(slots) == list(range(1, 11))
    assert slots[1].id == "TST_001"
    assert slots[10].rarity == "legendary"


def test_sandbox_builds_complete_decks_for_both_sides(game_ctx):
    cards = build_match_cards(game_ctx, setup_for(SANDBOX))

    assert len(cards.opening[PLAYER]) == 20
    assert len(cards.opening[AI]) == 20
    assert len(cards.reserve[PLAYER]) == len(cards.reserve[AI]) == 10
    assert not any(card.is_blank for card in cards.opening[PLAYER])
    assert all(card.revealed for card in cards.opening[PLAYER])
    assert {card.character_id for card in cards.opening[PLAYER]} == {"TST_C01", "TST_C02"}
    assert {card.character_id for card in cards.reserve[PLAYER]} == {"TST_C03"}


def test_instance_ids_are_unique_across_the_whole_match(game_ctx):
    cards = build_match_cards(game_ctx, setup_for(SANDBOX))
    ids = [
        card.instance_id
        for group in (*cards.opening.values(), *cards.reserve.values())
        for card in group
    ]
    assert len(ids) == len(set(ids)) == 60


def test_mirror_matches_keep_the_two_sides_apart(game_ctx):
    setup = MatchSetup(
        mode=SANDBOX, seed=1,
        player=SquadSelection("TST_C01", "TST_C02", "TST_C03"),
        ai=SquadSelection("TST_C01", "TST_C02", "TST_C03"),
    )
    cards = build_match_cards(game_ctx, setup)
    player_ids = {c.instance_id for c in cards.opening[PLAYER]}
    ai_ids = {c.instance_id for c in cards.opening[AI]}
    assert not player_ids & ai_ids


def test_mechanics_come_from_the_resolved_profile(game_ctx):
    library = default_library()
    cards = build_match_cards(game_ctx, setup_for(SANDBOX))
    profile = derive_profile("TST_C01")
    expected = library.slot_templates(profile)

    first = [c for c in cards.opening[PLAYER] if c.character_id == "TST_C01"]
    for card in first:
        assert card.template is expected[card.slot]
    assert cards.profiles["TST_C01"] == profile


def test_collection_match_blanks_every_uncollected_player_slot(game_ctx):
    game_ctx.state.add_copy("TST_001", "normal")
    game_ctx.state.add_copy("TST_014", "foil")

    cards = build_match_cards(game_ctx, setup_for(COLLECTION))
    player = cards.opening[PLAYER]

    real = [c for c in player if not c.is_blank]
    blanks = [c for c in player if c.is_blank]
    assert {c.sticker_id for c in real} == {"TST_001", "TST_014"}
    assert len(blanks) == 18
    assert all(b.name == "Missing sticker" for b in blanks)
    assert all(b.cost == 0 and b.strength == 0 for b in blanks)
    assert all(b.sticker_id is None and b.image is None for b in blanks)
    assert all(b.flavor_text == "" and b.sound is None for b in blanks)
    # Blanks keep their slot number for presentation but reveal nothing else.
    assert sorted(b.slot for b in blanks if b.character_id == "TST_C01") == [
        2, 3, 4, 5, 6, 7, 8, 9, 10
    ]


def test_collection_match_gives_the_ai_a_complete_deck(game_ctx):
    cards = build_match_cards(game_ctx, setup_for(COLLECTION))
    ai_cards = cards.opening[AI]
    assert len(ai_cards) == 20
    assert not any(card.is_blank for card in ai_cards)
    # ...but an uncollected sticker still keeps its art and name hidden.
    assert all(not card.revealed for card in ai_cards)
    assert all(card.image is None for card in ai_cards)


def test_duplicate_copies_never_create_extra_cards(game_ctx):
    for _ in range(5):
        game_ctx.state.add_copy("TST_001", "normal")
    game_ctx.state.add_copy("TST_001", "foil", 3)

    cards = build_match_cards(game_ctx, setup_for(COLLECTION))
    matching = [c for c in cards.opening[PLAYER] if c.sticker_id == "TST_001"]
    assert len(matching) == 1
    assert len(cards.opening[PLAYER]) == 20


def test_foil_presentation_follows_what_the_local_player_owns(game_ctx):
    game_ctx.state.add_copy("TST_001", "foil")
    game_ctx.state.add_copy("TST_002", "normal")

    cards = build_match_cards(game_ctx, setup_for(SANDBOX))
    by_sticker = {c.sticker_id: c for c in cards.opening[PLAYER]}
    assert by_sticker["TST_001"].foil is True
    assert by_sticker["TST_002"].foil is False
    assert by_sticker["TST_003"].foil is False


def test_building_cards_never_touches_saved_progress(game_ctx):
    game_ctx.state.add_copy("TST_001", "normal", 2)
    before = game_ctx.state.to_payload()

    build_match_cards(game_ctx, setup_for(COLLECTION))
    build_match_cards(game_ctx, setup_for(SANDBOX))

    assert game_ctx.state.to_payload() == before


def test_squads_must_hold_three_distinct_characters(game_ctx):
    setup = MatchSetup(
        mode=SANDBOX, seed=1,
        player=SquadSelection("TST_C01", "TST_C01", "TST_C03"),
        ai=SquadSelection("TST_C04", "TST_C05", "TST_C06"),
    )
    with pytest.raises(DeckError, match="three distinct"):
        build_match_cards(game_ctx, setup)


def test_unknown_and_retired_characters_are_refused(game_ctx):
    unknown = MatchSetup(
        mode=SANDBOX, seed=1,
        player=SquadSelection("TST_C01", "TST_C02", "NOPE"),
        ai=SquadSelection("TST_C04", "TST_C05", "TST_C06"),
    )
    with pytest.raises(DeckError, match="Unknown character"):
        build_match_cards(game_ctx, unknown)

    game_ctx.retired_character_ids = frozenset({"TST_C03"})
    with pytest.raises(DeckError, match="retired"):
        build_match_cards(game_ctx, setup_for(SANDBOX))


def test_options_exclude_retired_characters_and_report_owned_slots(game_ctx):
    game_ctx.state.add_copy("TST_001", "normal")
    game_ctx.state.add_copy("TST_002", "foil")
    game_ctx.retired_character_ids = frozenset({"TST_C10"})

    options = list_character_options(game_ctx, ProfileResolver())
    by_id = {o.ref.id: o for o in options}

    assert "TST_C10" not in by_id
    assert len(options) == 9
    assert by_id["TST_C01"].owned_slots == 2
    assert by_id["TST_C02"].owned_slots == 0
    assert all(option.selectable for option in options)
    assert by_id["TST_C01"].profile == derive_profile("TST_C01")
    assert by_id["TST_C01"].ref.collection_name == "Testland"
    assert owned_slot_count(game_ctx, "TST_C01") == 2


def test_malformed_characters_are_reported_not_crashed(game_ctx, catalog):
    from repositories.sticker_repository import StickerRepository

    _collection, _characters, stickers, _packs = catalog
    # Drop one sticker: the character can no longer field ten slots.
    game_ctx.stickers = StickerRepository([s for s in stickers if s.id != "TST_005"])

    options = list_character_options(game_ctx, ProfileResolver())
    broken = next(o for o in options if o.ref.id == "TST_C01")

    assert broken.selectable is False
    assert "9 stickers" in broken.problem
    assert all(o.selectable for o in options if o.ref.id != "TST_C01")

    with pytest.raises(DeckError, match="Char 1 cannot play"):
        build_match_cards(game_ctx, setup_for(SANDBOX))


def test_wrong_slot_rarity_is_reported(game_ctx, catalog):
    from dataclasses import replace

    from repositories.sticker_repository import StickerRepository

    _collection, _characters, stickers, _packs = catalog
    broken = [
        replace(s, rarity="legendary") if s.id == "TST_001" else s for s in stickers
    ]
    game_ctx.stickers = StickerRepository(broken)

    with pytest.raises(DeckError, match="slot 1 is legendary"):
        character_slots(game_ctx, "TST_C01")
