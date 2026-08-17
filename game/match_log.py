"""The in-memory match log (design section 20).

Everything a tuning pass needs and nothing it does not: the seed and setup,
resolved profiles, deck order after each shuffle, every draw, play, target,
move, peel, boost, weakness, Shield gain and pass, Power before and after,
Shield absorbed and Health lost, lane closures, the sudden-death transition,
the final result, and the AI's reasoning for each move it made.

No user state is ever included, and nothing here is persisted: closing the
match drops the log with it.
"""

from __future__ import annotations

from game.constants import AI, PLAYER
from game.models import MatchState

_LINES = {
    "deck_shuffled": lambda d: f"{d['side']} deck shuffled: {' '.join(d['order'])}",
    "opening_hand_redrawn": lambda d: (
        f"{d['side']} opening hand had no cheap real card; redrawn once "
        f"(returned {' '.join(d['returned'])})"
    ),
    "card_drawn": lambda d: (
        f"{d['side']} drew {d['instance_id']} ({d['deck_remaining']} left)"
    ),
    "draw_skipped": lambda d: (
        f"{d['side']} skipped {d['count']} draw(s) "
        f"(hand {d['hand_size']}, deck {d['deck_remaining']})"
    ),
    "turn_started": lambda d: (
        f"-- {d['side']} turn {d['personal_turn']} ({d['phase']}), "
        f"adhesive {d['adhesive']}"
    ),
    "passed": lambda d: f"{d['side']} passed",
    "card_played": lambda d: (
        f"{d['side']} played {d['instance_id']} [{d['template']}] into {d['lane']} "
        f"for {d['cost']} ({d['adhesive_left']} adhesive left)"
    ),
    "sticker_stuck": lambda d: (
        f"    stuck at ({d['drop_x']}, {d['drop_y']}) strength {d['strength']}"
    ),
    "sticker_boosted": lambda d: (
        f"    {d['instance_id']} +{d['amount']} -> {d['current_strength']}"
    ),
    "sticker_weakened": lambda d: (
        f"    {d['instance_id']} -{d['amount']} -> {d['current_strength']}"
    ),
    "shield_gained": lambda d: (
        f"    {d['side']} character in {d['lane']} +{d['amount']} shield "
        f"-> {d['shield']}"
    ),
    "sticker_peeled": lambda d: (
        f"    peeled {d['instance_id']} from {d['lane']} to {d['owner']} discard"
    ),
    "sticker_moved": lambda d: (
        f"    moved {d['instance_id']} {d['from']} -> {d['to']} "
        f"(strength {d['current_strength']})"
    ),
    "lane_power": lambda d: (
        f"    power {d['lane']}: player {d['player']} / ai {d['ai']}"
    ),
    "lane_strike": lambda d: (
        f"    strike {d['lane']}: {d['attacker']} deals {d['amount']} "
        f"({d['shield_absorbed']} absorbed, {d['health_damage']} health) "
        f"-> {d['defender']} at {d['health']} hp / {d['shield']} shield"
    ),
    "lane_closed": lambda d: (
        f"** lane {d['lane']} closed by {d['reason']}: winner {d['winner']} "
        f"(player {d['player_health']} hp, ai {d['ai_health']} hp)"
    ),
    "sudden_death_started": lambda d: (
        f"** sudden death: {d['player_reserve']} vs {d['ai_reserve']}"
    ),
    "match_ended": lambda d: (
        f"** match over: winner {d['winner'] or 'draw'} ({d['reason']}; {d['detail']}) "
        f"after {d['player_turns']} player / {d['ai_turns']} ai turns"
    ),
}


def record_ai_decision(state: MatchState, scored) -> None:
    """Store why the AI chose what it chose, so a bad move can be diagnosed
    instead of guessed at."""
    state.log.append({
        "kind": "ai_decision",
        "action": scored.action.key,
        "score": scored.score,
        "components": dict(scored.components),
    })


def describe(entry: dict) -> str:
    if entry["kind"] == "setup":
        squads = ", ".join(
            f"{side} {roles['left']}/{roles['right']} (reserve {roles['reserve']})"
            for side, roles in entry["squads"].items()
        )
        profiles = ", ".join(
            f"{cid}: {p['core']}/{p['style']}/{p['signature']} ({p['origin']})"
            for cid, p in sorted(entry["profiles"].items())
        )
        return (f"seed {entry['seed']} mode {entry['mode']}\nsquads: {squads}\n"
                f"profiles: {profiles}")
    if entry["kind"] == "ai_decision":
        parts = ", ".join(
            f"{name}={value:g}" for name, value in sorted(entry["components"].items())
            if value
        )
        return f"AI chose {entry['action']} scoring {entry['score']:g} [{parts}]"
    formatter = _LINES.get(entry.get("event"))
    if formatter is None:
        return f"{entry.get('event')}: {entry.get('data')}"
    try:
        return formatter(entry["data"])
    except KeyError:  # pragma: no cover - defensive against partial events
        return f"{entry.get('event')}: {entry.get('data')}"


def format_log(state: MatchState) -> str:
    return "\n".join(describe(entry) for entry in state.log)


def summary(state: MatchState) -> dict:
    """The headline facts, for the debug panel and the headless report."""
    return {
        "seed": state.seed,
        "mode": state.setup.mode,
        "phase": state.phase,
        "winner": state.result.winner if state.result else None,
        "reason": state.result.reason if state.result else None,
        "detail": state.result.detail if state.result else "",
        "player_turns": state.sides[PLAYER].personal_turn,
        "ai_turns": state.sides[AI].personal_turn,
        "lanes": {
            lane_id: {"open": lane.is_open, "winner": lane.winner,
                      "reason": lane.closed_reason}
            for lane_id, lane in state.lanes.items()
        },
    }
