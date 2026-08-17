import json

import pytest

from game.constants import CORES, SIGNATURES, SLOT_SOURCES, STYLES
from game.errors import TemplateError
from game.models import CharacterProfile
from game.templates import TemplateLibrary, default_library
from models.rarity import RARITY_PATTERN, slot_rarity


def test_library_holds_the_37_authored_templates_plus_the_blank():
    library = default_library()
    assert len(library.authored()) == 37
    assert len(library.all()) == 38
    assert library.blank.id == "blank.missing_slot"
    assert (library.blank.cost, library.blank.strength) == (0, 0)
    assert library.blank.effects == ()


def test_every_core_style_and_signature_is_complete():
    library = default_library()
    counts = {"core": 0, "style": 0, "signature": 0}
    for template in library.authored():
        counts[template.kind] += 1
    assert counts == {"core": len(CORES) * 6, "style": len(STYLES) * 3,
                      "signature": len(SIGNATURES)}


def test_template_ids_are_unique():
    library = default_library()
    ids = [t.id for t in library.all()]
    assert len(ids) == len(set(ids))


def test_slot_mapping_matches_the_album_rarity_pattern():
    library = default_library()
    profile = CharacterProfile("c", "powerhouse", "aggressive", "grand_shelter")
    slots = library.slot_templates(profile)

    assert sorted(slots) == list(range(1, 11))
    assert [slot_rarity(slot) for slot in sorted(slots)] == list(RARITY_PATTERN)
    for slot, kind, index in SLOT_SOURCES:
        assert slots[slot].kind == kind
        assert slots[slot].index == index
    assert slots[3].group == "aggressive"
    assert slots[10].group == "grand_shelter"
    assert slots[9].id == "core.powerhouse.built_to_last"


def test_costs_and_strengths_are_non_negative_integers():
    for template in default_library().all():
        assert isinstance(template.cost, int) and template.cost >= 0
        assert isinstance(template.strength, int) and template.strength >= 0
        assert template.text


def test_authored_numbers_match_the_design_document():
    library = default_library()
    expected = {
        "core.powerhouse.solid_placement": (1, 2),
        "core.powerhouse.built_to_last": (5, 6),
        "core.guardian.small_cover": (1, 1),
        "core.guardian.safe_ground": (5, 5),
        "core.disruptor.undermine": (2, 1),
        "core.disruptor.break_formation": (5, 4),
        "core.tactician.redirect": (3, 2),
        "core.tactician.rearrange_the_board": (5, 5),
        "style.aggressive.commit": (4, 5),
        "style.patient.endure": (4, 4),
        "style.efficient.find_the_right_piece": (3, 3),
        "signature.overwhelming_finish": (6, 9),
        "signature.grand_shelter": (6, 6),
        "signature.total_disruption": (6, 5),
        "signature.master_reposition": (6, 6),
    }
    for template_id, (cost, strength) in expected.items():
        template = library.get(template_id)
        assert (template.cost, template.strength) == (cost, strength), template_id


def test_source_labels_name_the_mechanical_origin():
    library = default_library()
    assert library.get("core.powerhouse.gather_force").source_label == "Powerhouse core 2"
    assert library.get("style.patient.endure").source_label == "Patient style 3"
    assert library.get("signature.grand_shelter").source_label == "Grand Shelter signature"
    assert library.blank.source_label == "Missing sticker"


def _minimal_raw():
    """A tiny but structurally valid library used to probe validation."""
    templates = []
    for group in CORES:
        for index in range(1, 7):
            slot = {1: 1, 2: 2, 3: 4, 4: 5, 5: 7, 6: 9}[index]
            templates.append({"id": f"core.{group}.{index}", "kind": "core",
                              "group": group, "index": index, "slot": slot,
                              "cost": 1, "strength": 1, "text": "No ability."})
    for group in STYLES:
        for index in range(1, 4):
            slot = {1: 3, 2: 6, 3: 8}[index]
            templates.append({"id": f"style.{group}.{index}", "kind": "style",
                              "group": group, "index": index, "slot": slot,
                              "cost": 1, "strength": 1, "text": "No ability."})
    for group in SIGNATURES:
        templates.append({"id": f"signature.{group}", "kind": "signature",
                          "group": group, "index": 1, "slot": 10,
                          "cost": 6, "strength": 6, "text": "No ability."})
    templates.append({"id": "blank.missing_slot", "kind": "blank", "group": "blank",
                      "index": 1, "slot": 0, "cost": 0, "strength": 0,
                      "text": "No ability."})
    return {"version": 1, "templates": templates}


def test_minimal_library_is_accepted():
    assert len(TemplateLibrary.from_raw(_minimal_raw()).all()) == 38


@pytest.mark.parametrize("mutate, message", [
    (lambda raw: raw["templates"].pop(0), "expected 6"),
    (lambda raw: raw["templates"].append(dict(raw["templates"][0])), "Duplicate template id"),
    (lambda raw: raw["templates"][0].update(cost=-1), "cost must be a non-negative"),
    (lambda raw: raw["templates"][0].update(strength="3"), "strength must be a non-negative"),
    (lambda raw: raw["templates"][0].update(kind="wizard"), "unknown kind"),
    (lambda raw: raw["templates"][0].update(group="nonsense"), "unknown core group"),
    (lambda raw: raw["templates"][0].update(slot=9), "belongs to slot"),
    (lambda raw: raw["templates"][0].update(text=""), "rules text is required"),
    (lambda raw: raw["templates"][0].update(
        effects=[{"op": "teleport"}]), "unknown effect op"),
    (lambda raw: raw["templates"][0].update(
        effects=[{"op": "boost", "target": "enemy_sticker_in_lane", "amount": 1}]),
     "cannot target"),
    (lambda raw: raw["templates"][0].update(
        effects=[{"op": "draw", "amount": 1, "target": "self"}]), "takes no target"),
    (lambda raw: raw["templates"][0].update(
        effects=[{"op": "boost", "target": "self", "amount": 1,
                  "condition": {"check": "mood"}}]), "unknown condition"),
    (lambda raw: raw["templates"][0].update(
        effects=[{"op": "peel", "target": "enemy_sticker_in_lane",
                  "filter": {"max_charisma": 2}}]), "unknown filter keys"),
    (lambda raw: raw["templates"][0].update(
        effects=[{"op": "branch", "condition": {"check": "two_lanes_open"}}]),
     "at least one outcome"),
])
def test_malformed_content_is_reported_not_ignored(mutate, message):
    raw = _minimal_raw()
    mutate(raw)
    with pytest.raises(TemplateError) as exc:
        TemplateLibrary.from_raw(raw)
    assert message in str(exc.value)


def test_shipped_file_is_valid_json_and_declares_a_version():
    from game.templates import TEMPLATE_FILE

    raw = json.loads(TEMPLATE_FILE.read_text(encoding="utf-8"))
    assert raw["version"] == default_library().version == 1
