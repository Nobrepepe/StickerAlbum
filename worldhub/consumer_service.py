"""World Hub consumer for Sticker Album.

One World Hub production is one sticker collection; several can be
installed side by side. Installed publications are copied into
app_data/worldhub-content/<productionId>/ and their media into the
served assets directory per publication, so the album keeps working
when the Hub library is unavailable and rollback can restore the prior
presentation. User state (ownership, placements, savings, vices) is
never touched by installs.

Sticker identity is stable by construction: hub:<characterUuid>:<slot>.
Renames and art updates never change ownership.
"""

from __future__ import annotations

import json
import logging
import os
import shutil
import tempfile
from dataclasses import dataclass, field as dataclass_field
from datetime import datetime, timezone
from pathlib import Path

import paths
from worldhub.package_reader import (
    PackageError,
    PackageInfo,
    extract_zip_safely,
    load_package,
    read_current_pointer,
)

log = logging.getLogger(__name__)

APP_TYPE = "sticker-album.collection"


def content_root() -> Path:
    return paths.APP_DATA_DIR / "worldhub-content"


def production_dir(production_id: str) -> Path:
    return content_root() / production_id


def media_root() -> Path:
    return paths.ASSETS_DIR / "worldhub"


def sticker_identity(character_hub_id: str, slot: int) -> str:
    return f"hub:{character_hub_id}:{slot}"


def character_identity(character_hub_id: str) -> str:
    return f"hub:{character_hub_id}"


@dataclass
class UpdatePreview:
    publication_id: str
    production_name: str
    production_revision: int
    published_at: str
    added_characters: list[str] = dataclass_field(default_factory=list)
    updated_characters: list[str] = dataclass_field(default_factory=list)
    retired_characters: list[str] = dataclass_field(default_factory=list)
    owned_retiring_stickers: int = 0
    changed_art: int = 0
    already_active: bool = False
    # Installed productions this package supersedes: the same collection
    # republished from a new World Hub production.
    replaces: list[str] = dataclass_field(default_factory=list)


@dataclass
class StagedPackage:
    package: PackageInfo
    staging_dir: Path
    source_type: str
    source_path: str

    def cleanup(self) -> None:
        shutil.rmtree(self.staging_dir, ignore_errors=True)


def _tmp_root() -> Path:
    tmp = content_root() / "tmp"
    tmp.mkdir(parents=True, exist_ok=True)
    return tmp


def _semantic_validation(package: PackageInfo) -> None:
    content = package.content
    values = content.get("values") or {}
    if not str(values.get("collection_title") or "").strip():
        raise PackageError("The package has no collection title.")
    selections = content.get("selections") or {}
    characters = selections.get("album_characters") or []
    if not characters:
        raise PackageError("The package selects no characters.")
    asset_sets = content.get("assetSets") or {}
    for character_id in characters:
        stickers = asset_sets.get(f"stickers:{character_id}") or []
        if len(stickers) != 10:
            raise PackageError(
                "A character does not have exactly ten sticker slots; the package was refused."
            )
        for item in stickers:
            if not str((item.get("values") or {}).get("sticker_name") or "").strip():
                raise PackageError("A sticker slot is missing its name.")
    for pack in values.get("packs") or []:
        for dist in pack.get("pack_distribution") or []:
            if int(dist.get("dist_quantity") or 0) < 1:
                raise PackageError("A pack distribution draws no stickers.")


def stage_zip(zip_path: Path | str) -> StagedPackage:
    zip_path = Path(zip_path)
    staging = Path(tempfile.mkdtemp(prefix="worldhub-stage-", dir=str(_tmp_root())))
    try:
        extract_zip_safely(zip_path, staging)
        package = load_package(staging, APP_TYPE)
        _semantic_validation(package)
        return StagedPackage(package, staging, "zip", str(zip_path))
    except Exception:
        shutil.rmtree(staging, ignore_errors=True)
        raise


def stage_linked_folder(folder: Path | str) -> StagedPackage:
    folder = Path(folder)
    pointer = read_current_pointer(folder)
    if pointer is None:
        raise PackageError("That folder is not a World Hub production folder (no current.json).")
    source = folder / "publications" / pointer["publicationId"]
    if not source.is_dir():
        raise PackageError("The linked folder's active publication is missing.")
    staging = Path(tempfile.mkdtemp(prefix="worldhub-stage-", dir=str(_tmp_root())))
    try:
        shutil.copytree(source, staging, dirs_exist_ok=True)
        package = load_package(staging, APP_TYPE)
        _semantic_validation(package)
        return StagedPackage(package, staging, "folder", str(folder))
    except Exception:
        shutil.rmtree(staging, ignore_errors=True)
        raise


