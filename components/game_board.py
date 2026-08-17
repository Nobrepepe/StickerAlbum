"""Match board geometry and the controls a lane is built from.

The board is one fixed-size Stack with everything placed at known offsets.
That is what makes the tactile drop work: Flet 0.28.3 gives a drag event
global coordinates and coordinates local to the dragged control, so a card
whose position inside the board is known lets the view calibrate the board's
origin on the first drag and convert any later pointer position into a real
lane-local drop point.

Geometry is plain arithmetic and lives apart from the controls so it can be
tested without a page.
"""

from __future__ import annotations

import flet as ft

from components.assets import resolve_image, sticker_mask_image
from components.foil_shimmer import FoilShimmer
from components.paper import HARD_SHADOW, paper_label
from components.theme import (
    BOARD_BG,
    CARD_BG,
    CARD_BORDER,
    DISPLAY_FONT,
    GOLD,
    INK,
    INK_SOFT,
    META_FONT,
    STAMP_RED,
    TRACK_BG,
)
from game.constants import AI, CENTER, LEFT, PLAYER, RIGHT
from models.rarity import RARITY_PAPER

# ---- board geometry -------------------------------------------------------

BOARD_W = 1150.0
BOARD_H = 616.0

LANE_W = 430.0
LANE_PAD = 8.0
FIELD_W = LANE_W - LANE_PAD * 2
FIELD_H = 148.0

PLATE_H = 52.0
AI_PLATE_Y = 8.0
AI_FIELD_Y = 64.0
POWER_Y = 216.0
POWER_H = 28.0
PLAYER_FIELD_Y = 248.0
PLAYER_PLATE_Y = 400.0

HAND_Y = 468.0
HAND_CARD_W = 92.0
HAND_CARD_H = 123.0
HAND_GAP = 10.0
HAND_LEFT = 60.0

STICKER_W = 64.0
STICKER_H = 85.0

# Lane column origins. Sudden death moves the single live lane to the middle
# and leaves the opening lanes where they were, dimmed.
LANE_X: dict[str, float] = {
    LEFT: 60.0,
    RIGHT: BOARD_W - 60.0 - LANE_W,
    CENTER: (BOARD_W - LANE_W) / 2,
}


def field_rect(lane_id: str, side: str) -> tuple[float, float, float, float]:
    """The (x, y, w, h) of one side's sticker field inside the board."""
    x = LANE_X[lane_id] + LANE_PAD
    y = PLAYER_FIELD_Y if side == PLAYER else AI_FIELD_Y
    return (x, y, FIELD_W, FIELD_H)


def point_in_rect(point: tuple[float, float], rect: tuple[float, float, float, float]) -> bool:
    x, y = point
    rx, ry, rw, rh = rect
    return rx <= x <= rx + rw and ry <= y <= ry + rh


def drop_fraction(point: tuple[float, float],
                  rect: tuple[float, float, float, float]) -> tuple[float, float]:
    """Where inside a field the sticker landed, as 0-1 fractions.

    The pointer marks the sticker's centre, and the result is clamped so an
    edge drop still leaves the whole sticker inside its lane.
    """
    x, y = point
    rx, ry, rw, rh = rect
    span_x = max(1.0, rw - STICKER_W)
    span_y = max(1.0, rh - STICKER_H)
    fx = (x - rx - STICKER_W / 2) / span_x
    fy = (y - ry - STICKER_H / 2) / span_y
    return (min(1.0, max(0.0, fx)), min(1.0, max(0.0, fy)))


def sticker_offset(rect: tuple[float, float, float, float],
                   drop_x: float, drop_y: float) -> tuple[float, float]:
    """Turn stored fractions back into a position inside the board Stack."""
    rx, ry, rw, rh = rect
    return (rx + drop_x * max(0.0, rw - STICKER_W),
            ry + drop_y * max(0.0, rh - STICKER_H))


def hand_slot_x(index: int, count: int) -> float:
    """Hand cards sit at fixed offsets so a drag can calibrate against them."""
    total = count * HAND_CARD_W + max(0, count - 1) * HAND_GAP
    start = max(HAND_LEFT, (BOARD_W - total) / 2)
    return start + index * (HAND_CARD_W + HAND_GAP)


def lane_drop_target(point: tuple[float, float], open_lane_ids) -> str | None:
    """Which open lane's player field a pointer is over, if any."""
    for lane_id in open_lane_ids:
        if lane_id in LANE_X and point_in_rect(point, field_rect(lane_id, PLAYER)):
            return lane_id
    return None


# ---- card faces -----------------------------------------------------------

_BLANK_PAPER = "#e7dfcc"


def _badge(text: str, *, bg: str = INK, color: str = CARD_BG, size: float = 10) -> ft.Control:
    return ft.Container(
        bgcolor=bg,
        padding=ft.padding.symmetric(horizontal=5, vertical=2),
        content=ft.Text(text, size=size, font_family=META_FONT, color=color,
                        weight=ft.FontWeight.W_700, no_wrap=True),
    )


