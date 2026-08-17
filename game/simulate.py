"""Headless AI-vs-AI simulation for balance testing.

Runs repeated deterministic Sandbox matches with no Flet, no app data and
no writes of any kind, and reports what the design's success questions ask
about: how often matches reach the expensive cards, how often sudden death
happens, how long matches run, and how much damage a turn actually deals.

    .venv/bin/python -m game.simulate --matches 200 --seed 1

Nothing here rebalances anything. The numbers are evidence for a human to
decide with.
"""

from __future__ import annotations

import argparse
import random
from collections import Counter
from dataclasses import dataclass, field
from types import SimpleNamespace

from game import ai, engine
from game.constants import AI, CARDS_PER_CHARACTER, PLAYER, SANDBOX
from game.deck_builder import build_match_cards
from game.models import MatchSetup, SquadSelection
from game.profiles import ProfileResolver

SQUAD_SIZE = 3


# ---------------------------------------------------------------------------
# A catalog that exists only in memory
# ---------------------------------------------------------------------------


class _NoInventory:
    """Sandbox needs no ownership, and a simulation must never read or
    write the player's real progress."""

    def total_owned(self, sticker_id: str) -> int:
        return 0

    def get_quantity(self, sticker_id: str, style: str) -> int:
        return 0


def synthetic_context(characters: int = 12) -> SimpleNamespace:
    """A minimal catalog whose ids spread across the derived profiles."""
    from models.catalog import Character, Collection, Sticker
    from models.rarity import RARITY_PATTERN
    from repositories.character_repository import CharacterRepository
    from repositories.collection_repository import CollectionRepository
    from repositories.sticker_repository import StickerRepository

    collection = Collection(id="SIM", name="Simulation", description="headless")
    cast = []
    stickers = []
    for index in range(1, characters + 1):
        character_id = f"SIM_C{index:02d}"
        cast.append(Character(id=character_id, collection_id="SIM",
                              name=f"Sim {index}"))
        for slot in range(1, CARDS_PER_CHARACTER + 1):
            number = (index - 1) * CARDS_PER_CHARACTER + slot
            stickers.append(Sticker(
                id=f"SIM_{number:03d}", collection_id="SIM",
                character_id=character_id, number=number,
                name=f"Sim sticker {number}", rarity=RARITY_PATTERN[slot - 1],
            ))
    return SimpleNamespace(
        collections=CollectionRepository([collection]),
        characters=CharacterRepository(cast),
        stickers=StickerRepository(stickers),
        state=_NoInventory(),
        hub_mode=False,
        retired_character_ids=frozenset(),
        retired_sticker_ids=frozenset(),
    )


# ---------------------------------------------------------------------------
# Running matches
# ---------------------------------------------------------------------------


@dataclass
class MatchRecord:
    seed: int
    winner: str | None
    reason: str
    player_turns: int
    ai_turns: int
    turns: int
    health_damage: int
    plays_by_cost: Counter = field(default_factory=Counter)
    lane_winners: Counter = field(default_factory=Counter)
    profiles: tuple = ()


