"""World Hub consumer acceptance tests, driven by the shared fixtures."""

import json
import shutil
import zipfile
from pathlib import Path

import pytest

import paths
from models.rarity import RARITY_PATTERN
from worldhub import catalog_source, consumer_service as hub
from worldhub.package_reader import PackageError

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "worldhub"
EXPECTED = json.loads((FIXTURES / "expected.json").read_text())


@pytest.fixture
def hub_paths(tmp_path, monkeypatch):
    """Isolate every path the consumer and catalog touch."""
    import context as context_module
    app_data = tmp_path / "app_data"
    assets = tmp_path / "assets"
    data = tmp_path / "data"
    for directory in (app_data, assets, data):
        directory.mkdir()
    state_file = app_data / "user_state.json"
    for module in (paths, context_module):
        monkeypatch.setattr(module, "APP_DATA_DIR", app_data, raising=False)
        monkeypatch.setattr(module, "ASSETS_DIR", assets, raising=False)
        monkeypatch.setattr(module, "DATA_DIR", data, raising=False)
        monkeypatch.setattr(module, "USER_STATE_FILE", state_file, raising=False)
    return tmp_path


def install(name: str):
    staged = hub.stage_zip(FIXTURES / name)
    return hub.activate(staged)


def build_context():
    import context as context_module
    return context_module.AppContext.build()


class TestInstallAndCatalog:
    def test_publication_creates_collection_characters_stickers_and_packs(self, hub_paths):
        install("valid-v1.zip")
        ctx = build_context()
        assert ctx.hub_mode is True

        collections = ctx.collections.list_all()
        assert len(collections) == 1
        assert collections[0].name == "Emberfall Collection"
        assert collections[0].id == EXPECTED["productionId"]

        characters = ctx.characters.list_by_collection(collections[0].id)
        assert len(characters) == len(EXPECTED["characterIds"])
        for character in characters:
            stickers = ctx.stickers.list_by_character(character.id)
            assert len(stickers) == 10
            assert [s.rarity for s in sorted(stickers, key=lambda s: s.number)] == list(RARITY_PATTERN)
            assert all(s.image for s in stickers), "sticker media copied into served assets"

        packs = [p for p in ctx.packs.list_all() if p.collection_id == collections[0].id]
        assert len(packs) == 2
        ember = next(p for p in packs if p.name == "Ember Pack")
        assert ember.price == 250
        assert ember.sticker_count == 5
        assert ember.distribution[0].value == "standard"
        assert ember.distribution[0].pool == collections[0].id

        legendary = next(s for s in ctx.stickers.list_by_character(characters[0].id) if s.number % 10 == 0)
        assert legendary.sound, "legendary voice line included"

    def test_pack_opening_works_from_hub_catalog(self, hub_paths):
        install("valid-v1.zip")
        ctx = build_context()
        collection = ctx.collections.list_all()[0]
        pack = [p for p in ctx.packs.list_all() if p.collection_id == collection.id][0]
        ctx.state.state.total_saved = 10_000
        result = ctx.pack_service.open_pack(pack.id)
        assert len(result.items) == pack.sticker_count
        assert all(item.sticker.id.startswith("hub:") for item in result.items)


class TestOwnershipAcrossUpdates:
    def _own_first_stickers(self, ctx):
        collection = ctx.collections.list_all()[0]
        character = ctx.characters.list_by_collection(collection.id)[0]
        stickers = sorted(ctx.stickers.list_by_character(character.id), key=lambda s: s.number)
        for sticker in stickers[:3]:
            ctx.state.add_copy(sticker.id, "normal")
        ctx.state.set_placement(stickers[0].id, "normal")
        ctx.state.save()
        return character, stickers

    def test_ownership_and_placements_survive_update_and_renames(self, hub_paths):
        install("valid-v1.zip")
        ctx = build_context()
        character, stickers = self._own_first_stickers(ctx)

        install("valid-v2.zip")
        ctx2 = build_context()

        # Identity is (character uuid, slot): renames change nothing.
        renamed = next(c for c in ctx2.characters.list_by_collection(ctx2.collections.list_all()[0].id)
                       if c.id == character.id)
        assert "Rekindled" in renamed.name
        for sticker in stickers[:3]:
            assert ctx2.state.total_owned(sticker.id) >= 1, "ownership keyed by stable id"
        assert ctx2.state.state.placements.get(stickers[0].id) == "normal"

    def test_retired_owned_stickers_keep_their_last_definition(self, hub_paths):
        install("valid-v1.zip")
        ctx = build_context()
        collection = ctx.collections.list_all()[0]
        retired_char_id = hub.character_identity(EXPECTED["retiredCharacterIds"][0])
        retired_sticker = ctx.stickers.list_by_character(retired_char_id)[0]
        ctx.state.add_copy(retired_sticker.id, "normal")
        ctx.state.save()

        install("valid-v2.zip")
        ctx2 = build_context()

        assert retired_sticker.id in ctx2.retired_sticker_ids
        kept = ctx2.stickers.get(retired_sticker.id)
        assert kept.name == retired_sticker.name
        assert ctx2.state.total_owned(retired_sticker.id) == 1, "ownership preserved"

        # Unowned stickers of the retired character are simply gone.
        active_chars = {c.id for c in ctx2.characters.list_by_collection(collection.id)
                        if c.id not in ctx2.retired_character_ids}
        assert retired_char_id not in active_chars

    def test_rollback_restores_prior_presentation(self, hub_paths):
        def names():
            ctx = build_context()
            collection = ctx.collections.list_all()[0]
            return {c.name for c in ctx.characters.list_by_collection(collection.id)}

        install("valid-v1.zip")
        v1_names = names()
        install("valid-v2.zip")
        assert any("Rekindled" in name for name in names())
        hub.rollback(EXPECTED["productionId"])
        assert names() == v1_names, "rollback restores the prior publication's presentation"


