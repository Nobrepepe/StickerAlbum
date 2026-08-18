"""Builds the album catalog from installed World Hub publications.

Produces raw record dicts in the same shapes the JSON repositories
already validate, so Hub catalogs flow through exactly the same
loading rules as legacy catalogs. Sticker identity is
hub:<characterUuid>:<slot>; slot rarity follows the album's fixed
3/3/2/1/1 pattern. Owned stickers whose characters left the active
publication keep their last retained definition and media, marked
retired.
"""

from __future__ import annotations

import json

import paths
from models.rarity import slot_rarity
from worldhub import consumer_service as hub
from worldhub.package_reader import PackageInfo


class HubCatalog:
    def __init__(self) -> None:
        self.collections: list[dict] = []
        self.characters: list[dict] = []
        self.stickers: list[dict] = []
        self.packs: dict[str, dict] = {}
        self.retired_sticker_ids: set[str] = set()
        self.retired_character_ids: set[str] = set()

    @property
    def sticker_ids(self) -> set[str]:
        return {record["id"] for record in self.stickers}


def _owned_hub_sticker_ids() -> set[str]:
    """Sticker ids referenced by user state, read without repositories
    (the catalog must exist before the state repository loads)."""
    try:
        raw = json.loads(paths.USER_STATE_FILE.read_text("utf-8"))
    except (OSError, json.JSONDecodeError, ValueError):
        return set()
    owned: set[str] = set()
    for item in raw.get("inventory", []) or []:
        sticker_id = str(item.get("sticker_id", ""))
        if sticker_id.startswith("hub:"):
            owned.add(sticker_id)
    for item in raw.get("placements", []) or []:
        sticker_id = str(item.get("sticker_id", ""))
        if sticker_id.startswith("hub:"):
            owned.add(sticker_id)
    return owned


def _media(package: PackageInfo, asset_id: str | None, set_id: str) -> str | None:
    """Resolve one asset to a served file, preferring the recipes the
    package's own contract declares for that set (best first)."""
    if not asset_id:
        return None
    entry = package.asset_file(asset_id, package.recipes_for(set_id))
    if entry is None:
        return None
    from pathlib import Path
    suffix = Path(entry["path"]).suffix
    relative = hub.media_relative(package.publication_id, asset_id, entry["recipeId"], suffix)
    return relative if (paths.ASSETS_DIR / relative).is_file() else None


def _collection_records(package: PackageInfo, catalog: HubCatalog,
                        include_characters: set[str] | None = None,
                        retired: bool = False) -> None:
    """Append one package's records; optionally only specific characters."""
    content = package.content
    values = content.get("values") or {}
    selections = content.get("selections") or {}
    asset_sets = content.get("assetSets") or {}
    entities = package.entities_by_id()
    production_id = package.production_id

    if not retired:
        cover_items = (asset_sets.get("collection_cover") or [])
        cover = _media(package, cover_items[0]["assetId"] if cover_items else None,
                       "collection_cover")
        catalog.collections.append({
            "id": production_id,
            "name": str(values.get("collection_title") or "Untitled collection"),
            "description": str(values.get("collection_description") or ""),
            "cover_image": cover,
            "theme_color": values.get("theme_color"),
        })
        for index, pack in enumerate(values.get("packs") or [], start=1):
            catalog.packs[f"hub_pack:{production_id}:{index}"] = {
                "collection_id": production_id,
                "name": str(pack.get("pack_name") or f"Pack {index}"),
                "description": str(pack.get("pack_description") or ""),
                "price": int(pack.get("pack_price") or 0),
                "foil_rate": float(pack.get("pack_foil_rate") or 0.0),
                "image": _media(package, pack.get("pack_image"), "pack_image"),
                "distribution": [
                    {
                        "pool": production_id,
                        "value": str(dist.get("dist_selector") or "any"),
                        "quantity": int(dist.get("dist_quantity") or 1),
                    }
                    for dist in pack.get("pack_distribution") or []
                ],
            }

    # Which set carries which art is looked up by role, so renaming a set in
    # World Hub does not blank the screens that render it.
    tile_set = package.set_for_role("character.tile")
    body_set = package.set_for_role("character.full_body")
    portrait_set = package.set_for_role("character.portrait")

    characters = selections.get("album_characters") or []
    for order, character_hub in enumerate(characters, start=1):
        if include_characters is not None and character_hub not in include_characters:
            continue
        entity = entities.get(character_hub, {})
        local_character_id = hub.character_identity(character_hub)

        def art(set_id: str | None) -> str | None:
            if not set_id:
                return None
            items = asset_sets.get(f"{set_id}:{character_hub}") or []
            return _media(package, items[0]["assetId"] if items else None, set_id)

        # A publication made against the older contract only has a portrait;
        # use it for both until it is republished with tile and full body.
        portrait = art(portrait_set)
        catalog.characters.append({
            "id": local_character_id,
            "collection_id": production_id,
            "name": entity.get("name", "Unknown"),
            "description": entity.get("summary", ""),
            "portrait_image": portrait,
            "tile_image": art(tile_set) or portrait,
            "full_body_image": art(body_set) or portrait,
        })
        if retired:
            catalog.retired_character_ids.add(local_character_id)
        for slot, item in enumerate(asset_sets.get(f"stickers:{character_hub}") or [], start=1):
            item_values = item.get("values") or {}
            sticker_id = hub.sticker_identity(character_hub, slot)
            catalog.stickers.append({
                "id": sticker_id,
                "collection_id": production_id,
                "character_id": local_character_id,
                "number": (order - 1) * 10 + slot,
                "name": str(item_values.get("sticker_name") or f"Sticker {slot}"),
                "rarity": slot_rarity(slot),
                "image": _media(package, item["assetId"], "stickers"),
                "flavor_text": str(item_values.get("sticker_flavor") or ""),
                "sound": _media(package, item_values.get("sticker_sound"),
                                "sticker_sound"),
            })
            if retired:
                catalog.retired_sticker_ids.add(sticker_id)