def _collection_identity(package: PackageInfo) -> tuple[str | None, frozenset[str]]:
    """What makes two packages the same album collection.

    The production id is not it: republishing from a new World Hub
    production changes that while the content stays the same collection.
    The world entity and the character uuids do identify it — sticker
    identity is built out of those uuids, so two installs that share a
    character are the same collection by construction.
    """
    worlds = [
        entity["id"] for entity in package.entities
        if entity.get("type") == "world"
    ]
    characters = frozenset(
        (package.content.get("selections") or {}).get("album_characters") or []
    )
    return (worlds[0] if worlds else None, characters)


def _is_same_collection(left: tuple, right: tuple) -> bool:
    left_world, left_characters = left
    right_world, right_characters = right
    if left_world and right_world and left_world == right_world:
        return True
    return bool(left_characters & right_characters)


def superseded_productions(package: PackageInfo) -> list[dict]:
    """Installed productions this package replaces.

    Two installs of the same collection would put the same sticker ids in
    the catalog twice — the album would show the collection twice and every
    character would appear to have twenty slots.
    """
    identity = _collection_identity(package)
    superseded = []
    for install in installed_productions():
        if install["productionId"] == package.production_id:
            continue
        other = active_package(install["productionId"])
        if other is None:
            continue
        if _is_same_collection(identity, _collection_identity(other)):
            superseded.append(install)
    return superseded


def installed_productions() -> list[dict]:
    """Every installed production with its active pointer and receipt."""
    result = []
    root = content_root()
    if not root.is_dir():
        return result
    for entry in sorted(root.iterdir()):
        if not entry.is_dir() or entry.name == "tmp":
            continue
        pointer = read_current_pointer(entry)
        if pointer is None:
            continue
        receipt = None
        receipt_path = entry / "receipts" / f"{pointer['publicationId']}.json"
        try:
            receipt = json.loads(receipt_path.read_text("utf-8"))
        except (OSError, json.JSONDecodeError):
            pass
        result.append({
            "productionId": entry.name,
            "publicationId": pointer["publicationId"],
            "previousPublicationId": pointer.get("previousPublicationId"),
            "linkedFolder": pointer.get("linkedFolder") or "",
            "receipt": receipt,
        })
    return result


def hub_mode() -> bool:
    return len(installed_productions()) > 0


def active_package(production_id: str) -> PackageInfo | None:
    base = production_dir(production_id)
    pointer = read_current_pointer(base)
    if pointer is None:
        return None
    package_dir = base / "publications" / pointer["publicationId"]
    if not package_dir.is_dir():
        return None
    return load_package(package_dir, APP_TYPE)


def retained_package(production_id: str, publication_id: str) -> PackageInfo | None:
    package_dir = production_dir(production_id) / "publications" / publication_id
    if not package_dir.is_dir():
        return None
    try:
        return load_package(package_dir, APP_TYPE)
    except PackageError:
        return None


def preview(staged: StagedPackage, owned_hub_ids: set[str] | None = None) -> UpdatePreview:
    package = staged.package
    entities = package.entities_by_id()
    selections = package.content.get("selections") or {}
    production_id = package.production_id
    existing = active_package(production_id)
    known_characters = set()
    if existing:
        known_characters = set((existing.content.get("selections") or {}).get("album_characters") or [])

    result = UpdatePreview(
        publication_id=package.publication_id,
        production_name=package.manifest["production"]["name"],
        production_revision=package.manifest["production"]["revision"],
        published_at=package.manifest["publishedAt"],
        already_active=bool(existing and existing.publication_id == package.publication_id),
        replaces=[
            (install.get("receipt") or {}).get("productionName") or install["productionId"]
            for install in superseded_productions(package)
        ],
    )
    new_characters = selections.get("album_characters") or []
    for character_id in new_characters:
        name = entities.get(character_id, {}).get("name", character_id)
        (result.updated_characters if character_id in known_characters
         else result.added_characters).append(name)
    retiring = known_characters - set(new_characters)
    if existing:
        old_entities = existing.entities_by_id()
        for character_id in retiring:
            result.retired_characters.append(
                old_entities.get(character_id, {}).get("name", character_id))
    if owned_hub_ids:
        for character_id in retiring:
            result.owned_retiring_stickers += sum(
                1 for slot in range(1, 11)
                if sticker_identity(character_id, slot) in owned_hub_ids)
    if existing:
        old_checks = existing.checksums
        for entry in package.asset_index:
            old_entry = existing.asset_file(entry["assetId"], [entry["recipeId"]])
            if old_entry and old_checks.get(old_entry["path"]) != package.checksums.get(entry["path"]):
                result.changed_art += 1
    return result


