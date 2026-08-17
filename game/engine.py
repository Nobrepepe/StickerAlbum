"""The match engine: every state transition and every legality rule.

The UI sends commands and renders what comes back; it never mutates state
and never contains a rule. The AI drives the very same functions, so it can
only ever do things the player could also do.

Each command returns a new `MatchState` plus the ordered events it produced,
which is what makes AI simulation safe: considering a move copies the match
instead of touching it.
"""

from __future__ import annotations

import random

from game import effects
from game.constants import (
    AI,
    CENTER,
    LEFT,
    MAX_PERSONAL_TURNS,
    NORMAL_DRAW_PER_TURN,
    OPENING_LANES,
    PLAYER,
    RIGHT,
    SIDES,
    STARTING_HAND,
    STARTING_HEALTH,
)
from game.effects import PlayContext
from game.errors import IllegalActionError
from game.models import (
    Action,
    CharacterState,
    GameEvent,
    LaneState,
    MatchCards,
    MatchResult,
    MatchSetup,
    MatchState,
    SideState,
    TargetStep,
)
from game.zones import draw_cards, stick_card

DRAW = "draw"  # a lane (or match) that nobody won


# ---------------------------------------------------------------------------
# Setup
# ---------------------------------------------------------------------------


def start_match(setup: MatchSetup, cards: MatchCards,
                rng: random.Random | None = None) -> MatchState:
    """Deal a match. A repeated seed with an identical setup must produce
    identical deck orders, so the RNG is injected and used in a fixed order:
    player deck, player hand, AI deck, AI hand."""
    rng = rng if rng is not None else random.Random(setup.seed)
    # Cosmetic placement runs on its own stream: how a sticker lands can
    # never shift the gameplay shuffle.
    cosmetic_rng = random.Random(setup.seed ^ 0x51C4E5)

    lanes: dict[str, LaneState] = {}
    for lane_id, role in ((LEFT, "left"), (RIGHT, "right")):
        lanes[lane_id] = LaneState(
            id=lane_id,
            characters={
                side: CharacterState(
                    character_id=cards.characters[side][role].id,
                    name=cards.characters[side][role].name,
                    health=STARTING_HEALTH,
                )
                for side in SIDES
            },
            stuck={side: [] for side in SIDES},
        )

    state = MatchState(
        setup=setup,
        phase="opening",
        sides={side: SideState(id=side) for side in SIDES},
        lanes=lanes,
        active=PLAYER,
        cards=cards,
        seed=setup.seed,
        rng=rng,
        cosmetic_rng=cosmetic_rng,
    )

    state.log.append({
        "kind": "setup",
        "seed": setup.seed,
        "mode": setup.mode,
        "squads": {
            side: {role: ref.id for role, ref in roles.items()}
            for side, roles in cards.characters.items()
        },
        "profiles": {
            cid: {"core": p.core, "style": p.style, "signature": p.signature,
                  "origin": p.origin}
            for cid, p in cards.profiles.items()
        },
    })

    events: list[GameEvent] = []
    for side in SIDES:
        state.sides[side].deck = list(cards.opening[side])
        events.extend(_shuffle_and_deal(state, side))
    events.extend(_begin_turn(state))
    _record(state, events)
    return state


def _shuffle_and_deal(state: MatchState, side: str) -> list[GameEvent]:
    deck = state.sides[side].deck
    state.rng.shuffle(deck)
    events = [GameEvent("deck_shuffled", {
        "side": side,
        "order": [card.instance_id for card in deck],
    })]
    events.extend(draw_cards(state, side, STARTING_HAND))
    events.extend(_opening_hand_protection(state, side))
    return events


def _opening_hand_protection(state: MatchState, side: str) -> list[GameEvent]:
    """Design 4.4: redraw the opening hand once, automatically, when it
    holds no nonblank card costing 1 or less. The second hand is accepted
    whatever it looks like; Blanks never satisfy the protection."""
    hand = state.sides[side].hand
    if _has_cheap_nonblank(hand):
        return []

    deck = state.sides[side].deck
    returned = [card.instance_id for card in hand]
    deck.extend(hand)
    hand.clear()
    state.rng.shuffle(deck)
    events = [GameEvent("opening_hand_redrawn", {
        "side": side,
        "returned": returned,
        "order": [card.instance_id for card in deck],
    })]
    events.extend(draw_cards(state, side, STARTING_HAND))
    return events


def _has_cheap_nonblank(hand) -> bool:
    return any(not card.is_blank and card.cost <= 1 for card in hand)


