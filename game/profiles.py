"""Character mechanical profiles: one Core, one Style, one Signature.

Every active character must be playable without anyone authoring anything,
so a character with no override derives its profile from the SHA-256 digest
of its stable id. The digest is used (never Python's randomized `hash()`)
because the result has to be identical across restarts and machines.

Explicit overrides always win. World Hub will author these three assignments
itself later; the contract is deliberately untouched for the prototype.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

from game.constants import CORES, SIGNATURES, STYLES
from game.errors import ProfileError
from game.models import CharacterProfile

PROFILE_FILE = Path(__file__).resolve().parent.parent / "game_data" / "character_profiles.json"


def derive_profile(character_id: str) -> CharacterProfile:
    """The deterministic fallback from design section 17."""
    if not character_id:
        raise ProfileError("Cannot derive a profile for an empty character id")
    digest = hashlib.sha256(character_id.encode("utf-8")).digest()
    core_index = int.from_bytes(digest[0:8], "big") % len(CORES)
    style_index = int.from_bytes(digest[8:16], "big") % len(STYLES)
    signature_index = int.from_bytes(digest[16:24], "big") % len(SIGNATURES)
    return CharacterProfile(
        character_id=character_id,
        core=CORES[core_index],
        style=STYLES[style_index],
        signature=SIGNATURES[signature_index],
        origin="derived",
    )


def parse_overrides(raw, source: str = "character_profiles.json") -> dict[str, CharacterProfile]:
    if not isinstance(raw, dict):
        raise ProfileError(f"{source}: expected an object at the root")
    profiles = raw.get("profiles", {})
    if not isinstance(profiles, dict):
        raise ProfileError(f"{source}: 'profiles' must be an object")

    result: dict[str, CharacterProfile] = {}
    for character_id, record in profiles.items():
        label = f"{source}: profile for {character_id!r}"
        if not isinstance(record, dict):
            raise ProfileError(f"{label} must be an object")
        core = _require_choice(record.get("core"), CORES, f"{label} core")
        style = _require_choice(record.get("style"), STYLES, f"{label} style")
        signature = _require_choice(
            record.get("signature"), SIGNATURES, f"{label} signature"
        )
        unknown = set(record) - {"core", "style", "signature"}
        if unknown:
            raise ProfileError(f"{label} has unknown keys {sorted(unknown)}")
        result[str(character_id)] = CharacterProfile(
            character_id=str(character_id),
            core=core, style=style, signature=signature,
            origin="override",
        )
    return result


def load_overrides(path: Path = PROFILE_FILE) -> dict[str, CharacterProfile]:
    if not path.exists():
        return {}
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except OSError as exc:
        raise ProfileError(f"Could not read {path.name}: {exc}") from exc
    except json.JSONDecodeError as exc:
        raise ProfileError(f"{path.name} is not valid JSON: {exc}") from exc
    return parse_overrides(raw, path.name)


class ProfileResolver:
    """Resolves a stable character id to its profile: override first,
    deterministic derivation otherwise."""

    def __init__(self, overrides: dict[str, CharacterProfile] | None = None):
        self.overrides = dict(overrides or {})

    @classmethod
    def from_file(cls, path: Path = PROFILE_FILE) -> "ProfileResolver":
        return cls(load_overrides(path))

    def resolve(self, character_id: str) -> CharacterProfile:
        override = self.overrides.get(character_id)
        return override if override is not None else derive_profile(character_id)

    def resolve_all(self, character_ids) -> dict[str, CharacterProfile]:
        return {cid: self.resolve(cid) for cid in character_ids}


def _require_choice(value, allowed: tuple[str, ...], label: str) -> str:
    if not isinstance(value, str) or value not in allowed:
        raise ProfileError(f"{label} must be one of {', '.join(allowed)} (got {value!r})")
    return value
