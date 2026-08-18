/**
 * The match engine: every state transition and every legality rule.
 *
 * The UI sends commands and renders what comes back; it never mutates state
 * and never contains a rule. The AI drives the very same functions, so it
 * can only ever do things the player could also do.
 *
 * Each command returns a new `MatchState` plus the ordered events it
 * produced, which is what makes AI simulation safe: considering a move
 * copies the match instead of touching it.
 */

import * as effects from './effects'
import {
  AI,
  CENTER,
  LEFT,
  MAX_PERSONAL_TURNS,
  NORMAL_DRAW_PER_TURN,
  OPENING_LANES,
  PLAYER,
  RIGHT,
  SIDES,
  STARTING_HAND,
  STARTING_HEALTH,
  type LaneId,
  type Side
} from './constants'
import type { PlayContext } from './effects'
import { IllegalActionError } from './errors'
import {
  actionKey,
  adhesiveCap,
  cloneState,
  isAlive,
  isFinished,
  lanePower,
  openLanes,
  opponentOf,
  type Action,
  type CardInstance,
  type CharacterState,
  type GameEvent,
  type LaneState,
  type MatchCards,
  type MatchSetup,
  type MatchState,
  type SideState,
  type TargetStep
} from './models'
import { GameRng } from './rng'
import { drawCards, stickCard } from './zones'

export const DRAW = 'draw' // a lane (or match) that nobody won

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

/**
 * Deal a match. A repeated seed with an identical setup must produce
 * identical deck orders, so the RNG is injected and used in a fixed order:
 * player deck, player hand, AI deck, AI hand.
 */
export function startMatch(
  setup: MatchSetup,
  cards: MatchCards,
  rng: GameRng | null = null
): MatchState {
  const gameplayRng = rng ?? new GameRng(setup.seed)
  // Cosmetic placement runs on its own stream: how a sticker lands can
  // never shift the gameplay shuffle.
  const cosmeticRng = new GameRng(setup.seed ^ 0x51c4e5)

  const lanes: Partial<Record<LaneId, LaneState>> = {}
  for (const [laneId, role] of [
    [LEFT, 'left'],
    [RIGHT, 'right']
  ] as Array<[LaneId, 'left' | 'right']>) {
    lanes[laneId] = {
      id: laneId,
      characters: {
        player: newCharacter(cards.characters.player[role].id, cards.characters.player[role].name),
        ai: newCharacter(cards.characters.ai[role].id, cards.characters.ai[role].name)
      },
      stuck: { player: [], ai: [] },
      isOpen: true,
      winner: null,
      closedReason: ''
    }
  }

  const state: MatchState = {
    setup,
    phase: 'opening',
    sides: { player: newSide(PLAYER), ai: newSide(AI) },
    lanes,
    active: PLAYER,
    result: null,
    cards,
    seed: setup.seed,
    turnCount: 0,
    sequence: 0,
    rng: gameplayRng,
    cosmeticRng,
    log: [],
    events: []
  }

  state.log.push({
    kind: 'setup',
    seed: setup.seed,
    mode: setup.mode,
    squads: Object.fromEntries(
      SIDES.map((side) => [
        side,
        Object.fromEntries(
          Object.entries(cards.characters[side]).map(([role, ref]) => [role, ref.id])
        )
      ])
    ),
    profiles: Object.fromEntries(
      Object.entries(cards.profiles).map(([cid, p]) => [
        cid,
        { core: p.core, style: p.style, signature: p.signature, origin: p.origin }
      ])
    )
  })

  const events: GameEvent[] = []
  for (const side of SIDES) {
    state.sides[side].deck = [...cards.opening[side]]
    events.push(...shuffleAndDeal(state, side))
  }
  events.push(...beginTurn(state))
  record(state, events)
  return state
}

function newCharacter(characterId: string, name: string): CharacterState {
  return { characterId, name, health: STARTING_HEALTH, shield: 0 }
}

