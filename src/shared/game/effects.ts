/**
 * The When Stuck ability interpreter.
 *
 * Every authored ability is data (`game_data/sticker_templates.json`); this
 * module is the whole rules engine that runs it. There is no per-template
 * branch anywhere — adding a card is a data change.
 *
 * Supported operations are exactly the six the design allows: Boost,
 * Weaken, Move, Peel, Shield, Draw. No interrupts, reactions, trigger
 * chains, random targets, copying, transformation, cost modification or
 * healing exist.
 */

import { SIDES, type LaneId, type Side } from './constants'
import { IllegalActionError } from './errors'
import {
  allStuck,
  cloneState,
  currentStrength,
  findStuck,
  isAlive,
  laneOf,
  lanePower,
  openLanes,
  opponentOf,
  type CardInstance,
  type Condition,
  type Effect,
  type GameEvent,
  type LaneState,
  type MatchState,
  type StuckSticker,
  type TargetStep
} from './models'
import { CHOSEN_TARGETS } from './templates'
import { drawCards, moveSticker, peel } from './zones'

export const PROMPTS: Record<string, string> = {
  boost: 'Choose a friendly sticker to strengthen',
  weaken: 'Choose an enemy sticker to weaken',
  peel: 'Choose an enemy sticker to peel',
  move: 'Choose a sticker to move to the other lane'
}

/**
 * Public state as it stood immediately before the card was stuck.
 *
 * Captured up front so a condition can never accidentally read the board
 * the card itself has already changed.
 */
export interface Snapshot {
  readonly hadFriendlyStickerInLane: boolean
  readonly lanePowerSelf: number
  readonly lanePowerEnemy: number
  readonly enemyCharacterHealth: number
  readonly openLaneCount: number
}

/**
 * Who is acting, where, and with which card. Identified by id, never by
 * object, so the same context drives the live match and every simulated
 * copy of it.
 */
export interface PlayContext {
  readonly side: Side
  readonly laneId: LaneId
  readonly instanceId: string
  readonly effects: readonly Effect[]
  readonly snapshot: Snapshot
}

export function captureSnapshot(state: MatchState, side: Side, lane: LaneState): Snapshot {
  const opponent = opponentOf(side)
  return {
    hadFriendlyStickerInLane: lane.stuck[side].length > 0,
    lanePowerSelf: lanePower(lane, side),
    lanePowerEnemy: lanePower(lane, opponent),
    enemyCharacterHealth: lane.characters[opponent].health,
    openLaneCount: openLanes(state).length
  }
}

export function conditionHolds(condition: Condition | null, snapshot: Snapshot): boolean {
  if (condition === null) return true
  const check = condition.check
  if (check === 'friendly_sticker_in_lane') return snapshot.hadFriendlyStickerInLane
  if (check === 'was_ahead') return snapshot.lanePowerSelf > snapshot.lanePowerEnemy
  if (check === 'was_behind') return snapshot.lanePowerSelf < snapshot.lanePowerEnemy
  if (check === 'two_lanes_open') return snapshot.openLaneCount >= 2
  if (check === 'enemy_character_health_at_most') {
    return snapshot.enemyCharacterHealth <= (condition.value ?? 0)
  }
  throw new IllegalActionError(`Unknown condition: ${check}`)
}

/**
 * Resolve `branch` effects against the snapshot.
 *
 * Branch conditions only read the pre-play board, so the concrete effect
 * list is known before a single target is chosen — the one-lane fallbacks
 * are decided the moment the card sticks.
 */
export function flatten(effects: readonly Effect[], snapshot: Snapshot): Effect[] {
  const resolved: Effect[] = []
  for (const effect of effects) {
    if (effect.op === 'branch') {
      const chosen = conditionHolds(effect.condition, snapshot) ? effect.then : effect.otherwise
      resolved.push(...flatten(chosen, snapshot))
    } else {
      resolved.push(effect)
    }
  }
  return resolved
}