@dataclass
class SimulationReport:
    matches: list[MatchRecord]
    seeds: tuple[int, ...]

    @property
    def count(self) -> int:
        return len(self.matches)

    def _rate(self, matching: int) -> float:
        return matching / self.count if self.count else 0.0

    def summary(self) -> dict:
        wins = Counter(m.winner for m in self.matches)
        reasons = Counter(m.reason for m in self.matches)
        plays: Counter = Counter()
        lanes: Counter = Counter()
        profiles: Counter = Counter()
        for match in self.matches:
            plays.update(match.plays_by_cost)
            lanes.update(match.lane_winners)
            profiles.update(match.profiles)
        total_turns = sum(m.turns for m in self.matches) or 1
        total_plays = sum(plays.values()) or 1
        return {
            "matches": self.count,
            "seeds": (self.seeds[0], self.seeds[-1]) if self.seeds else (),
            "first_side_wins": self._rate(wins[PLAYER]),
            "second_side_wins": self._rate(wins[AI]),
            "draws": self._rate(wins[None]),
            "sudden_death": self._rate(reasons["sudden_death"]),
            "unresolved": self._rate(reasons["unresolved"]),
            "avg_player_turns": sum(m.player_turns for m in self.matches) / max(1, self.count),
            "avg_ai_turns": sum(m.ai_turns for m in self.matches) / max(1, self.count),
            "avg_damage_per_turn": sum(m.health_damage for m in self.matches) / total_turns,
            "cost5_share": plays[5] / total_plays,
            "cost6_share": plays[6] / total_plays,
            "matches_reaching_cost5": self._rate(
                sum(1 for m in self.matches if m.plays_by_cost[5])),
            "matches_reaching_cost6": self._rate(
                sum(1 for m in self.matches if m.plays_by_cost[6])),
            "plays_by_cost": dict(sorted(plays.items())),
            "lane_winners": dict(lanes),
            "profiles_used": dict(sorted(profiles.items())),
        }

    def format(self) -> str:
        data = self.summary()
        lines = [
            f"Sticker Game headless simulation — {data['matches']} matches, "
            f"seeds {data['seeds'][0]}-{data['seeds'][1]}" if data["seeds"] else "",
            "",
            f"  first-acting side wins   {data['first_side_wins']:6.1%}",
            f"  second-acting side wins  {data['second_side_wins']:6.1%}",
            f"  drawn matches            {data['draws']:6.1%}",
            f"  reached sudden death     {data['sudden_death']:6.1%}",
            f"  unresolved (turn limit)  {data['unresolved']:6.1%}",
            "",
            f"  average personal turns   {data['avg_player_turns']:.1f} first / "
            f"{data['avg_ai_turns']:.1f} second",
            f"  health damage per turn   {data['avg_damage_per_turn']:.2f}",
            "",
            f"  matches playing a Cost 5 {data['matches_reaching_cost5']:6.1%}",
            f"  matches playing a Cost 6 {data['matches_reaching_cost6']:6.1%}",
            f"  share of plays at Cost 5 {data['cost5_share']:6.1%}",
            f"  share of plays at Cost 6 {data['cost6_share']:6.1%}",
            "",
            "  plays by cost            " + ", ".join(
                f"{cost}:{count}" for cost, count in data["plays_by_cost"].items()),
            "  lane winners             " + ", ".join(
                f"{winner}:{count}" for winner, count in data["lane_winners"].items()),
            "  profiles used            " + ", ".join(
                f"{name}:{count}" for name, count in data["profiles_used"].items()),
        ]
        return "\n".join(line for line in lines if line != "")


def _pick_squads(cast: list[str], rng: random.Random) -> tuple[SquadSelection, SquadSelection]:
    chosen = rng.sample(cast, min(len(cast), SQUAD_SIZE * 2))
    if len(chosen) < SQUAD_SIZE * 2:  # a small cast means mirrors, which are legal
        chosen = (chosen * 2)[: SQUAD_SIZE * 2]
        return SquadSelection(*chosen[:SQUAD_SIZE]), SquadSelection(*chosen[:SQUAD_SIZE])
    return SquadSelection(*chosen[:SQUAD_SIZE]), SquadSelection(*chosen[SQUAD_SIZE:])


def run_match(ctx, seed: int, resolver: ProfileResolver, mode: str = SANDBOX) -> MatchRecord:
    """One deterministic AI-vs-AI match."""
    rng = random.Random(seed)
    cast = sorted(c.id for c in ctx.characters.list_all())
    player_squad, ai_squad = _pick_squads(cast, rng)
    setup = MatchSetup(mode=mode, seed=seed, player=player_squad, ai=ai_squad)
    cards = build_match_cards(ctx, setup, resolver)

    state = engine.start_match(setup, cards)
    plays: Counter = Counter()
    damage = 0
    turns = 0
    while not state.finished:
        state, events, _chosen = ai.take_turn(state)
        turns += 1
        for event in events:
            if event.kind == "card_played":
                plays[event.data["cost"]] += 1
            elif event.kind == "lane_strike":
                damage += event.data["health_damage"]

    profiles = tuple(
        value
        for profile in cards.profiles.values()
        for value in (profile.core, profile.style, profile.signature)
    )
    return MatchRecord(
        seed=seed,
        winner=state.result.winner,
        reason=state.result.reason,
        player_turns=state.sides[PLAYER].personal_turn,
        ai_turns=state.sides[AI].personal_turn,
        turns=turns,
        health_damage=damage,
        plays_by_cost=plays,
        lane_winners=Counter(
            lane.winner or "open" for lane in state.lanes.values()
        ),
        profiles=profiles,
    )


def run_simulation(matches: int = 100, seed: int = 1, ctx=None,
                   mode: str = SANDBOX, characters: int = 12) -> SimulationReport:
    ctx = ctx if ctx is not None else synthetic_context(characters)
    resolver = ProfileResolver.from_file()
    seeds = tuple(seed + index for index in range(matches))
    return SimulationReport(
        matches=[run_match(ctx, match_seed, resolver, mode) for match_seed in seeds],
        seeds=seeds,
    )


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Sticker Game headless simulation")
    parser.add_argument("--matches", type=int, default=100)
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--characters", type=int, default=12,
                        help="size of the synthetic cast")
    args = parser.parse_args(argv)
    report = run_simulation(matches=args.matches, seed=args.seed,
                            characters=args.characters)
    print(report.format())
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