def activate(staged: StagedPackage) -> dict:
    """Install the staged package as this production's active publication."""
    package = staged.package
    production_id = package.production_id
    publication_id = package.publication_id
    base = production_dir(production_id)
    previous_pointer = read_current_pointer(base)
    media_dir = media_root() / publication_id

    try:
        _copy_all_media(package, media_dir)
        publications = base / "publications"
        publications.mkdir(parents=True, exist_ok=True)
        destination = publications / publication_id
        if not destination.exists():
            shutil.move(str(staged.staging_dir), str(destination))
        else:
            staged.cleanup()
        _write_receipt(base, package, staged)
        pointer = {
            "publicationId": publication_id,
            "previousPublicationId": (
                previous_pointer["publicationId"]
                if previous_pointer and previous_pointer["publicationId"] != publication_id
                else (previous_pointer or {}).get("previousPublicationId")
            ),
            "linkedFolder": staged.source_path if staged.source_type == "folder"
                            else (previous_pointer or {}).get("linkedFolder"),
            "activatedAt": datetime.now(timezone.utc).isoformat(),
        }
        _atomic_write(base / "current.json", json.dumps(pointer, indent=2))
    except Exception:
        staged.cleanup()
        shutil.rmtree(media_dir, ignore_errors=True)
        raise

    # The install itself is committed by this point; tidying up after it is
    # best-effort and must never take it back down.
    replaced = []
    try:
        replaced = [install["productionId"] for install in superseded_productions(package)]
        for production in replaced:
            uninstall(production)
        _prune_publications(base, keep={publication_id, pointer["previousPublicationId"]})
    except OSError as error:  # pragma: no cover - filesystem trouble only
        log.warning("Could not clean up superseded publications: %s", error)
    return {
        "productionId": production_id,
        "publicationId": publication_id,
        "replaced": replaced,
    }


def _prune_publications(base: Path, keep: set) -> None:
    """Drop publications this production no longer needs.

    The active one and the one behind it stay — rollback needs that — and
    everything older goes, with its copied media. Otherwise every publish
    leaves another full copy of the artwork on disk forever.
    """
    publications = base / "publications"
    if not publications.is_dir():
        return
    wanted = {publication for publication in keep if publication}
    for entry in publications.iterdir():
        if entry.is_dir() and entry.name not in wanted:
            shutil.rmtree(entry, ignore_errors=True)
            shutil.rmtree(media_root() / entry.name, ignore_errors=True)


def rollback(production_id: str) -> dict:
    base = production_dir(production_id)
    pointer = read_current_pointer(base)
    previous = (pointer or {}).get("previousPublicationId")
    if not previous:
        raise PackageError("There is no previous publication to roll back to.")
    source = base / "publications" / previous
    if not source.is_dir():
        raise PackageError("The previous publication's files are no longer available.")
    staging = Path(tempfile.mkdtemp(prefix="worldhub-stage-", dir=str(_tmp_root())))
    try:
        shutil.copytree(source, staging, dirs_exist_ok=True)
        package = load_package(staging, APP_TYPE)
        _semantic_validation(package)
        return activate(StagedPackage(package, staging, "rollback", str(source)))
    except Exception:
        shutil.rmtree(staging, ignore_errors=True)
        raise


def uninstall(production_id: str) -> None:
    """Remove an installed production's cache and its copied media.

    User state is never touched: ownership is keyed by
    hub:<characterUuid>:<slot>, so it survives an uninstall and reattaches
    when the same characters are installed again.
    """
    base = production_dir(production_id)
    publications = base / "publications"
    if publications.is_dir():
        for entry in publications.iterdir():
            if entry.is_dir():
                shutil.rmtree(media_root() / entry.name, ignore_errors=True)
    shutil.rmtree(base, ignore_errors=True)


