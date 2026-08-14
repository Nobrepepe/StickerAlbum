"""Composition root: builds the shared repositories and services once and
hands them to the views. No mutable globals — everything hangs off this."""

from dataclasses import dataclass

from paths import APP_DATA_DIR, ASSETS_DIR, DATA_DIR, USER_STATE_FILE
from repositories.character_repository import CharacterRepository
from repositories.collection_repository import CollectionRepository
from repositories.draft_repository import DraftRepository
from repositories.pack_repository import PackRepository
from repositories.settings_repository import SettingsRepository
from repositories.sticker_repository import StickerRepository
from repositories.user_state_repository import UserStateRepository
from seed import ensure_seed_catalog
from services.album_service import AlbumService
from services.backup_service import BackupService
from services.creator_service import CreatorService
from services.pack_service import PackOpeningService
from services.summary_service import SummaryService
from services.vice_service import ViceService


@dataclass
class AppContext:
    collections: CollectionRepository
    characters: CharacterRepository
    stickers: StickerRepository
    packs: PackRepository
    state: UserStateRepository
    drafts: DraftRepository
    settings: SettingsRepository
    album: AlbumService
    pack_service: PackOpeningService
    summary: SummaryService
    creator: CreatorService
    backup: BackupService
    vice: ViceService

    hub_mode: bool = False
    retired_sticker_ids: frozenset = frozenset()
    retired_character_ids: frozenset = frozenset()

    @classmethod
    def build(cls) -> "AppContext":
        # World Hub mode: installed publications are the catalog source.
        # Legacy Creator data stays on disk untouched either way.
        from worldhub.catalog_source import load_installed_catalog
        hub_catalog = load_installed_catalog()

        if hub_catalog is not None:
            collections = CollectionRepository.from_raw(hub_catalog.collections, "worldhub")
            characters = CharacterRepository.from_raw(hub_catalog.characters, "worldhub")
            stickers = StickerRepository.from_raw(hub_catalog.stickers, "worldhub")
            packs = PackRepository.from_raw(hub_catalog.packs, "worldhub")
            return cls._assemble(
                collections, characters, stickers, packs,
                hub_mode=True,
                retired_sticker_ids=frozenset(hub_catalog.retired_sticker_ids),
                retired_character_ids=frozenset(hub_catalog.retired_character_ids),
            )

        # Development fixture: only generated when no catalog exists at all;
        # authored data files are never overwritten.
        ensure_seed_catalog(DATA_DIR)

        collections = CollectionRepository.from_file(DATA_DIR / "collections.json")
        characters = CharacterRepository.from_file(DATA_DIR / "characters.json")
        stickers = StickerRepository.from_file(DATA_DIR / "stickers.json")
        packs = PackRepository.from_file(DATA_DIR / "packs.json")
        return cls._assemble(collections, characters, stickers, packs)

    @classmethod
    def _assemble(cls, collections, characters, stickers, packs,
                  hub_mode: bool = False,
                  retired_sticker_ids: frozenset = frozenset(),
                  retired_character_ids: frozenset = frozenset()) -> "AppContext":
        state = UserStateRepository(USER_STATE_FILE, known_sticker_ids=stickers.all_ids())
        drafts = DraftRepository(DATA_DIR / "drafts.json")
        settings = SettingsRepository(APP_DATA_DIR / "settings.json")
        album = AlbumService(stickers, characters, state)
        pack_service = PackOpeningService(stickers, packs, state)
        summary = SummaryService(collections, characters, stickers, state, album)
        creator = CreatorService(drafts, collections, DATA_DIR, ASSETS_DIR, state)
        backup = BackupService(state, drafts, DATA_DIR, ASSETS_DIR)
        vice = ViceService(state)
        return cls(
            collections=collections,
            characters=characters,
            stickers=stickers,
            packs=packs,
            state=state,
            drafts=drafts,
            settings=settings,
            album=album,
            pack_service=pack_service,
            summary=summary,
            creator=creator,
            backup=backup,
            vice=vice,
            hub_mode=hub_mode,
            retired_sticker_ids=retired_sticker_ids,
            retired_character_ids=retired_character_ids,
        )
