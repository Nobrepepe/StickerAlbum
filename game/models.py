"""Sticker Game domain model.

Two layers live here and never mix:

* frozen definitions — templates, profiles, card instances, match setup.
  They are shared freely (including between a live match and every AI
  simulation of it) because nothing can mutate them.
* mutable match state — lanes, sides, stuck stickers. `MatchState.clone()`
  copies exactly this layer, so simulating an action can never reach back
  into the match the player is looking at.

No Flet import belongs in this package.
"""

from __future__ import annotations

import random
from dataclasses import dataclass, field, replace

from game.constants import (
    AI,
    MAXIMUM_ADHESIVE,
    OPENING_LANES,
    PLAYER,
    SIDES,
)

# ---------------------------------------------------------------------------
# Frozen definitions
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Condition:
    """A public-state check evaluated against the board as it stood
    immediately before the acting card was stuck."""

    check: str
    value: int | None = None


@dataclass(frozen=True)
class TargetFilter:
    max_current_strength: int | None = None
    max_printed_cost: int | None = None


@dataclass(frozen=True)
class Effect:
    op: str
    target: str | None = None
    amount: int = 0
    optional: bool = False
    up_to: int = 1
    filter: TargetFilter | None = None
    condition: Condition | None = None
    # `branch` only: the design's "If two lanes are open ... Otherwise ..."
    then: tuple["Effect", ...] = ()
    otherwise: tuple["Effect", ...] = ()


@dataclass(frozen=True)
class CardTemplate:
    """Mechanics for one stable sticker slot. Art, name, flavor and sound
    come from the collected sticker; everything here is authored once and
    reused by every character sharing the archetype."""

    id: str
    kind: str  # core | style | signature | blank
    group: str
    index: int
    slot: int
    cost: int
    strength: int
    text: str
    effects: tuple[Effect, ...] = ()

    @property
    def source_label(self) -> str:
        pretty = self.group.replace("_", " ").title()
        if self.kind == "core":
            return f"{pretty} core {self.index}"
        if self.kind == "style":
            return f"{pretty} style {self.index}"
        if self.kind == "signature":
            return f"{pretty} signature"
        return "Missing sticker"


@dataclass(frozen=True)
class CharacterProfile:
    """One Core, one Style and one Signature for a stable character id."""

    character_id: str
    core: str
    style: str
    signature: str
    origin: str = "derived"  # derived | override


@dataclass(frozen=True)
class CardInstance:
    """One card in a match: a template's mechanics wearing a sticker's skin.

    Unowned Collection Match slots become Blanks, which deliberately carry
    none of the unique sticker's presentation.
    """

    instance_id: str
    side: str
    character_id: str
    character_name: str
    slot: int
    template: CardTemplate
    sticker_id: str | None = None
    name: str = "Missing sticker"
    rarity: str | None = None
    image: str | None = None
    flavor_text: str = ""
    sound: str | None = None
    foil: bool = False
    is_blank: bool = False
    # A card can be mechanically real but visually withheld: the AI plays
    # complete decks in Collection Match, and design 19.3 only promises
    # unique art and name "when owned or in Sandbox".
    revealed: bool = True
    # A stand-in for a card the acting side is not allowed to see at all.
    hidden: bool = False

    @property
    def cost(self) -> int:
        return self.template.cost

    @property
    def strength(self) -> int:
        return self.template.strength

    @property
    def rules_text(self) -> str:
        return self.template.text


@dataclass(frozen=True)
class SquadSelection:
    """Three distinct characters with explicit lane assignments."""

    left: str
    right: str
    reserve: str

    def as_tuple(self) -> tuple[str, str, str]:
        return (self.left, self.right, self.reserve)

    @property
    def is_valid(self) -> bool:
        return len(set(self.as_tuple())) == 3 and all(self.as_tuple())


@dataclass(frozen=True)
class MatchSetup:
    mode: str
    seed: int
    player: SquadSelection
    ai: SquadSelection


@dataclass(frozen=True)
class MatchCards:
    """Everything the engine needs to deal a match, already resolved against
    the catalog and (for Collection Match) the player's inventory."""

    setup: MatchSetup
    opening: dict[str, tuple[CardInstance, ...]]
    reserve: dict[str, tuple[CardInstance, ...]]
    characters: dict[str, dict[str, "CharacterRef"]]  # side -> role -> ref
    profiles: dict[str, CharacterProfile]  # character_id -> profile


@dataclass(frozen=True)
class CharacterRef:
    id: str
    name: str
    collection_id: str
    collection_name: str
    portrait_image: str | None = None
    owned_slots: int = 10


