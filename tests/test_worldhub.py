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


class TestContractEvolution:
    """World Hub can rename recipes and revise the contract; a package that
    still speaks Package Protocol 1 has to keep installing.

    `renamed-recipes.zip` is the real single-character publication with its
    image blobs swapped for 1x1 stand-ins: contract revision 4, recipes
    portrait_3x4 / square / tile_16x9, cover role world.cover.
    """

    def test_a_revised_contract_still_installs(self, hub_paths):
        import zipfile as zf

        with zf.ZipFile(FIXTURES / "renamed-recipes.zip") as archive:
            manifest = json.loads(archive.read("manifest.json"))
            contract = json.loads(archive.read("production/contract.json"))
        # The contract was edited in the Hub four times; its *format* is
        # still 1, and that is the only thing compatibility depends on.
        assert manifest["contract"]["version"] == 4
        assert contract["contractVersion"] == 1

        install("renamed-recipes.zip")
        ctx = build_context()

        assert ctx.hub_mode is True
        collection = ctx.collections.list_all()[0]
        assert collection.name == "Hidden Village"
        characters = ctx.characters.list_by_collection(collection.id)
        assert [c.name for c in characters] == ["Ayame"]
        stickers = ctx.stickers.list_by_character(characters[0].id)
        assert len(stickers) == 10
        assert [s.rarity for s in sorted(stickers, key=lambda s: s.number)] == list(RARITY_PATTERN)

    def test_media_follows_the_recipes_the_contract_declares(self, hub_paths):
        install("renamed-recipes.zip")
        ctx = build_context()
        collection = ctx.collections.list_all()[0]
        character = ctx.characters.list_by_collection(collection.id)[0]
        stickers = ctx.stickers.list_by_character(character.id)

        # Every sticker takes the full-size art the contract names first,
        # not the thumbnail that also ships for it.
        assert all(s.image.endswith("-square.webp") for s in stickers), [
            s.image for s in stickers
        ]
        assert character.portrait_image.endswith("-portrait_3x4.webp")
        assert collection.cover_image.endswith("-tile_16x9.webp")
        for relative in [s.image for s in stickers] + [
            character.portrait_image, collection.cover_image
        ]:
            assert (paths.ASSETS_DIR / relative).is_file(), relative

    def test_recipe_preference_is_read_from_the_package_not_hardcoded(self, hub_paths):
        staged = hub.stage_zip(FIXTURES / "renamed-recipes.zip")
        try:
            package = staged.package
            assert package.recipes_for("stickers") == ["square", "thumbnail_square"]
            assert package.recipes_for("char_portrait") == ["portrait_3x4", "thumbnail_square"]
            assert package.recipes_for("collection_cover") == ["tile_16x9"]
            assert package.recipes_for("pack_image") == ["tile_16x9"]
            # Nested per-item asset fields are declared too.
            assert package.recipes_for("sticker_sound") == []
            assert package.recipes_for("nonexistent_set") == []
        finally:
            staged.cleanup()

    def test_the_older_publication_still_installs_unchanged(self, hub_paths):
        """The recipes the previous contract named still resolve."""
        install("valid-v1.zip")
        ctx = build_context()
        collection = ctx.collections.list_all()[0]
        character = ctx.characters.list_by_collection(collection.id)[0]
        sticker = ctx.stickers.list_by_character(character.id)[0]
        assert "-card_3x4." in sticker.image
        assert "-landscape_16x9." in collection.cover_image

    def test_a_package_the_app_cannot_read_is_still_refused(self, hub_paths, tmp_path):
        """Loosening the version gate must not loosen the format gate."""
        import zipfile as zf

        broken = tmp_path / "bad-contract-format.zip"
        with zf.ZipFile(FIXTURES / "renamed-recipes.zip") as source:
            payloads = {name: source.read(name) for name in source.namelist()}
        contract = json.loads(payloads["production/contract.json"])
        contract["contractVersion"] = 2  # a format this app does not know
        payloads["production/contract.json"] = json.dumps(contract).encode()
        checks = {
            name: __import__("hashlib").sha256(data).hexdigest()
            for name, data in sorted(payloads.items()) if name != "checksums.json"
        }
        payloads["checksums.json"] = json.dumps(checks).encode()
        with zf.ZipFile(broken, "w") as out:
            for name, data in sorted(payloads.items()):
                out.writestr(name, data)

        with pytest.raises(PackageError, match="contract format"):
            hub.activate(hub.stage_zip(broken))
        assert not hub.hub_mode()


