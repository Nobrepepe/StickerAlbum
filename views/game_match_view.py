"""The match board.

The whole board is one fixed-size Stack, so a drag can calibrate the board's
origin from the card it picked up (whose position the view chose) and turn
the pointer into a real lane-local drop point. Position is cosmetic — the
rules never look at it — but landing a sticker where you aimed it is the
point of the mode.

The view owns no rules. It sends commands to the engine, renders the state
it gets back, and plays the returned events in order.
"""

from __future__ import annotations

import asyncio
import logging
import random

import flet as ft

from components.audio_player import play_stamp
from components.game_board import (
    AI_FIELD_Y,
    BOARD_H,
    BOARD_W,
    HAND_CARD_H,
    HAND_CARD_W,
    HAND_Y,
    LANE_X,
    PLAYER_FIELD_Y,
    POWER_Y,
    STICKER_H,
    STICKER_W,
    adhesive_meter,
    card_back,
    card_face,
    character_plate,
    drop_fraction,
    field_paper,
    field_rect,
    hand_slot_x,
    lane_drop_target,
    power_strip,
    rules_slip,
    sticker_offset,
)
from components.paper import HARD_SHADOW, ink_button, outline_button, tool_button
from components.theme import (
    CARD_BG,
    CARD_BORDER,
    DISPLAY_FONT,
    GOLD,
    INK,
    INK_SOFT,
    META_FONT,
    STAMP_RED,
)
from game import ai, engine, match_log
from game.constants import AI, CENTER, PLAYER
from game.deck_builder import build_match_cards
from game.errors import GameError, IllegalActionError
from game.profiles import ProfileResolver
from views.errors_ui import show_error

log = logging.getLogger(__name__)

MIDDLE_X = 490.0
MIDDLE_W = 170.0
AI_THINKING_PAUSE = 0.65
STICK_PAUSE = 0.3
ABILITY_PAUSE = 0.35
STRIKE_PAUSE = 0.5