// ---------------------------------------------------------------------------
// Targeting
// ---------------------------------------------------------------------------

function otherOpenLane(state: MatchState, laneId: LaneId): LaneState | null {
  for (const lane of openLanes(state)) {
    if (lane.id !== laneId) return lane
  }
  return null
}

function passesFilter(sticker: StuckSticker, effect: Effect): boolean {
  const rule = effect.filter
  if (rule === null) return true
  if (rule.maxCurrentStrength !== null && currentStrength(sticker) > rule.maxCurrentStrength) {
    return false
  }
  if (rule.maxPrintedCost !== null && sticker.instance.template.cost > rule.maxPrintedCost) {
    return false
  }
  return true
}

/**
 * Legal targets for one effect, right now.
 *
 * Only open lanes and their stickers can be targeted, and a card can never
 * target itself unless the effect explicitly says it gains Strength (which
 * the data expresses as target "self", never as a choice).
 */
export function candidates(state: MatchState, ctx: PlayContext, effect: Effect): string[] {
  const lane = state.lanes[ctx.laneId]!
  const opponent = opponentOf(ctx.side)
  const target = effect.target
  let pool: StuckSticker[]

  if (!lane.isOpen) return []
  if (target === 'friendly_sticker_in_lane') {
    pool = [...lane.stuck[ctx.side]]
  } else if (target === 'enemy_sticker_in_lane') {
    pool = [...lane.stuck[opponent]]
  } else if (target === 'friendly_sticker_in_other_lane') {
    const other = otherOpenLane(state, ctx.laneId)
    pool = other ? [...other.stuck[ctx.side]] : []
  } else if (target === 'any_stuck_sticker') {
    pool = openLanes(state).flatMap((openLane) => allStuck(openLane))
  } else {
    throw new IllegalActionError(`'${String(target)}' is not a chosen target`)
  }

  const chosen = pool.filter(
    (s) => s.instance.instanceId !== ctx.instanceId && passesFilter(s, effect)
  )
  // Design 11.3: ties resolve by play sequence, then stable id.
  chosen.sort((a, b) =>
    a.sequence === b.sequence
      ? a.instance.instanceId.localeCompare(b.instance.instanceId)
      : a.sequence - b.sequence
  )
  return chosen.map((s) => s.instance.instanceId)
}

function stepFor(effect: Effect, options: readonly string[]): TargetStep {
  return {
    effect,
    candidates: options,
    minimum: effect.optional ? 0 : 1,
    maximum: Math.min(effect.upTo, options.length),
    prompt: PROMPTS[effect.op] ?? 'Choose a target'
  }
}

function combinations<T>(items: readonly T[], size: number): T[][] {
  if (size === 0) return [[]]
  if (size > items.length) return []
  const result: T[][] = []
  const indexes = Array.from({ length: size }, (_, i) => i)
  for (;;) {
    result.push(indexes.map((i) => items[i]!))
    let position = size - 1
    while (position >= 0 && indexes[position]! === items.length - size + position) {
      position -= 1
    }
    if (position < 0) break
    indexes[position]! += 1
    for (let i = position + 1; i < size; i += 1) indexes[i] = indexes[i - 1]! + 1
  }
  return result
}

/**
 * Every legal selection for one step, smallest first.
 *
 * "Up to N" may stop early, so a two-target effect offers no-target,
 * one-target and two-target selections. Order inside a selection carries no
 * meaning, so combinations (not permutations) are enumerated.
 */
export function selectionsFor(step: TargetStep): string[][] {
  const out: string[][] = []
  for (let size = step.minimum; size <= step.maximum; size += 1) {
    out.push(...combinations(step.candidates, size))
  }
  return out
}

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