def card_art(card, width: float, height: float) -> ft.Control:
    """A collected sticker's artwork, or honest backing paper for a Blank or
    an uncollected sticker — never the art the player has not earned."""
    src = resolve_image(card.image) if card.revealed else None
    if src:
        return ft.Image(src=src, width=width, height=height, fit=ft.ImageFit.COVER)

    if card.is_blank:
        caption, detail = "Missing sticker", f"slot {card.slot}" if card.slot else ""
        paper, edge = _BLANK_PAPER, CARD_BORDER
    else:
        # A revealed sticker whose art file is simply absent still gets its
        # own name — only an uncollected one stays anonymous.
        caption = card.name if card.revealed else "Uncollected"
        detail = f"slot {card.slot}"
        paper, edge = RARITY_PAPER.get(card.rarity or "common", (_BLANK_PAPER, CARD_BORDER))
    return ft.Container(
        width=width, height=height, bgcolor=paper,
        border=ft.border.all(1, edge), alignment=ft.alignment.center,
        content=ft.Column(
            [
                ft.Text(caption, size=max(7.0, width * 0.1), font_family=META_FONT,
                        color=INK_SOFT, text_align=ft.TextAlign.CENTER,
                        max_lines=2, overflow=ft.TextOverflow.ELLIPSIS),
                ft.Text(detail, size=max(6.0, width * 0.085), font_family=META_FONT,
                        color="#2f261870"),
            ],
            alignment=ft.MainAxisAlignment.CENTER,
            horizontal_alignment=ft.CrossAxisAlignment.CENTER,
            spacing=2, tight=True,
        ),
    )


def card_face(card, width: float, height: float, *,
              current_strength: int | None = None,
              selected: bool = False, dim: bool = False,
              rotation: float = 0.0) -> ft.Container:
    """One sticker as it appears in hand or stuck on a lane."""
    strength = card.strength if current_strength is None else current_strength
    changed = strength != card.strength

    layers: list[ft.Control] = [card_art(card, width, height)]
    if card.foil and card.sticker_id:
        mask = sticker_mask_image(card.sticker_id)
        if mask:
            layers.append(FoilShimmer(mask, width, height))

    layers.append(ft.Container(content=_badge(str(card.cost)), top=2, left=2))
    layers.append(ft.Container(
        content=_badge(str(strength), bg=STAMP_RED if changed else INK),
        bottom=2, right=2,
    ))
    if card.foil:
        layers.append(ft.Container(
            content=_badge("F", bg=GOLD, color=INK, size=8), top=2, right=2,
        ))

    face = ft.Container(
        width=width, height=height,
        bgcolor=BOARD_BG,
        border=ft.border.all(2 if selected else 1, GOLD if selected else CARD_BORDER),
        shadow=HARD_SHADOW,
        opacity=0.45 if dim else 1.0,
        rotate=ft.Rotate(rotation, alignment=ft.alignment.center),
        content=ft.Stack(layers, width=width, height=height,
                         clip_behavior=ft.ClipBehavior.HARD_EDGE),
        data=card.instance_id,
    )
    return face


def card_back(width: float, height: float) -> ft.Control:
    """The AI's hand: backing paper and nothing else."""
    return ft.Container(
        width=width, height=height, bgcolor=TRACK_BG,
        border=ft.border.all(1, CARD_BORDER), shadow=HARD_SHADOW,
        alignment=ft.alignment.center,
        content=ft.Icon(ft.Icons.STICKY_NOTE_2_OUTLINED, size=height * 0.35,
                        color="#2f26186b"),
    )


# ---- lane furniture -------------------------------------------------------


def character_plate(character, side: str, *, active: bool = True) -> ft.Control:
    """Identity, Health and Shield for one end of a lane."""
    tone = INK if active else "#2f261880"
    pips: list[ft.Control] = [
        ft.Text(character.name, size=13, font_family=DISPLAY_FONT,
                weight=ft.FontWeight.W_900, color=tone,
                max_lines=1, overflow=ft.TextOverflow.ELLIPSIS, expand=True),
        ft.Row(
            [
                ft.Icon(ft.Icons.FAVORITE, size=13,
                        color=STAMP_RED if active else "#a8563a80"),
                ft.Text(str(character.health), size=14, font_family=META_FONT,
                        color=tone),
            ],
            spacing=4, tight=True,
        ),
    ]
    if character.shield:
        pips.append(ft.Row(
            [
                ft.Icon(ft.Icons.SHIELD, size=13, color="#5b7ea8"),
                ft.Text(str(character.shield), size=14, font_family=META_FONT,
                        color=tone),
            ],
            spacing=4, tight=True,
        ))
    return ft.Container(
        width=LANE_W, height=PLATE_H,
        bgcolor=CARD_BG if active else "#e6ddca",
        border=ft.border.all(1, CARD_BORDER),
        padding=ft.padding.symmetric(horizontal=10, vertical=6),
        content=ft.Column(
            [
                ft.Row(pips, spacing=10, vertical_alignment=ft.CrossAxisAlignment.CENTER),
                ft.Text(f"{'YOUR' if side == PLAYER else 'THEIR'} CHARACTER",
                        size=7.5, font_family=DISPLAY_FONT, color=INK_SOFT,
                        style=ft.TextStyle(letter_spacing=1.1)),
            ],
            spacing=2, tight=True,
        ),
    )


