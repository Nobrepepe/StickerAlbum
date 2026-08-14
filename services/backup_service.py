"""Export, import, and reset for the two kinds of saved data:

- playthrough progress (inventory, placements, favorite, savings)
- the authored catalog (collections, characters, stickers, packs, drafts,
  and their embedded media assets)

Imports are validated before anything on disk is replaced.
"""

import base64
import binascii
import json
import logging
import os
import tempfile
from pathlib import Path

from repositories._files import atomic_write_json
from repositories.character_repository import CharacterRepository
from repositories.collection_repository import CollectionRepository
from repositories.draft_repository import DraftRepository
from repositories.errors import AppError, CatalogError
from repositories.pack_repository import PackRepository
from repositories.sticker_repository import StickerRepository
from repositories.user_state_repository import UserStateRepository

log = logging.getLogger(__name__)

PROGRESS_FORMAT = "sticker-album-progress"
CATALOG_FORMAT = "sticker-album-catalog"
CATALOG_VERSION = 2
_ASSET_DIRS = {"covers", "packs", "portraits", "stickers", "sounds"}
_MEDIA_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".mp3", ".wav", ".ogg", ".m4a"}


class BackupError(AppError):
    """A backup/restore operation failed in a user-presentable way."""


def _read_json(path: Path) -> dict:
    try:
        raw = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise BackupError(f"Could not read the backup file: {exc}") from exc
    if not isinstance(raw, dict):
        raise BackupError("That file doesn't look like an album backup.")
    return raw


