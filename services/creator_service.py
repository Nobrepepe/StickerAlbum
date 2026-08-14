"""Rules for creating collections in-app: draft lifecycle, the 10x10
completeness requirements, image imports, and publishing into the catalog."""

import json
import logging
import re
import shutil
from pathlib import Path

from models.draft import DraftCharacter, DraftCollection, DraftSticker, new_draft_skeleton
from models.catalog import Pack, PackDistribution, PackPool
from models.rarity import RARITIES, slot_rarity
from repositories._files import atomic_write_json
from repositories._json_loading import load_json_file
from repositories.collection_repository import CollectionRepository
from repositories.draft_repository import DraftRepository
from repositories.errors import AppError

log = logging.getLogger(__name__)

ALLOWED_IMAGE_EXTS = (".png", ".jpg", ".jpeg", ".webp")
ALLOWED_SOUND_EXTS = (".mp3", ".wav", ".ogg", ".m4a")

_CODE_RE = re.compile(r"^[A-Z]{3}$")
_PACK_ID_RE = re.compile(r"^[A-Z0-9][A-Z0-9_-]{1,31}$")


class CreatorError(AppError):
    """A creator action was rejected (bad code, incomplete draft, ...)."""


def character_id(code: str, index: int) -> str:
    return f"{code}_C{index:02d}"


def sticker_number(char_index: int, position: int) -> int:
    return (char_index - 1) * 10 + position


def sticker_id(code: str, char_index: int, position: int) -> str:
    return f"{code}_{sticker_number(char_index, position):03d}"


def slot_from_number(number: int) -> tuple[int, int]:
    """Inverse of sticker_number: (char_index, position) for numbers 1-100."""
    if 1 <= number <= 100:
        return (number - 1) // 10 + 1, (number - 1) % 10 + 1
    raise ValueError(f"Sticker number out of range: {number}")


