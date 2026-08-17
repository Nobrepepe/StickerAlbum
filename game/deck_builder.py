"""Catalog adapter: turns collected stickers into match cards.

This is the only bridge between the album's repositories and the game. It
reads `ctx.characters`, `ctx.stickers`, `ctx.collections` and (for Collection
Match) `ctx.state`, and it never writes: playing or peeling a card cannot
touch inventory, placements, savings or vice points.

Cards are transient. Nothing built here is persisted, and no new save format
exists — a card is identified by the stable sticker/character ids the album
already owns.
"""

from __future__ import annotations

from dataclasses import dataclass

from game.constants import AI, CARDS_PER_CHARACTER, COLLECTION, PLAYER, SANDBOX
from game.errors import DeckError
from game.models import (
    CardInstance,
    CharacterProfile,
    CharacterRef,
    MatchCards,
    MatchSetup,
    SquadSelection,
    blank_instance,
)
from game.profiles import ProfileResolver
from game.templates import TemplateLibrary, default_library
from models.rarity import RARITY_PATTERN


@dataclass(frozen=True)
class CharacterOption:
    """A character as the setup screen sees it."""

    ref: CharacterRef
    profile: CharacterProfile
    owned_slots: int
    selectable: bool
    problem: str = ""


def character_slots(ctx, character_id: str) -> dict[int, object]:
    """Map slots 1-10 to that character's stickers.

    Raises DeckError with a readable reason instead of crashing, so the
    setup screen can grey the character out and say why.
    """
    stickers = ctx.stickers.list_by_character(character_id)
    if len(stickers) != CARDS_PER_CHARACTER:
        raise DeckError(
            f"has {len(stickers)} stickers, needs exactly {CARDS_PER_CHARACTER}"
        )

    slots: dict[int, object] = {}
    for position, sticker in enumerate(sorted(stickers, key=lambda s: s.number), start=1):
        if sticker.rarity != RARITY_PATTERN[position - 1]:
            raise DeckError(
                f"slot {position} is {sticker.rarity}, expected "
                f"{RARITY_PATTERN[position - 1]}"
            )
        # Hub ids carry their own slot; if they disagree with the ordering,
        # the content is malformed and guessing would mis-assign mechanics.
        if sticker.id.startswith("hub:"):
            parts = sticker.id.split(":")
            if len(parts) == 3 and parts[2].isdigit() and int(parts[2]) != position:
                raise DeckError(
                    f"sticker {sticker.id} sits at slot {position} but declares "
                    f"slot {parts[2]}"
                )
        slots[position] = sticker
    return slots


def character_ref(ctx, character_id: str, owned_slots: int = CARDS_PER_CHARACTER) -> CharacterRef:
    character = ctx.characters.get(character_id)
    try:
        collection_name = ctx.collections.get(character.collection_id).name
    except Exception:  # a character whose collection left the catalog
        collection_name = character.collection_id
    return CharacterRef(
        id=character.id,
        name=character.name,
        collection_id=character.collection_id,
        collection_name=collection_name,
        portrait_image=character.portrait_image,
        owned_slots=owned_slots,
    )


def owned_slot_count(ctx, character_id: str) -> int:
    """How many of the character's ten slots the player has collected."""
    try:
        slots = character_slots(ctx, character_id)
    except DeckError:
        return 0
    return sum(1 for sticker in slots.values() if ctx.state.total_owned(sticker.id) >= 1)


def list_character_options(
    ctx,
    resolver: ProfileResolver | None = None,
    library: TemplateLibrary | None = None,
) -> tuple[CharacterOption, ...]:
    """Every active character, with the reason for any that cannot play.

    Retired characters are excluded outright (design section 17); malformed
    ones stay visible but unselectable so bad content is obvious.
    """
    resolver = resolver or ProfileResolver.from_file()
    library = library or default_library()
    retired = getattr(ctx, "retired_character_ids", frozenset())

    options: list[CharacterOption] = []
    for character in ctx.characters.list_all():
        if character.id in retired:
            continue
        problem = ""
        owned = 0
        try:
            slots = character_slots(ctx, character.id)
            owned = sum(
                1 for sticker in slots.values() if ctx.state.total_owned(sticker.id) >= 1
            )
        except DeckError as exc:
            problem = str(exc)
        profile = resolver.resolve(character.id)
        # A profile that cannot print ten slots is a library problem, not a
        # content problem; surface it the same way rather than crashing.
        if not problem:
            try:
                library.slot_templates(profile)
            except Exception as exc:  # pragma: no cover - library is validated
                problem = str(exc)
        options.append(CharacterOption(
            ref=character_ref(ctx, character.id, owned),
            profile=profile,
            owned_slots=owned,
            selectable=not problem,
            problem=problem,
        ))

    options.sort(key=lambda o: (o.ref.collection_name, o.ref.name, o.ref.id))
    return tuple(options)