# ---------------------------------------------------------------------------
# Turn structure
# ---------------------------------------------------------------------------


def _begin_turn(state: MatchState) -> list[GameEvent]:
    """Design 6.1: raise the Adhesive cap, refill it, then draw — except on
    a side's first personal turn, whose hand has just been dealt. Sudden
    death restarts the same curve at 3."""
    side = state.sides[state.active]
    side.personal_turn += 1
    side.max_adhesive = state.adhesive_cap(side.personal_turn)
    side.adhesive = side.max_adhesive

    events = [GameEvent("turn_started", {
        "side": side.id,
        "personal_turn": side.personal_turn,
        "adhesive": side.adhesive,
        "phase": state.phase,
    })]
    if side.personal_turn > 1:
        events.extend(draw_cards(state, side.id, NORMAL_DRAW_PER_TURN))
    return events


def _advance_turn(state: MatchState, sudden_death_started: bool) -> list[GameEvent]:
    if state.turn_count >= MAX_PERSONAL_TURNS * len(SIDES):
        # No design rule ends this; report it instead of inventing one.
        return _finish(state, None, "unresolved",
                       "Turn limit reached with no side able to close a lane")
    # The player always takes the first sudden-death turn.
    state.active = PLAYER if sudden_death_started else state.opponent_of(state.active)
    return _begin_turn(state)


# ---------------------------------------------------------------------------
# Commands
# ---------------------------------------------------------------------------


def play_card(state: MatchState, instance_id: str, lane_id: str,
              targets: tuple = (), drop: tuple[float, float] | None = None
              ) -> tuple[MatchState, tuple[GameEvent, ...]]:
    """Stick one card into one open lane and resolve everything it causes."""
    state = state.clone()
    ctx, events = _begin_play(state, instance_id, lane_id, drop)
    events.extend(effects.resolve(state, ctx, tuple(tuple(t) for t in targets)))
    events.extend(_after_action(state))
    _record(state, events)
    return state, tuple(events)


def pass_turn(state: MatchState) -> tuple[MatchState, tuple[GameEvent, ...]]:
    """Play nothing. Design 6.3: passing is always legal, spends no
    Adhesive, and still resolves every open lane."""
    state = state.clone()
    _require_playable(state)
    events = [GameEvent("passed", {
        "side": state.active,
        "personal_turn": state.sides[state.active].personal_turn,
    })]
    events.extend(_after_action(state))
    _record(state, events)
    return state, tuple(events)


def apply_action(state: MatchState, action: Action,
                 drop: tuple[float, float] | None = None
                 ) -> tuple[MatchState, tuple[GameEvent, ...]]:
    if action.kind == "pass":
        return pass_turn(state)
    return play_card(state, action.instance_id, action.lane_id, action.targets, drop)


def _begin_play(state: MatchState, instance_id: str, lane_id: str,
                drop: tuple[float, float] | None) -> tuple[PlayContext, list[GameEvent]]:
    """Validate, pay, and stick. Mutates `state` in place — callers work on
    a clone."""
    _require_playable(state)
    side = state.sides[state.active]

    card = next((c for c in side.hand if c.instance_id == instance_id), None)
    if card is None:
        raise IllegalActionError(f"{instance_id} is not in the acting side's hand")

    lane = state.lanes.get(lane_id)
    if lane is None:
        raise IllegalActionError(f"Unknown lane: {lane_id}")
    if not lane.is_open:
        raise IllegalActionError(f"Lane {lane_id} is closed")
    if card.cost > side.adhesive:
        raise IllegalActionError(
            f"{card.name} costs {card.cost}; only {side.adhesive} Adhesive left"
        )

    snapshot = effects.capture_snapshot(state, side.id, lane)
    side.adhesive -= card.cost
    side.hand.remove(card)
    sticker = stick_card(state, lane, card, side.id, drop)

    events = [GameEvent("card_played", {
        "side": side.id,
        "instance_id": card.instance_id,
        "lane": lane_id,
        "cost": card.cost,
        "adhesive_left": side.adhesive,
        "template": card.template.id,
    }), GameEvent("sticker_stuck", {
        "side": side.id,
        "instance_id": card.instance_id,
        "lane": lane_id,
        "strength": sticker.current_strength,
        "sequence": sticker.sequence,
        "drop_x": round(sticker.drop_x, 4),
        "drop_y": round(sticker.drop_y, 4),
        "rotation": round(sticker.rotation, 4),
    })]
    ctx = PlayContext(
        side=side.id,
        lane_id=lane_id,
        instance_id=card.instance_id,
        effects=card.template.effects,
        snapshot=snapshot,
    )
    return ctx, events