function newSide(id: Side): SideState {
  return { id, hand: [], deck: [], discard: [], adhesive: 0, maxAdhesive: 0, personalTurn: 0 }
}

function shuffleAndDeal(state: MatchState, side: Side): GameEvent[] {
  const deck = state.sides[side].deck
  state.rng.shuffle(deck)
  const events: GameEvent[] = [
    { kind: 'deck_shuffled', data: { side, order: deck.map((card) => card.instanceId) } }
  ]
  events.push(...drawCards(state, side, STARTING_HAND))
  events.push(...openingHandProtection(state, side))
  return events
}

/**
 * Design 4.4: redraw the opening hand once, automatically, when it holds no
 * nonblank card costing 1 or less. The second hand is accepted whatever it
 * looks like; Blanks never satisfy the protection.
 */
function openingHandProtection(state: MatchState, side: Side): GameEvent[] {
  const hand = state.sides[side].hand
  if (hasCheapNonblank(hand)) return []

  const deck = state.sides[side].deck
  const returned = hand.map((card) => card.instanceId)
  deck.push(...hand)
  hand.length = 0
  state.rng.shuffle(deck)
  const events: GameEvent[] = [
    {
      kind: 'opening_hand_redrawn',
      data: { side, returned, order: deck.map((card) => card.instanceId) }
    }
  ]
  events.push(...drawCards(state, side, STARTING_HAND))
  return events
}

function hasCheapNonblank(hand: readonly CardInstance[]): boolean {
  return hand.some((card) => !card.isBlank && card.template.cost <= 1)
}

// ---------------------------------------------------------------------------
// Turn structure
// ---------------------------------------------------------------------------

/**
 * Design 6.1: raise the Adhesive cap, refill it, then draw — except on a
 * side's first personal turn, whose hand has just been dealt. Sudden death
 * restarts the same curve at 3.
 */
function beginTurn(state: MatchState): GameEvent[] {
  const side = state.sides[state.active]
  side.personalTurn += 1
  side.maxAdhesive = adhesiveCap(state, side.personalTurn)
  side.adhesive = side.maxAdhesive

  const events: GameEvent[] = [
    {
      kind: 'turn_started',
      data: {
        side: side.id,
        personal_turn: side.personalTurn,
        adhesive: side.adhesive,
        phase: state.phase
      }
    }
  ]
  if (side.personalTurn > 1) {
    events.push(...drawCards(state, side.id, NORMAL_DRAW_PER_TURN))
  }
  return events
}