class CreatorService:
    def __init__(
        self,
        drafts: DraftRepository,
        collections: CollectionRepository,
        data_dir: Path,
        assets_dir: Path,
        state=None,  # UserStateRepository; needed for unpublish()
    ):
        self._drafts = drafts
        self._collections = collections
        self._data_dir = data_dir
        self._assets_dir = assets_dir
        self._state = state

    # ---- codes -----------------------------------------------------------

    def normalize_code(self, code: str) -> str:
        code = (code or "").strip().upper()
        if not _CODE_RE.match(code):
            raise CreatorError("The code must be exactly three letters (A–Z).")
        return code

    def validate_new_code(self, code: str) -> str:
        code = self.normalize_code(code)
        published = {c.id for c in self._collections.list_all()}
        if code in published or self._drafts.get(code) is not None:
            raise CreatorError(f"The code {code} is already in use. Codes must be unique.")
        return code

    # ---- draft lifecycle ---------------------------------------------------

    def create_collection(
        self, code: str, name: str, description: str = "", theme_color: str | None = None
    ) -> DraftCollection:
        code = self.validate_new_code(code)
        if not name.strip():
            raise CreatorError("The collection needs a name.")
        draft = new_draft_skeleton(code, name.strip(), description.strip(), theme_color)
        self._drafts.upsert(draft)
        return draft

    def save(self, draft: DraftCollection) -> None:
        self._drafts.upsert(draft)

    def delete_draft(self, code: str) -> None:
        self._drafts.delete(code)

    # ---- completeness ------------------------------------------------------

    @staticmethod
    def sticker_complete(sticker: DraftSticker) -> bool:
        return bool(sticker.name.strip())

    @classmethod
    def character_complete(cls, character: DraftCharacter) -> bool:
        return bool(character.name.strip()) and all(
            cls.sticker_complete(s) for s in character.stickers
        )

    @classmethod
    def character_progress(cls, character: DraftCharacter) -> tuple[int, int]:
        return sum(1 for s in character.stickers if cls.sticker_complete(s)), len(
            character.stickers
        )

    @classmethod
    def collection_complete(cls, draft: DraftCollection) -> bool:
        return bool(draft.name.strip()) and len(draft.characters) == 10 and all(
            cls.character_complete(c) for c in draft.characters
        )

    @classmethod
    def collection_progress(cls, draft: DraftCollection) -> tuple[int, int]:
        return sum(1 for c in draft.characters if cls.character_complete(c)), len(
            draft.characters
        )

    # ---- images ------------------------------------------------------------

    def _import_file(self, source: str, rel: str, old: str | None,
                     allowed: tuple[str, ...], what: str) -> str:
        """Copy a media file into assets/ under its canonical name."""
        src = Path(source)
        ext = src.suffix.lower()
        if ext not in allowed:
            raise CreatorError(
                f"Unsupported {what} type {ext or '(none)'}; "
                f"use {', '.join(e.lstrip('.') for e in allowed)}."
            )
        if not src.is_file():
            raise CreatorError(f"File not found: {src.name}")
        dest = self._assets_dir / rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        try:
            shutil.copyfile(src, dest)
        except OSError as exc:
            raise CreatorError(f"Could not import the {what}: {exc}") from exc
        # Re-uploading with a different extension leaves the old file behind;
        # drop it so the assets folder doesn't accumulate strays.
        if old and old != rel:
            try:
                (self._assets_dir / old).unlink(missing_ok=True)
            except OSError:
                pass
        return rel

    def attach_image(
        self,
        draft: DraftCollection,
        kind: str,  # "cover" | "tile" | "card" | "sticker"
        source: str,
        char_index: int | None = None,
        position: int | None = None,
        persist: bool = True,  # False while hot-editing a live collection
    ) -> str:
        """Import an image and point the draft at it. Tile and card art are
        convention-named (portraits/<CHAR_ID>_tile / _card) and picked up by
        the UI from disk, so they don't live in a draft field."""
        ext = Path(source).suffix.lower()
        if kind == "cover":
            rel = self._import_file(source, f"covers/{draft.id}{ext}",
                                    draft.cover_image, ALLOWED_IMAGE_EXTS, "image")
            draft.cover_image = rel
        elif kind == "tile":
            cid = character_id(draft.id, char_index)
            rel = self._import_file(source, f"portraits/{cid}_tile{ext}",
                                    None, ALLOWED_IMAGE_EXTS, "image")
        elif kind == "card":
            cid = character_id(draft.id, char_index)
            rel = self._import_file(source, f"portraits/{cid}_card{ext}",
                                    None, ALLOWED_IMAGE_EXTS, "image")
        elif kind == "sticker":
            sticker = draft.characters[char_index - 1].stickers[position - 1]
            rel = self._import_file(
                source, f"stickers/{sticker_id(draft.id, char_index, position)}{ext}",
                sticker.image, ALLOWED_IMAGE_EXTS, "image")
            sticker.image = rel
        else:
            raise ValueError(f"Unknown image kind: {kind}")
        if persist:
            self._drafts.upsert(draft)
        return rel

    def attach_sound(
        self,
        draft: DraftCollection,
        source: str,
        char_index: int,
        position: int,
        persist: bool = True,
    ) -> str:
        """Optional voice line for a sticker's flavor text."""
        sticker = draft.characters[char_index - 1].stickers[position - 1]
        ext = Path(source).suffix.lower()
        rel = self._import_file(
            source, f"sounds/{sticker_id(draft.id, char_index, position)}{ext}",
            sticker.sound, ALLOWED_SOUND_EXTS, "sound")
        sticker.sound = rel
        if persist:
            self._drafts.upsert(draft)
        return rel

    # ---- collection-owned packs -------------------------------------------

    def _load_packs(self) -> dict:
        raw = load_json_file(self._data_dir / "packs.json")
        if not isinstance(raw, dict):
            raise CreatorError("packs.json must contain an object keyed by pack ID.")
        return raw

    @staticmethod
    def _pack_is_collection_owned(record: dict, code: str) -> bool:
        """True only for packs whose every pool/card belongs to ``code``.

        Cross-collection packs deliberately remain outside Creator.  Checking
        every reference (rather than only collection_id) prevents Creator from
        accidentally rewriting a hand-authored mixed pack.
        """
        if str(record.get("collection_id", "")) != code:
            return False
        for dist in record.get("distribution", ()):
            refs = []
            if dist.get("pool"):
                refs.append(dist["pool"])
            refs.extend(
                item if isinstance(item, str) else item.get("pool", "")
                for item in dist.get("pools", ())
            )
            refs.extend(dist.get("include", ()))
            refs.extend(dist.get("exclude", ()))
            if any(str(ref) != code and not str(ref).startswith(f"{code}_")
                   for ref in refs):
                return False
        return True

    @staticmethod
    def _pack_from_record(pack_id: str, record: dict) -> Pack:
        def parse_dist(d: dict) -> PackDistribution:
            pools = tuple(
                PackPool(str(p), 1.0) if isinstance(p, str)
                else PackPool(str(p["pool"]), float(p.get("weight", 1.0)))
                for p in d.get("pools", ())
            )
            return PackDistribution(
                pool=str(d.get("pool", "")), value=str(d.get("value", "")),
                quantity=int(d["quantity"]), pools=pools,
                rarity_weights=tuple(
                    (str(k), float(v))
                    for k, v in d.get("rarity_weights", {}).items()
                ),
                include=tuple(map(str, d.get("include", ()))),
                exclude=tuple(map(str, d.get("exclude", ()))),
            )
        return Pack(
            id=pack_id, collection_id=str(record["collection_id"]),
            name=str(record["name"]), description=str(record.get("description", "")),
            price=int(record["price"]), foil_rate=float(record.get("foil_rate", 0)),
            distribution=tuple(parse_dist(d) for d in record["distribution"]),
            image=record.get("image"),
        )

    def list_collection_packs(self, code: str) -> list[Pack]:
        code = self.normalize_code(code)
        result = []
        for pack_id, record in self._load_packs().items():
            if isinstance(record, dict) and self._pack_is_collection_owned(record, code):
                try:
                    result.append(self._pack_from_record(str(pack_id), record))
                except (KeyError, TypeError, ValueError) as exc:
                    raise CreatorError(f"Pack {pack_id} is malformed: {exc}") from exc
        return result

    def save_collection_pack(
        self, code: str, pack_id: str, name: str, description: str,
        price: int, foil_rate: float, quantities: dict[str, int],
        image: str | None = None,
    ) -> Pack:
        """Create/update a simple rarity-based pack for one collection."""
        code = self.normalize_code(code)
        pack_id = (pack_id or "").strip().upper()
        if not _PACK_ID_RE.fullmatch(pack_id):
            raise CreatorError(
                "The pack ID needs 2–32 letters, numbers, underscores, or hyphens."
            )
        if not (name or "").strip():
            raise CreatorError("The pack needs a name.")
        try:
            price = int(price)
            foil_rate = float(foil_rate)
            counts = {rarity: int(quantities.get(rarity, 0)) for rarity in RARITIES}
        except (TypeError, ValueError) as exc:
            raise CreatorError("Price, foil rate, and quantities must be numbers.") from exc
        if price < 0:
            raise CreatorError("The pack price cannot be negative.")
        if not 0 <= foil_rate <= 1:
            raise CreatorError("The foil rate must be between 0 and 1.")
        if any(q < 0 for q in counts.values()) or sum(counts.values()) < 1:
            raise CreatorError("Add at least one sticker; quantities cannot be negative.")

        packs = self._load_packs()
        existing = packs.get(pack_id)
        if existing is not None and not self._pack_is_collection_owned(existing, code):
            raise CreatorError(
                f"Pack ID {pack_id} belongs to a cross-collection or different pack."
            )
        record = {
            "collection_id": code,
            "name": name.strip(),
            "description": (description or "").strip(),
            "price": price,
            "foil_rate": foil_rate,
            "distribution": [
                {"pool": code, "value": rarity, "quantity": quantity}
                for rarity, quantity in counts.items() if quantity
            ],
            "image": image if image is not None else (
                existing.get("image") if isinstance(existing, dict) else None
            ),
        }
        packs[pack_id] = record
        atomic_write_json(self._data_dir / "packs.json", packs)
        return self._pack_from_record(pack_id, record)

    def attach_pack_image(self, code: str, pack_id: str, source: str) -> str:
        code = self.normalize_code(code)
        packs = self._load_packs()
        record = packs.get(pack_id)
        if not isinstance(record, dict) or not self._pack_is_collection_owned(record, code):
            raise CreatorError(f"No collection-owned pack with ID {pack_id}.")
        ext = Path(source).suffix.lower()
        rel = self._import_file(source, f"packs/{pack_id}{ext}", record.get("image"),
                                ALLOWED_IMAGE_EXTS, "image")
        record["image"] = rel
        atomic_write_json(self._data_dir / "packs.json", packs)
        return rel

    def delete_collection_pack(self, code: str, pack_id: str) -> None:
        code = self.normalize_code(code)
        packs = self._load_packs()
        record = packs.get(pack_id)
        if not isinstance(record, dict) or not self._pack_is_collection_owned(record, code):
            raise CreatorError(f"No collection-owned pack with ID {pack_id}.")
        del packs[pack_id]
        atomic_write_json(self._data_dir / "packs.json", packs)

    # ---- publishing ----------------------------------------------------------

    def publish(self, code: str) -> None:
        """Append a complete draft to the catalog files and remove the draft."""
        draft = self._drafts.get(code)
        if draft is None:
            raise CreatorError(f"No draft with code {code}.")
        if not self.collection_complete(draft):
            done, total = self.collection_progress(draft)
            raise CreatorError(
                f"'{draft.name or code}' is not complete yet "
                f"({done}/{total} characters finished). Every character needs a "
                "name and 10 named stickers."
            )

        collections_path = self._data_dir / "collections.json"
        characters_path = self._data_dir / "characters.json"
        stickers_path = self._data_dir / "stickers.json"
        collections = load_json_file(collections_path)
        characters = load_json_file(characters_path)
        stickers = load_json_file(stickers_path)

        if any(c.get("id") == draft.id for c in collections):
            raise CreatorError(f"A published collection with code {draft.id} already exists.")

        collections.append({
            "id": draft.id,
            "name": draft.name,
            "description": draft.description,
            "cover_image": draft.cover_image,
            "theme_color": draft.theme_color,
        })
        for c in draft.characters:
            characters.append({
                "id": character_id(draft.id, c.index),
                "collection_id": draft.id,
                "name": c.name.strip(),
                "description": c.description.strip(),
                "portrait_image": c.portrait_image,
            })
            for s in c.stickers:
                stickers.append({
                    "id": sticker_id(draft.id, c.index, s.position),
                    "collection_id": draft.id,
                    "character_id": character_id(draft.id, c.index),
                    "number": sticker_number(c.index, s.position),
                    "name": s.name.strip(),
                    "rarity": slot_rarity(s.position),
                    "image": s.image,
                    "flavor_text": s.flavor_text.strip(),
                    "sound": s.sound,
                })

        atomic_write_json(collections_path, collections)
        atomic_write_json(characters_path, characters)
        atomic_write_json(stickers_path, stickers)
        self._drafts.delete(code)
        log.info("Published collection %s (%s)", draft.id, draft.name)

    # ---- published-collection loading ------------------------------------------

    def _load_catalog(self):
        paths = {name: self._data_dir / f"{name}.json"
                 for name in ("collections", "characters", "stickers")}
        return paths, {name: load_json_file(path) for name, path in paths.items()}

    def _draft_from_catalog(self, col: dict, characters: list, stickers: list) -> DraftCollection:
        """Rebuild a DraftCollection from published records (ids stay stable,
        so slots are recovered from the canonical numbering)."""
        code = str(col["id"])
        draft = new_draft_skeleton(
            code,
            str(col.get("name", "")),
            str(col.get("description", "")),
            col.get("theme_color"),
        )
        draft.cover_image = col.get("cover_image")
        for c in characters:
            try:
                index = int(str(c["id"]).rsplit("C", 1)[1])
                dc = draft.characters[index - 1]
            except (IndexError, KeyError, ValueError):
                log.warning("Load %s: character %r has a nonstandard id; skipped",
                            code, c.get("id"))
                continue
            dc.name = str(c.get("name", ""))
            dc.description = str(c.get("description", ""))
        for s in stickers:
            try:
                char_index, position = slot_from_number(int(s["number"]))
            except (KeyError, TypeError, ValueError):
                log.warning("Load %s: sticker %r has a nonstandard number; skipped",
                            code, s.get("id"))
                continue
            ds = draft.characters[char_index - 1].stickers[position - 1]
            ds.name = str(s.get("name", ""))
            ds.flavor_text = str(s.get("flavor_text", ""))
            ds.image = s.get("image")
            ds.sound = s.get("sound")
        return draft

    def load_live(self, code: str) -> DraftCollection:
        """Load a published collection as an editable draft object for
        hot-editing. Nothing is written; the object is NOT stored in
        drafts.json."""
        code = self.normalize_code(code)
        _paths, data = self._load_catalog()
        col = next((c for c in data["collections"] if c.get("id") == code), None)
        if col is None:
            raise CreatorError(f"No published collection with code {code}.")
        return self._draft_from_catalog(
            col,
            [c for c in data["characters"] if c.get("collection_id") == code],
            [s for s in data["stickers"] if s.get("collection_id") == code],
        )

    # ---- hot-editing a live collection -------------------------------------------

    def apply_live_edits(self, draft: DraftCollection) -> None:
        """Write name/description/flavor/image/sound edits back onto the
        published records, matched by stable IDs. Structure, rarities,
        numbers, and the user's progress are untouched. Live collections
        must stay complete, so every name has to remain filled in."""
        code = draft.id
        paths, data = self._load_catalog()
        col = next((c for c in data["collections"] if c.get("id") == code), None)
        if col is None:
            raise CreatorError(f"No published collection with code {code}.")
        if not draft.name.strip():
            raise CreatorError("The collection needs a name.")
        for dc in draft.characters:
            if not dc.name.strip():
                raise CreatorError(
                    f"Character #{dc.index} needs a name — live collections stay complete."
                )
            if any(not ds.name.strip() for ds in dc.stickers):
                raise CreatorError(
                    f"Every sticker of {dc.name or f'character #{dc.index}'} needs "
                    "a name — live collections stay complete."
                )

        col["name"] = draft.name.strip()
        col["description"] = draft.description.strip()
        col["theme_color"] = draft.theme_color
        col["cover_image"] = draft.cover_image

        char_by_id = {c.get("id"): c for c in data["characters"]}
        sticker_by_id = {s.get("id"): s for s in data["stickers"]}
        for dc in draft.characters:
            rec = char_by_id.get(character_id(code, dc.index))
            if rec is not None:
                rec["name"] = dc.name.strip()
                rec["description"] = dc.description.strip()
            for ds in dc.stickers:
                srec = sticker_by_id.get(sticker_id(code, dc.index, ds.position))
                if srec is not None:
                    srec["name"] = ds.name.strip()
                    srec["flavor_text"] = ds.flavor_text.strip()
                    srec["image"] = ds.image
                    srec["sound"] = ds.sound

        atomic_write_json(paths["collections"], data["collections"])
        atomic_write_json(paths["characters"], data["characters"])
        atomic_write_json(paths["stickers"], data["stickers"])
        log.info("Applied live edits to collection %s", code)

    # ---- unpublishing ---------------------------------------------------------

    def unpublish(self, code: str) -> DraftCollection:
        """Revert a published collection to a fully pre-filled draft.

        The collection leaves the catalog (and therefore play): its owned
        copies and placements are erased from the user's progress — savings
        records are kept. Everything authored (names, descriptions, flavor
        text, images, sounds, cover, theme) lands back in the draft, ready
        to be edited and published again.
        """
        code = self.normalize_code(code)
        if self._drafts.get(code) is not None:
            raise CreatorError(f"{code} is already a draft.")

        collections_path = self._data_dir / "collections.json"
        characters_path = self._data_dir / "characters.json"
        stickers_path = self._data_dir / "stickers.json"
        collections = load_json_file(collections_path)
        characters = load_json_file(characters_path)
        stickers = load_json_file(stickers_path)

        col = next((c for c in collections if c.get("id") == code), None)
        if col is None:
            raise CreatorError(f"No published collection with code {code}.")

        own_characters = [c for c in characters if c.get("collection_id") == code]
        own_stickers = [s for s in stickers if s.get("collection_id") == code]
        draft = self._draft_from_catalog(col, own_characters, own_stickers)

        atomic_write_json(collections_path, [c for c in collections if c.get("id") != code])
        atomic_write_json(characters_path,
                          [c for c in characters if c.get("collection_id") != code])
        atomic_write_json(stickers_path,
                          [s for s in stickers if s.get("collection_id") != code])

        if self._state is not None:
            self._state.purge_progress_for(
                {str(s["id"]) for s in own_stickers if "id" in s},
                {str(c["id"]) for c in own_characters if "id" in c},
                collection_id=code,
            )

        self._drafts.upsert(draft)
        log.info("Unpublished collection %s back to draft", code)
        return draft
