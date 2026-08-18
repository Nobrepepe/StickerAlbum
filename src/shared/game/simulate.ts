/**
 * Headless AI-vs-AI simulation for balance testing.
 *
 * Runs repeated deterministic Sandbox matches with no UI, no app data and
 * no writes of any kind, and reports what the design's success questions
 * ask about: how often matches reach the expensive cards, how often sudden
 * death happens, how long matches run, and how much damage a turn actually
 * deals.
 *
 *     npm run simulate -- --matches 200 --seed 1
 *
 * Nothing here rebalances anything. The numbers are evidence for a human to
 * decide with.
 */

import type { Character, Sticker } from '../models/catalog'
import { RARITY_PATTERN } from '../models/rarity'
import * as ai from './ai'
import * as engine from './engine'
import { CARDS_PER_CHARACTER, PLAYER, SANDBOX, type MatchMode, type Side } from './constants'
import { buildMatchCards, type GameContext } from './deckBuilder'
import { defaultLibrary, defaultResolver } from './defaultLibrary'
import type { MatchSetup, SquadSelection } from './models'
import type { ProfileResolver } from './profiles'
import { GameRng } from './rng'

export const SQUAD_SIZE = 3

// ---------------------------------------------------------------------------
// A catalog that exists only in memory
// ---------------------------------------------------------------------------

/**
 * Sandbox needs no ownership, and a simulation must never read or write the
 * player's real progress.
 */
const NO_INVENTORY = {
  totalOwned: () => 0,
  getQuantity: () => 0
}

/** A minimal catalog whose ids spread across the derived profiles. */
export function syntheticContext(characters = 12): GameContext {
  const cast: Character[] = []
  const stickers: Sticker[] = []
  for (let index = 1; index <= characters; index += 1) {
    const characterId = `SIM_C${String(index).padStart(2, '0')}`
    cast.push({
      id: characterId,
      collectionId: 'SIM',
      name: `Sim ${index}`,
      description: '',
      portraitImage: null,
      tileImage: null,
      fullBodyImage: null
    })
    for (let slot = 1; slot <= CARDS_PER_CHARACTER; slot += 1) {
      const number = (index - 1) * CARDS_PER_CHARACTER + slot
      stickers.push({
        id: `SIM_${String(number).padStart(3, '0')}`,
        collectionId: 'SIM',
        characterId,
        number,
        name: `Sim sticker ${number}`,
        rarity: RARITY_PATTERN[slot - 1]!,
        image: null,
        flavorText: '',
        sound: null
      })
    }
  }
  const byId = new Map(cast.map((c) => [c.id, c]))
  return {
    catalog: {
      listAllCharacters: () => [...cast],
      getCharacter: (id) => {
        const found = byId.get(id)
        if (!found) throw new Error(`Unknown character: ${id}`)
        return found
      },
      listStickersByCharacter: (characterId) =>
        stickers.filter((s) => s.characterId === characterId),
      collectionName: () => 'Simulation',
      retiredCharacterIds: new Set()
    },
    inventory: NO_INVENTORY
  }
}

// ---------------------------------------------------------------------------
// Running matches
// ---------------------------------------------------------------------------

export interface MatchRecord {
  seed: number
  winner: Side | null
  reason: string
  playerTurns: number
  aiTurns: number
  turns: number
  healthDamage: number
  playsByCost: Record<number, number>
  laneWinners: Record<string, number>
  profiles: string[]
}

function bump(counter: Record<string, number>, key: string | number): void {
  counter[key] = (counter[key] ?? 0) + 1
}

function pickSquads(cast: string[], rng: GameRng): [SquadSelection, SquadSelection] {
  const chosen = rng.sample(cast, Math.min(cast.length, SQUAD_SIZE * 2))
  if (chosen.length < SQUAD_SIZE * 2) {
    // A small cast means mirrors, which are legal.
    const padded = [...chosen, ...chosen].slice(0, SQUAD_SIZE * 2)
    const squad: SquadSelection = { left: padded[0]!, right: padded[1]!, reserve: padded[2]! }
    return [squad, squad]
  }
  return [
    { left: chosen[0]!, right: chosen[1]!, reserve: chosen[2]! },
    { left: chosen[3]!, right: chosen[4]!, reserve: chosen[5]! }
  ]
}

/** One deterministic AI-vs-AI match. */
export function runMatch(
  ctx: GameContext,
  seed: number,
  resolver: ProfileResolver,
  mode: MatchMode = SANDBOX
): MatchRecord {
  const rng = new GameRng(seed)
  const cast = ctx.catalog
    .listAllCharacters()
    .map((c) => c.id)
    .sort()
  const [playerSquad, aiSquad] = pickSquads(cast, rng)
  const setup: MatchSetup = { mode, seed, player: playerSquad, ai: aiSquad }
  const cards = buildMatchCards(ctx, setup, resolver, defaultLibrary())

  let state = engine.startMatch(setup, cards)
  const plays: Record<number, number> = {}
  let damage = 0
  let turns = 0
  while (state.phase !== 'finished') {
    const [next, events] = ai.takeTurn(state)
    state = next
    turns += 1
    for (const event of events) {
      if (event.kind === 'card_played') bump(plays, event.data['cost'] as number)
      else if (event.kind === 'lane_strike') damage += event.data['health_damage'] as number
    }
  }

  const profiles = Object.values(cards.profiles).flatMap((p) => [p.core, p.style, p.signature])
  const laneWinners: Record<string, number> = {}
  for (const lane of Object.values(state.lanes)) {
    bump(laneWinners, lane!.winner ?? 'open')
  }
  return {
    seed,
    winner: state.result!.winner,
    reason: state.result!.reason,
    playerTurns: state.sides.player.personalTurn,
    aiTurns: state.sides.ai.personalTurn,
    turns,
    healthDamage: damage,
    playsByCost: plays,
    laneWinners,
    profiles
  }
}

