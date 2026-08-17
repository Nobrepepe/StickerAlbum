"""The When Stuck ability interpreter.

Every authored ability is data (`game_data/sticker_templates.json`); this
module is the whole rules engine that runs it. There is no per-template
branch anywhere — adding a card is a data change.

Supported operations are exactly the six the design allows: Boost, Weaken,
Move, Peel, Shield, Draw. No interrupts, reactions, trigger chains, random
targets, copying, transformation, cost modification or healing exist.
"""

from __future__ import annotations

from dataclasses import dataclass
from itertools import combinations

from game.constants import SIDES
from game.errors import IllegalActionError
from game.models import (
    Effect,
    GameEvent,
    LaneState,
    MatchState,
    StuckSticker,
    TargetStep,
)
from game.templates import CHOSEN_TARGETS
from game.zones import draw_cards, move_sticker, peel

PROMPTS: dict[str, str] = {
    "boost": "Choose a friendly sticker to strengthen",
    "weaken": "Choose an enemy sticker to weaken",
    "peel": "Choose an enemy sticker to peel",
    "move": "Choose a sticker to move to the other lane",
}


@dataclass(frozen=True)
class Snapshot:
    """Public state as it stood immediately before the card was stuck.

    Captured up front so a condition can never accidentally read the board
    the card itself has already changed.
    """

    had_friendly_sticker_in_lane: bool
    lane_power_self: int
    lane_power_enemy: int
    enemy_character_health: int
    open_lane_count: int


@dataclass(frozen=True)
class PlayContext:
    """Who is acting, where, and with which card. Identified by id, never by
    object, so the same context drives the live match and every simulated
    copy of it."""

    side: str
    lane_id: str
    instance_id: str
    effects: tuple[Effect, ...]
    snapshot: Snapshot


def capture_snapshot(state: MatchState, side: str, lane: LaneState) -> Snapshot:
    opponent = state.opponent_of(side)
    return Snapshot(
        had_friendly_sticker_in_lane=bool(lane.stuck.get(side)),
        lane_power_self=lane.power(side),
        lane_power_enemy=lane.power(opponent),
        enemy_character_health=lane.characters[opponent].health,
        open_lane_count=len(state.open_lanes()),
    )


def condition_holds(condition, snapshot: Snapshot) -> bool:
    if condition is None:
        return True
    check = condition.check
    if check == "friendly_sticker_in_lane":
        return snapshot.had_friendly_sticker_in_lane
    if check == "was_ahead":
        return snapshot.lane_power_self > snapshot.lane_power_enemy
    if check == "was_behind":
        return snapshot.lane_power_self < snapshot.lane_power_enemy
    if check == "two_lanes_open":
        return snapshot.open_lane_count >= 2
    if check == "enemy_character_health_at_most":
        return snapshot.enemy_character_health <= (condition.value or 0)
    raise IllegalActionError(f"Unknown condition: {check}")  # pragma: no cover


def flatten(effects: tuple[Effect, ...], snapshot: Snapshot) -> tuple[Effect, ...]:
    """Resolve `branch` effects against the snapshot.

    Branch conditions only read the pre-play board, so the concrete effect
    list is known before a single target is chosen — the one-lane fallbacks
    are decided the moment the card sticks.
    """
    resolved: list[Effect] = []
    for effect in effects:
        if effect.op == "branch":
            chosen = effect.then if condition_holds(effect.condition, snapshot) else effect.otherwise
            resolved.extend(flatten(chosen, snapshot))
        else:
            resolved.append(effect)
    return tuple(resolved)


# ---------------------------------------------------------------------------
# Targeting
# ---------------------------------------------------------------------------


def _other_open_lane(state: MatchState, lane_id: str) -> LaneState | None:
    for lane in state.open_lanes():
        if lane.id != lane_id:
            return lane
    return None


def _passes_filter(sticker: StuckSticker, effect: Effect) -> bool:
    rule = effect.filter
    if rule is None:
        return True
    if rule.max_current_strength is not None and sticker.current_strength > rule.max_current_strength:
        return False
    if rule.max_printed_cost is not None and sticker.instance.cost > rule.max_printed_cost:
        return False
    return True