@dataclass(frozen=True)
class MatchResult:
    winner: str | None  # PLAYER, AI, or None for a drawn match
    reason: str  # opening | sudden_death | unresolved
    detail: str = ""


@dataclass(frozen=True)
class Action:
    """A complete legal move: a pass, or a card into a lane with its full
    target selection already made."""

    kind: str  # "pass" | "play"
    instance_id: str | None = None
    lane_id: str | None = None
    targets: tuple[tuple[str, ...], ...] = ()

    @property
    def key(self) -> str:
        """Stable description used for deterministic AI tie-breaking."""
        targets = "|".join(",".join(step) for step in self.targets)
        return f"{self.kind}:{self.instance_id or ''}:{self.lane_id or ''}:{targets}"


@dataclass(frozen=True)
class TargetStep:
    """One outstanding choice the acting side still has to make."""

    effect: Effect
    candidates: tuple[str, ...]
    minimum: int
    maximum: int
    prompt: str

    @property
    def optional(self) -> bool:
        return self.minimum == 0


# ---------------------------------------------------------------------------
# Mutable match state
# ---------------------------------------------------------------------------


@dataclass
class CharacterState:
    character_id: str
    name: str
    health: int
    shield: int = 0

    @property
    def alive(self) -> bool:
        return self.health > 0

    def copy(self) -> "CharacterState":
        return CharacterState(self.character_id, self.name, self.health, self.shield)


@dataclass
class StuckSticker:
    instance: CardInstance
    side: str
    sequence: int
    modifier: int = 0
    # Cosmetic only: where the sticker landed inside its lane field.
    drop_x: float = 0.5
    drop_y: float = 0.5
    rotation: float = 0.0

    @property
    def instance_id(self) -> str:
        return self.instance.instance_id

    @property
    def printed_strength(self) -> int:
        return self.instance.strength

    @property
    def current_strength(self) -> int:
        # Design 11.3: Current Strength has a minimum of 0.
        return max(0, self.instance.strength + self.modifier)

    def copy(self) -> "StuckSticker":
        return StuckSticker(
            self.instance, self.side, self.sequence, self.modifier,
            self.drop_x, self.drop_y, self.rotation,
        )


@dataclass
class LaneState:
    id: str
    characters: dict[str, CharacterState]
    stuck: dict[str, list[StuckSticker]] = field(default_factory=dict)
    is_open: bool = True
    winner: str | None = None  # PLAYER, AI, or "draw"
    closed_reason: str = ""

    def power(self, side: str) -> int:
        return sum(s.current_strength for s in self.stuck.get(side, ()))

    def all_stuck(self) -> list[StuckSticker]:
        return [s for side in SIDES for s in self.stuck.get(side, ())]

    def copy(self) -> "LaneState":
        return LaneState(
            id=self.id,
            characters={k: v.copy() for k, v in self.characters.items()},
            stuck={k: [s.copy() for s in v] for k, v in self.stuck.items()},
            is_open=self.is_open,
            winner=self.winner,
            closed_reason=self.closed_reason,
        )


@dataclass
class SideState:
    id: str
    hand: list[CardInstance] = field(default_factory=list)
    deck: list[CardInstance] = field(default_factory=list)
    discard: list[CardInstance] = field(default_factory=list)
    adhesive: int = 0
    max_adhesive: int = 0
    personal_turn: int = 0

    def copy(self) -> "SideState":
        return SideState(
            id=self.id,
            hand=list(self.hand),
            deck=list(self.deck),
            discard=list(self.discard),
            adhesive=self.adhesive,
            max_adhesive=self.max_adhesive,
            personal_turn=self.personal_turn,
        )


@dataclass
class GameEvent:
    """One ordered, animatable thing that happened. The UI replays these;
    the match log records them verbatim."""

    kind: str
    data: dict = field(default_factory=dict)

    def describe(self) -> str:
        parts = ", ".join(f"{k}={v}" for k, v in sorted(self.data.items()))
        return f"{self.kind}({parts})" if parts else self.kind