class TestCharacterArt:
    """The contract asks for a 16:9 tile and a 9:16 full body per character,
    and an installed production outranks any local file.

    `character-art.zip` is the same publication republished against the
    current contract: char_tile + char_full_body, no portrait.
    """

    def test_hub_tile_and_full_body_reach_the_catalog(self, hub_paths):
        install("character-art.zip")
        ctx = build_context()
        character = ctx.characters.list_all()[0]

        assert character.tile_image.endswith("-tile_16x9.webp")
        assert character.full_body_image.endswith("-full_body_9x16.webp")
        for relative in (character.tile_image, character.full_body_image):
            assert (paths.ASSETS_DIR / relative).is_file(), relative

    def test_sets_are_found_by_role_not_by_name(self, hub_paths):
        staged = hub.stage_zip(FIXTURES / "character-art.zip")
        try:
            package = staged.package
            assert package.set_for_role("character.tile") == "char_tile"
            assert package.set_for_role("character.full_body") == "char_full_body"
            assert package.set_for_role("character.collectible") == "stickers"
            assert package.set_for_role("world.cover") == "collection_cover"
            assert package.set_for_role("character.portrait") is None
            # First match wins, so a fallback chain can be expressed in one call.
            assert package.set_for_role("character.portrait", "character.tile") == "char_tile"
            assert package.recipes_for("char_full_body") == [
                "full_body_9x16", "thumbnail_square"
            ]
        finally:
            staged.cleanup()

    def test_an_older_publication_falls_back_to_its_portrait(self, hub_paths):
        """Publications made before the tile/full-body split still show art."""
        install("renamed-recipes.zip")
        ctx = build_context()
        character = ctx.characters.list_all()[0]

        assert character.portrait_image.endswith("-portrait_3x4.webp")
        assert character.tile_image == character.portrait_image
        assert character.full_body_image == character.portrait_image

    def test_the_hub_wins_over_a_local_file_of_the_same_name(self, hub_paths):
        from components.character_tiles import full_body_art, tile_art

        install("character-art.zip")
        ctx = build_context()
        character = ctx.characters.list_all()[0]

        # Plant local convention files for the very same character.
        portraits = paths.ASSETS_DIR / "portraits"
        portraits.mkdir(parents=True, exist_ok=True)
        (portraits / f"{character.id}_tile.png").write_bytes(b"local")
        (portraits / f"{character.id}_card.png").write_bytes(b"local")

        assert "worldhub/" in tile_art(character)
        assert "worldhub/" in full_body_art(character)

    def test_without_a_production_the_local_files_are_used(self, hub_paths):
        from components.character_tiles import full_body_art, tile_art
        from models.catalog import Character

        portraits = paths.ASSETS_DIR / "portraits"
        portraits.mkdir(parents=True, exist_ok=True)
        (portraits / "TST_C01_tile.png").write_bytes(b"local")
        (portraits / "TST_C01_card.png").write_bytes(b"local")
        local = Character(id="TST_C01", collection_id="TST", name="Char 1")

        assert tile_art(local) == "/portraits/TST_C01_tile.png"
        assert full_body_art(local) == "/portraits/TST_C01_card.png"
        assert tile_art(Character(id="NOPE", collection_id="TST", name="?")) is None

    def test_the_shipped_contract_asks_for_the_art_the_app_renders(self):
        contract = json.loads(
            (Path(__file__).resolve().parent.parent / "worldhub"
             / "application-contract.json").read_text()
        )
        sets = {
            record["id"]: record
            for selection in contract["entitySelections"]
            for record in selection["assetSets"]
        }
        assert "char_portrait" not in sets
        assert sets["char_tile"]["roles"] == ["character.tile"]
        assert sets["char_tile"]["recipes"][0] == "tile_16x9"
        assert sets["char_full_body"]["roles"] == ["character.full_body"]
        assert sets["char_full_body"]["recipes"][0] == "full_body_9x16"
        assert sets["stickers"]["recipes"][0] == "square"
        # Every recipe the app actually renders is required of a publication.
        assert set(contract["requiredRecipes"]) == {
            "square", "thumbnail_square", "tile_16x9", "full_body_9x16",
        }