def candidates(state: MatchState, ctx: PlayContext, effect: Effect) -> tuple[str, ...]:
    """Legal targets for one effect, right now.

    Only open lanes and their stickers can be targeted, and a card can never
    target itself unless the effect explicitly says it gains Strength (which
    the data expresses as target "self", never as a choice).
    """
    lane = state.lanes[ctx.lane_id]
    opponent = state.opponent_of(ctx.side)
    target = effect.target
    pool: list[StuckSticker]

    if not lane.is_open:
        return ()
    if target == "friendly_sticker_in_lane":
        pool = list(lane.stuck.get(ctx.side, ()))
    elif target == "enemy_sticker_in_lane":
        pool = list(lane.stuck.get(opponent, ()))
    elif target == "friendly_sticker_in_other_lane":
        other = _other_open_lane(state, ctx.lane_id)
        pool = list(other.stuck.get(ctx.side, ())) if other else []
    elif target == "any_stuck_sticker":
        pool = [s for open_lane in state.open_lanes() for s in open_lane.all_stuck()]
    else:  # pragma: no cover - validated at load time
        raise IllegalActionError(f"{target!r} is not a chosen target")

    chosen = [
        s for s in pool
        if s.instance_id != ctx.instance_id and _passes_filter(s, effect)
    ]
    # Design 11.3: ties resolve by play sequence, then stable id.
    chosen.sort(key=lambda s: (s.sequence, s.instance_id))
    return tuple(s.instance_id for s in chosen)


def _step_for(effect: Effect, options: tuple[str, ...]) -> TargetStep:
    return TargetStep(
        effect=effect,
        candidates=options,
        minimum=0 if effect.optional else 1,
        maximum=min(effect.up_to, len(options)),
        prompt=PROMPTS.get(effect.op, "Choose a target"),
    )


def selections_for(step: TargetStep) -> tuple[tuple[str, ...], ...]:
    """Every legal selection for one step, smallest first.

    "Up to N" may stop early, so a two-target effect offers no-target,
    one-target and two-target selections. Order inside a selection carries
    no meaning, so combinations (not permutations) are enumerated.
    """
    out: list[tuple[str, ...]] = []
    for size in range(step.minimum, step.maximum + 1):
        out.extend(combinations(step.candidates, size))
    return tuple(out)


# ---------------------------------------------------------------------------
# Resolution
# ---------------------------------------------------------------------------


def _apply_automatic(state: MatchState, ctx: PlayContext, effect: Effect) -> list[GameEvent]:
    events: list[GameEvent] = []
    lane = state.lanes[ctx.lane_id]

    if effect.op == "draw":
        return draw_cards(state, ctx.side, effect.amount)

    if effect.op == "boost" and effect.target == "self":
        sticker = state.find_stuck(ctx.instance_id)
        if sticker is None:  # pragma: no cover - the card was just stuck
            return events
        sticker.modifier += effect.amount
        return [GameEvent("sticker_boosted", {
            "instance_id": sticker.instance_id,
            "amount": effect.amount,
            "current_strength": sticker.current_strength,
            "lane": lane.id,
        })]

    if effect.op == "shield":
        targets: list[LaneState] = []
        if effect.target == "allied_character_in_lane":
            targets = [lane]
        elif effect.target == "all_living_allied_characters":
            # Closed lanes are inert and untargetable, so "each living
            # allied character" means the ones still in open lanes. In a
            # one-lane state that is only the active character.
            targets = list(state.open_lanes())
        elif effect.target == "allied_character_in_other_open_lane":
            other = _other_open_lane(state, ctx.lane_id)
            targets = [other] if other is not None else []
        for target_lane in targets:
            character = target_lane.characters[ctx.side]
            if not character.alive:
                continue
            character.shield += effect.amount
            events.append(GameEvent("shield_gained", {
                "side": ctx.side,
                "lane": target_lane.id,
                "amount": effect.amount,
                "shield": character.shield,
            }))
        return events

    raise IllegalActionError(f"Unsupported effect: {effect.op}")  # pragma: no cover


def _apply_chosen(state: MatchState, ctx: PlayContext, effect: Effect,
                  selection: tuple[str, ...]) -> list[GameEvent]:
    events: list[GameEvent] = []
    for instance_id in selection:
        sticker = state.find_stuck(instance_id)
        if sticker is None:  # pragma: no cover - validated against candidates
            raise IllegalActionError(f"Target is no longer on the board: {instance_id}")
        lane = state.lane_of(instance_id)
        if effect.op == "boost":
            sticker.modifier += effect.amount
            events.append(GameEvent("sticker_boosted", {
                "instance_id": instance_id,
                "amount": effect.amount,
                "current_strength": sticker.current_strength,
                "lane": lane.id,
            }))
        elif effect.op == "weaken":
            sticker.modifier -= effect.amount
            events.append(GameEvent("sticker_weakened", {
                "instance_id": instance_id,
                "amount": effect.amount,
                "current_strength": sticker.current_strength,
                "lane": lane.id,
            }))
        elif effect.op == "peel":
            events.append(peel(state, lane, sticker))
        elif effect.op == "move":
            destination = _other_open_lane(state, lane.id)
            if destination is None:
                continue
            events.append(move_sticker(state, lane, destination, sticker))
        else:  # pragma: no cover - validated at load time
            raise IllegalActionError(f"Unsupported chosen effect: {effect.op}")
    return events


