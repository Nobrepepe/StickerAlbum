"""Creator screen: build new collections in-app.

Drafts (stored in data/drafts.json) are only visible here. A draft becomes a
published collection — visible in Collections/Home/Shop pools — only when it
is complete: a name, 10 named characters, 10 named stickers each. Rarities
and sticker numbers follow the fixed 3/3/2/1/1 slot pattern automatically.
"""

import flet as ft

from components.empty_state import empty_state
from components.assets import character_tile_image, resolve_image
from components.paper import (
    PAPER_SHADOW, ink_button, outline_button, page_caption, paper_label,
    paper_progress, tool_button,
)
from components.placeholders import cover_band, sticker_art
from components.theme import (
    CARD_BG, CARD_BORDER, DISPLAY_FONT, INK, INK_SOFT, META_FONT, STAMP_RED,
)
from models.catalog import Sticker
from models.draft import SLOTS_PER_CHARACTER, DraftCollection
from models.rarity import RARITIES, RARITY_LABELS, RARITY_PAPER, slot_rarity
from repositories.errors import AppError
from services.creator_service import character_id, sticker_id, sticker_number
from views.errors_ui import show_error, show_info

_TOTAL_STICKERS = 10 * SLOTS_PER_CHARACTER

_THEME_COLORS = {
    "Purple": "#7c4dff",
    "Cyan": "#00bcd4",
    "Green": "#4caf50",
    "Amber": "#ffb300",
    "Red": "#f44336",
    "Pink": "#ec407a",
    "Indigo": "#5c6bc0",
    "Teal": "#26a69a",
}

_CARD_BG = CARD_BG
_BORDER = ft.border.all(1, CARD_BORDER)

# Sticker slots share the artwork's 3:4 ratio, so imported art fills the tile
# without being cropped.
_TILE_W, _TILE_H = 147.0, 196.0
_TILE_RADIUS = 0


def _slot_border_color(rarity: str) -> str:
    """A slot's rarity is carried by its border color alone."""
    return RARITY_PAPER.get(rarity, ("#ffffff", "#c8bda6"))[1]


def _art_scrim() -> ft.LinearGradient:
    """Darkens the top and bottom of a slot so the number, icons, and name
    stay readable over imported artwork, leaving the middle mostly clear."""
    return ft.LinearGradient(
        begin=ft.alignment.top_center,
        end=ft.alignment.bottom_center,
        colors=[ft.Colors.with_opacity(o, "#0d0d13")
                for o in (0.85, 0.3, 0.55, 0.9)],
        stops=[0.0, 0.32, 0.62, 1.0],
    )


# Keeps a slot's name crisp over the brightest artwork without dimming it.
_NAME_ON_ART = ft.TextStyle(
    shadow=ft.BoxShadow(blur_radius=4, color=ft.Colors.with_opacity(0.9, "#000000")),
)


def _draft_sticker(draft: DraftCollection, char_index: int, position: int) -> Sticker:
    s = draft.characters[char_index - 1].stickers[position - 1]
    return Sticker(
        id=sticker_id(draft.id, char_index, position),
        collection_id=draft.id,
        character_id=character_id(draft.id, char_index),
        number=sticker_number(char_index, position),
        name=s.name or f"Sticker #{position}",
        rarity=slot_rarity(position),
        image=s.image,
        flavor_text=s.flavor_text,
    )