class MatchScreen:
    """One live match: board, drag handling, targeting and the AI's reply."""

    def __init__(self, page: ft.Page, ctx, nav, setup):
        self.page = page
        self.ctx = ctx
        self.nav = nav
        self.setup = setup
        self.cards = build_match_cards(ctx, setup, ProfileResolver.from_file())
        self.state = engine.start_match(setup, self.cards)

        # Cosmetic-only placement for cards the player did not drag.
        self._jitter = random.Random(setup.seed ^ 0xB0A5D)

        self.selected_id: str | None = None
        self.pending: dict | None = None   # a card mid-play, awaiting targets
        self.chosen: list[tuple[str, ...]] = []
        self.current_step = None
        self.step_picks: list[str] = []
        self.busy = False
        self.flash = ""
        self.inspecting = None
        self._drag_card = None
        self._drag_point: tuple[float, float] | None = None
        self._drag_lane: str | None = None
        self._calibrated = True
        # Stable controls: a drag mutates these instead of rebuilding the
        # board, which would cancel the gesture it belongs to.
        self._ghost = ft.Container(visible=False, opacity=0.85, data="drag-ghost")
        self._fields: dict[str, ft.Container] = {}

        self.board = ft.Stack(width=BOARD_W, height=BOARD_H,
                              clip_behavior=ft.ClipBehavior.NONE)
        self.root = ft.Column(
            [ft.Row([self.board], scroll=ft.ScrollMode.AUTO)],
            scroll=ft.ScrollMode.AUTO,
            expand=True,
        )
        self.render(update=False)

    # ---- helpers -------------------------------------------------------

    @property
    def player(self):
        return self.state.sides[PLAYER]

    def _visible_lanes(self) -> tuple[str, ...]:
        if self.state.phase == "sudden_death":
            return (CENTER,)
        return tuple(lane_id for lane_id in (LANE_X) if lane_id in self.state.lanes
                     and lane_id != CENTER)

    def _open_player_lanes(self) -> tuple[str, ...]:
        return tuple(lane.id for lane in self.state.open_lanes())

    def _card_in_hand(self, instance_id: str):
        return next((c for c in self.player.hand if c.instance_id == instance_id), None)

    def _playable(self, card) -> bool:
        return (not self.busy and self.pending is None
                and self.state.active == PLAYER and not self.state.finished
                and card.cost <= self.player.adhesive)

    def _auto_drop(self) -> tuple[float, float]:
        """A deterministic resting spot for stickers nobody dragged."""
        return (0.18 + self._jitter.random() * 0.64,
                0.22 + self._jitter.random() * 0.56)

    # ---- drag ----------------------------------------------------------

    def _board_point(self, event, slot_x: float, slot_y: float) -> tuple[float, float]:
        """Pointer position in board coordinates.

        `local_*` is measured inside the dragged card and the card's own
        position in the board is known, so the board origin falls out of
        every drag event without needing a layout query Flet cannot answer.
        """
        origin_x = event.global_x - event.local_x - slot_x
        origin_y = event.global_y - event.local_y - slot_y
        return (event.global_x - origin_x, event.global_y - origin_y)

    def _drag_start(self, event, card, index: int, count: int) -> None:
        if not self._playable(card):
            return
        self._drag_card = card
        self._drag_lane = None
        self._ghost.content = card_face(card, STICKER_W, STICKER_H, selected=True)
        self._move_ghost(self._board_point(event, hand_slot_x(index, count), HAND_Y))

    def _drag_update(self, event, index: int, count: int) -> None:
        if self._drag_card is None:
            return
        self._move_ghost(self._board_point(event, hand_slot_x(index, count), HAND_Y))

    def _move_ghost(self, point: tuple[float, float]) -> None:
        """Follow the pointer without rebuilding anything.

        Re-rendering the board mid-drag would replace the very control the
        gesture belongs to and Flutter would cancel the drag, so only the
        ghost and the lane highlights are touched until the card lands.
        """
        # A pointer nowhere near the board means the calibration is unusable;
        # fall back to deterministic placement rather than a wild position.
        self._calibrated = (-300 <= point[0] <= BOARD_W + 300
                            and -300 <= point[1] <= BOARD_H + 300)
        self._drag_point = point
        lane = (lane_drop_target(point, self._open_player_lanes())
                if self._calibrated else None)
        self._drag_lane = lane

        self._ghost.left = point[0] - STICKER_W / 2
        self._ghost.top = point[1] - STICKER_H / 2
        self._ghost.visible = True
        self._safe_update(self._ghost)
        for lane_id, field in self._fields.items():
            highlighted = lane_id == lane
            border = ft.border.all(2 if highlighted else 1,
                                   GOLD if highlighted else CARD_BORDER)
            if field.border != border:
                field.border = border
                self._safe_update(field)

    def _drag_end(self, _event) -> None:
        card, point, lane = self._drag_card, self._drag_point, self._drag_lane
        self._clear_drag()
        if card is None or not self._playable(card):
            self.render()
            return
        if lane is None:
            # Dropped outside a lane: nothing happens, the card stays in hand.
            self.render()
            return
        drop = (drop_fraction(point, field_rect(lane, PLAYER))
                if self._calibrated else self._auto_drop())
        self.begin_play(card.instance_id, lane, drop)

    def _clear_drag(self) -> None:
        """Drop the drag state. Also recovers from a gesture Flutter
        cancelled instead of ending (a rebuild, a lost gesture arena)."""
        self._drag_card = None
        self._drag_point = None
        self._drag_lane = None
        self._ghost.visible = False

    @staticmethod
    def _safe_update(control) -> None:
        if control.page is None:
            return
        try:
            control.update()
        except Exception:  # pragma: no cover - the view was torn down
            pass

    # ---- commands ------------------------------------------------------

    def select_card(self, instance_id: str | None) -> None:
        self._clear_drag()
        card = self._card_in_hand(instance_id) if instance_id else None
        self.selected_id = instance_id if card else None
        # Selecting a card also opens its slip: cost, both Strengths, rules
        # text and where the mechanics came from.
        self.inspecting = ({"card": card, "strength": card.strength}
                           if card is not None else None)
        self.render()

    def tap_lane(self, lane_id: str) -> None:
        """Click-to-place: the same move as a drag, with a settled position."""
        self._clear_drag()
        if self.selected_id is None:
            return
        card = self._card_in_hand(self.selected_id)
        if card is None or not self._playable(card):
            return
        if lane_id not in self._open_player_lanes():
            return
        self.begin_play(card.instance_id, lane_id, self._auto_drop())

    def begin_play(self, instance_id: str, lane_id: str,
                   drop: tuple[float, float]) -> None:
        """Stick the sticker, then ask for any targets it needs."""
        card = self._card_in_hand(instance_id)
        if card is None or not self._playable(card):
            return
        self.pending = {"instance_id": instance_id, "lane": lane_id, "drop": drop,
                        "card": card}
        self.chosen = []
        self.step_picks = []
        self.selected_id = None
        play_stamp(self.page)
        self._advance_targeting()

    def _advance_targeting(self) -> None:
        assert self.pending is not None
        try:
            step = engine.target_step(
                self.state, self.pending["instance_id"], self.pending["lane"],
                tuple(self.chosen),
            )
        except IllegalActionError as exc:  # pragma: no cover - defensive
            log.warning("Targeting failed: %s", exc)
            self._cancel_pending()
            return
        self.current_step = step
        self.step_picks = []
        if step is None:
            self.commit_play()
            return
        self.render()

    def toggle_target(self, instance_id: str) -> None:
        step = self.current_step
        if step is None or instance_id not in step.candidates:
            return
        if instance_id in self.step_picks:
            self.step_picks.remove(instance_id)
        elif len(self.step_picks) < step.maximum:
            self.step_picks.append(instance_id)
        self.render()

    def confirm_targets(self) -> None:
        step = self.current_step
        if step is None or len(self.step_picks) < step.minimum:
            return
        self.chosen.append(tuple(self.step_picks))
        self._advance_targeting()

    def skip_targets(self) -> None:
        step = self.current_step
        if step is None or step.minimum > 0:
            return
        self.chosen.append(())
        self._advance_targeting()

    def commit_play(self) -> None:
        pending = self.pending
        if pending is None:
            return
        try:
            state, events = engine.play_card(
                self.state, pending["instance_id"], pending["lane"],
                tuple(self.chosen), pending["drop"],
            )
        except GameError as exc:
            log.warning("Refused play: %s", exc)
            show_error(self.page, str(exc))
            self._cancel_pending()
            return
        self.pending = None
        self.current_step = None
        self.chosen = []
        self.page.run_task(self._resolve, state, events)

    def _cancel_pending(self) -> None:
        self.pending = None
        self.current_step = None
        self.chosen = []
        self.step_picks = []
        self.render()

    def pass_turn(self, _event=None) -> None:
        if self.busy or self.pending is not None or self.state.finished:
            return
        if self.state.active != PLAYER:
            return
        state, events = engine.pass_turn(self.state)
        self.page.run_task(self._resolve, state, events)

    # ---- resolution and the AI's reply ---------------------------------

    async def _resolve(self, state, events) -> None:
        """Play the player's action through to the end, then let the AI move.

        The AI never starts until the player's resolution has finished, so
        the two are never batched or revealed simultaneously.
        """
        self.busy = True
        try:
            self.state = state
            await self._animate(events)
            while (not self.state.finished and self.state.active == AI):
                await asyncio.sleep(AI_THINKING_PAUSE)
                await self._ai_turn()
        finally:
            self.busy = False
            self.flash = ""
            self.render()

    async def _ai_turn(self) -> None:
        chosen = ai.choose_action(self.state)
        drop = self._auto_drop() if chosen.action.kind == "play" else None
        if chosen.action.kind == "play":
            card = next(c for c in self.state.sides[AI].hand
                        if c.instance_id == chosen.action.instance_id)
            self.flash = f"Opponent sticks {card.name}"
            self.render()
            await asyncio.sleep(STICK_PAUSE)
            play_stamp(self.page)
        state, events = engine.apply_action(self.state, chosen.action, drop)
        match_log.record_ai_decision(state, chosen)
        self.state = state
        await self._animate(events)

    async def _animate(self, events) -> None:
        """Walk the event stream: ability, then Power, then both strikes,
        then Health and Shield, then any lane closure."""
        self.render()
        await asyncio.sleep(STICK_PAUSE)
        for event in events:
            message = self._describe(event)
            if message is None:
                continue
            self.flash = message
            self.render()
            await asyncio.sleep(
                STRIKE_PAUSE if event.kind in {"lane_strike", "lane_closed",
                                               "sudden_death_started", "match_ended"}
                else ABILITY_PAUSE
            )
        self.flash = ""
        self.render()

    @staticmethod
    def _describe(event) -> str | None:
        data = event.data
        if event.kind == "sticker_boosted":
            return f"+{data['amount']} Strength → {data['current_strength']}"
        if event.kind == "sticker_weakened":
            return f"-{data['amount']} Strength → {data['current_strength']}"
        if event.kind == "shield_gained":
            return f"+{data['amount']} Shield in the {data['lane']} lane"
        if event.kind == "sticker_peeled":
            return f"peeled a sticker off the {data['lane']} lane"
        if event.kind == "sticker_moved":
            return f"moved a sticker {data['from']} → {data['to']}"
        if event.kind == "lane_strike":
            who = "You strike" if data["attacker"] == PLAYER else "They strike"
            absorbed = (f", {data['shield_absorbed']} soaked by Shield"
                        if data["shield_absorbed"] else "")
            return (f"{who} the {data['lane']} lane for {data['amount']}"
                    f"{absorbed} — {data['health_damage']} Health")
        if event.kind == "lane_closed":
            winner = {PLAYER: "You win", AI: "They win"}.get(data["winner"],
                                                             "Nobody wins")
            return f"{winner} the {data['lane']} lane ({data['reason']})"
        if event.kind == "sudden_death_started":
            return "Sudden death — the reserves take the centre lane"
        if event.kind == "match_ended":
            return {PLAYER: "Match won", AI: "Match lost"}.get(
                data["winner"], "Match drawn")
        return None

    # ---- rendering -----------------------------------------------------

    def render(self, *, update: bool = True) -> None:
        controls: list[ft.Control] = []
        self._fields = {}
        for lane_id in self._visible_lanes():
            controls.extend(self._lane_controls(lane_id))
        if self.state.phase == "sudden_death":
            controls.extend(self._history_controls())
        controls.extend(self._stuck_controls())
        controls.extend(self._middle_controls())
        controls.extend(self._hand_controls())
        controls.extend(self._overlay_controls())
        controls.append(self._ghost)
        self.board.controls = controls
        if update and self.board.page is not None:
            self.page.update()

    def _lane_controls(self, lane_id: str) -> list[ft.Control]:
        lane = self.state.lanes[lane_id]
        x = LANE_X[lane_id]
        closed = not lane.is_open
        highlighted = self._drag_lane == lane_id or (
            self.selected_id is not None and not closed
            and self.state.active == PLAYER and self.pending is None
        )
        label = ""
        if closed:
            winner = {PLAYER: "you won this lane", AI: "they won this lane"}.get(
                lane.winner, "lane drawn")
            label = f"closed — {winner}"

        field = field_paper(highlighted=highlighted and not closed, closed=closed)
        field.left = x + 8
        field.top = self._field_y(PLAYER)
        field.on_click = lambda e, lane_id=lane_id: self.tap_lane(lane_id)
        # A closed lane rejects every interaction.
        field.disabled = closed
        field.data = f"field-{lane_id}"
        if not closed:
            self._fields[lane_id] = field

        return [
            ft.Container(content=character_plate(lane.characters[AI], AI,
                                                 active=not closed),
                         left=x, top=8),
            ft.Container(content=field_paper(closed=closed),
                         left=x + 8, top=self._field_y(AI)),
            ft.Container(content=power_strip(lane.power(PLAYER), lane.power(AI),
                                             closed_label=label),
                         left=x, top=POWER_Y),
            field,
            ft.Container(content=character_plate(lane.characters[PLAYER], PLAYER,
                                                 active=not closed),
                         left=x, top=400),
        ]

    @staticmethod
    def _field_y(side: str) -> float:
        return PLAYER_FIELD_Y if side == PLAYER else AI_FIELD_Y

    def _stuck_controls(self) -> list[ft.Control]:
        controls: list[ft.Control] = []
        for lane_id in self._visible_lanes():
            lane = self.state.lanes[lane_id]
            for side in (AI, PLAYER):
                rect = field_rect(lane_id, side)
                for sticker in lane.stuck.get(side, ()):
                    left, top = sticker_offset(rect, sticker.drop_x, sticker.drop_y)
                    controls.append(self._stuck_control(sticker, left, top))
        if self.pending is not None:
            # The sticker is visibly stuck while its targets are chosen.
            rect = field_rect(self.pending["lane"], PLAYER)
            left, top = sticker_offset(rect, *self.pending["drop"])
            controls.append(ft.Container(
                content=card_face(self.pending["card"], STICKER_W, STICKER_H,
                                  selected=True),
                left=left, top=top, data="pending-sticker",
            ))
        return controls

    def _stuck_control(self, sticker, left: float, top: float) -> ft.Control:
        step = self.current_step
        targetable = step is not None and sticker.instance_id in step.candidates
        picked = sticker.instance_id in self.step_picks
        face = card_face(
            sticker.instance, STICKER_W, STICKER_H,
            current_strength=sticker.current_strength,
            selected=targetable or picked,
            dim=not self.state.lanes[self._lane_of(sticker)].is_open,
            rotation=sticker.rotation,
        )
        holder = ft.Container(
            content=face, left=left, top=top, data=f"stuck-{sticker.instance_id}",
            on_click=(lambda e, sid=sticker.instance_id: self.toggle_target(sid))
            if targetable else
            (lambda e, s=sticker: self._inspect_stuck(s)),
        )
        if picked:
            holder.border = ft.border.all(2, GOLD)
        return holder

    def _lane_of(self, sticker) -> str:
        lane = self.state.lane_of(sticker.instance_id)
        return lane.id if lane else CENTER

    def _history_controls(self) -> list[ft.Control]:
        """Opening lanes kept as an inactive record beside sudden death."""
        controls = []
        for index, lane_id in enumerate(("left", "right")):
            lane = self.state.lanes.get(lane_id)
            if lane is None:
                continue
            winner = {PLAYER: "you", AI: "opponent"}.get(lane.winner, "drawn")
            controls.append(ft.Container(
                left=60 if index == 0 else BOARD_W - 60 - 240,
                top=140, width=240,
                bgcolor="#e6ddca", border=ft.border.all(1, CARD_BORDER),
                padding=12, opacity=0.75, data=f"history-{lane_id}",
                content=ft.Column(
                    [
                        ft.Text(f"{lane_id.upper()} LANE", size=10,
                                font_family=DISPLAY_FONT, color=INK_SOFT,
                                style=ft.TextStyle(letter_spacing=1.2)),
                        ft.Text(f"won by {winner}", size=12, color=INK),
                        ft.Text(
                            f"{lane.characters[PLAYER].name} "
                            f"{lane.characters[PLAYER].health} hp · "
                            f"{lane.characters[AI].name} "
                            f"{lane.characters[AI].health} hp",
                            size=10, font_family=META_FONT, color=INK_SOFT),
                    ],
                    spacing=6, tight=True,
                ),
            ))
        return controls

    def _middle_controls(self) -> list[ft.Control]:
        ai_side = self.state.sides[AI]
        backs = ft.Row(
            [card_back(22, 30) for _ in range(min(len(ai_side.hand), 7))],
            spacing=2, wrap=True,
        )
        status = f"Turn {self.player.personal_turn}"
        if self.state.finished and self.state.result is not None:
            status = {PLAYER: "You won", AI: "You lost"}.get(
                self.state.result.winner, "Drawn match")
        elif self.state.active == AI:
            status = "Opponent's turn"

        panel = ft.Column(
            [
                ft.Text("OPPONENT", size=9, font_family=DISPLAY_FONT, color=INK_SOFT,
                        style=ft.TextStyle(letter_spacing=1.2)),
                backs,
                ft.Text(f"{len(ai_side.hand)} in hand · {len(ai_side.deck)} in deck",
                        size=9.5, font_family=META_FONT, color=INK_SOFT),
                ft.Text(f"adhesive {ai_side.adhesive}/{ai_side.max_adhesive}",
                        size=9.5, font_family=META_FONT, color=INK_SOFT),
                ft.Divider(height=12, color=CARD_BORDER),
                ft.Text(status, size=13, font_family=DISPLAY_FONT,
                        weight=ft.FontWeight.W_900, color=INK, data="status"),
                ft.Text(self.flash, size=10.5, font_family=META_FONT,
                        color=STAMP_RED, data="flash"),
            ],
            spacing=6, tight=True,
        )
        return [ft.Container(
            left=MIDDLE_X, top=8, width=MIDDLE_W,
            bgcolor=CARD_BG, border=ft.border.all(1, CARD_BORDER), padding=10,
            content=panel, data="middle-panel",
        )]

    def _hand_controls(self) -> list[ft.Control]:
        controls: list[ft.Control] = []
        hand = list(self.player.hand)
        count = len(hand)
        for index, card in enumerate(hand):
            playable = self._playable(card)
            face = card_face(
                card, HAND_CARD_W, HAND_CARD_H,
                selected=self.selected_id == card.instance_id,
                dim=not playable,
            )
            gesture = ft.GestureDetector(
                content=face,
                drag_interval=16,
                mouse_cursor=ft.MouseCursor.CLICK,
                on_tap=lambda e, cid=card.instance_id: self.select_card(cid),
                on_pan_start=lambda e, c=card, i=index, n=count: self._drag_start(e, c, i, n),
                on_pan_update=lambda e, i=index, n=count: self._drag_update(e, i, n),
                on_pan_end=self._drag_end,
            )
            controls.append(ft.Container(
                content=gesture, left=hand_slot_x(index, count), top=HAND_Y,
                data=f"hand-{card.instance_id}",
            ))

        controls.append(ft.Container(
            left=BOARD_W - 210, top=HAND_Y + 6, width=190,
            content=ft.Column(
                [
                    adhesive_meter(self.player.adhesive, self.player.max_adhesive),
                    ft.Text(f"{len(self.player.deck)} left in deck · "
                            f"{len(self.player.discard)} peeled",
                            size=9.5, font_family=META_FONT, color=INK_SOFT),
                    ft.Row(
                        [
                            outline_button("PASS", self.pass_turn),
                            outline_button("LOG", self.open_log),
                            tool_button("←", lambda e: self.nav.go_play(), "Leave match"),
                        ],
                        spacing=6,
                    ),
                ],
                spacing=8, tight=True,
            ),
            data="hand-tools",
        ))
        return controls

    def _overlay_controls(self) -> list[ft.Control]:
        controls: list[ft.Control] = []
        step = self.current_step
        if step is not None:
            actions = [ink_button("CONFIRM", lambda e: self.confirm_targets(),
                                  disabled=len(self.step_picks) < step.minimum)]
            if step.optional:
                actions.append(outline_button("SKIP", lambda e: self.skip_targets()))
            controls.append(ft.Container(
                left=MIDDLE_X - 190, top=POWER_Y + 40, width=550,
                bgcolor=CARD_BG, border=ft.border.all(1.5, GOLD), padding=12,
                shadow=HARD_SHADOW, data="targeting",
                content=ft.Row(
                    [
                        ft.Text(f"{step.prompt} ({len(self.step_picks)}/{step.maximum})",
                                size=12, color=INK, expand=True),
                        *actions,
                    ],
                    spacing=10, vertical_alignment=ft.CrossAxisAlignment.CENTER,
                ),
            ))

        if self.inspecting is not None:
            controls.append(ft.Container(
                left=MIDDLE_X - 130, top=60, width=430,
                bgcolor=CARD_BG, border=ft.border.all(1, CARD_BORDER),
                padding=14, shadow=HARD_SHADOW, data="inspection",
                content=ft.Column(
                    [
                        rules_slip(self.inspecting["card"],
                                   current_strength=self.inspecting["strength"]),
                        outline_button("CLOSE", lambda e: self._close_inspection()),
                    ],
                    spacing=10, tight=True,
                ),
            ))

        if self.state.finished and self.state.result is not None:
            controls.append(self._result_banner())
        return controls

    def _result_banner(self) -> ft.Control:
        result = self.state.result
        headline = {PLAYER: "YOU WON", AI: "YOU LOST"}.get(result.winner, "DRAWN MATCH")
        return ft.Container(
            left=MIDDLE_X - 190, top=POWER_Y - 40, width=550,
            bgcolor=CARD_BG, border=ft.border.all(2, INK), padding=18,
            shadow=HARD_SHADOW, data="result-banner",
            content=ft.Column(
                [
                    ft.Text(headline, size=22, font_family=DISPLAY_FONT,
                            weight=ft.FontWeight.W_900, color=INK),
                    ft.Text(f"{result.reason.replace('_', ' ')} · {result.detail}",
                            size=11, font_family=META_FONT, color=INK_SOFT),
                    ft.Row(
                        [
                            ink_button("NEW MATCH", lambda e: self.nav.go_play(),
                                       icon=ft.Icons.REPLAY),
                            outline_button("MATCH LOG", self.open_log),
                        ],
                        spacing=10,
                    ),
                ],
                spacing=10, tight=True,
            ),
        )

    # ---- inspection and log --------------------------------------------

    def _inspect_stuck(self, sticker) -> None:
        self.inspecting = {"card": sticker.instance,
                           "strength": sticker.current_strength}
        self.render()

    def _close_inspection(self) -> None:
        self.inspecting = None
        self.render()

    def open_log(self, _event=None) -> None:
        text = match_log.format_log(self.state)
        dialog = ft.AlertDialog(bgcolor=CARD_BG, modal=False)
        dialog.title = ft.Text("MATCH LOG", font_family=DISPLAY_FONT,
                               weight=ft.FontWeight.W_700, color=INK)
        dialog.content = ft.Container(
            width=760, height=460,
            content=ft.Column(
                [ft.Text(text, size=11, font_family=META_FONT, color=INK,
                         selectable=True)],
                scroll=ft.ScrollMode.AUTO,
            ),
        )

        def copy(_e):
            self.page.set_clipboard(text)

        dialog.actions = [
            outline_button("COPY", copy, icon=ft.Icons.COPY),
            ink_button("CLOSE", lambda e: self.page.close(dialog)),
        ]
        dialog.actions_alignment = ft.MainAxisAlignment.END
        self.page.open(dialog)


def build_game_match(page: ft.Page, ctx, nav, setup) -> ft.Control:
    try:
        screen = MatchScreen(page, ctx, nav, setup)
    except GameError as exc:
        log.warning("Could not start the match: %s", exc)
        return ft.Column(
            [
                ft.Text("THIS MATCH COULD NOT START", size=18,
                        font_family=DISPLAY_FONT, weight=ft.FontWeight.W_900,
                        color=INK),
                ft.Text(str(exc), size=13, color=INK_SOFT),
                outline_button("BACK", lambda e: nav.go_play(),
                               icon=ft.Icons.ARROW_BACK),
            ],
            spacing=12, tight=True,
        )
    holder = ft.Container(expand=True, content=screen.root, data="game-match")
    holder.screen = screen
    return holder