def _validate_selection(effect: Effect, options: tuple[str, ...],
                        selection: tuple[str, ...]) -> None:
    if len(set(selection)) != len(selection):
        raise IllegalActionError("A target cannot be chosen twice")
    if len(selection) > effect.up_to:
        raise IllegalActionError(
            f"{effect.op} accepts up to {effect.up_to} targets, got {len(selection)}"
        )
    if not effect.optional and not selection:
        raise IllegalActionError(f"{effect.op} requires a target")
    unknown = [t for t in selection if t not in options]
    if unknown:
        raise IllegalActionError(f"Illegal target(s): {', '.join(unknown)}")


def _walk(state: MatchState, ctx: PlayContext, targets: tuple[tuple[str, ...], ...],
          *, stop_at_missing: bool) -> tuple[list[GameEvent], TargetStep | None]:
    """Resolve the ability in written order, one step at a time.

    Multi-step abilities resolve completely before Power and damage are
    recalculated; the engine only compares lanes once this returns.
    """
    events: list[GameEvent] = []
    step_index = 0
    for effect in flatten(ctx.effects, ctx.snapshot):
        if not condition_holds(effect.condition, ctx.snapshot):
            continue
        if effect.target in CHOSEN_TARGETS:
            options = candidates(state, ctx, effect)
            if not options:
                # No legal target: the effect simply does nothing.
                continue
            if step_index >= len(targets):
                if stop_at_missing:
                    return events, _step_for(effect, options)
                raise IllegalActionError(f"Missing target selection for {effect.op}")
            selection = tuple(targets[step_index])
            step_index += 1
            _validate_selection(effect, options, selection)
            events.extend(_apply_chosen(state, ctx, effect, selection))
        else:
            events.extend(_apply_automatic(state, ctx, effect))

    if step_index != len(targets):
        raise IllegalActionError("More target selections were supplied than needed")
    return events, None


def resolve(state: MatchState, ctx: PlayContext,
            targets: tuple[tuple[str, ...], ...] = ()) -> list[GameEvent]:
    """Apply the whole ability. Raises if the selection is not legal."""
    events, _ = _walk(state, ctx, targets, stop_at_missing=False)
    return events


def pending_step(state: MatchState, ctx: PlayContext,
                 chosen: tuple[tuple[str, ...], ...] = ()) -> TargetStep | None:
    """The next choice the acting side has to make, or None when the ability
    needs nothing more. Used by the UI to highlight legal targets."""
    work = state.clone(for_simulation=True)
    _, step = _walk(work, ctx, chosen, stop_at_missing=True)
    return step


def enumerate_target_sequences(
    state: MatchState, ctx: PlayContext
) -> tuple[tuple[tuple[str, ...], ...], ...]:
    """Every legal complete target selection for this card in this lane.

    The AI scores each of these; the same walk decides what is legal, so the
    AI can never consider something the player could not also do.
    """
    found: list[tuple[tuple[str, ...], ...]] = []

    def recurse(prefix: tuple[tuple[str, ...], ...]) -> None:
        work = state.clone(for_simulation=True)
        _, step = _walk(work, ctx, prefix, stop_at_missing=True)
        if step is None:
            found.append(prefix)
            return
        for selection in selections_for(step):
            recurse(prefix + (selection,))

    recurse(())
    return tuple(found)


def has_board_effect(card) -> bool:
    """Whether a card could change any lane's Power if it were played.

    Used by the stalemate check: a Blank cannot, and neither can a card
    whose only effects are Shield or Draw with no printed Strength.
    """
    if card.hidden:
        # A card the acting side may not look at has to be assumed dangerous.
        return True
    if card.strength > 0:
        return True

    def touches_board(effects) -> bool:
        for effect in effects:
            if effect.op in {"boost", "weaken", "move", "peel"}:
                return True
            if effect.op == "branch" and (
                touches_board(effect.then) or touches_board(effect.otherwise)
            ):
                return True
        return False

    return touches_board(card.template.effects)


def side_can_change_lane(state: MatchState, side: str) -> bool:
    """Design 9: a lane is only stalemated when no hand holds a card that
    could still change it. Deck exhaustion alone never ends a lane."""
    return any(has_board_effect(card) for card in state.sides[side].hand)


def any_side_can_change_lane(state: MatchState) -> bool:
    return any(side_can_change_lane(state, side) for side in SIDES)
