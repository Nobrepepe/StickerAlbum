"""The mechanical template library.

37 authored templates plus the Blank, loaded from declarative JSON and
validated at load time. Mechanics are authored once per archetype and worn
by every character that resolves to it — nothing here is per-character.
"""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

from game.constants import (
    BLANK_TEMPLATE_ID,
    CORES,
    SIGNATURES,
    SLOT_SOURCES,
    STYLES,
)
from game.errors import TemplateError
from game.models import CardTemplate, CharacterProfile, Condition, Effect, TargetFilter
from models.rarity import slot_rarity

TEMPLATE_FILE = Path(__file__).resolve().parent.parent / "game_data" / "sticker_templates.json"

# Effect vocabulary. Anything outside it is a content error, not a silent
# no-op: an unrecognised op would quietly change what a card does.
TARGETS_BY_OP: dict[str, frozenset[str]] = {
    "boost": frozenset({"self", "friendly_sticker_in_lane"}),
    "weaken": frozenset({"enemy_sticker_in_lane"}),
    "peel": frozenset({"enemy_sticker_in_lane"}),
    "move": frozenset({
        "friendly_sticker_in_lane",
        "friendly_sticker_in_other_lane",
        "enemy_sticker_in_lane",
        "any_stuck_sticker",
    }),
    "shield": frozenset({
        "allied_character_in_lane",
        "all_living_allied_characters",
        "allied_character_in_other_open_lane",
    }),
    "draw": frozenset(),
    "branch": frozenset(),
}

# Targets the acting side chooses; everything else resolves automatically.
CHOSEN_TARGETS: frozenset[str] = frozenset({
    "friendly_sticker_in_lane",
    "friendly_sticker_in_other_lane",
    "enemy_sticker_in_lane",
    "any_stuck_sticker",
})

CONDITIONS: dict[str, bool] = {
    # check -> whether it needs a numeric value
    "friendly_sticker_in_lane": False,
    "was_ahead": False,
    "was_behind": False,
    "two_lanes_open": False,
    "enemy_character_health_at_most": True,
}

_GROUPS_BY_KIND: dict[str, tuple[str, ...]] = {
    "core": CORES,
    "style": STYLES,
    "signature": SIGNATURES,
    "blank": ("blank",),
}

_CARDS_PER_KIND: dict[str, int] = {"core": 6, "style": 3, "signature": 1, "blank": 1}