function advanceTurn(state: MatchState, suddenDeathStarted: boolean): GameEvent[] {
  if (state.turnCount >= MAX_PERSONAL_TURNS * SIDES.length) {
    // No design rule ends this; report it instead of inventing one.
    return finish(state, null, 'unresolved', 'Turn limit reached with no side able to close a lane')
  }
  // The player always takes the first sudden-death turn.
  state.active = suddenDeathStarted ? PLAYER : opponentOf(state.active)
  return beginTurn(state)
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/** Stick one card into one open lane and resolve everything it causes. */
export function playCard(
  state: MatchState,
  instanceId: string,
  laneId: LaneId,
  targets: ReadonlyArray<readonly string[]> = [],
  drop: [number, number] | null = null
): [MatchState, GameEvent[]] {
  const next = cloneState(state)
  const [ctx, events] = beginPlay(next, instanceId, laneId, drop)
  events.push(...effects.resolve(next, ctx, targets))
  events.push(...afterAction(next))
  record(next, events)
  return [next, events]
}

/**
 * Play nothing. Design 6.3: passing is always legal, spends no Adhesive,
 * and still resolves every open lane.
 */
export function passTurn(state: MatchState): [MatchState, GameEvent[]] {
  const next = cloneState(state)
  requirePlayable(next)
  const events: GameEvent[] = [
    {
      kind: 'passed',
      data: { side: next.active, personal_turn: next.sides[next.active].personalTurn }
    }
  ]
  events.push(...afterAction(next))
  record(next, events)
  return [next, events]
}

export function applyAction(
  state: MatchState,
  action: Action,
  drop: [number, number] | null = null
): [MatchState, GameEvent[]] {
  if (action.kind === 'pass') return passTurn(state)
  return playCard(state, action.instanceId!, action.laneId!, action.targets, drop)
}

/**
 * Validate, pay, and stick. Mutates `state` in place — callers work on a
 * clone.
 */
function beginPlay(
  state: MatchState,
  instanceId: string,
  laneId: LaneId,
  drop: [number, number] | null
): [PlayContext, GameEvent[]] {
  requirePlayable(state)
  const side = state.sides[state.active]

  const card = side.hand.find((c) => c.instanceId === instanceId)
  if (!card) throw new IllegalActionError(`${instanceId} is not in the acting side's hand`)

  const lane = state.lanes[laneId]
  if (!lane) throw new IllegalActionError(`Unknown lane: ${laneId}`)
  if (!lane.isOpen) throw new IllegalActionError(`Lane ${laneId} is closed`)
  if (card.template.cost > side.adhesive) {
    throw new IllegalActionError(
      `${card.name} costs ${card.template.cost}; only ${side.adhesive} Adhesive left`
    )
  }

  const snapshot = effects.captureSnapshot(state, side.id, lane)
  side.adhesive -= card.template.cost
  side.hand.splice(side.hand.indexOf(card), 1)
  const sticker = stickCard(state, lane, card, side.id, drop)

  const events: GameEvent[] = [
    {
      kind: 'card_played',
      data: {
        side: side.id,
        instance_id: card.instanceId,
        lane: laneId,
        cost: card.template.cost,
        adhesive_left: side.adhesive,
        template: card.template.id
      }
    },
    {
      kind: 'sticker_stuck',
      data: {
        side: side.id,
        instance_id: card.instanceId,
        lane: laneId,
        strength: sticker.instance.template.strength,
        sequence: sticker.sequence,
        drop_x: Math.round(sticker.dropX * 10000) / 10000,
        drop_y: Math.round(sticker.dropY * 10000) / 10000,
        rotation: Math.round(sticker.rotation * 10000) / 10000
      }
    }
  ]
  const ctx: PlayContext = {
    side: side.id,
    laneId,
    instanceId: card.instanceId,
    effects: card.template.effects,
    snapshot
  }
  return [ctx, events]
}

function requirePlayable(state: MatchState): void {
  if (isFinished(state)) throw new IllegalActionError('The match is over')
}

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

/** Design 7 steps 9-15, in order, for a play or a pass. */
function afterAction(state: MatchState): GameEvent[] {
  state.turnCount += 1
  const events = resolveLanes(state)
  events.push(...closeStalemates(state))

  const phaseBefore = state.phase
  events.push(...evaluateOutcome(state))
  if (isFinished(state)) return events
  events.push(
    ...advanceTurn(state, phaseBefore === 'opening' && state.phase === 'sudden_death')
  )
  return events
}

/**
 * Every open lane compares Power and the stronger side deals the full
 * difference. Damage is computed for all lanes before any of it lands, so
 * one turn's strikes are simultaneous for outcome purposes.
 */
function resolveLanes(state: MatchState): GameEvent[] {
  const events: GameEvent[] = []
  const strikes: Array<[LaneState, Side, number]> = []
  for (const lane of openLanes(state)) {
    const playerPower = lanePower(lane, PLAYER)
    const aiPower = lanePower(lane, AI)
    events.push({
      kind: 'lane_power',
      data: { lane: lane.id, player: playerPower, ai: aiPower }
    })
    if (playerPower === aiPower) continue
    const attacker: Side = playerPower > aiPower ? PLAYER : AI
    strikes.push([lane, attacker, Math.abs(playerPower - aiPower)])
  }

  for (const [lane, attacker, amount] of strikes) {
    const defender = opponentOf(attacker)
    const character = lane.characters[defender]
    const absorbed = Math.min(character.shield, amount)
    character.shield -= absorbed
    const healthDamage = amount - absorbed
    character.health = Math.max(0, character.health - healthDamage)
    events.push({
      kind: 'lane_strike',
      data: {
        lane: lane.id,
        attacker,
        defender,
        amount,
        shield_absorbed: absorbed,
        health_damage: healthDamage,
        health: character.health,
        shield: character.shield
      }
    })
  }

  for (const lane of [...openLanes(state)]) {
    const fallen = SIDES.filter((side) => !isAlive(lane.characters[side]))
    if (fallen.length === 0) continue
    const winner = fallen.length === 1 ? opponentOf(fallen[0]!) : DRAW
    events.push(closeLane(state, lane, winner, 'knockout'))
  }
  return events
}

/**
 * A closed lane keeps its board on screen but becomes inert: it deals and
 * takes no damage and nothing can be played into or moved out of it.
 */
function closeLane(
  state: MatchState,
  lane: LaneState,
  winner: Side | 'draw' | null,
  reason: string
): GameEvent {
  lane.isOpen = false
  lane.winner = winner
  lane.closedReason = reason
  return {
    kind: 'lane_closed',
    data: {
      lane: lane.id,
      winner,
      reason,
      player_health: lane.characters.player.health,
      ai_health: lane.characters.ai.health
    }
  }
}

function closeStalemates(state: MatchState): GameEvent[] {
  const events: GameEvent[] = []
  for (const lane of [...openLanes(state)]) {
    if (!isStalemate(state, lane)) continue
    const playerHealth = lane.characters.player.health
    const aiHealth = lane.characters.ai.health
    const winner: Side | 'draw' =
      playerHealth > aiHealth ? PLAYER : aiHealth > playerHealth ? AI : DRAW
    events.push(closeLane(state, lane, winner, 'stalemate'))
  }
  return events
}

/**
 * Design 9. Deck exhaustion alone never ends a lane: Power keeps striking
 * every turn. Only a lane nobody can still change, with equal Power on both
 * sides, is decided on remaining Health.
 */
function isStalemate(state: MatchState, lane: LaneState): boolean {
  if (SIDES.some((side) => state.sides[side].deck.length > 0)) return false
  if (lanePower(lane, PLAYER) !== lanePower(lane, AI)) return false
  // A hand card that could alter Power might be played into either open
  // lane (movement can reach across), so any such card blocks a stalemate.
  return !effects.anySideCanChangeLane(state)
}

function evaluateOutcome(state: MatchState): GameEvent[] {
  if (state.phase === 'opening') {
    if (openLanes(state).length > 0) return []
    const winners = OPENING_LANES.map((laneId) => state.lanes[laneId]!.winner)
    const playerLanes = winners.filter((w) => w === PLAYER).length
    const aiLanes = winners.filter((w) => w === AI).length
    const drawn = winners.filter((w) => w === DRAW).length
    const detail = `lanes: ${winners[0]} / ${winners[1]}`
    if (playerLanes === 2 || (playerLanes === 1 && drawn === 1)) {
      return finish(state, PLAYER, 'opening', detail)
    }
    if (aiLanes === 2 || (aiLanes === 1 && drawn === 1)) {
      return finish(state, AI, 'opening', detail)
    }
    // One lane each, or both drawn: the reserves settle it.
    return startSuddenDeath(state)
  }

  if (state.phase === 'sudden_death') {
    const lane = state.lanes[CENTER]!
    if (lane.isOpen) return []
    const winner = lane.winner === DRAW ? null : (lane.winner as Side | null)
    return finish(state, winner, 'sudden_death', `reserve lane: ${lane.closedReason}`)
  }
  return []
}

function finish(
  state: MatchState,
  winner: Side | null,
  reason: 'opening' | 'sudden_death' | 'unresolved',
  detail = ''
): GameEvent[] {
  state.phase = 'finished'
  state.result = { winner, reason, detail }
  return [
    {
      kind: 'match_ended',
      data: {
        winner,
        reason,
        detail,
        player_turns: state.sides.player.personalTurn,
        ai_turns: state.sides.ai.personalTurn
      }
    }
  ]
}

/**
 * Design 10: the opening lanes stay on screen as an inactive record and the
 * reserves fight a fresh central lane — new decks, new five-card hands,
 * full Health, and Adhesive starting at 3.
 */
function startSuddenDeath(state: MatchState): GameEvent[] {
  state.phase = 'sudden_death'
  const cards = state.cards
  state.lanes[CENTER] = {
    id: CENTER,
    characters: {
      player: newCharacter(cards.characters.player.reserve.id, cards.characters.player.reserve.name),
      ai: newCharacter(cards.characters.ai.reserve.id, cards.characters.ai.reserve.name)
    },
    stuck: { player: [], ai: [] },
    isOpen: true,
    winner: null,
    closedReason: ''
  }

  const events: GameEvent[] = [
    {
      kind: 'sudden_death_started',
      data: {
        player_reserve: cards.characters.player.reserve.id,
        ai_reserve: cards.characters.ai.reserve.id
      }
    }
  ]
  for (const side of SIDES) {
    const sideState = state.sides[side]
    // The opening cards are done; keeping them in the discard makes the
    // log honest about what left play.
    sideState.discard.push(...sideState.hand)
    sideState.discard.push(...sideState.deck)
    sideState.hand = []
    sideState.deck = [...cards.reserve[side]]
    sideState.personalTurn = 0
    sideState.adhesive = 0
    sideState.maxAdhesive = 0
    events.push(...shuffleAndDeal(state, side))
  }
  return events
}

// ---------------------------------------------------------------------------
// Legality and targeting
// ---------------------------------------------------------------------------

/** Affordable (card, lane) pairs for the acting side, before targets. */
export function legalPlays(state: MatchState): Array<[string, LaneId]> {
  if (isFinished(state)) return []
  const side = state.sides[state.active]
  const result: Array<[string, LaneId]> = []
  for (const card of side.hand) {
    if (card.template.cost > side.adhesive) continue
    for (const lane of openLanes(state)) {
      result.push([card.instanceId, lane.id])
    }
  }
  return result
}

/**
 * Every complete legal move, targets included. Passing is always one of
 * them (design 6.3).
 */
export function legalActions(state: MatchState): Action[] {
  if (isFinished(state)) return []
  const actions: Action[] = [{ kind: 'pass', instanceId: null, laneId: null, targets: [] }]
  for (const [instanceId, laneId] of legalPlays(state)) {
    for (const targets of enumerateTargetSequences(state, instanceId, laneId)) {
      actions.push({ kind: 'play', instanceId, laneId, targets })
    }
  }
  return actions
}

export function enumerateTargetSequences(
  state: MatchState,
  instanceId: string,
  laneId: LaneId
): Array<Array<readonly string[]>> {
  const work = cloneState(state, true)
  const [ctx] = beginPlay(work, instanceId, laneId, null)
  return effects.enumerateTargetSequences(work, ctx)
}

/**
 * The next target choice for a card the player is about to commit to.
 *
 * The UI calls this after the sticker visibly sticks and before lane damage
 * resolves, then highlights `step.candidates`.
 */
export function targetStep(
  state: MatchState,
  instanceId: string,
  laneId: LaneId,
  chosen: ReadonlyArray<readonly string[]> = []
): TargetStep | null {
  const work = cloneState(state, true)
  const [ctx] = beginPlay(work, instanceId, laneId, null)
  return effects.pendingStep(work, ctx, chosen)
}

// ---------------------------------------------------------------------------
// Logging
// ---------------------------------------------------------------------------

function record(state: MatchState, events: GameEvent[]): void {
  state.events.push(...events)
  for (const event of events) {
    state.log.push({ kind: 'event', event: event.kind, data: { ...event.data } })
  }
}

export { actionKey }