class TestSafety:
    @pytest.mark.parametrize("fixture", [
        "corrupt-checksum.zip", "unlisted-file.zip", "missing-asset.zip",
        "wrong-apptype.zip", "unsupported-protocol.zip", "traversal.zip",
    ])
    def test_bad_packages_change_neither_catalog_nor_progress(self, hub_paths, fixture):
        install("valid-v1.zip")
        ctx = build_context()
        sticker = sorted(ctx.stickers.all_ids())[0]
        sticker_obj = ctx.stickers.get(sticker)
        ctx.state.add_copy(sticker, "normal")
        ctx.state.save()

        with pytest.raises(PackageError):
            install(fixture)

        ctx2 = build_context()
        assert ctx2.stickers.all_ids() == ctx.stickers.all_ids()
        assert ctx2.state.total_owned(sticker) == 1

    def test_creator_data_untouched_by_hub_mode(self, hub_paths):
        import context as context_module
        data_dir = context_module.DATA_DIR
        (data_dir / "drafts.json").write_text(json.dumps({"drafts": [{"code": "MINE"}]}))
        install("valid-v1.zip")
        ctx = build_context()
        assert ctx.hub_mode
        assert json.loads((data_dir / "drafts.json").read_text())["drafts"][0]["code"] == "MINE"


class TestLegacyMapping:
    def test_explicit_mapping_moves_ownership_and_backs_up(self, hub_paths):
        install("valid-v1.zip")
        ctx = build_context()
        hub_sticker = sorted(ctx.stickers.all_ids())[0]
        # Simulate pre-Hub ownership under a legacy id.
        ctx.state.state.inventory[("TST_001", "normal")] = 2
        ctx.state.state.placements["TST_001"] = "normal"
        ctx.state.save()

        moved = hub.apply_legacy_sticker_mapping(ctx.state, {"TST_001": hub_sticker})
        assert moved == 1
        assert ctx.state.state.inventory.get((hub_sticker, "normal")) == 2
        assert ctx.state.state.placements.get(hub_sticker) == "normal"
        backups = list(paths.USER_STATE_FILE.parent.glob("user_state.pre-hub-mapping-*.json"))
        assert backups, "a backup of the previous state exists"

        with pytest.raises(PackageError):
            hub.apply_legacy_sticker_mapping(ctx.state, {"X": "not-hub-id"})


class TestLinkedFolder:
    def test_linked_folder_check_for_update(self, hub_paths, tmp_path):
        production_dir = tmp_path / "linked-production"
        with zipfile.ZipFile(FIXTURES / "valid-v2.zip") as archive:
            archive.extractall(production_dir / "publications" / EXPECTED["publicationV2"])
        (production_dir / "current.json").write_text(json.dumps({
            "publicationId": EXPECTED["publicationV2"],
        }))

        staged_v1 = hub.stage_zip(FIXTURES / "valid-v1.zip")
        hub.activate(staged_v1)
        # Record the linked folder by activating from it later; first preview:
        staged = hub.stage_linked_folder(production_dir)
        preview = hub.preview(staged, owned_hub_ids=set())
        assert preview.publication_id == EXPECTED["publicationV2"]
        assert preview.retired_characters
        hub.activate(staged)

        shutil.rmtree(production_dir)
        assert hub.hub_mode(), "works offline from the installed cache"
        installed = hub.installed_productions()
        assert installed[0]["publicationId"] == EXPECTED["publicationV2"]