class BackupService:
    def __init__(
        self,
        state: UserStateRepository,
        drafts: DraftRepository,
        data_dir: Path,
        assets_dir: Path | None = None,
    ):
        self._state = state
        self._drafts = drafts
        self._data_dir = data_dir
        self._assets_dir = assets_dir or data_dir.parent / "assets"

    @staticmethod
    def _safe_asset_path(value: str) -> Path:
        """Validate a portable assets/-relative path from an untrusted backup."""
        rel = Path(value)
        if (not value or rel.is_absolute() or len(rel.parts) < 2
                or rel.parts[0] not in _ASSET_DIRS
                or any(part in ("", ".", "..") for part in rel.parts)
                or rel.suffix.lower() not in _MEDIA_EXTS):
            raise BackupError(f"Invalid asset path in catalog backup: {value!r}")
        return rel

    @staticmethod
    def _atomic_write_bytes(path: Path, content: bytes) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp_name = tempfile.mkstemp(
            dir=path.parent, prefix=f".{path.stem}-", suffix=".tmp"
        )
        try:
            with os.fdopen(fd, "wb") as fh:
                fh.write(content)
                fh.flush()
                os.fsync(fh.fileno())
            os.replace(tmp_name, path)
        except BaseException:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
            raise

    def _catalog_asset_paths(self, collections, characters, stickers, packs, drafts):
        """Find referenced media plus convention-named portraits and masks."""
        result: set[Path] = set()

        def add(value):
            if isinstance(value, str) and value:
                try:
                    rel = self._safe_asset_path(value)
                except BackupError:
                    # Invalid catalog references are not copied; import-side
                    # validation still rejects invalid embedded paths.
                    return
                if (self._assets_dir / rel).is_file():
                    result.add(rel)

        def add_any(base: str):
            for ext in _MEDIA_EXTS:
                add(f"{base}{ext}")

        for collection in collections:
            add(collection.get("cover_image"))
        for character in characters:
            add(character.get("portrait_image"))
            cid = str(character.get("id", ""))
            add_any(f"portraits/{cid}_tile")
            add_any(f"portraits/{cid}_card")
        for sticker in stickers:
            add(sticker.get("image"))
            add(sticker.get("sound"))
            add_any(f"stickers/{sticker.get('id', '')}_mask")
        for pack in packs.values() if isinstance(packs, dict) else ():
            if isinstance(pack, dict):
                add(pack.get("image"))

        # Draft records have the same media fields but are nested. Walk them
        # generically, then add convention-only character art/masks by IDs.
        def walk(value):
            if isinstance(value, dict):
                for key, child in value.items():
                    if key in {"cover_image", "portrait_image", "image", "sound"}:
                        add(child)
                    walk(child)
            elif isinstance(value, list):
                for child in value:
                    walk(child)
        walk(drafts)
        for draft in drafts.get("collections", ()) if isinstance(drafts, dict) else ():
            code = str(draft.get("id", ""))
            for character in draft.get("characters", ()):
                index = character.get("index")
                if isinstance(index, int):
                    cid = f"{code}_C{index:02d}"
                    add_any(f"portraits/{cid}_tile")
                    add_any(f"portraits/{cid}_card")
                for sticker in character.get("stickers", ()):
                    position = sticker.get("position")
                    if isinstance(index, int) and isinstance(position, int):
                        number = (index - 1) * 10 + position
                        add_any(f"stickers/{code}_{number:03d}_mask")
        return sorted(result, key=lambda p: p.as_posix())

    # ---- playthrough progress ---------------------------------------------

    def export_progress(self, dest: str) -> None:
        payload = {"format": PROGRESS_FORMAT, **self._state.to_payload()}
        try:
            atomic_write_json(Path(dest), payload)
        except OSError as exc:
            raise BackupError(f"Could not write the backup: {exc}") from exc

    def import_progress(self, source: str) -> list[str]:
        raw = _read_json(Path(source))
        # Accept both exported backups and a raw user_state.json.
        if "inventory" not in raw and "placements" not in raw:
            raise BackupError("That file doesn't contain album progress.")
        return self._state.import_data(raw)

    def reset_progress(self) -> None:
        self._state.reset()

    # ---- authored catalog ---------------------------------------------------

    def export_catalog(self, dest: str) -> None:
        try:
            collections = json.loads(
                (self._data_dir / "collections.json").read_text(encoding="utf-8"))
            characters = json.loads(
                (self._data_dir / "characters.json").read_text(encoding="utf-8"))
            stickers = json.loads(
                (self._data_dir / "stickers.json").read_text(encoding="utf-8"))
            packs = json.loads(
                (self._data_dir / "packs.json").read_text(encoding="utf-8"))
            drafts = json.loads(
                (self._data_dir / "drafts.json").read_text(encoding="utf-8")) \
                if (self._data_dir / "drafts.json").exists() else {"collections": []}
            assets = {
                rel.as_posix(): {
                    "encoding": "base64",
                    "data": base64.b64encode((self._assets_dir / rel).read_bytes()).decode("ascii"),
                }
                for rel in self._catalog_asset_paths(
                    collections, characters, stickers, packs, drafts
                )
            }
            payload = {
                "format": CATALOG_FORMAT,
                "version": CATALOG_VERSION,
                "collections": collections,
                "characters": characters,
                "stickers": stickers,
                "packs": packs,
                "drafts": drafts,
                "assets": assets,
            }
            atomic_write_json(Path(dest), payload)
        except (OSError, json.JSONDecodeError) as exc:
            raise BackupError(f"Could not write the catalog backup: {exc}") from exc

    def import_catalog(self, source: str) -> None:
        """Replace the whole catalog with a backup bundle (validated first)."""
        raw = _read_json(Path(source))
        if raw.get("format") != CATALOG_FORMAT or not all(
            k in raw for k in ("collections", "characters", "stickers")
        ):
            raise BackupError("That file is not a catalog backup.")
        try:
            # Parse everything through the normal repository loaders so a bad
            # bundle is rejected before any file is touched.
            CollectionRepository.from_raw(raw["collections"], "backup")
            CharacterRepository.from_raw(raw["characters"], "backup")
            StickerRepository.from_raw(raw["stickers"], "backup")
            packs = raw.get("packs")
            if packs is not None:
                PackRepository.from_raw(packs, "backup")
        except CatalogError as exc:
            raise BackupError(f"Invalid catalog backup: {exc}") from exc

        decoded_assets: list[tuple[Path, bytes]] = []
        assets = raw.get("assets", {})
        if not isinstance(assets, dict):
            raise BackupError("Invalid catalog backup: assets must be an object.")
        try:
            for name, item in assets.items():
                rel = self._safe_asset_path(str(name))
                if not isinstance(item, dict) or item.get("encoding") != "base64":
                    raise BackupError(f"Invalid embedded asset record: {name!r}")
                data = base64.b64decode(item.get("data", ""), validate=True)
                decoded_assets.append((rel, data))
        except (binascii.Error, TypeError, ValueError) as exc:
            raise BackupError(f"Invalid embedded asset data: {exc}") from exc

        atomic_write_json(self._data_dir / "collections.json", raw["collections"])
        atomic_write_json(self._data_dir / "characters.json", raw["characters"])
        atomic_write_json(self._data_dir / "stickers.json", raw["stickers"])
        if packs is not None:
            atomic_write_json(self._data_dir / "packs.json", packs)
        drafts = raw.get("drafts")
        atomic_write_json(
            self._data_dir / "drafts.json",
            drafts if isinstance(drafts, dict) else {"collections": []},
        )
        try:
            for rel, content in decoded_assets:
                self._atomic_write_bytes(self._assets_dir / rel, content)
        except OSError as exc:
            raise BackupError(f"Could not restore catalog assets: {exc}") from exc
        log.info("Catalog restored from %s", source)

    def reset_catalog(self) -> None:
        """Delete every collection, character, and sticker (drafts included).
        Packs (data/packs.json) are managed by hand and left untouched."""
        atomic_write_json(self._data_dir / "collections.json", [])
        atomic_write_json(self._data_dir / "characters.json", [])
        atomic_write_json(self._data_dir / "stickers.json", [])
        atomic_write_json(self._data_dir / "drafts.json", {"collections": []})
        log.info("Catalog reset: all collections deleted")