class TemplateLibrary:
    """Validated templates, indexed for the fixed slot mapping."""

    def __init__(self, templates: list[CardTemplate], version: int = 1):
        self.version = version
        self._by_id: dict[str, CardTemplate] = {}
        for template in templates:
            if template.id in self._by_id:
                raise TemplateError(f"Duplicate template id: {template.id}")
            self._by_id[template.id] = template

        self._by_group: dict[tuple[str, str], dict[int, CardTemplate]] = {}
        for template in templates:
            group = self._by_group.setdefault((template.kind, template.group), {})
            if template.index in group:
                raise TemplateError(
                    f"{template.kind} {template.group} has two cards at index {template.index}"
                )
            group[template.index] = template

        self._validate_completeness()
        self.blank = self._require(BLANK_TEMPLATE_ID)

    # ---- loading -------------------------------------------------------

    @classmethod
    def from_raw(cls, raw, source: str = "sticker_templates.json") -> "TemplateLibrary":
        if not isinstance(raw, dict):
            raise TemplateError(f"{source}: expected an object at the root")
        records = raw.get("templates")
        if not isinstance(records, list) or not records:
            raise TemplateError(f"{source}: 'templates' must be a non-empty list")
        version = raw.get("version", 1)
        if not isinstance(version, int) or version < 1:
            raise TemplateError(f"{source}: 'version' must be a positive integer")
        return cls([_parse_template(r, source) for r in records], version)

    @classmethod
    def from_file(cls, path: Path = TEMPLATE_FILE) -> "TemplateLibrary":
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
        except OSError as exc:
            raise TemplateError(f"Could not read {path.name}: {exc}") from exc
        except json.JSONDecodeError as exc:
            raise TemplateError(f"{path.name} is not valid JSON: {exc}") from exc
        return cls.from_raw(raw, path.name)

    # ---- validation ----------------------------------------------------

    def _validate_completeness(self) -> None:
        for kind, groups in _GROUPS_BY_KIND.items():
            expected = _CARDS_PER_KIND[kind]
            for group in groups:
                cards = self._by_group.get((kind, group), {})
                if len(cards) != expected:
                    raise TemplateError(
                        f"{kind} '{group}' has {len(cards)} cards, expected {expected}"
                    )
                if set(cards) != set(range(1, expected + 1)):
                    raise TemplateError(
                        f"{kind} '{group}' card indexes must be 1..{expected}"
                    )

        # Slot mapping and the album's fixed rarity pattern must agree, or a
        # Legendary signature could end up printed on a Common slot.
        for slot, kind, index in SLOT_SOURCES:
            rarity = slot_rarity(slot)
            for group in _GROUPS_BY_KIND[kind]:
                template = self._by_group[(kind, group)][index]
                if template.slot != slot:
                    raise TemplateError(
                        f"{template.id} declares slot {template.slot}, "
                        f"but {kind} card {index} belongs to slot {slot}"
                    )
                if slot_rarity(template.slot) != rarity:
                    raise TemplateError(f"{template.id} contradicts the slot rarity pattern")

    # ---- queries -------------------------------------------------------

    def _require(self, template_id: str) -> CardTemplate:
        try:
            return self._by_id[template_id]
        except KeyError:
            raise TemplateError(f"Missing template: {template_id}") from None

    def get(self, template_id: str) -> CardTemplate:
        return self._require(template_id)

    def all(self) -> tuple[CardTemplate, ...]:
        return tuple(self._by_id.values())

    def authored(self) -> tuple[CardTemplate, ...]:
        """Every template except the Blank."""
        return tuple(t for t in self._by_id.values() if t.kind != "blank")

    def slot_templates(self, profile: CharacterProfile) -> dict[int, CardTemplate]:
        """The ten templates a profile prints onto a character's slots."""
        groups = {"core": profile.core, "style": profile.style,
                  "signature": profile.signature}
        result: dict[int, CardTemplate] = {}
        for slot, kind, index in SLOT_SOURCES:
            group = groups[kind]
            cards = self._by_group.get((kind, group))
            if cards is None:
                raise TemplateError(f"Unknown {kind}: {group}")
            result[slot] = cards[index]
        return result


def _parse_template(raw, source: str) -> CardTemplate:
    if not isinstance(raw, dict):
        raise TemplateError(f"{source}: template records must be objects")
    template_id = str(raw.get("id", "")).strip()
    if not template_id:
        raise TemplateError(f"{source}: a template is missing its id")

    kind = str(raw.get("kind", ""))
    if kind not in _GROUPS_BY_KIND:
        raise TemplateError(f"{template_id}: unknown kind {kind!r}")
    group = str(raw.get("group", ""))
    if group not in _GROUPS_BY_KIND[kind]:
        raise TemplateError(f"{template_id}: unknown {kind} group {group!r}")

    index = _positive_int(raw.get("index"), f"{template_id}.index")
    cost = _non_negative_int(raw.get("cost"), f"{template_id}.cost")
    strength = _non_negative_int(raw.get("strength"), f"{template_id}.strength")
    slot = raw.get("slot")
    if not isinstance(slot, int) or slot < 0 or slot > 10:
        raise TemplateError(f"{template_id}: slot must be 0-10")
    text = str(raw.get("text", "")).strip()
    if not text:
        raise TemplateError(f"{template_id}: rules text is required")

    effects = tuple(
        _parse_effect(e, template_id) for e in raw.get("effects", []) or []
    )
    return CardTemplate(
        id=template_id, kind=kind, group=group, index=index, slot=slot,
        cost=cost, strength=strength, text=text, effects=effects,
    )


