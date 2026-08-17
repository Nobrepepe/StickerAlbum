"""Shared helpers for the Sticker Game tests.

Matches are dealt through the real engine; helpers only reach into the
mutable match state to set up a specific board, which is exactly what the
engine itself is allowed to do.
"""

from game.constants import AI, PLAYER, SANDBOX
from game.deck_builder import build_match_cards
from game.models import CharacterProfile, MatchSetup, SquadSelection
from game.profiles import ProfileResolver
from game import engine

PLAYER_SQUAD = ("TST_C01", "TST_C02", "TST_C03")
AI_SQUAD = ("TST_C04", "TST_C05", "TST_C06")


def make_resolver(profiles: dict | None = None) -> ProfileResolver:
    """`profiles` maps character id -> (core, style, signature)."""
    overrides = {
        cid: CharacterProfile(cid, core, style, signature, "override")
        for cid, (core, style, signature) in (profiles or {}).items()
    }
    return ProfileResolver(overrides)


def deal(game_ctx, *, seed: int = 1, mode: str = SANDBOX,
         player=PLAYER_SQUAD, ai=AI_SQUAD, profiles: dict | None = None):
    """Start a real match and hand back the state and its card pool."""
    setup = MatchSetup(mode=mode, seed=seed,
                       player=SquadSelection(*player), ai=SquadSelection(*ai))
    cards = build_match_cards(game_ctx, setup, make_resolver(profiles))
    return engine.start_match(setup, cards), cards


def uniform(core: str, style: str, signature: str) -> dict:
    """Give every character in both test squads the same profile."""
    return {cid: (core, style, signature) for cid in PLAYER_SQUAD + AI_SQUAD}


def card_pool(cards, side: str):
    return tuple(cards.opening[side]) + tuple(cards.reserve[side])


def find_card(cards, side: str, template_id: str, character_id: str | None = None):
    for card in card_pool(cards, side):
        if card.template.id != template_id:
            continue
        if character_id is None or card.character_id == character_id:
            return card
    raise AssertionError(f"No {template_id} for {side}")


def set_hand(state, cards, side: str, template_ids, adhesive: int | None = None):
    """Replace a side's hand with specific cards, taken out of its deck."""
    chosen = []
    used = set()
    for template_id in template_ids:
        card = next(
            c for c in card_pool(cards, side)
            if c.template.id == template_id and c.instance_id not in used
        )
        used.add(card.instance_id)
        chosen.append(card)
    state.sides[side].hand = chosen
    state.sides[side].deck = [
        c for c in state.sides[side].deck if c.instance_id not in used
    ]
    if adhesive is not None:
        state.sides[side].adhesive = adhesive
        state.sides[side].max_adhesive = max(state.sides[side].max_adhesive, adhesive)
    return chosen


def stick(state, cards, lane_id: str, side: str, template_id: str, modifier: int = 0):
    """Put a card straight onto the board, bypassing cost and abilities."""
    from game.zones import stick_card

    card = next(
        c for c in card_pool(cards, side)
        if c.template.id == template_id
        and not any(s.instance_id == c.instance_id
                    for lane in state.lanes.values() for s in lane.all_stuck())
    )
    sticker = stick_card(state, state.lanes[lane_id], card, side)
    sticker.modifier = modifier
    return sticker


def health(state, lane_id: str, side: str) -> int:
    return state.lanes[lane_id].characters[side].health


def set_health(state, lane_id: str, side: str, value: int, shield: int = 0) -> None:
    character = state.lanes[lane_id].characters[side]
    character.health = value
    character.shield = shield


def event_kinds(events) -> list[str]:
    return [event.kind for event in events]


def events_of(events, kind: str) -> list:
    return [event for event in events if event.kind == kind]


def only_event(events, kind: str):
    matching = events_of(events, kind)
    assert len(matching) == 1, f"expected one {kind}, got {len(matching)}"
    return matching[0]


__all__ = [
    "AI", "AI_SQUAD", "PLAYER", "PLAYER_SQUAD", "card_pool", "deal", "event_kinds",
    "events_of", "find_card", "health", "make_resolver", "only_event", "set_hand",
    "set_health", "stick", "uniform",
]