def build_character_cards(
    ctx,
    side: str,
    character_id: str,
    profile: CharacterProfile,
    library: TemplateLibrary,
    mode: str,
) -> tuple[CardInstance, ...]:
    """The character's ten cards: template mechanics wearing sticker skins.

    Sandbox treats every slot as owned. Collection Match replaces the
    player's uncollected slots with Blanks; the AI always gets complete
    decks in v0.1, but a sticker the player has never collected still keeps
    its art hidden (design 19.3).
    """
    slots = character_slots(ctx, character_id)
    ref = character_ref(ctx, character_id)
    templates = library.slot_templates(profile)

    cards: list[CardInstance] = []
    for slot in range(1, CARDS_PER_CHARACTER + 1):
        sticker = slots[slot]
        owned = ctx.state.total_owned(sticker.id) >= 1
        if mode == COLLECTION and side == PLAYER and not owned:
            cards.append(blank_instance(library.blank, side, ref, slot))
            continue
        # Foil is cosmetic and follows what the person at the keyboard owns,
        # never who is playing the card.
        foil = ctx.state.get_quantity(sticker.id, "foil") >= 1
        revealed = mode == SANDBOX or owned
        cards.append(CardInstance(
            instance_id=f"{side}:{ref.id}:{slot}",
            side=side,
            character_id=ref.id,
            character_name=ref.name,
            slot=slot,
            template=templates[slot],
            sticker_id=sticker.id,
            name=sticker.name if revealed else "Uncollected sticker",
            rarity=sticker.rarity,
            image=sticker.image if revealed else None,
            flavor_text=sticker.flavor_text if revealed else "",
            sound=sticker.sound if revealed else None,
            foil=foil and revealed,
            is_blank=False,
            revealed=revealed,
        ))
    return tuple(cards)


def build_match_cards(
    ctx,
    setup: MatchSetup,
    resolver: ProfileResolver | None = None,
    library: TemplateLibrary | None = None,
) -> MatchCards:
    """Resolve a validated setup into every card instance the match needs."""
    if setup.mode not in (SANDBOX, COLLECTION):
        raise DeckError(f"Unknown match mode: {setup.mode}")
    resolver = resolver or ProfileResolver.from_file()
    library = library or default_library()

    retired = getattr(ctx, "retired_character_ids", frozenset())
    squads = {PLAYER: setup.player, AI: setup.ai}

    opening: dict[str, tuple[CardInstance, ...]] = {}
    reserve: dict[str, tuple[CardInstance, ...]] = {}
    characters: dict[str, dict[str, CharacterRef]] = {}
    profiles: dict[str, CharacterProfile] = {}

    for side, squad in squads.items():
        _validate_squad(ctx, side, squad, retired)
        characters[side] = {}
        left_cards: list[CardInstance] = []
        for role, character_id in (("left", squad.left), ("right", squad.right),
                                   ("reserve", squad.reserve)):
            profile = resolver.resolve(character_id)
            profiles[character_id] = profile
            try:
                cards = build_character_cards(
                    ctx, side, character_id, profile, library, setup.mode
                )
            except DeckError as exc:
                name = _safe_name(ctx, character_id)
                raise DeckError(f"{name} cannot play: {exc}") from exc
            characters[side][role] = character_ref(
                ctx, character_id, owned_slot_count(ctx, character_id)
            )
            if role == "reserve":
                reserve[side] = cards
            else:
                left_cards.extend(cards)
        opening[side] = tuple(left_cards)

    return MatchCards(
        setup=setup,
        opening=opening,
        reserve=reserve,
        characters=characters,
        profiles=profiles,
    )


def _validate_squad(ctx, side: str, squad: SquadSelection, retired) -> None:
    if not squad.is_valid:
        raise DeckError(f"The {side} squad needs three distinct characters")
    for character_id in squad.as_tuple():
        try:
            ctx.characters.get(character_id)
        except Exception as exc:
            raise DeckError(f"Unknown character: {character_id}") from exc
        if character_id in retired:
            raise DeckError(
                f"{_safe_name(ctx, character_id)} is retired and cannot be selected"
            )


def _safe_name(ctx, character_id: str) -> str:
    try:
        return ctx.characters.get(character_id).name
    except Exception:
        return character_id