function applyAutomatic(state: MatchState, ctx: PlayContext, effect: Effect): GameEvent[] {
  const events: GameEvent[] = []
  const lane = state.lanes[ctx.laneId]!

  if (effect.op === 'draw') {
    return drawCards(state, ctx.side, effect.amount)
  }

  if (effect.op === 'boost' && effect.target === 'self') {
    const sticker = findStuck(state, ctx.instanceId)
    if (sticker === null) return events
    sticker.modifier += effect.amount
    return [
      {
        kind: 'sticker_boosted',
        data: {
          instance_id: sticker.instance.instanceId,
          amount: effect.amount,
          current_strength: currentStrength(sticker),
          lane: lane.id
        }
      }
    ]
  }

  if (effect.op === 'shield') {
    let targets: LaneState[] = []
    if (effect.target === 'allied_character_in_lane') {
      targets = [lane]
    } else if (effect.target === 'all_living_allied_characters') {
      // Closed lanes are inert and untargetable, so "each living allied
      // character" means the ones still in open lanes. In a one-lane state
      // that is only the active character.
      targets = openLanes(state)
    } else if (effect.target === 'allied_character_in_other_open_lane') {
      const other = otherOpenLane(state, ctx.laneId)
      targets = other !== null ? [other] : []
    }
    for (const targetLane of targets) {
      const character = targetLane.characters[ctx.side]
      if (!isAlive(character)) continue
      character.shield += effect.amount
      events.push({
        kind: 'shield_gained',
        data: {
          side: ctx.side,
          lane: targetLane.id,
          amount: effect.amount,
          shield: character.shield
        }
      })
    }
    return events
  }

  throw new IllegalActionError(`Unsupported effect: ${effect.op}`)
}

function applyChosen(
  state: MatchState,
  ctx: PlayContext,
  effect: Effect,
  selection: readonly string[]
): GameEvent[] {
  const events: GameEvent[] = []
  for (const instanceId of selection) {
    const sticker = findStuck(state, instanceId)
    if (sticker === null) {
      throw new IllegalActionError(`Target is no longer on the board: ${instanceId}`)
    }
    const lane = laneOf(state, instanceId)!
    if (effect.op === 'boost') {
      sticker.modifier += effect.amount
      events.push({
        kind: 'sticker_boosted',
        data: {
          instance_id: instanceId,
          amount: effect.amount,
          current_strength: currentStrength(sticker),
          lane: lane.id
        }
      })
    } else if (effect.op === 'weaken') {
      sticker.modifier -= effect.amount
      events.push({
        kind: 'sticker_weakened',
        data: {
          instance_id: instanceId,
          amount: effect.amount,
          current_strength: currentStrength(sticker),
          lane: lane.id
        }
      })
    } else if (effect.op === 'peel') {
      events.push(peel(state, lane, sticker))
    } else if (effect.op === 'move') {
      const destination = otherOpenLane(state, lane.id)
      if (destination === null) continue
      events.push(moveSticker(state, lane, destination, sticker))
    } else {
      throw new IllegalActionError(`Unsupported chosen effect: ${effect.op}`)
    }
  }
  return events
}

function validateSelection(
  effect: Effect,
  options: readonly string[],
  selection: readonly string[]
): void {
  if (new Set(selection).size !== selection.length) {
    throw new IllegalActionError('A target cannot be chosen twice')
  }
  if (selection.length > effect.upTo) {
    throw new IllegalActionError(
      `${effect.op} accepts up to ${effect.upTo} targets, got ${selection.length}`
    )
  }
  if (!effect.optional && selection.length === 0) {
    throw new IllegalActionError(`${effect.op} requires a target`)
  }
  const unknown = selection.filter((t) => !options.includes(t))
  if (unknown.length > 0) {
    throw new IllegalActionError(`Illegal target(s): ${unknown.join(', ')}`)
  }
}

/**
 * Resolve the ability in written order, one step at a time.
 *
 * Multi-step abilities resolve completely before Power and damage are
 * recalculated; the engine only compares lanes once this returns.
 */