@dataclass
class MatchState:
    setup: MatchSetup
    phase: str  # opening | sudden_death | finished
    sides: dict[str, SideState]
    lanes: dict[str, LaneState]
    active: str = PLAYER
    result: MatchResult | None = None
    cards: MatchCards | None = None
    seed: int = 0
    turn_count: int = 0
    sequence: int = 0
    rng: random.Random = field(default_factory=random.Random)
    cosmetic_rng: random.Random = field(default_factory=random.Random)
    log: list = field(default_factory=list)
    events: list[GameEvent] = field(default_factory=list)

    # ---- queries -------------------------------------------------------

    @property
    def finished(self) -> bool:
        return self.phase == "finished"

    def open_lanes(self) -> tuple[LaneState, ...]:
        return tuple(lane for lane in self.lanes.values() if lane.is_open)

    def open_lane_ids(self) -> tuple[str, ...]:
        return tuple(lane.id for lane in self.open_lanes())

    def lane_of(self, instance_id: str) -> LaneState | None:
        for lane in self.lanes.values():
            for sticker in lane.all_stuck():
                if sticker.instance_id == instance_id:
                    return lane
        return None

    def find_stuck(self, instance_id: str) -> StuckSticker | None:
        for lane in self.lanes.values():
            for sticker in lane.all_stuck():
                if sticker.instance_id == instance_id:
                    return sticker
        return None

    def opponent_of(self, side: str) -> str:
        return AI if side == PLAYER else PLAYER

    def adhesive_cap(self, personal_turn: int) -> int:
        """Design 6.1 / 10: maximum Adhesive is the personal turn number,
        capped at 6; sudden death starts the curve at 3 instead of 1."""
        base = personal_turn
        if self.phase == "sudden_death":
            base = personal_turn + 2
        return min(MAXIMUM_ADHESIVE, base)

    # ---- copying -------------------------------------------------------

    def clone(self, *, for_simulation: bool = False) -> "MatchState":
        """Deep-copy the mutable layer only. Frozen definitions are shared.

        `for_simulation` drops the log and event history: an AI considering
        thousands of futures should not pay to copy them, and nothing it
        does may show up in the player's match log.
        """
        rng = random.Random()
        rng.setstate(self.rng.getstate())
        cosmetic = random.Random()
        cosmetic.setstate(self.cosmetic_rng.getstate())
        return MatchState(
            setup=self.setup,
            phase=self.phase,
            sides={k: v.copy() for k, v in self.sides.items()},
            lanes={k: v.copy() for k, v in self.lanes.items()},
            active=self.active,
            result=self.result,
            cards=self.cards,
            seed=self.seed,
            turn_count=self.turn_count,
            sequence=self.sequence,
            rng=rng,
            cosmetic_rng=cosmetic,
            log=[] if for_simulation else list(self.log),
            events=[] if for_simulation else list(self.events),
        )

    def redacted_for(self, side: str) -> "MatchState":
        """A clone with the opponent's private information removed.

        The AI plans against this, so it cannot read the player's hand or
        future deck order even by accident. Hidden cards keep their count by
        being replaced with face-down placeholders.
        """
        state = self.clone(for_simulation=True)
        other = state.opponent_of(side)
        opponent = state.sides[other]
        opponent.hand = [_face_down(other, "hand", i) for i in range(len(opponent.hand))]
        opponent.deck = [_face_down(other, "deck", i) for i in range(len(opponent.deck))]
        return state


_HIDDEN_TEMPLATE = CardTemplate(
    id="hidden.face_down",
    kind="blank",
    group="hidden",
    index=1,
    slot=0,
    cost=0,
    strength=0,
    text="Face-down card.",
)


def _face_down(side: str, zone: str, index: int) -> CardInstance:
    return CardInstance(
        instance_id=f"{side}:hidden:{zone}:{index}",
        side=side,
        character_id="",
        character_name="",
        slot=0,
        template=_HIDDEN_TEMPLATE,
        name="Face-down card",
        is_blank=True,
        revealed=False,
        hidden=True,
    )


def blank_instance(template: CardTemplate, side: str, character: CharacterRef,
                   slot: int) -> CardInstance:
    """A Blank keeps the slot number for presentation but reveals nothing
    about the sticker the player has not collected."""
    return CardInstance(
        instance_id=f"{side}:{character.id}:{slot}",
        side=side,
        character_id=character.id,
        character_name=character.name,
        slot=slot,
        template=template,
        sticker_id=None,
        name="Missing sticker",
        rarity=None,
        is_blank=True,
        revealed=False,
    )


__all__ = [
    "Action", "CardInstance", "CardTemplate", "CharacterProfile", "CharacterRef",
    "CharacterState", "Condition", "Effect", "GameEvent", "LaneState",
    "MatchCards", "MatchResult", "MatchSetup", "MatchState", "SideState",
    "SquadSelection", "StuckSticker", "TargetFilter", "TargetStep",
    "blank_instance", "replace", "OPENING_LANES",
]
