"""Card movement between the zones a match owns: deck, hand, board, discard.

Kept apart from the engine so the ability interpreter can draw and peel
without importing the engine (and without either one reaching into the
other's internals).
"""

from __future__ import annotations

from game.constants import MAXIMUM_HAND
from game.models import GameEvent, LaneState, MatchState, StuckSticker


def draw_cards(state: MatchState, side: str, count: int) -> list[GameEvent]:
    """Draw up to `count`, stopping at the hand limit and at an empty deck.

    Design 6.2: excess draws are skipped and those cards stay in the deck;
    there is no reshuffle and no retrieval from discard in v0.1.
    """
    hand = state.sides[side].hand
    deck = state.sides[side].deck
    events: list[GameEvent] = []
    drawn = 0
    skipped = 0
    for _ in range(count):
        if len(hand) >= MAXIMUM_HAND:
            skipped += 1
            continue
        if not deck:
            skipped += 1
            continue
        card = deck.pop(0)
        hand.append(card)
        drawn += 1
        events.append(GameEvent("card_drawn", {
            "side": side,
            "instance_id": card.instance_id,
            "deck_remaining": len(deck),
        }))
    if skipped:
        events.append(GameEvent("draw_skipped", {
            "side": side,
            "count": skipped,
            "hand_size": len(hand),
            "deck_remaining": len(deck),
        }))
    return events


def stick_card(state: MatchState, lane: LaneState, card, side: str,
               drop: tuple[float, float] | None = None) -> StuckSticker:
    """Put a card on the board. Position is cosmetic only.

    When the UI cannot supply a real drop point, a deterministic jitter is
    drawn from the cosmetic RNG — a separate stream, so how a sticker looks
    can never shift the gameplay shuffle.
    """
    state.sequence += 1
    if drop is None:
        drop_x = 0.18 + state.cosmetic_rng.random() * 0.64
        drop_y = 0.22 + state.cosmetic_rng.random() * 0.56
    else:
        drop_x = min(1.0, max(0.0, float(drop[0])))
        drop_y = min(1.0, max(0.0, float(drop[1])))
    sticker = StuckSticker(
        instance=card,
        side=side,
        sequence=state.sequence,
        drop_x=drop_x,
        drop_y=drop_y,
        rotation=(state.cosmetic_rng.random() - 0.5) * 0.09,
    )
    lane.stuck.setdefault(side, []).append(sticker)
    return sticker


def peel(state: MatchState, lane: LaneState, sticker: StuckSticker) -> GameEvent:
    """Remove a stuck sticker to its owner's discard pile.

    Board modifiers are lost with it; nothing in v0.1 brings it back. This
    is a match-only pile — the player's collected copies are untouched.
    """
    lane.stuck[sticker.side].remove(sticker)
    state.sides[sticker.side].discard.append(sticker.instance)
    return GameEvent("sticker_peeled", {
        "instance_id": sticker.instance_id,
        "lane": lane.id,
        "owner": sticker.side,
    })


def move_sticker(state: MatchState, source: LaneState, destination: LaneState,
                 sticker: StuckSticker) -> GameEvent:
    """Move a stuck sticker between two open lanes, keeping its modifiers
    and its play sequence (design 11.3)."""
    source.stuck[sticker.side].remove(sticker)
    destination.stuck.setdefault(sticker.side, []).append(sticker)
    # Re-roll the cosmetic pose only: it has to land somewhere in the new
    # field, and position carries no meaning.
    sticker.drop_x = 0.18 + state.cosmetic_rng.random() * 0.64
    sticker.drop_y = 0.22 + state.cosmetic_rng.random() * 0.56
    return GameEvent("sticker_moved", {
        "instance_id": sticker.instance_id,
        "from": source.id,
        "to": destination.id,
        "owner": sticker.side,
        "current_strength": sticker.current_strength,
    })