export interface SimulationSummary {
  matches: number
  seeds: [number, number] | []
  firstSideWins: number
  secondSideWins: number
  draws: number
  suddenDeath: number
  unresolved: number
  avgPlayerTurns: number
  avgAiTurns: number
  avgDamagePerTurn: number
  cost5Share: number
  cost6Share: number
  matchesReachingCost5: number
  matchesReachingCost6: number
  playsByCost: Record<number, number>
  laneWinners: Record<string, number>
  profilesUsed: Record<string, number>
}

export class SimulationReport {
  constructor(
    readonly matches: MatchRecord[],
    readonly seeds: number[]
  ) {}

  get count(): number {
    return this.matches.length
  }

  private rate(matching: number): number {
    return this.count ? matching / this.count : 0
  }

  summary(): SimulationSummary {
    const wins: Record<string, number> = {}
    const reasons: Record<string, number> = {}
    const plays: Record<number, number> = {}
    const lanes: Record<string, number> = {}
    const profiles: Record<string, number> = {}
    for (const match of this.matches) {
      bump(wins, match.winner ?? 'null')
      bump(reasons, match.reason)
      for (const [cost, count] of Object.entries(match.playsByCost)) {
        plays[Number(cost)] = (plays[Number(cost)] ?? 0) + count
      }
      for (const [winner, count] of Object.entries(match.laneWinners)) {
        lanes[winner] = (lanes[winner] ?? 0) + count
      }
      for (const profile of match.profiles) bump(profiles, profile)
    }
    const totalTurns = this.matches.reduce((sum, m) => sum + m.turns, 0) || 1
    const totalPlays = Object.values(plays).reduce((sum, n) => sum + n, 0) || 1
    return {
      matches: this.count,
      seeds: this.seeds.length ? [this.seeds[0]!, this.seeds[this.seeds.length - 1]!] : [],
      firstSideWins: this.rate(wins[PLAYER] ?? 0),
      secondSideWins: this.rate(wins['ai'] ?? 0),
      draws: this.rate(wins['null'] ?? 0),
      suddenDeath: this.rate(reasons['sudden_death'] ?? 0),
      unresolved: this.rate(reasons['unresolved'] ?? 0),
      avgPlayerTurns:
        this.matches.reduce((sum, m) => sum + m.playerTurns, 0) / Math.max(1, this.count),
      avgAiTurns: this.matches.reduce((sum, m) => sum + m.aiTurns, 0) / Math.max(1, this.count),
      avgDamagePerTurn: this.matches.reduce((sum, m) => sum + m.healthDamage, 0) / totalTurns,
      cost5Share: (plays[5] ?? 0) / totalPlays,
      cost6Share: (plays[6] ?? 0) / totalPlays,
      matchesReachingCost5: this.rate(this.matches.filter((m) => m.playsByCost[5]).length),
      matchesReachingCost6: this.rate(this.matches.filter((m) => m.playsByCost[6]).length),
      playsByCost: plays,
      laneWinners: lanes,
      profilesUsed: profiles
    }
  }

  format(): string {
    const data = this.summary()
    const pct = (value: number): string => `${(value * 100).toFixed(1).padStart(5)}%`
    const lines = [
      data.seeds.length
        ? `Sticker Game headless simulation — ${data.matches} matches, seeds ${data.seeds[0]}-${data.seeds[1]}`
        : `Sticker Game headless simulation — ${data.matches} matches`,
      '',
      `  first-acting side wins   ${pct(data.firstSideWins)}`,
      `  second-acting side wins  ${pct(data.secondSideWins)}`,
      `  drawn matches            ${pct(data.draws)}`,
      `  reached sudden death     ${pct(data.suddenDeath)}`,
      `  unresolved (turn limit)  ${pct(data.unresolved)}`,
      '',
      `  average personal turns   ${data.avgPlayerTurns.toFixed(1)} first / ${data.avgAiTurns.toFixed(1)} second`,
      `  health damage per turn   ${data.avgDamagePerTurn.toFixed(2)}`,
      '',
      `  matches playing a Cost 5 ${pct(data.matchesReachingCost5)}`,
      `  matches playing a Cost 6 ${pct(data.matchesReachingCost6)}`,
      `  share of plays at Cost 5 ${pct(data.cost5Share)}`,
      `  share of plays at Cost 6 ${pct(data.cost6Share)}`,
      '',
      '  plays by cost            ' +
        Object.entries(data.playsByCost)
          .sort(([a], [b]) => Number(a) - Number(b))
          .map(([cost, count]) => `${cost}:${count}`)
          .join(', '),
      '  lane winners             ' +
        Object.entries(data.laneWinners)
          .map(([winner, count]) => `${winner}:${count}`)
          .join(', '),
      '  profiles used            ' +
        Object.entries(data.profilesUsed)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([name, count]) => `${name}:${count}`)
          .join(', ')
    ]
    return lines.join('\n')
  }
}

export function runSimulation(
  matches = 100,
  seed = 1,
  ctx: GameContext | null = null,
  mode: MatchMode = SANDBOX,
  characters = 12
): SimulationReport {
  const context = ctx ?? syntheticContext(characters)
  const resolver = defaultResolver()
  const seeds = Array.from({ length: matches }, (_, index) => seed + index)
  return new SimulationReport(
    seeds.map((matchSeed) => runMatch(context, matchSeed, resolver, mode)),
    seeds
  )
}