def _parse_effect(raw, template_id: str) -> Effect:
    if not isinstance(raw, dict):
        raise TemplateError(f"{template_id}: effects must be objects")
    op = str(raw.get("op", ""))
    if op not in TARGETS_BY_OP:
        raise TemplateError(f"{template_id}: unknown effect op {op!r}")

    target = raw.get("target")
    allowed = TARGETS_BY_OP[op]
    if allowed:
        if target not in allowed:
            raise TemplateError(
                f"{template_id}: op {op!r} cannot target {target!r}"
            )
    elif target is not None:
        raise TemplateError(f"{template_id}: op {op!r} takes no target")

    amount = raw.get("amount", 0)
    if op in {"boost", "weaken", "shield", "draw"}:
        amount = _positive_int(amount, f"{template_id}.amount")
    elif amount:
        raise TemplateError(f"{template_id}: op {op!r} takes no amount")

    up_to = raw.get("up_to", 1)
    if not isinstance(up_to, int) or up_to < 1:
        raise TemplateError(f"{template_id}: up_to must be a positive integer")

    filters = raw.get("filter")
    target_filter = None
    if filters is not None:
        if not isinstance(filters, dict) or not filters:
            raise TemplateError(f"{template_id}: filter must be a non-empty object")
        unknown = set(filters) - {"max_current_strength", "max_printed_cost"}
        if unknown:
            raise TemplateError(f"{template_id}: unknown filter keys {sorted(unknown)}")
        target_filter = TargetFilter(
            max_current_strength=filters.get("max_current_strength"),
            max_printed_cost=filters.get("max_printed_cost"),
        )

    condition = _parse_condition(raw.get("condition"), template_id)

    then: tuple[Effect, ...] = ()
    otherwise: tuple[Effect, ...] = ()
    if op == "branch":
        if condition is None:
            raise TemplateError(f"{template_id}: a branch needs a condition")
        then = tuple(_parse_effect(e, template_id) for e in raw.get("then", []) or [])
        otherwise = tuple(
            _parse_effect(e, template_id) for e in raw.get("otherwise", []) or []
        )
        if not then and not otherwise:
            raise TemplateError(f"{template_id}: a branch needs at least one outcome")
    elif raw.get("then") or raw.get("otherwise"):
        raise TemplateError(f"{template_id}: only a branch may declare then/otherwise")

    return Effect(
        op=op,
        target=target,
        amount=amount,
        optional=bool(raw.get("optional", False)),
        up_to=up_to,
        filter=target_filter,
        condition=condition,
        then=then,
        otherwise=otherwise,
    )


def _parse_condition(raw, template_id: str) -> Condition | None:
    if raw is None:
        return None
    if not isinstance(raw, dict):
        raise TemplateError(f"{template_id}: condition must be an object")
    check = str(raw.get("check", ""))
    if check not in CONDITIONS:
        raise TemplateError(f"{template_id}: unknown condition {check!r}")
    value = raw.get("value")
    if CONDITIONS[check]:
        value = _non_negative_int(value, f"{template_id}.condition.value")
    elif value is not None:
        raise TemplateError(f"{template_id}: condition {check!r} takes no value")
    return Condition(check=check, value=value)


def _positive_int(value, label: str) -> int:
    if not isinstance(value, int) or isinstance(value, bool) or value < 1:
        raise TemplateError(f"{label} must be a positive integer")
    return value


def _non_negative_int(value, label: str) -> int:
    if not isinstance(value, int) or isinstance(value, bool) or value < 0:
        raise TemplateError(f"{label} must be a non-negative integer")
    return value


@lru_cache(maxsize=1)
def default_library() -> TemplateLibrary:
    """The shipped template library, loaded once per process."""
    return TemplateLibrary.from_file()
