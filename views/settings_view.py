"""Settings screen: progress backup/restore/reset and feature toggles."""

import flet as ft

from components.paper import (
    PAPER_SHADOW,
    destructive_button,
    ink_button,
    outline_button,
    page_caption,
)
from components.theme import (
    BODY_FONT, CARD_BG, CARD_BORDER, DISPLAY_FONT, INK, INK_SOFT, META_FONT,
)

from repositories.errors import AppError
from views.errors_ui import show_error, show_info

_CARD_BG = CARD_BG
_BORDER = ft.border.all(1, CARD_BORDER)


def _section(title: str, subtitle: str, controls: list[ft.Control]) -> ft.Control:
    return ft.Container(
        bgcolor=_CARD_BG,
        border=_BORDER,
        border_radius=0,
        padding=20,
        shadow=PAPER_SHADOW,
        content=ft.Column(
            [
                ft.Text(title.upper(), size=16, font_family=DISPLAY_FONT,
                        weight=ft.FontWeight.W_700, color=INK),
                ft.Text(subtitle, size=12, font_family=META_FONT, color=INK_SOFT),
                *controls,
            ],
            spacing=12,
        ),
    )


def build_settings(page: ft.Page, ctx, nav) -> ft.Control:
    # ---- file pickers (export needs save_file, import needs pick_files) ----
    pending: dict = {}

    def on_save_result(e: ft.FilePickerResultEvent):
        if not e.path:
            return  # cancelled
        try:
            ctx.backup.export_progress(e.path)
        except AppError as exc:
            show_error(page, str(exc))
            return
        show_info(page, f"Progress backed up to {e.path}")

    def on_pick_result(e: ft.FilePickerResultEvent):
        if not e.files:
            return
        path = e.files[0].path
        if not path:
            show_error(page, "Import is only available in the desktop app.")
            return
        try:
            warnings = ctx.backup.import_progress(path)
        except (AppError, ValueError) as exc:
            show_error(page, str(exc))
            return
        for w in warnings[:3]:
            show_info(page, w)
        show_info(page, "Progress imported.")
        nav.refresh_masthead()
        nav.go_settings()

    save_picker = ft.FilePicker(on_result=on_save_result)
    open_picker = ft.FilePicker(on_result=on_pick_result)
    page.overlay[:] = [c for c in page.overlay if not isinstance(c, ft.FilePicker)]
    page.overlay.extend([save_picker, open_picker])

    def export_progress(e):
        save_picker.save_file(
            dialog_title="Save progress backup",
            file_name="album-progress-backup.json",
            allowed_extensions=["json"],
        )

    def import_progress(e):
        open_picker.pick_files(
            dialog_title="Choose a progress backup",
            allow_multiple=False,
            allowed_extensions=["json"],
        )

    def reset_progress(e):
        dialog = ft.AlertDialog(
            modal=True,
            bgcolor=CARD_BG,
            title=ft.Text("RESET ALL PROGRESS?", font_family=DISPLAY_FONT,
                          weight=ft.FontWeight.W_700, color=INK),
            content=ft.Text(
                "This permanently deletes your inventory, album placements, "
                "favorite character, recorded savings, vice points, and vice "
                "offerings. The catalog "
                "(collections and stickers) is not touched. Consider exporting "
                "a backup first.",
                size=14, font_family=BODY_FONT, color=INK,
            ),
        )

        def do_reset(ev):
            page.close(dialog)
            try:
                ctx.backup.reset_progress()
            except AppError as exc:
                show_error(page, str(exc))
                return
            show_info(page, "Progress reset. Fresh album, fresh start!")
            nav.refresh_masthead()
            nav.go_settings()

        dialog.actions = [
            outline_button("CANCEL", lambda ev: page.close(dialog)),
            destructive_button("RESET EVERYTHING", do_reset,
                               icon=ft.Icons.DELETE_FOREVER),
        ]
        page.open(dialog)

    # ---- feature toggles -----------------------------------------------------

    def toggle_creator(e):
        ctx.settings.set_creator_enabled(e.control.value)
        nav.rebuild_rail()

    progress_section = _section(
        "Playthrough progress",
        "Your inventory, album placements, favorite, savings, and Vice Shop.",
        [
            ft.Row(
                [
                    ink_button("EXPORT BACKUP…", export_progress,
                               icon=ft.Icons.UPLOAD),
                    outline_button("IMPORT BACKUP…", import_progress,
                                   icon=ft.Icons.DOWNLOAD),
                    outline_button("RESET PROGRESS…", reset_progress,
                                   icon=ft.Icons.DELETE_FOREVER,
                                   color="#a8563a"),
                ],
                wrap=True,
                spacing=12,
            ),
        ],
    )

    def _worldhub_section() -> ft.Control:
        from worldhub import consumer_service as hub
        from worldhub.package_reader import PackageError

        installed = hub.installed_productions()
        if installed:
            lines = [
                ft.Text(
                    f"Hub mode — {len(installed)} collection(s) installed from World Hub. "
                    "The legacy Creator catalog is untouched and returns if all "
                    "publications are removed.",
                    size=13,
                )
            ]
            for install in installed:
                receipt = install.get("receipt") or {}
                lines.append(ft.Text(
                    f"• {receipt.get('productionName', install['productionId'][:8])} — "
                    f"revision {receipt.get('productionRevision', '?')}, "
                    f"publication {install['publicationId'][:8]}…",
                    size=12, color="#8e8278",
                ))
        else:
            lines = [ft.Text(
                "Legacy mode — the catalog comes from this app's Creator. Install a "
                "World Hub publication ZIP to make World Hub the catalog source.",
                size=13,
            )]

        def notify(message: str, error: bool = False) -> None:
            page.open(ft.SnackBar(ft.Text(message), bgcolor="#8C5B55" if error else None))

        def rebuild(_=None):
            nav.reload_catalog()
            nav.go_settings()

        def show_preview(staged):
            preview = hub.preview(staged, owned_hub_ids=set())
            detail = []
            if preview.already_active:
                detail.append("This publication is already active.")
            if preview.added_characters:
                detail.append("Characters added: " + ", ".join(preview.added_characters))
            if preview.updated_characters:
                detail.append("Characters updated: " + ", ".join(preview.updated_characters))
            if preview.retired_characters:
                detail.append("Characters retiring (owned stickers stay inspectable): "
                              + ", ".join(preview.retired_characters))
            if preview.changed_art:
                detail.append(f"{preview.changed_art} artwork file(s) changed.")
            if preview.replaces:
                detail.append(
                    "Replaces the installed copy of this collection: "
                    + ", ".join(preview.replaces)
                    + ". Your owned stickers and placements are kept."
                )
            if not detail:
                detail.append("No visible content changes.")

            def do_activate(_):
                try:
                    hub.activate(staged)
                except Exception as error:
                    notify(str(error), True)
                    return
                page.close(dialog)
                notify("The publication is now active.")
                rebuild()

            def cancel(_):
                staged.cleanup()
                page.close(dialog)

            dialog = ft.AlertDialog(
                modal=True,
                title=ft.Text(f"Activate “{preview.production_name}”?"),
                content=ft.Column([ft.Text(t, size=13) for t in detail] + [
                    ft.Text("Owned stickers, placements, savings, and settings are never touched. "
                            "A failed import changes nothing.", size=12, color="#8e8278"),
                ], tight=True, width=460),
                actions=[ft.TextButton("Activate", on_click=do_activate),
                         ft.TextButton("Cancel", on_click=cancel)],
            )
            page.open(dialog)

        def install_zip(_):
            def on_result(e: ft.FilePickerResultEvent):
                if not e.files:
                    return
                try:
                    staged = hub.stage_zip(e.files[0].path)
                except Exception as error:
                    notify(str(error), True)
                    return
                show_preview(staged)
            picker = ft.FilePicker(on_result=on_result)
            page.overlay.append(picker)
            page.update()
            picker.pick_files(allow_multiple=False, allowed_extensions=["zip"])

        def link_folder(_):
            def on_result(e: ft.FilePickerResultEvent):
                if not e.path:
                    return
                try:
                    staged = hub.stage_linked_folder(e.path)
                except Exception as error:
                    notify(str(error), True)
                    return
                show_preview(staged)
            picker = ft.FilePicker(on_result=on_result)
            page.overlay.append(picker)
            page.update()
            picker.get_directory_path()

        def check_updates(_):
            found = False
            for install in installed:
                try:
                    staged = hub.check_for_update(install["productionId"])
                except PackageError:
                    continue
                found = True
                show_preview(staged)
                break
            if not found:
                notify("No linked folder has an update.")

        def roll_back(_):
            for install in installed:
                if install.get("previousPublicationId"):
                    try:
                        hub.rollback(install["productionId"])
                    except Exception as error:
                        notify(str(error), True)
                        return
                    notify("Rolled back to the previous publication.")
                    rebuild()
                    return
            notify("Nothing to roll back.")

        buttons = [
            ft.FilledTonalButton("Install publication ZIP…", on_click=install_zip),
            ft.FilledTonalButton("Install from production folder…", on_click=link_folder),
        ]
        if any(i.get("linkedFolder") for i in installed):
            buttons.append(ft.FilledTonalButton("Check for updates", on_click=check_updates))
        if any(i.get("previousPublicationId") for i in installed):
            buttons.append(ft.TextButton("Roll back", on_click=roll_back))

        return _section(
            "World Hub content",
            "Collections published from World Hub.",
            lines + [ft.Row(buttons, spacing=10, wrap=True)],
        )

    worldhub_section = _worldhub_section()

    features_section = _section(
        "Features",
        "Optional parts of the app.",
        [
            ft.Switch(
                label="Creator screen",
                value=ctx.settings.state.creator_enabled,
                on_change=toggle_creator,
                tooltip="Show the collection-building screen in the navigation",
            ),
        ],
    )

    return ft.Column(
        [
            page_caption("account, data and sound"),
            worldhub_section,
            progress_section,
            features_section,
        ],
        spacing=18,
        scroll=ft.ScrollMode.AUTO,
        expand=True,
        alignment=ft.MainAxisAlignment.START,
    )