def build_creator(page: ft.Page, ctx, nav,
                  live_collection_id: str | None = None) -> ft.Control:
    """The Creator. With live_collection_id set, the editor opens in
    hot-edit mode: it edits the PUBLISHED collection in place (names,
    images, sounds, flavor) — progress is kept, structure is fixed."""
    creator = ctx.creator
    root = ft.Container(expand=True)
    state: dict = {"draft": None, "char": 1, "live": False, "section": "stickers"}
    pending: dict = {}

    def persist_draft() -> bool:
        """Commit the working object: drafts go to drafts.json, live
        collections go straight back onto the catalog."""
        if state["live"]:
            try:
                creator.apply_live_edits(state["draft"])
            except AppError as exc:
                show_error(page, str(exc))
                return False
        else:
            creator.save(state["draft"])
        return True

    # One picker for every upload; replace any picker left by a previous
    # build so page.overlay doesn't accumulate them.
    def on_pick_result(e: ft.FilePickerResultEvent):
        if not e.files:
            return  # user cancelled the native dialog
        path = e.files[0].path
        if not path:
            show_error(page, "Image import is only available in the desktop app.")
            return
        try:
            if pending["kind"] == "pack":
                rel = creator.attach_pack_image(
                    state["draft"].id, pending["pack_id"], path)
            elif pending["kind"] == "sound":
                rel = creator.attach_sound(
                    state["draft"], path,
                    pending["char_index"], pending["position"],
                    persist=not state["live"],
                )
            else:
                rel = creator.attach_image(
                    state["draft"], pending["kind"], path,
                    pending.get("char_index"), pending.get("position"),
                    persist=not state["live"],
                )
            if state["live"]:
                creator.apply_live_edits(state["draft"])
        except AppError as exc:
            show_error(page, str(exc))
            return
        after = pending.get("after")
        if after:
            after(rel)
        else:
            render()
        show_info(page, "Sound imported." if pending["kind"] == "sound"
                  else "Image imported.")

    picker = ft.FilePicker(on_result=on_pick_result)
    page.overlay[:] = [c for c in page.overlay if not isinstance(c, ft.FilePicker)]
    page.overlay.append(picker)

    def pick_image(kind: str, char_index: int | None = None,
                   position: int | None = None, after=None, pack_id: str | None = None):
        pending.clear()
        pending.update(kind=kind, char_index=char_index, position=position,
                       after=after, pack_id=pack_id)
        if kind == "sound":
            picker.pick_files(
                dialog_title="Choose a sound",
                allow_multiple=False,
                allowed_extensions=["mp3", "wav", "ogg", "m4a"],
            )
        else:
            picker.pick_files(
                dialog_title="Choose an image",
                allow_multiple=False,
                allowed_extensions=["png", "jpg", "jpeg", "webp"],
            )

    # ---- publishing -------------------------------------------------------

    def publish(draft: DraftCollection):
        dialog = ft.AlertDialog(
            modal=True,
            title=ft.Text(f"Publish {draft.name}?"),
            content=ft.Text(
                f"'{draft.name}' ({draft.id}) will appear in Collections and its "
                "100 stickers become collectible. After publishing, open its "
                "Creator hot-edit screen to add packs and make them obtainable.",
                size=14,
            ),
        )

        def do_publish(e):
            page.close(dialog)
            try:
                creator.publish(draft.id)
            except AppError as exc:
                show_error(page, str(exc))
                return
            state["draft"] = None
            nav.reload_catalog()
            show_info(page, f"{draft.name} published! It's now in Collections.")
            nav.go_collections()

        dialog.actions = [
            outline_button("CANCEL", lambda e: page.close(dialog)),
            ink_button("PUBLISH", do_publish, icon=ft.Icons.ROCKET_LAUNCH),
        ]
        page.open(dialog)

    # ---- new collection / edit info dialog ---------------------------------

    def collection_dialog(draft: DraftCollection | None):
        is_new = draft is None
        code_field = ft.TextField(
            label="Three-letter code",
            value="" if is_new else draft.id,
            max_length=3,
            width=180,
            capitalization=ft.TextCapitalization.CHARACTERS,
            input_filter=ft.InputFilter(regex_string=r"[A-Za-z]"),
            disabled=not is_new,
            helper_text="Unique, e.g. HGT" if is_new else "Fixed after creation",
        )
        name_field = ft.TextField(label="Collection name",
                                  value="" if is_new else draft.name)
        desc_field = ft.TextField(label="Description", multiline=True, min_lines=2,
                                  max_lines=3, value="" if is_new else draft.description)
        color_field = ft.Dropdown(
            label="Theme color",
            options=[ft.dropdown.Option(key=hexv, text=name)
                     for name, hexv in _THEME_COLORS.items()],
            value=(None if is_new else draft.theme_color) or _THEME_COLORS["Purple"],
            width=220,
        )
        error_text = ft.Text("", color="#e57373", size=12, visible=False)
        dialog = ft.AlertDialog(
            modal=True,
            title=ft.Text("New collection" if is_new else "Edit collection"),
            content=ft.Column(
                [code_field, name_field, desc_field, color_field, error_text],
                tight=True, spacing=14, width=380,
            ),
        )

        def fail(msg: str):
            error_text.value = msg
            error_text.visible = True
            page.update()

        def save(e):
            name = name_field.value.strip()
            if not name:
                fail("The collection needs a name.")
                return
            if is_new:
                try:
                    new_draft = creator.create_collection(
                        code_field.value, name, desc_field.value, color_field.value
                    )
                except AppError as exc:
                    fail(str(exc))
                    return
                page.close(dialog)
                open_editor(new_draft)
            else:
                draft.name = name
                draft.description = desc_field.value.strip()
                draft.theme_color = color_field.value
                if not persist_draft():
                    return
                page.close(dialog)
                render()

        dialog.actions = [
            outline_button("CANCEL", lambda e: page.close(dialog)),
            ink_button("CREATE DRAFT" if is_new else "SAVE", save),
        ]
        page.open(dialog)

    # ---- draft list ---------------------------------------------------------

    def delete_draft(draft: DraftCollection):
        dialog = ft.AlertDialog(
            modal=True,
            title=ft.Text(f"Delete draft {draft.name or draft.id}?"),
            content=ft.Text(
                "The draft and its progress are removed. Imported images stay "
                "in the assets folder.", size=14,
            ),
        )

        def do_delete(e):
            creator.delete_draft(draft.id)
            page.close(dialog)
            render()

        dialog.actions = [
            outline_button("CANCEL", lambda e: page.close(dialog)),
            ink_button("DELETE DRAFT", do_delete, icon=ft.Icons.DELETE_OUTLINE),
        ]
        page.open(dialog)

    def draft_card(draft: DraftCollection) -> ft.Control:
        chars_done, chars_total = creator.collection_progress(draft)
        stickers_done = sum(creator.character_progress(c)[0] for c in draft.characters)
        complete = creator.collection_complete(draft)
        total = _TOTAL_STICKERS
        return ft.Container(
            width=330, bgcolor=_CARD_BG, border_radius=0, border=_BORDER,
            padding=10, shadow=PAPER_SHADOW,
            clip_behavior=ft.ClipBehavior.ANTI_ALIAS,
            content=ft.Column([
                cover_band(draft.cover_image, draft.theme_color, height=70),
                ft.Container(padding=16, content=ft.Column([
                    ft.Row([
                        ft.Text(draft.name or "(unnamed)", size=17,
                                font_family=DISPLAY_FONT,
                                weight=ft.FontWeight.W_700, color=INK, expand=True,
                                max_lines=1, overflow=ft.TextOverflow.ELLIPSIS),
                        ft.Container(
                            content=ft.Text(draft.id, size=11, font_family=META_FONT),
                            border=ft.border.all(1, "#2f261859"), border_radius=0,
                            padding=ft.padding.symmetric(horizontal=8, vertical=2),
                        ),
                    ]),
                    ft.Text(
                        f"{chars_done} / {chars_total} characters · "
                        f"{stickers_done} / {total} stickers named",
                        size=12, font_family=META_FONT, color=INK_SOFT,
                    ),
                    paper_progress(stickers_done / total, width=278),
                    ft.Row([
                        outline_button("CONTINUE",
                                       lambda e, d=draft: open_editor(d),
                                       icon=ft.Icons.EDIT),
                        ink_button(
                            "PUBLISH",
                            lambda e, d=draft: publish(d),
                            icon=ft.Icons.ROCKET_LAUNCH,
                            disabled=not complete,
                            tooltip=None if complete else
                            "Every character needs a name and 10 named stickers"
                        ),
                        tool_button("rm", lambda e, d=draft: delete_draft(d),
                                    "Delete draft"),
                    ], spacing=8),
                ], spacing=10)),
            ], spacing=0),
        )

    # ---- catalog backup / restore / reset ----------------------------------

    def on_catalog_save_result(e: ft.FilePickerResultEvent):
        if not e.path:
            return
        try:
            ctx.backup.export_catalog(e.path)
        except AppError as exc:
            show_error(page, str(exc))
            return
        show_info(page, f"Catalog backed up to {e.path}")

    def on_catalog_open_result(e: ft.FilePickerResultEvent):
        if not e.files:
            return
        path = e.files[0].path
        if not path:
            show_error(page, "Restore is only available in the desktop app.")
            return
        dialog = ft.AlertDialog(
            modal=True,
            title=ft.Text("Restore catalog from backup?"),
            content=ft.Text(
                "This replaces ALL current collections, characters, stickers, "
                "packs, drafts, and restores their embedded artwork and media "
                "with the backup's contents.", size=14,
            ),
        )

        def do_restore(ev):
            page.close(dialog)
            try:
                ctx.backup.import_catalog(path)
            except AppError as exc:
                show_error(page, str(exc))
                return
            nav.reload_catalog()
            show_info(page, "Catalog restored.")
            nav.go_creator()

        dialog.actions = [
            outline_button("CANCEL", lambda ev: page.close(dialog)),
            ink_button("RESTORE", do_restore, icon=ft.Icons.RESTORE),
        ]
        page.open(dialog)

    catalog_save_picker = ft.FilePicker(on_result=on_catalog_save_result)
    catalog_open_picker = ft.FilePicker(on_result=on_catalog_open_result)
    page.overlay.extend([catalog_save_picker, catalog_open_picker])

    def backup_catalog(e):
        catalog_save_picker.save_file(
            dialog_title="Save catalog backup",
            file_name="album-catalog-backup.json",
            allowed_extensions=["json"],
        )

    def restore_catalog(e):
        catalog_open_picker.pick_files(
            dialog_title="Choose a catalog backup",
            allow_multiple=False,
            allowed_extensions=["json"],
        )

    def reset_catalog(e):
        dialog = ft.AlertDialog(
            modal=True,
            title=ft.Text("Delete ALL collections?"),
            content=ft.Text(
                "Every collection, character, and sticker is removed — drafts "
                "too. Your playthrough progress file is kept but will point at "
                "stickers that no longer exist. Packs in data/packs.json are "
                "not touched; remove entries for deleted collections by hand. "
                "Consider a catalog backup first.",
                size=14,
            ),
        )

        def do_reset(ev):
            page.close(dialog)
            try:
                ctx.backup.reset_catalog()
            except AppError as exc:
                show_error(page, str(exc))
                return
            nav.reload_catalog()
            show_info(page, "Catalog reset: all collections deleted.")
            nav.go_creator()

        dialog.actions = [
            outline_button("CANCEL", lambda ev: page.close(dialog)),
            ink_button("DELETE EVERYTHING", do_reset,
                       icon=ft.Icons.DELETE_FOREVER, bgcolor=STAMP_RED),
        ]
        page.open(dialog)

    def render_list():
        drafts = ctx.drafts.list_all()
        body: ft.Control = (
            ft.Row([draft_card(d) for d in drafts], wrap=True, spacing=16, run_spacing=16)
            if drafts else
            empty_state(ft.Icons.DESIGN_SERVICES,
                        "No drafts yet",
                        "Create a collection and fill in its 10 characters at your pace.")
        )
        root.content = ft.Column([
            page_caption("live edit · changes publish immediately"),
            ft.Row([
                ft.Container(expand=True),
                ink_button("NEW COLLECTION",
                           lambda e: collection_dialog(None), icon=ft.Icons.ADD),
            ]),
            ft.Text(
                "Drafts live only here until they're complete: 10 characters, "
                "each with 10 named stickers (3 common, 3 uncommon, 2 rare, "
                "1 epic, and 1 legendary).",
                size=13, font_family=META_FONT, color=INK_SOFT,
            ),
            body,
            ft.Container(
                padding=ft.padding.only(top=8),
                content=ft.Column([
                    ft.Text("CATALOG DATA", size=14, font_family=DISPLAY_FONT,
                            weight=ft.FontWeight.W_700, color=INK),
                    ft.Text(
                        "Collections, characters, stickers, packs, drafts, and "
                        "their artwork/masks (not your playthrough progress).",
                        size=12, font_family=META_FONT, color=INK_SOFT,
                    ),
                    ft.Row([
                        ink_button("BACKUP CATALOG…", backup_catalog,
                                   icon=ft.Icons.UPLOAD),
                        outline_button("RESTORE BACKUP…", restore_catalog,
                                       icon=ft.Icons.DOWNLOAD),
                        outline_button("RESET CATALOG…", reset_catalog,
                                       icon=ft.Icons.DELETE_FOREVER,
                                       color=STAMP_RED),
                    ], wrap=True, spacing=12),
                ], spacing=8),
            ),
        ], spacing=18, scroll=ft.ScrollMode.AUTO, expand=True,
           alignment=ft.MainAxisAlignment.START)
        page.update()

    # ---- sticker dialog ------------------------------------------------------

    def sticker_dialog(draft: DraftCollection, char_index: int, position: int):
        s = draft.characters[char_index - 1].stickers[position - 1]
        rarity = slot_rarity(position)
        name_field = ft.TextField(label="Sticker name", value=s.name)
        flavor_field = ft.TextField(label="Flavor text", value=s.flavor_text,
                                    multiline=True, min_lines=2, max_lines=3)
        preview = ft.Container(
            content=sticker_art(_draft_sticker(draft, char_index, position), 200, 200),
            alignment=ft.alignment.center,
        )
        sound_label = ft.Text(
            f"🔊 {s.sound.split('/')[-1]}" if s.sound else "",
            size=11, color=INK_SOFT, font_family=META_FONT, visible=bool(s.sound),
            text_align=ft.TextAlign.CENTER,
        )
        # Imports commit as soon as they're picked, so a cancelled dialog
        # still has to refresh the grid when art or a sound was attached.
        touched = {"assets": False, "saved": False}
        dialog = ft.AlertDialog(
            # Not modal: tapping outside dismisses and drops the text edits,
            # exactly like Cancel.
            modal=False,
            on_dismiss=lambda e: (
                render() if touched["assets"] and not touched["saved"] else None
            ),
            title=ft.Text(f"Sticker #{sticker_number(char_index, position):02d}"),
            content=ft.Column([
                preview,
                ft.Row([paper_label(RARITY_LABELS.get(rarity, rarity).upper(),
                                    rarity),
                        ft.Text(sticker_id(draft.id, char_index, position),
                                size=12, color=INK_SOFT, font_family=META_FONT)],
                       alignment=ft.MainAxisAlignment.CENTER, spacing=10),
                name_field,
                flavor_field,
                ft.Row([
                    outline_button(
                        "IMAGE…",
                        lambda e: pick_image(
                            "sticker", char_index, position, after=refresh_preview),
                        icon=ft.Icons.IMAGE,
                    ),
                    outline_button(
                        "SOUND…",
                        lambda e: pick_image(
                            "sound", char_index, position, after=refresh_sound),
                        icon=ft.Icons.MUSIC_NOTE,
                        tooltip="Optional voice line for the flavor text",
                    ),
                ], spacing=8, alignment=ft.MainAxisAlignment.CENTER),
                sound_label,
            ], tight=True, spacing=12, width=340),
        )

        def refresh_preview(rel: str):
            touched["assets"] = True
            preview.content = sticker_art(
                _draft_sticker(draft, char_index, position), 200, 200)
            page.update()

        def refresh_sound(rel: str):
            touched["assets"] = True
            sound_label.value = f"🔊 {rel.split('/')[-1]}"
            sound_label.visible = True
            page.update()

        def save(e):
            s.name = name_field.value.strip()
            s.flavor_text = flavor_field.value.strip()
            if not persist_draft():
                return  # live edit rejected (e.g. blank name); keep the dialog
            touched["saved"] = True  # the render below covers on_dismiss
            page.close(dialog)
            render()

        dialog.actions = [
            outline_button("CANCEL", lambda e: page.close(dialog)),
            ink_button("SAVE", save),
        ]
        page.open(dialog)

    # ---- editor --------------------------------------------------------------

    def open_editor(draft: DraftCollection, char_index: int = 1):
        state["draft"] = draft
        state["char"] = char_index
        state["section"] = "stickers"
        render()

    # ---- collection pack editor -------------------------------------------

    def pack_dialog(draft: DraftCollection, pack=None):
        is_new = pack is None
        counts = {rarity: 0 for rarity in RARITIES}
        if pack:
            for dist in pack.distribution:
                if dist.pool == draft.id and dist.value in counts:
                    counts[dist.value] += dist.quantity
        id_field = ft.TextField(label="Pack ID", value="" if is_new else pack.id,
                                disabled=not is_new, capitalization=ft.TextCapitalization.CHARACTERS)
        name_field = ft.TextField(label="Pack name", value="" if is_new else pack.name)
        desc_field = ft.TextField(label="Description", multiline=True, min_lines=2,
                                  value="" if is_new else pack.description)
        price_field = ft.TextField(label="Price (cents)", value="0" if is_new else str(pack.price),
                                   keyboard_type=ft.KeyboardType.NUMBER, width=150)
        foil_field = ft.TextField(label="Foil chance (0–1)",
                                  value="0" if is_new else str(pack.foil_rate), width=170)
        quantity_fields = {
            rarity: ft.TextField(
                label=RARITY_LABELS[rarity], value=str(counts[rarity]), width=112,
                keyboard_type=ft.KeyboardType.NUMBER,
            ) for rarity in RARITIES
        }
        error_text = ft.Text("", color="#e57373", size=12, visible=False)
        dialog = ft.AlertDialog(
            modal=True, title=ft.Text("New pack" if is_new else f"Edit {pack.name}"),
            content=ft.Column([
                id_field, name_field, desc_field,
                ft.Row([price_field, foil_field], spacing=12),
                ft.Text("STICKERS PER PACK", size=11, font_family=DISPLAY_FONT,
                        weight=ft.FontWeight.W_700, color=INK_SOFT),
                ft.Row(list(quantity_fields.values()), wrap=True, spacing=8, run_spacing=8),
                ft.Text("All draws are limited to this collection. Cross-collection "
                        "packs stay managed outside Creator.", size=11,
                        font_family=META_FONT, color=INK_SOFT),
                error_text,
            ], tight=True, spacing=12, width=600),
        )

        def save_pack(e):
            try:
                saved = creator.save_collection_pack(
                    draft.id, id_field.value, name_field.value, desc_field.value,
                    price_field.value, foil_field.value,
                    {rarity: field.value for rarity, field in quantity_fields.items()},
                    image=None if is_new else pack.image,
                )
            except AppError as exc:
                error_text.value = str(exc)
                error_text.visible = True
                page.update()
                return
            page.close(dialog)
            nav.reload_catalog()
            # reload_catalog replaces ctx, but this view intentionally keeps
            # its CreatorService; the next save still targets the same files.
            show_info(page, f"{saved.name} saved.")
            render()

        dialog.actions = [
            outline_button("CANCEL", lambda e: page.close(dialog)),
            ink_button("SAVE PACK", save_pack),
        ]
        page.open(dialog)

    def delete_pack(draft: DraftCollection, pack):
        dialog = ft.AlertDialog(
            modal=True, title=ft.Text(f"Delete {pack.name}?"),
            content=ft.Text("The pack will disappear from the Shop."),
        )
        def confirm(e):
            creator.delete_collection_pack(draft.id, pack.id)
            page.close(dialog)
            nav.reload_catalog()
            render()
        dialog.actions = [
            outline_button("CANCEL", lambda e: page.close(dialog)),
            ink_button("DELETE PACK", confirm, icon=ft.Icons.DELETE_OUTLINE),
        ]
        page.open(dialog)

    def pack_panel(draft: DraftCollection) -> ft.Control:
        packs = creator.list_collection_packs(draft.id)
        cards = []
        for pack in packs:
            art = resolve_image(pack.image)
            cards.append(ft.Container(
                width=300, bgcolor=CARD_BG, border=_BORDER, padding=12,
                shadow=PAPER_SHADOW,
                content=ft.Column([
                    ft.Container(height=105, image=ft.DecorationImage(
                        src=art, fit=ft.ImageFit.COVER) if art else None,
                        bgcolor="#e5dacb", alignment=ft.alignment.center,
                        content=None if art else ft.Icon(ft.Icons.INVENTORY_2_OUTLINED,
                                                        color=INK_SOFT, size=36)),
                    ft.Text(pack.name, size=17, font_family=DISPLAY_FONT,
                            weight=ft.FontWeight.W_700, color=INK),
                    ft.Text(f"{pack.id} · {pack.sticker_count} stickers · "
                            f"{pack.price} cents · {pack.foil_rate:g} foil chance",
                            size=11, font_family=META_FONT, color=INK_SOFT),
                    ft.Row([
                        outline_button("EDIT", lambda e, p=pack: pack_dialog(draft, p),
                                       icon=ft.Icons.EDIT),
                        outline_button("IMAGE…", lambda e, p=pack: pick_image(
                            "pack", after=lambda rel: render(), pack_id=p.id),
                                       icon=ft.Icons.IMAGE),
                        tool_button("rm", lambda e, p=pack: delete_pack(draft, p),
                                    "Delete pack"),
                    ], spacing=7),
                ], spacing=9),
            ))
        body = (ft.Row(cards, wrap=True, spacing=14, run_spacing=14)
                if cards else empty_state(ft.Icons.INVENTORY_2_OUTLINED,
                    "No packs for this collection",
                    "Create a pack, import its image, and choose its rarity contents."))
        return ft.Container(
            bgcolor=CARD_BG, padding=16, shadow=PAPER_SHADOW, expand=True,
            content=ft.Column([
                ft.Row([
                    ft.Column([
                        ft.Text("COLLECTION PACKS", size=18, font_family=DISPLAY_FONT,
                                weight=ft.FontWeight.W_800, color=INK),
                        ft.Text("Only packs containing this collection are shown here.",
                                size=12, font_family=META_FONT, color=INK_SOFT),
                    ], spacing=3, expand=True),
                    ink_button("NEW PACK", lambda e: pack_dialog(draft), icon=ft.Icons.ADD),
                ]),
                body,
            ], spacing=16, scroll=ft.ScrollMode.AUTO),
        )

    def render_editor():
        draft: DraftCollection = state["draft"]
        theme = draft.theme_color or "#7c4dff"
        ci = state["char"]
        character = draft.characters[ci - 1]

        sidebar = ft.Column(spacing=4, scroll=ft.ScrollMode.AUTO, expand=True,
        alignment=ft.MainAxisAlignment.START)
        publish_button = ink_button(
            "PUBLISH", lambda e: publish(draft), icon=ft.Icons.ROCKET_LAUNCH
        )
        progress_text = ft.Text(size=12, color=INK_SOFT, font_family=META_FONT)

        def sidebar_tile(i: int) -> ft.Control:
            c = draft.characters[i - 1]
            done, total = creator.character_progress(c)
            complete = creator.character_complete(c)
            selected = i == state["char"]
            tile_src = character_tile_image(character_id(draft.id, i))
            thumb = ft.Container(
                width=52, height=30, border_radius=0,
                clip_behavior=ft.ClipBehavior.ANTI_ALIAS,
                image=ft.DecorationImage(src=tile_src, fit=ft.ImageFit.COVER)
                if tile_src else None,
                gradient=None if tile_src else ft.LinearGradient(
                    begin=ft.alignment.top_left, end=ft.alignment.bottom_right,
                    colors=[ft.Colors.with_opacity(0.45, theme), CARD_BG],
                ),
            )
            return ft.Container(
                width=214,
                bgcolor="#ebe2d6" if selected else CARD_BG,
                border=ft.border.all(1, CARD_BORDER),
                border_radius=0,
                padding=ft.padding.symmetric(horizontal=8, vertical=7),
                shadow=ft.BoxShadow(blur_radius=3, color="#00000020",
                                    offset=ft.Offset(1, 2)),
                on_click=lambda e, i=i: switch_character(i),
                ink=True,
                content=ft.Row([
                    thumb,
                    ft.Column([
                        ft.Text(c.name or f"Character #{i}", size=12,
                                font_family=DISPLAY_FONT,
                                weight=ft.FontWeight.W_700 if selected else None,
                                color=INK if c.name else INK_SOFT,
                                max_lines=1, overflow=ft.TextOverflow.ELLIPSIS),
                        ft.Text(f"{done}/{total} slots", size=10,
                                font_family=META_FONT, color=INK_SOFT),
                    ], spacing=1, tight=True, expand=True),
                    ft.Container(width=14, height=14, bgcolor=INK)
                    if complete else ft.Container(width=14),
                ], spacing=10, vertical_alignment=ft.CrossAxisAlignment.CENTER),
            )

        def refresh_sidebar():
            sidebar.controls = [sidebar_tile(i) for i in range(1, 11)]
            done, total = creator.collection_progress(draft)
            progress_text.value = f"{done} / {total} characters complete"
            complete = creator.collection_complete(draft)
            publish_button.disabled = not complete
            publish_button.opacity = 1 if complete else 0.45
            publish_button.tooltip = (
                None if complete
                else "Every character needs a name and 10 named stickers"
            )
            page.update()

        def switch_character(i: int):
            persist_draft()  # commit any pending text edits
            state["char"] = i
            render()

        def back_to_list(e):
            persist_draft()
            if state["live"]:
                # Leaving the hot editor: the rest of the app must see the
                # edited catalog.
                nav.reload_catalog()
                nav.go_collections()
                return
            state["draft"] = None
            render()

        # Text fields write to the draft as you type and persist on blur, so
        # typing doesn't rebuild the view (and steal focus) on every key.
        def bind(setter):
            def on_change(e):
                setter(e.control.value)
            return on_change

        def persist(e):
            persist_draft()
            refresh_sidebar()

        name_field = ft.TextField(
            label="Character name", value=character.name, width=320,
            on_change=bind(lambda v: setattr(character, "name", v)), on_blur=persist,
            border=ft.InputBorder.UNDERLINE, border_color="#2f261859",
            text_style=ft.TextStyle(font_family=META_FONT, size=15, color=INK),
        )
        desc_field = ft.TextField(
            label="Character description", value=character.description, expand=True,
            on_change=bind(lambda v: setattr(character, "description", v)),
            on_blur=persist,
            border=ft.InputBorder.UNDERLINE, border_color="#2f261859",
            text_style=ft.TextStyle(font_family=META_FONT, size=15, color=INK),
        )

        def sticker_tile(position: int) -> ft.Control:
            s = character.stickers[position - 1]
            rarity = slot_rarity(position)
            named = creator.sticker_complete(s)
            # Rarity reads from the border; unnamed slots keep the hue but
            # stay visibly unfinished (thinner, faded).
            color = _slot_border_color(rarity)
            art = resolve_image(s.image)

            indicators: list[ft.Control] = []
            if not art:
                # With art in the tile, the image icon is only worth showing
                # while it's still missing.
                indicators.append(ft.Icon(
                    ft.Icons.IMAGE_OUTLINED, size=14, color=INK_SOFT,
                    tooltip="No image yet"))
            indicators.append(ft.Icon(
                ft.Icons.VOLUME_UP if s.sound else ft.Icons.VOLUME_OFF_OUTLINED,
                size=14, color=INK if s.sound else INK_SOFT,
                tooltip="Has voice line" if s.sound else "No voice line yet"))

            edge = 1
            # Art and scrim live one level in, clipped to the radius *inside*
            # the border: clipping the bordered container itself shaves the
            # border off at the rounded corners.
            face = ft.Container(
                border_radius=0,
                clip_behavior=ft.ClipBehavior.ANTI_ALIAS,
                image=ft.DecorationImage(src=art, fit=ft.ImageFit.COVER,
                                         opacity=0.9) if art else None,
                content=ft.Container(
                    padding=8,
                    gradient=_art_scrim() if art else None,
                    content=ft.Column([
                        ft.Row([
                            ft.Text(f"#{sticker_number(ci, position):02d}", size=12,
                                    font_family=META_FONT,
                                    color="#ffffff" if art else "#2f261859"),
                            ft.Container(expand=True),
                            *indicators,
                        ], spacing=4),
                        ft.Container(expand=True),
                        paper_label(s.name or "Unnamed", rarity, size=10,
                                    max_width=_TILE_W - 18),
                    ], spacing=6),
                ),
            )
            return ft.Container(
                width=_TILE_W, height=_TILE_H,
                bgcolor="#ffffff", border_radius=0,
                border=ft.border.all(1, "#2f261833"),
                shadow=ft.BoxShadow(blur_radius=2, color="#00000024",
                                    offset=ft.Offset(1, 1)),
                ink=True,
                on_click=lambda e, p=position: sticker_dialog(draft, ci, p),
                content=face,
                tooltip=f"{RARITY_LABELS.get(rarity, rarity)} — tap to edit",
            )

        live = state["live"]
        banner = (
            ft.Column([
                ft.Container(
                    border=ft.border.all(2, STAMP_RED),
                    rotate=ft.Rotate(-0.05),
                    padding=ft.padding.symmetric(horizontal=8, vertical=4),
                    content=ft.Text("LIVE EDIT", size=10,
                                    font_family=DISPLAY_FONT,
                                    weight=ft.FontWeight.W_900,
                                    color=STAMP_RED),
                ),
                ft.Text("edits apply to the published collection immediately · "
                        "progress is kept", size=11, font_family=META_FONT,
                        color=INK_SOFT),
            ], spacing=5, tight=True)
            if live else
            ft.Text("DRAFT — visible only in the Creator until published",
                    size=11, font_family=META_FONT, color=INK_SOFT)
        )
        header_right = (
            ink_button("DONE", back_to_list, icon=ft.Icons.CHECK)
            if live else
            ft.Column([progress_text, publish_button], spacing=6,
                      horizontal_alignment=ft.CrossAxisAlignment.END, tight=True)
        )
        packs_toggle = outline_button(
            "STICKERS" if state["section"] == "packs" else "PACKS",
            (lambda e: (state.__setitem__(
                "section", "stickers" if state["section"] == "packs" else "packs"),
                render())) if state["live"] else None,
            icon=(ft.Icons.GRID_VIEW if state["section"] == "packs"
                  else ft.Icons.INVENTORY_2_OUTLINED),
            tooltip=("Publish the collection before creating packs"
                     if not state["live"] else None),
        )
        packs_toggle.opacity = 1 if state["live"] else 0.45
        header = ft.Row([
            tool_button("←", back_to_list,
                        "Back to collections" if live else "Back to drafts"),
            ft.Column([
                ft.Row([
                    ft.Text(draft.name.upper(), size=22, font_family=DISPLAY_FONT,
                            weight=ft.FontWeight.W_900, color=INK),
                    ft.Container(
                        content=ft.Text(draft.id, size=11, font_family=META_FONT),
                        border=ft.border.all(1, "#2f261859"), border_radius=0,
                        padding=ft.padding.symmetric(horizontal=8, vertical=2),
                    ),
                    tool_button("ed", lambda e: collection_dialog(draft),
                                "Edit name, description, color"),
                    outline_button("COVER IMAGE…",
                                   lambda e: pick_image("cover"),
                                   icon=ft.Icons.IMAGE),
                    packs_toggle,
                ], spacing=8, vertical_alignment=ft.CrossAxisAlignment.CENTER),
                banner,
            ], spacing=2, tight=True, expand=True),
            header_right,
        ], vertical_alignment=ft.CrossAxisAlignment.CENTER)

        panel_tile_src = character_tile_image(character_id(draft.id, ci))
        panel_thumb = ft.Container(
            width=128, height=72, border_radius=0,
            clip_behavior=ft.ClipBehavior.ANTI_ALIAS,
            image=ft.DecorationImage(src=panel_tile_src, fit=ft.ImageFit.COVER)
            if panel_tile_src else None,
            gradient=None if panel_tile_src else ft.LinearGradient(
                begin=ft.alignment.top_left, end=ft.alignment.bottom_right,
                colors=[ft.Colors.with_opacity(0.45, theme), CARD_BG],
            ),
            tooltip="16:9 tile art (shown in album sidebars)",
        )
        character_panel = ft.Column([
            ft.Row([
                panel_thumb,
                ft.Column([
                    ft.Row([
                        name_field,
                        outline_button(
                            "TILE…",
                            lambda e: pick_image("tile", ci),
                            icon=ft.Icons.PANORAMA_WIDE_ANGLE,
                            tooltip="16:9 landscape banner (e.g. the eyes)",
                        ),
                        outline_button(
                            "CARD…",
                            lambda e: pick_image("card", ci),
                            icon=ft.Icons.PORTRAIT,
                            tooltip="9:16 full-body card",
                        ),
                    ], spacing=10, run_spacing=8, wrap=True),
                    desc_field,
                ], spacing=10, tight=True, expand=True),
            ], spacing=16, vertical_alignment=ft.CrossAxisAlignment.START),
            ft.Text("Sticker slots — tap to name them and add art",
                    size=13, font_family=META_FONT, color=INK_SOFT),
            ft.Column([
                ft.Row([sticker_tile(p) for p in range(1, SLOTS_PER_CHARACTER + 1)],
                       wrap=True, spacing=12, run_spacing=12),
            ], scroll=ft.ScrollMode.AUTO, expand=True, spacing=14),
        ], spacing=14, expand=True)

        workspace = (
            pack_panel(draft)
            if state["section"] == "packs" else
            ft.Row([
                ft.Container(width=230, bgcolor=CARD_BG, border_radius=0,
                             padding=8, shadow=PAPER_SHADOW, content=sidebar),
                ft.Container(bgcolor=CARD_BG, padding=16, shadow=PAPER_SHADOW,
                             content=character_panel, expand=True),
            ], spacing=16, expand=True, vertical_alignment=ft.CrossAxisAlignment.START)
        )
        root.content = ft.Column([
            page_caption("live edit · changes publish immediately"),
            header,
            workspace,
        ], spacing=14, expand=True)
        refresh_sidebar()

    # ---- entry ---------------------------------------------------------------

    def render():
        if state["draft"] is None:
            render_list()
        else:
            render_editor()

    if live_collection_id is not None:
        try:
            state["draft"] = creator.load_live(live_collection_id)
            state["live"] = True
        except AppError as exc:
            show_error(page, str(exc))
    render()
    return root