class TestOneCopyPerCollection:
    """World Hub can republish a collection from a brand-new production.
    The album must end up with one copy of it, not two.

    `republished.zip` is `character-art.zip` under a different production
    and publication id — same world, same character, same sticker ids.
    """

    def test_republishing_from_a_new_production_replaces_the_old_install(self, hub_paths):
        install("character-art.zip")
        first = build_context()
        collection = first.collections.list_all()[0]
        character = first.characters.list_all()[0]
        sticker = first.stickers.list_by_character(character.id)[0]
        first.state.add_copy(sticker.id, "normal", 2)
        first.state.set_placement(sticker.id, "normal")
        first.state.save()

        result = install("republished.zip")

        assert result["replaced"] == [collection.id]
        assert len(hub.installed_productions()) == 1

        ctx = build_context()
        assert len(ctx.collections.list_all()) == 1
        assert len(ctx.characters.list_all()) == 1
        # The album's own invariant: ten slots per character, not twenty.
        assert len(ctx.stickers.list_by_character(character.id)) == 10
        assert len(ctx.stickers.all_ids()) == 10
        # Ownership is keyed by the character uuid, so it rides across.
        assert ctx.state.total_owned(sticker.id) == 2
        assert ctx.state.state.placements.get(sticker.id) == "normal"

    def test_the_replaced_production_leaves_nothing_behind(self, hub_paths):
        install("character-art.zip")
        old = hub.installed_productions()[0]
        old_media = paths.ASSETS_DIR / "worldhub" / old["publicationId"]
        assert old_media.is_dir()

        install("republished.zip")

        assert not hub.production_dir(old["productionId"]).exists()
        assert not old_media.exists(), "copied media went with it"
        remaining = sorted(p.name for p in (paths.ASSETS_DIR / "worldhub").iterdir())
        assert remaining == [hub.installed_productions()[0]["publicationId"]]

    def test_a_different_collection_still_installs_alongside(self, hub_paths):
        """Replacement is per collection, not a one-publication-at-a-time app."""
        install("character-art.zip")
        install("valid-v1.zip")

        ctx = build_context()
        assert len(hub.installed_productions()) == 2
        assert len(ctx.collections.list_all()) == 2
        names = {c.name for c in ctx.collections.list_all()}
        assert names == {"Hidden Village", "Emberfall Collection"}

    def test_reinstalling_the_same_publication_changes_nothing(self, hub_paths):
        def pointers():
            return [
                (i["productionId"], i["publicationId"], i["previousPublicationId"])
                for i in hub.installed_productions()
            ]

        install("character-art.zip")
        before = pointers()

        result = install("character-art.zip")

        assert result["replaced"] == []
        assert pointers() == before
        assert len(build_context().stickers.all_ids()) == 10

    def test_the_preview_names_the_collection_it_will_replace(self, hub_paths):
        install("character-art.zip")
        staged = hub.stage_zip(FIXTURES / "republished.zip")
        try:
            preview = hub.preview(staged)
            assert preview.replaces == ["StickerAlbum"]
        finally:
            staged.cleanup()

        fresh = hub.stage_zip(FIXTURES / "valid-v1.zip")
        try:
            assert hub.preview(fresh).replaces == []
        finally:
            fresh.cleanup()


class TestPublicationRetention:
    def test_only_the_active_and_previous_publications_are_kept(self, hub_paths):
        install("valid-v1.zip")
        install("valid-v2.zip")
        install("valid-v1.zip")  # a third publish of the same production

        base = hub.production_dir(EXPECTED["productionId"])
        kept = {entry.name for entry in (base / "publications").iterdir()}
        pointer = hub.read_current_pointer(base)

        assert kept == {pointer["publicationId"], pointer["previousPublicationId"]}
        media = {entry.name for entry in (paths.ASSETS_DIR / "worldhub").iterdir()}
        assert media == kept, "media follows the publications that are kept"

    def test_rollback_still_works_after_pruning(self, hub_paths):
        install("valid-v1.zip")
        v1_characters = {c.name for c in build_context().characters.list_all()}
        install("valid-v2.zip")
        assert {c.name for c in build_context().characters.list_all()} != v1_characters

        hub.rollback(EXPECTED["productionId"])

        assert {c.name for c in build_context().characters.list_all()} == v1_characters

    def test_uninstall_removes_the_copied_media_too(self, hub_paths):
        install("valid-v1.zip")
        publication = hub.installed_productions()[0]["publicationId"]
        assert (paths.ASSETS_DIR / "worldhub" / publication).is_dir()

        hub.uninstall(EXPECTED["productionId"])

        assert not (paths.ASSETS_DIR / "worldhub" / publication).exists()
        assert not hub.hub_mode()
