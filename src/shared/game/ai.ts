/**
 * The opponent.
 *
 * The AI plans against a redacted copy of the match: it sees its own hand,
 * the complete public board, and nothing but counts where the player's hand
 * and deck should be. It enumerates every legal action through the same
 * engine API the player uses, simulates each one all the way through
 * ability resolution and both-lane damage, and keeps the best-scoring
 * result.
 *
 * Weights are fixed and documented. There are no difficulty levels, no
 * personalities, and no deliberate mistakes in v0.1.
 */

import * as engine from './engine'
import { STARTING_HEALTH, type Side } from './constants'
import {
  actionKey,
  isFinished,
  lanePower,
  lanesOf,
  openLanes,
  opponentOf,
  redactedFor,
  type Action,
  type GameEvent,
  type MatchState
} from './models'
import { recordAiDecision } from './matchLog'

/**
 * Scoring weights, in the design's priority order (18.2). Match outcomes
 * dominate lane outcomes, which dominate damage, which outweighs preserving
 * the AI's own Health and Shield, which outweighs raw lane advantage.
 */
export const MATCH_WIN = 1_000_000
export const MATCH_LOSS = -1_000_000
export const MATCH_DRAW = -2_000 // better than losing, worse than a match still alive
export const LANE_WON = 1_000
export const LANE_LOST = -1_000
export const DAMAGE_DEALT = 10
export const OWN_HEALTH = 8
export const OWN_SHIELD = 4
export const ENEMY_SHIELD = -2
export const LANE_ADVANTAGE = 2
/**
 * Only ever a tie-breaker: when two actions leave identical boards, keep
 * the more expensive card in hand.
 */
export const CARD_PRESERVATION = -0.1

export interface ScoredAction {
  readonly action: Action
  readonly score: number
  readonly components: Record<string, number>
}

export function explain(scored: ScoredAction): string {
  const parts = Object.entries(scored.components)
    .filter(([, value]) => value !== 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, value]) => `${name}=${formatNumber(value)}`)
    .join(', ')
  return `${actionKey(scored.action)} -> ${formatNumber(scored.score)} [${parts || 'flat'}]`
}

export function formatNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 1e6) / 1e6)
}

/** Score a resolved board from `side`'s point of view. */
export function scoreState(state: MatchState, side: Side): [number, Record<string, number>] {
  const opponent = opponentOf(side)
  const components: Record<string, number> = {}

  if (isFinished(state) && state.result !== null) {
    if (state.result.winner === side) components['match'] = MATCH_WIN
    else if (state.result.winner === null) components['match'] = MATCH_DRAW
    else components['match'] = MATCH_LOSS
  }

  const lanesWon = lanesOf(state).filter((lane) => !lane.isOpen && lane.winner === side).length
  const lanesLost = lanesOf(state).filter((lane) => !lane.isOpen && lane.winner === opponent).length
  if (lanesWon) components['lanes_won'] = lanesWon * LANE_WON
  if (lanesLost) components['lanes_lost'] = lanesLost * LANE_LOST

  let damage = 0
  let ownHealth = 0
  let ownShield = 0
  let enemyShield = 0
  let advantage = 0
  for (const lane of openLanes(state)) {
    damage += STARTING_HEALTH - lane.characters[opponent].health
    ownHealth += lane.characters[side].health
    ownShield += lane.characters[side].shield
    enemyShield += lane.characters[opponent].shield
    advantage += lanePower(lane, side) - lanePower(lane, opponent)
  }

  components['damage'] = damage * DAMAGE_DEALT
  components['own_health'] = ownHealth * OWN_HEALTH
  components['own_shield'] = ownShield * OWN_SHIELD
  components['enemy_shield'] = enemyShield * ENEMY_SHIELD
  components['advantage'] = advantage * LANE_ADVANTAGE

  const total = Object.values(components).reduce((sum, value) => sum + value, 0)
  return [total, components]
}

/**
 * Score every legal action, best first.
 *
 * Simulation runs on copies, so nothing here can reach the live match.
 */
export function evaluate(state: MatchState, side: Side | null = null): ScoredAction[] {
  const actingSide = side ?? state.active
  const view = redactedFor(state, actingSide)
  const scored: ScoredAction[] = []

  for (const action of engine.legalActions(view)) {
    const [outcome] = engine.applyAction(view, action)
    const [baseScore, components] = scoreState(outcome, actingSide)
    let score = baseScore
    if (action.kind === 'play') {
      const card = view.sides[actingSide].hand.find((c) => c.instanceId === action.instanceId)!
      components['preserve_cost'] = card.template.cost * CARD_PRESERVATION
      score += components['preserve_cost']
    }
    scored.push({ action, score, components })
  }

  // Ties break on the action's stable description, never on enumeration
  // order, so the same board always produces the same move.
  scored.sort((a, b) =>
    a.score === b.score ? actionKey(a.action).localeCompare(actionKey(b.action)) : b.score - a.score
  )
  return scored
}

export function chooseAction(state: MatchState, side: Side | null = null): ScoredAction {
  const options = evaluate(state, side)
  if (options.length === 0) throw new Error('No legal action available')
  return options[0]!
}

/** Choose and play one action, recording why it was chosen. */
export function takeTurn(
  state: MatchState,
  side: Side | null = null
): [MatchState, GameEvent[], ScoredAction] {
  const chosen = chooseAction(state, side)
  const [nextState, events] = engine.applyAction(state, chosen.action)
  recordAiDecision(nextState, chosen)
  return [nextState, events, chosen]
}

/**
 * Sanity check used by the tests: the view the AI plans against must
 * contain no readable opponent card.
 */
export function seesOnlyPublicState(state: MatchState, side: Side): boolean {
  const view = redactedFor(state, side)
  const opponent = opponentOf(side)
  return [...view.sides[opponent].hand, ...view.sides[opponent].deck].every((card) => card.hidden)
}