def _require_playable(state: MatchState) -> None:
    if state.finished:
        raise IllegalActionError("The match is over")
    if state.active not in state.sides:  # pragma: no cover - defensive
        raise IllegalActionError(f"Unknown acting side: {state.active}")


# ---------------------------------------------------------------------------
# Resolution
# ---------------------------------------------------------------------------


def _after_action(state: MatchState) -> list[GameEvent]:
    """Design 7 steps 9-15, in order, for a play or a pass."""
    state.turn_count += 1
    events = _resolve_lanes(state)
    events.extend(_close_stalemates(state))

    phase_before = state.phase
    events.extend(_evaluate_outcome(state))
    if state.finished:
        return events
    events.extend(_advance_turn(
        state, sudden_death_started=(phase_before == "opening"
                                     and state.phase == "sudden_death"),
    ))
    return events


def _resolve_lanes(state: MatchState) -> list[GameEvent]:
    """Every open lane compares Power and the stronger side deals the full
    difference. Damage is computed for all lanes before any of it lands, so
    one turn's strikes are simultaneous for outcome purposes."""
    events: list[GameEvent] = []
    strikes = []
    for lane in state.open_lanes():
        power = {side: lane.power(side) for side in SIDES}
        events.append(GameEvent("lane_power", {
            "lane": lane.id,
            "player": power[PLAYER],
            "ai": power[AI],
        }))
        if power[PLAYER] == power[AI]:
            continue
        attacker = PLAYER if power[PLAYER] > power[AI] else AI
        strikes.append((lane, attacker, abs(power[PLAYER] - power[AI])))

    for lane, attacker, amount in strikes:
        defender = state.opponent_of(attacker)
        character = lane.characters[defender]
        absorbed = min(character.shield, amount)
        character.shield -= absorbed
        health_damage = amount - absorbed
        character.health = max(0, character.health - health_damage)
        events.append(GameEvent("lane_strike", {
            "lane": lane.id,
            "attacker": attacker,
            "defender": defender,
            "amount": amount,
            "shield_absorbed": absorbed,
            "health_damage": health_damage,
            "health": character.health,
            "shield": character.shield,
        }))

    for lane in list(state.open_lanes()):
        fallen = [side for side in SIDES if not lane.characters[side].alive]
        if not fallen:
            continue
        winner = state.opponent_of(fallen[0]) if len(fallen) == 1 else DRAW
        events.append(_close_lane(state, lane, winner, "knockout"))
    return events


def _close_lane(state: MatchState, lane: LaneState, winner: str | None,
                reason: str) -> GameEvent:
    """A closed lane keeps its board on screen but becomes inert: it deals
    and takes no damage and nothing can be played into or moved out of it."""
    lane.is_open = False
    lane.winner = winner
    lane.closed_reason = reason
    return GameEvent("lane_closed", {
        "lane": lane.id,
        "winner": winner,
        "reason": reason,
        "player_health": lane.characters[PLAYER].health,
        "ai_health": lane.characters[AI].health,
    })


def _close_stalemates(state: MatchState) -> list[GameEvent]:
    events: list[GameEvent] = []
    for lane in list(state.open_lanes()):
        if not _is_stalemate(state, lane):
            continue
        health = {side: lane.characters[side].health for side in SIDES}
        if health[PLAYER] > health[AI]:
            winner = PLAYER
        elif health[AI] > health[PLAYER]:
            winner = AI
        else:
            winner = DRAW
        events.append(_close_lane(state, lane, winner, "stalemate"))
    return events


def _is_stalemate(state: MatchState, lane: LaneState) -> bool:
    """Design 9. Deck exhaustion alone never ends a lane: Power keeps
    striking every turn. Only a lane nobody can still change, with equal
    Power on both sides, is decided on remaining Health."""
    if any(state.sides[side].deck for side in SIDES):
        return False
    if lane.power(PLAYER) != lane.power(AI):
        return False
    # A hand card that could alter Power might be played into either open
    # lane (movement can reach across), so any such card blocks a stalemate.
    return not effects.any_side_can_change_lane(state)