def load_installed_catalog() -> HubCatalog | None:
    """The merged catalog of every installed production, or None when no
    publication is installed (legacy mode)."""
    installed = hub.installed_productions()
    if not installed:
        return None
    catalog = HubCatalog()
    owned = _owned_hub_sticker_ids()

    for install in installed:
        package = hub.active_package(install["productionId"])
        if package is None:
            continue
        _collection_records(package, catalog)

        # Owned stickers whose characters left this production keep their
        # last retained definition (previous publication) as retired.
        active_ids = catalog.sticker_ids
        missing_owned = {
            sticker_id for sticker_id in owned
            if sticker_id not in active_ids
        }
        if missing_owned and install.get("previousPublicationId"):
            previous = hub.retained_package(
                install["productionId"], install["previousPublicationId"])
            if previous is not None:
                needed_characters = {
                    sticker_id.split(":")[1] for sticker_id in missing_owned
                }
                previous_cast = set(
                    (previous.content.get("selections") or {}).get("album_characters") or [])
                _collection_records(
                    previous, catalog,
                    include_characters=needed_characters & previous_cast,
                    retired=True,
                )

    # Any still-unresolvable owned hub sticker keeps a placeholder record
    # so ownership is never dropped by the state loader.
    for sticker_id in owned - catalog.sticker_ids:
        parts = sticker_id.split(":")
        if len(parts) != 3:
            continue
        character_id = hub.character_identity(parts[1])
        slot = int(parts[2]) if parts[2].isdigit() else 1
        if character_id not in {c["id"] for c in catalog.characters}:
            collection = catalog.collections[0]["id"] if catalog.collections else "hub-retired"
            if not catalog.collections:
                catalog.collections.append({
                    "id": collection, "name": "Retired stickers",
                    "description": "Stickers whose collections are no longer installed.",
                    "cover_image": None, "theme_color": None,
                })
            catalog.characters.append({
                "id": character_id,
                "collection_id": catalog.collections[0]["id"],
                "name": "Retired character",
                "description": "This character's publication is no longer installed.",
                "portrait_image": None,
            })
            catalog.retired_character_ids.add(character_id)
        catalog.stickers.append({
            "id": sticker_id,
            "collection_id": catalog.characters[-1]["collection_id"],
            "character_id": character_id,
            "number": 0,
            "name": "Retired sticker",
            "rarity": slot_rarity(min(max(slot, 1), 10)),
            "image": None,
            "flavor_text": "The publication that defined this sticker is no longer installed.",
            "sound": None,
        })
        catalog.retired_sticker_ids.add(sticker_id)
    return catalog