def check_for_update(production_id: str) -> StagedPackage:
    pointer = read_current_pointer(production_dir(production_id))
    linked = (pointer or {}).get("linkedFolder")
    if not linked:
        raise PackageError("This production has no linked folder; install updates from a ZIP.")
    return stage_linked_folder(linked)


# -- media -------------------------------------------------------------------


def media_path(publication_id: str, asset_id: str, recipe_id: str, suffix: str) -> Path:
    return media_root() / publication_id / f"{asset_id}-{recipe_id}{suffix}"


def media_relative(publication_id: str, asset_id: str, recipe_id: str, suffix: str) -> str:
    return str(media_path(publication_id, asset_id, recipe_id, suffix).relative_to(paths.ASSETS_DIR))


def _copy_all_media(package: PackageInfo, media_dir: Path) -> None:
    media_dir.mkdir(parents=True, exist_ok=True)
    for entry in package.asset_index:
        suffix = Path(entry["path"]).suffix
        target = media_path(package.publication_id, entry["assetId"], entry["recipeId"], suffix)
        shutil.copy2(package.absolute(entry["path"]), target)


# -- legacy sticker-ID mapping ----------------------------------------------


def apply_legacy_sticker_mapping(state_repo, mapping: dict[str, str]) -> int:
    """One-time, explicit migration of user state from legacy sticker ids
    to Hub Production sticker ids. The mapping is never guessed; every
    key must be a legacy id and every value a hub:<uuid>:<slot> id. A
    JSON backup of the previous state is written first."""
    for old_id, new_id in mapping.items():
        if old_id.startswith("hub:"):
            raise PackageError(f"“{old_id}” is already a Hub sticker id.")
        if not new_id.startswith("hub:"):
            raise PackageError(f"“{new_id}” is not a Hub sticker id.")
    backup = paths.USER_STATE_FILE.with_name(
        f"user_state.pre-hub-mapping-{datetime.now(timezone.utc).strftime('%Y%m%d-%H%M%S')}.json")
    if paths.USER_STATE_FILE.exists():
        shutil.copy2(paths.USER_STATE_FILE, backup)

    state = state_repo.state
    moved = 0
    new_inventory = {}
    for (sticker_id, style), quantity in state.inventory.items():
        target = mapping.get(sticker_id, sticker_id)
        if target != sticker_id:
            moved += 1
        key = (target, style)
        new_inventory[key] = new_inventory.get(key, 0) + quantity
    state.inventory = new_inventory
    new_placements = {}
    for sticker_id, style in state.placements.items():
        new_placements[mapping.get(sticker_id, sticker_id)] = style
    state.placements = new_placements
    state_repo.save()
    return moved


# -- receipts ----------------------------------------------------------------


def _write_receipt(base: Path, package: PackageInfo, staged: StagedPackage) -> None:
    receipts = base / "receipts"
    receipts.mkdir(parents=True, exist_ok=True)
    manifest = package.manifest
    receipt = {
        "sourceLibraryId": manifest["sourceLibraryId"],
        "productionId": manifest["production"]["id"],
        "productionName": manifest["production"]["name"],
        "productionRevision": manifest["production"]["revision"],
        "publicationId": manifest["publicationId"],
        "applicationType": manifest["applicationType"],
        "contractId": manifest["contract"]["id"],
        "contractVersion": manifest["contract"]["version"],
        "publishedAt": manifest["publishedAt"],
        "importedAt": datetime.now(timezone.utc).isoformat(),
        "sourceType": staged.source_type,
        "sourcePath": staged.source_path,
        "packageFingerprint": package.checksums.get("manifest.json", ""),
    }
    _atomic_write(receipts / f"{package.publication_id}.json", json.dumps(receipt, indent=2))


def _atomic_write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    handle = tempfile.NamedTemporaryFile(
        "w", dir=str(path.parent), prefix=".worldhub-tmp-", delete=False, encoding="utf-8"
    )
    try:
        handle.write(text)
        handle.flush()
        os.fsync(handle.fileno())
    finally:
        handle.close()
    os.replace(handle.name, path)