def _evaluate_outcome(state: MatchState) -> list[GameEvent]:
    if state.phase == "opening":
        if state.open_lanes():
            return []
        winners = [state.lanes[lane_id].winner for lane_id in OPENING_LANES]
        player_lanes = winners.count(PLAYER)
        ai_lanes = winners.count(AI)
        drawn = winners.count(DRAW)
        detail = f"lanes: {winners[0]} / {winners[1]}"
        if player_lanes == 2 or (player_lanes == 1 and drawn == 1):
            return _finish(state, PLAYER, "opening", detail)
        if ai_lanes == 2 or (ai_lanes == 1 and drawn == 1):
            return _finish(state, AI, "opening", detail)
        # One lane each, or both drawn: the reserves settle it.
        return _start_sudden_death(state)

    if state.phase == "sudden_death":
        lane = state.lanes[CENTER]
        if lane.is_open:
            return []
        winner = None if lane.winner == DRAW else lane.winner
        return _finish(state, winner, "sudden_death", f"reserve lane: {lane.closed_reason}")
    return []


def _finish(state: MatchState, winner: str | None, reason: str,
            detail: str = "") -> list[GameEvent]:
    state.phase = "finished"
    state.result = MatchResult(winner=winner, reason=reason, detail=detail)
    return [GameEvent("match_ended", {
        "winner": winner,
        "reason": reason,
        "detail": detail,
        "player_turns": state.sides[PLAYER].personal_turn,
        "ai_turns": state.sides[AI].personal_turn,
    })]


def _start_sudden_death(state: MatchState) -> list[GameEvent]:
    """Design 10: the opening lanes stay on screen as an inactive record and
    the reserves fight a fresh central lane — new decks, new five-card
    hands, full Health, and Adhesive starting at 3."""
    state.phase = "sudden_death"
    cards = state.cards
    state.lanes[CENTER] = LaneState(
        id=CENTER,
        characters={
            side: CharacterState(
                character_id=cards.characters[side]["reserve"].id,
                name=cards.characters[side]["reserve"].name,
                health=STARTING_HEALTH,
            )
            for side in SIDES
        },
        stuck={side: [] for side in SIDES},
    )

    events = [GameEvent("sudden_death_started", {
        "player_reserve": cards.characters[PLAYER]["reserve"].id,
        "ai_reserve": cards.characters[AI]["reserve"].id,
    })]
    for side in SIDES:
        side_state = state.sides[side]
        # The opening cards are done; keeping them in the discard makes the
        # log honest about what left play.
        side_state.discard.extend(side_state.hand)
        side_state.discard.extend(side_state.deck)
        side_state.hand = []
        side_state.deck = list(cards.reserve[side])
        side_state.personal_turn = 0
        side_state.adhesive = 0
        side_state.max_adhesive = 0
        events.extend(_shuffle_and_deal(state, side))
    return events


# ---------------------------------------------------------------------------
# Legality and targeting
# ---------------------------------------------------------------------------


def legal_plays(state: MatchState) -> tuple[tuple[str, str], ...]:
    """Affordable (card, lane) pairs for the acting side, before targets."""
    if state.finished:
        return ()
    side = state.sides[state.active]
    return tuple(
        (card.instance_id, lane.id)
        for card in side.hand
        if card.cost <= side.adhesive
        for lane in state.open_lanes()
    )


def legal_actions(state: MatchState) -> tuple[Action, ...]:
    """Every complete legal move, targets included. Passing is always one
    of them (design 6.3)."""
    if state.finished:
        return ()
    actions = [Action(kind="pass")]
    for instance_id, lane_id in legal_plays(state):
        for targets in enumerate_target_sequences(state, instance_id, lane_id):
            actions.append(Action(
                kind="play", instance_id=instance_id, lane_id=lane_id, targets=targets,
            ))
    return tuple(actions)


def enumerate_target_sequences(state: MatchState, instance_id: str,
                               lane_id: str) -> tuple[tuple[tuple[str, ...], ...], ...]:
    work = state.clone(for_simulation=True)
    ctx, _ = _begin_play(work, instance_id, lane_id, None)
    return effects.enumerate_target_sequences(work, ctx)


def target_step(state: MatchState, instance_id: str, lane_id: str,
                chosen: tuple = ()) -> TargetStep | None:
    """The next target choice for a card the player is about to commit to.

    The UI calls this after the sticker visibly sticks and before lane
    damage resolves, then highlights `step.candidates`.
    """
    work = state.clone(for_simulation=True)
    ctx, _ = _begin_play(work, instance_id, lane_id, None)
    return effects.pending_step(work, ctx, tuple(tuple(c) for c in chosen))


# ---------------------------------------------------------------------------
# Logging
# ---------------------------------------------------------------------------


def _record(state: MatchState, events: list[GameEvent]) -> None:
    state.events.extend(events)
    for event in events:
        state.log.append({"kind": "event", "event": event.kind, "data": dict(event.data)})
