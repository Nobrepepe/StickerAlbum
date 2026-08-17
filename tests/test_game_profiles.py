import hashlib
import json

import pytest

from game.constants import CORES, SIGNATURES, STYLES
from game.errors import ProfileError
from game.models import CharacterProfile
from game.profiles import (
    ProfileResolver,
    derive_profile,
    load_overrides,
    parse_overrides,
)
from game.templates import default_library


def test_fallback_uses_the_documented_sha256_slices():
    character_id = "hub:9f1c2d3e-0000-4444-8888-abcdefabcdef"
    digest = hashlib.sha256(character_id.encode("utf-8")).digest()

    profile = derive_profile(character_id)

    assert profile.core == CORES[int.from_bytes(digest[0:8], "big") % 4]
    assert profile.style == STYLES[int.from_bytes(digest[8:16], "big") % 3]
    assert profile.signature == SIGNATURES[int.from_bytes(digest[16:24], "big") % 4]
    assert profile.origin == "derived"


def test_fallback_is_stable_and_id_sensitive():
    assert derive_profile("TST_C01") == derive_profile("TST_C01")
    assert derive_profile("TST_C01") != derive_profile("TST_C02")


def test_fallback_covers_every_option_across_a_realistic_cast():
    cores, styles, signatures = set(), set(), set()
    for i in range(200):
        profile = derive_profile(f"TST_C{i:03d}")
        cores.add(profile.core)
        styles.add(profile.style)
        signatures.add(profile.signature)
    assert cores == set(CORES)
    assert styles == set(STYLES)
    assert signatures == set(SIGNATURES)


def test_every_derived_profile_produces_ten_playable_slots():
    library = default_library()
    for i in range(50):
        slots = library.slot_templates(derive_profile(f"TST_C{i:03d}"))
        assert sorted(slots) == list(range(1, 11))


def test_overrides_win_over_the_fallback():
    resolver = ProfileResolver(parse_overrides({
        "profiles": {
            "TST_C01": {"core": "guardian", "style": "patient",
                        "signature": "grand_shelter"},
        }
    }))

    forced = resolver.resolve("TST_C01")
    assert forced == CharacterProfile("TST_C01", "guardian", "patient",
                                      "grand_shelter", "override")
    assert resolver.resolve("TST_C02") == derive_profile("TST_C02")


@pytest.mark.parametrize("record, message", [
    ({"core": "sorcerer", "style": "patient", "signature": "grand_shelter"}, "core"),
    ({"core": "guardian", "style": "lazy", "signature": "grand_shelter"}, "style"),
    ({"core": "guardian", "style": "patient", "signature": "big_finish"}, "signature"),
    ({"core": "guardian", "style": "patient"}, "signature"),
    ({"core": "guardian", "style": "patient", "signature": "grand_shelter",
      "health": 40}, "unknown keys"),
])
def test_invalid_overrides_are_reported(record, message):
    with pytest.raises(ProfileError) as exc:
        parse_overrides({"profiles": {"TST_C01": record}})
    assert message in str(exc.value)


def test_missing_override_file_simply_means_no_overrides(tmp_path):
    assert load_overrides(tmp_path / "absent.json") == {}


def test_unreadable_override_file_is_reported(tmp_path):
    path = tmp_path / "character_profiles.json"
    path.write_text("{not json", encoding="utf-8")
    with pytest.raises(ProfileError):
        load_overrides(path)


def test_shipped_override_file_loads_and_is_empty_by_default():
    from game.profiles import PROFILE_FILE

    raw = json.loads(PROFILE_FILE.read_text(encoding="utf-8"))
    assert raw == {"profiles": {}}
    assert load_overrides(PROFILE_FILE) == {}