def power_strip(player_power: int, ai_power: int, *, closed_label: str = "") -> ft.Control:
    """Both Powers and the strike that difference will deal."""
    difference = player_power - ai_power
    if closed_label:
        message, tone = closed_label, INK_SOFT
    elif difference == 0:
        message, tone = "held — no strike", INK_SOFT
    elif difference > 0:
        message, tone = f"you strike for {difference}", INK
    else:
        message, tone = f"they strike for {-difference}", STAMP_RED

    return ft.Container(
        width=LANE_W, height=POWER_H,
        bgcolor="#f0e6cd", border=ft.border.all(1, CARD_BORDER),
        padding=ft.padding.symmetric(horizontal=10),
        alignment=ft.alignment.center,
        content=ft.Row(
            [
                ft.Text(f"AI {ai_power}", size=11, font_family=META_FONT, color=INK),
                ft.Text(message, size=11, font_family=META_FONT, color=tone,
                        weight=ft.FontWeight.W_700, expand=True,
                        text_align=ft.TextAlign.CENTER),
                ft.Text(f"YOU {player_power}", size=11, font_family=META_FONT, color=INK),
            ],
            spacing=8,
        ),
    )


def field_paper(*, highlighted: bool = False, closed: bool = False) -> ft.Control:
    """The paper a side's stickers are stuck onto."""
    return ft.Container(
        width=FIELD_W, height=FIELD_H,
        bgcolor="#efe9dc" if closed else BOARD_BG,
        border=ft.border.all(2 if highlighted else 1,
                             GOLD if highlighted else CARD_BORDER),
        opacity=0.6 if closed else 1.0,
    )


def adhesive_meter(current: int, maximum: int) -> ft.Control:
    pips = [
        ft.Container(width=13, height=13,
                     bgcolor=INK if index < current else TRACK_BG,
                     border=ft.border.all(1, CARD_BORDER))
        for index in range(max(maximum, current))
    ]
    return ft.Column(
        [
            ft.Text("ADHESIVE", size=8, font_family=DISPLAY_FONT, color=INK_SOFT,
                    style=ft.TextStyle(letter_spacing=1.2)),
            ft.Row(pips, spacing=4, tight=True),
        ],
        spacing=4, tight=True,
    )


def rules_slip(card, *, current_strength: int | None = None) -> ft.Control:
    """The inspection slip: everything design 19.3 requires a sticker to
    expose, and nothing an unowned sticker should give away."""
    strength = card.strength if current_strength is None else current_strength
    lines: list[ft.Control] = [
        ft.Text(card.name, size=16, font_family=DISPLAY_FONT,
                weight=ft.FontWeight.W_900, color=INK),
        ft.Text(f"{card.character_name} · slot {card.slot}", size=11,
                font_family=META_FONT, color=INK_SOFT),
        ft.Row(
            [
                paper_label(f"COST {card.cost}"),
                paper_label(f"STRENGTH {strength}"
                            + (f" (printed {card.strength})"
                               if strength != card.strength else "")),
            ] + ([paper_label("FOIL", gold=True)] if card.foil else []),
            spacing=6, wrap=True,
        ),
        ft.Text(card.rules_text, size=12.5, color=INK),
        ft.Text(card.template.source_label, size=10.5, font_family=META_FONT,
                color=INK_SOFT),
    ]
    if card.revealed and card.flavor_text:
        lines.append(ft.Text(card.flavor_text, size=11.5, italic=True, color=INK_SOFT))
    return ft.Column(lines, spacing=8, tight=True)


__all__ = [
    "AI_FIELD_Y", "BOARD_H", "BOARD_W", "FIELD_H", "FIELD_W", "HAND_CARD_H",
    "HAND_CARD_W", "HAND_Y", "LANE_W", "LANE_X", "PLATE_H", "PLAYER_FIELD_Y",
    "POWER_Y", "STICKER_H", "STICKER_W", "adhesive_meter", "card_back",
    "card_face", "character_plate", "drop_fraction", "field_paper", "field_rect",
    "hand_slot_x", "lane_drop_target", "point_in_rect", "power_strip",
    "rules_slip", "sticker_offset",
]