function walk(
  state: MatchState,
  ctx: PlayContext,
  targets: ReadonlyArray<readonly string[]>,
  stopAtMissing: boolean
): [GameEvent[], TargetStep | null] {
  const events: GameEvent[] = []
  let stepIndex = 0
  for (const effect of flatten(ctx.effects, ctx.snapshot)) {
    if (!conditionHolds(effect.condition, ctx.snapshot)) continue
    if (effect.target !== null && CHOSEN_TARGETS.has(effect.target)) {
      const options = candidates(state, ctx, effect)
      if (options.length === 0) {
        // No legal target: the effect simply does nothing.
        continue
      }
      if (stepIndex >= targets.length) {
        if (stopAtMissing) return [events, stepFor(effect, options)]
        throw new IllegalActionError(`Missing target selection for ${effect.op}`)
      }
      const selection = targets[stepIndex]!
      stepIndex += 1
      validateSelection(effect, options, selection)
      events.push(...applyChosen(state, ctx, effect, selection))
    } else {
      events.push(...applyAutomatic(state, ctx, effect))
    }
  }

  if (stepIndex !== targets.length) {
    throw new IllegalActionError('More target selections were supplied than needed')
  }
  return [events, null]
}

/** Apply the whole ability. Throws if the selection is not legal. */
export function resolve(
  state: MatchState,
  ctx: PlayContext,
  targets: ReadonlyArray<readonly string[]> = []
): GameEvent[] {
  const [events] = walk(state, ctx, targets, false)
  return events
}

/**
 * The next choice the acting side has to make, or null when the ability
 * needs nothing more. Used by the UI to highlight legal targets.
 */
export function pendingStep(
  state: MatchState,
  ctx: PlayContext,
  chosen: ReadonlyArray<readonly string[]> = []
): TargetStep | null {
  const work = cloneState(state, true)
  const [, step] = walk(work, ctx, chosen, true)
  return step
}

/**
 * Every legal complete target selection for this card in this lane.
 *
 * The AI scores each of these; the same walk decides what is legal, so the
 * AI can never consider something the player could not also do.
 */
export function enumerateTargetSequences(
  state: MatchState,
  ctx: PlayContext
): Array<Array<readonly string[]>> {
  const found: Array<Array<readonly string[]>> = []

  const recurse = (prefix: Array<readonly string[]>): void => {
    const work = cloneState(state, true)
    const [, step] = walk(work, ctx, prefix, true)
    if (step === null) {
      found.push(prefix)
      return
    }
    for (const selection of selectionsFor(step)) {
      recurse([...prefix, selection])
    }
  }

  recurse([])
  return found
}

/**
 * Whether a card could change any lane's Power if it were played.
 *
 * Used by the stalemate check: a Blank cannot, and neither can a card whose
 * only effects are Shield or Draw with no printed Strength.
 */
export function hasBoardEffect(card: CardInstance): boolean {
  if (card.hidden) {
    // A card the acting side may not look at has to be assumed dangerous.
    return true
  }
  if (card.template.strength > 0) return true

  const touchesBoard = (effects: readonly Effect[]): boolean => {
    for (const effect of effects) {
      if (['boost', 'weaken', 'move', 'peel'].includes(effect.op)) return true
      if (effect.op === 'branch' && (touchesBoard(effect.then) || touchesBoard(effect.otherwise))) {
        return true
      }
    }
    return false
  }

  return touchesBoard(card.template.effects)
}

/**
 * Design 9: a lane is only stalemated when no hand holds a card that could
 * still change it. Deck exhaustion alone never ends a lane.
 */
export function sideCanChangeLane(state: MatchState, side: Side): boolean {
  return state.sides[side].hand.some(hasBoardEffect)
}

export function anySideCanChangeLane(state: MatchState): boolean {
  return SIDES.some((side) => sideCanChangeLane(state, side))
}
