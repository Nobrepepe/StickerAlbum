"""Play tab: assemble two squads and start a match.

This is a testing tool first — the player picks the AI's characters too, on
purpose. There is no opponent progression, no campaign and no reward.
"""

from __future__ import annotations

import logging
import random

import flet as ft

from components.paper import (
    HARD_SHADOW,
    ink_button,
    outline_button,
    page_caption,
    paper_label,
    tool_button,
)
from components.theme import (
    CARD_BG,
    CARD_BORDER,
    DISPLAY_FONT,
    INK,
    INK_SOFT,
    META_FONT,
    STAMP_RED,
)
from game.constants import AI, CARDS_PER_CHARACTER, COLLECTION, PLAYER, SANDBOX
from game.deck_builder import list_character_options
from game.errors import GameError
from game.models import MatchSetup, SquadSelection
from game.profiles import ProfileResolver

log = logging.getLogger(__name__)

ROLES = (("left", "Left starter"), ("right", "Right starter"),
         ("reserve", "Reserve"))
SIDE_LABELS = {PLAYER: "Your squad", AI: "Opponent squad"}
MAX_SEED = 2**31 - 1


class GameSetupScreen:
    """Holds the whole selection; the controls only read from it."""

    def __init__(self, page: ft.Page, ctx, nav):
        self.page = page
        self.ctx = ctx
        self.nav = nav
        self.resolver = ProfileResolver.from_file()
        self.mode = SANDBOX
        self.seed = random.randint(0, MAX_SEED)
        self.problem = ""

        try:
            self.options = list_character_options(ctx, self.resolver)
        except GameError as exc:
            log.warning("Could not list characters for the game: %s", exc)
            self.options = ()
        self.selectable = [option for option in self.options if option.selectable]
        self.by_id = {option.ref.id: option for option in self.options}

        self.selection: dict[str, dict[str, str | None]] = {
            side: {role: None for role, _label in ROLES} for side in (PLAYER, AI)
        }
        self._apply_defaults()

        self.mode_row = ft.Row(spacing=8)
        self.seed_field = ft.TextField(
            value=str(self.seed), width=170, dense=True,
            label="Match seed", text_style=ft.TextStyle(font_family=META_FONT),
            on_change=self._on_seed_change,
        )
        self.squads_row = ft.Row(spacing=18, vertical_alignment=ft.CrossAxisAlignment.START)
        self.message = ft.Text(size=12, font_family=META_FONT, color=STAMP_RED)
        self.start_button = ft.Container()
        self.root = self._build_root()
        self.refresh(update=False)

    # ---- selection -----------------------------------------------------

    def _apply_defaults(self) -> None:
        """Prefill with the first six playable characters, so a squad is one
        click away but every assignment stays explicit."""
        pool = [option.ref.id for option in self.selectable]
        for index, side in enumerate((PLAYER, AI)):
            for offset, (role, _label) in enumerate(ROLES):
                position = index * len(ROLES) + offset
                if position < len(pool):
                    self.selection[side][role] = pool[position]

    def set_choice(self, side: str, role: str, character_id: str | None) -> None:
        self.selection[side][role] = character_id
        self.refresh()

    def set_mode(self, mode: str) -> None:
        self.mode = mode
        self.refresh()

    def new_seed(self) -> None:
        self.seed = random.randint(0, MAX_SEED)
        self.seed_field.value = str(self.seed)
        self.refresh()

    def _on_seed_change(self, event) -> None:
        text = (event.control.value or "").strip()
        if not text:
            # An omitted seed still produces one, and it stays visible.
            self.seed = random.randint(0, MAX_SEED)
            self.seed_field.value = str(self.seed)
        elif text.isdigit():
            self.seed = int(text) % (MAX_SEED + 1)
        else:
            self.seed_field.value = str(self.seed)
        self.refresh()

    # ---- validation ----------------------------------------------------

    def squad_problem(self, side: str) -> str:
        chosen = [self.selection[side][role] for role, _label in ROLES]
        if any(character_id is None for character_id in chosen):
            return f"{SIDE_LABELS[side]}: choose all three characters."
        if len(set(chosen)) != len(chosen):
            return f"{SIDE_LABELS[side]}: the three characters must be different."
        for character_id in chosen:
            option = self.by_id.get(character_id)
            if option is None or not option.selectable:
                reason = option.problem if option else "is not in the catalog"
                return f"{SIDE_LABELS[side]}: {character_id} {reason}."
        return ""

    def validation_problem(self) -> str:
        if len(self.selectable) < len(ROLES):
            return ("At least three playable characters are needed. Install a "
                    "World Hub publication or add a collection first.")
        # A character may face itself: mirror matchups are legal.
        return self.squad_problem(PLAYER) or self.squad_problem(AI)

    def can_start(self) -> bool:
        return not self.validation_problem()

    def build_setup(self) -> MatchSetup:
        return MatchSetup(
            mode=self.mode,
            seed=self.seed,
            player=SquadSelection(**{role: self.selection[PLAYER][role]
                                     for role, _label in ROLES}),
            ai=SquadSelection(**{role: self.selection[AI][role]
                                 for role, _label in ROLES}),
        )

    def start(self, _event=None) -> None:
        problem = self.validation_problem()
        if problem:
            self.problem = problem
            self.refresh()
            return
        self.nav.go_match(self.build_setup())

    # ---- controls ------------------------------------------------------

    def _mode_button(self, mode: str, label: str, caption: str) -> ft.Control:
        selected = self.mode == mode
        return ft.Container(
            bgcolor=INK if selected else CARD_BG,
            border=ft.border.all(1.5, INK if selected else CARD_BORDER),
            padding=ft.padding.symmetric(horizontal=14, vertical=10),
            shadow=HARD_SHADOW if selected else None,
            on_click=lambda e, m=mode: self.set_mode(m),
            ink=True,
            data=f"mode-{mode}",
            content=ft.Column(
                [
                    ft.Text(label, size=10, font_family=DISPLAY_FONT,
                            weight=ft.FontWeight.W_700,
                            color=CARD_BG if selected else INK,
                            style=ft.TextStyle(letter_spacing=1.1)),
                    ft.Text(caption, size=10,
                            color=CARD_BG if selected else INK_SOFT),
                ],
                spacing=3, tight=True,
            ),
        )

    def _character_dropdown(self, side: str, role: str, label: str) -> ft.Control:
        options = [
            ft.dropdown.Option(key=option.ref.id,
                               text=f"{option.ref.name} · {option.ref.collection_name}")
            for option in self.selectable
        ]
        return ft.Dropdown(
            label=label,
            value=self.selection[side][role],
            options=options,
            dense=True,
            width=250,
            data=f"pick-{side}-{role}",
            on_change=lambda e, s=side, r=role: self.set_choice(s, r, e.control.value),
        )

    def _character_summary(self, side: str, role: str) -> ft.Control:
        character_id = self.selection[side][role]
        option = self.by_id.get(character_id) if character_id else None
        if option is None:
            return ft.Text("—", size=11, font_family=META_FONT, color=INK_SOFT)

        chips = [
            paper_label(option.profile.core.title()),
            paper_label(option.profile.style.title()),
            paper_label(option.profile.signature.replace("_", " ").title(), gold=True),
        ]
        lines: list[ft.Control] = [
            ft.Row(chips, spacing=5, wrap=True),
            ft.Text(option.ref.collection_name, size=10, font_family=META_FONT,
                    color=INK_SOFT),
        ]
        if self.mode == COLLECTION and side == PLAYER:
            missing = CARDS_PER_CHARACTER - option.owned_slots
            lines.append(ft.Text(
                f"{option.owned_slots}/{CARDS_PER_CHARACTER} collected"
                + (f" · {missing} blank" if missing else " · complete"),
                size=10, font_family=META_FONT,
                color=STAMP_RED if missing else INK_SOFT,
                data=f"owned-{side}-{role}",
            ))
        if option.profile.origin == "override":
            lines.append(ft.Text("profile override", size=9,
                                 font_family=META_FONT, color=INK_SOFT))
        return ft.Column(lines, spacing=4, tight=True)

    def _squad_card(self, side: str) -> ft.Control:
        rows: list[ft.Control] = [
            ft.Text(SIDE_LABELS[side].upper(), size=11, font_family=DISPLAY_FONT,
                    weight=ft.FontWeight.W_900, color=INK,
                    style=ft.TextStyle(letter_spacing=1.2)),
        ]
        for role, label in ROLES:
            rows.append(ft.Row(
                [
                    self._character_dropdown(side, role, label),
                    self._character_summary(side, role),
                ],
                spacing=14,
                vertical_alignment=ft.CrossAxisAlignment.CENTER,
            ))
        problem = self.squad_problem(side)
        if problem:
            rows.append(ft.Text(problem, size=11, font_family=META_FONT,
                                color=STAMP_RED))
        return ft.Container(
            bgcolor=CARD_BG,
            border=ft.border.all(1, CARD_BORDER),
            padding=16,
            shadow=HARD_SHADOW,
            data=f"squad-{side}",
            content=ft.Column(rows, spacing=12, tight=True),
        )

    def _build_root(self) -> ft.Control:
        return ft.Column(
            [
                page_caption("your collection, played as a match — nothing here "
                             "changes your album"),
                self.mode_row,
                ft.Row(
                    [
                        self.seed_field,
                        tool_button("⟳", lambda e: self.new_seed(), "New seed"),
                        ft.Text("the same seed and squads deal the same match",
                                size=11, font_family=META_FONT, color=INK_SOFT),
                    ],
                    spacing=10,
                    vertical_alignment=ft.CrossAxisAlignment.CENTER,
                ),
                self.squads_row,
                self.message,
                self.start_button,
            ],
            spacing=16,
            scroll=ft.ScrollMode.AUTO,
            expand=True,
        )

    def refresh(self, *, update: bool = True) -> None:
        self.mode_row.controls = [
            self._mode_button(SANDBOX, "SANDBOX MATCH",
                              "every sticker slot counts as owned"),
            self._mode_button(COLLECTION, "COLLECTION MATCH",
                              "your missing slots play as blanks"),
        ]
        self.squads_row.controls = [self._squad_card(PLAYER), self._squad_card(AI)]
        problem = self.validation_problem()
        self.message.value = self.problem or problem
        self.message.visible = bool(self.message.value)
        self.start_button.content = ink_button(
            "START MATCH", self.start, icon=ft.Icons.PLAY_ARROW,
            disabled=bool(problem),
        )
        self.problem = ""
        if update and self.root.page is not None:
            self.page.update()


def build_game_setup(page: ft.Page, ctx, nav) -> ft.Control:
    screen = GameSetupScreen(page, ctx, nav)
    holder = ft.Container(expand=True, content=screen.root, data="game-setup")
    holder.screen = screen  # keeps the screen alive for the page's lifetime
    return holder
