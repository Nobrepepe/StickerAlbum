/**
 * Sticker Game domain model.
 *
 * Two layers live here and never mix:
 *
 * - frozen definitions — templates, profiles, card instances, match setup.
 *   They are shared freely (including between a live match and every AI
 *   simulation of it) because nothing mutates them.
 * - mutable match state — lanes, sides, stuck stickers. `cloneState` copies
 *   exactly this layer, so simulating an action can never reach back into
 *   the match the player is looking at.
 *
 * No DOM or Electron import belongs in this package.
 */

import {
  AI,
  MAXIMUM_ADHESIVE,
  PLAYER,
  SIDES,
  type LaneId,
  type MatchMode,
  type Side,
  type TemplateKind
} from './constants'
import { GameRng } from './rng'

// ---------------------------------------------------------------------------
// Frozen definitions
// ---------------------------------------------------------------------------

/**
 * A public-state check evaluated against the board as it stood immediately
 * before the acting card was stuck.
 */
export interface Condition {
  readonly check: string
  readonly value: number | null
}

export interface TargetFilter {
  readonly maxCurrentStrength: number | null
  readonly maxPrintedCost: number | null
}

export interface Effect {
  readonly op: string
  readonly target: string | null
  readonly amount: number
  readonly optional: boolean
  readonly upTo: number
  readonly filter: TargetFilter | null
  readonly condition: Condition | null
  /** `branch` only: the design's "If two lanes are open ... Otherwise ..." */
  readonly then: readonly Effect[]
  readonly otherwise: readonly Effect[]
}

/**
 * Mechanics for one stable sticker slot. Art, name, flavor and sound come
 * from the collected sticker; everything here is authored once and reused
 * by every character sharing the archetype.
 */
export interface CardTemplate {
  readonly id: string
  readonly kind: TemplateKind
  readonly group: string
  readonly index: number
  readonly slot: number
  readonly cost: number
  readonly strength: number
  readonly text: string
  readonly effects: readonly Effect[]
}

export function sourceLabel(template: CardTemplate): string {
  const pretty = template.group
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
  if (template.kind === 'core') return `${pretty} core ${template.index}`
  if (template.kind === 'style') return `${pretty} style ${template.index}`
  if (template.kind === 'signature') return `${pretty} signature`
  return 'Missing sticker'
}

/** One Core, one Style and one Signature for a stable character id. */
export interface CharacterProfile {
  readonly characterId: string
  readonly core: string
  readonly style: string
  readonly signature: string
  readonly origin: 'derived' | 'override'
}

/**
 * One card in a match: a template's mechanics wearing a sticker's skin.
 *
 * Unowned Collection Match slots become Blanks, which deliberately carry
 * none of the unique sticker's presentation.
 */
export interface CardInstance {
  readonly instanceId: string
  readonly side: Side
  readonly characterId: string
  readonly characterName: string
  readonly slot: number
  readonly template: CardTemplate
  readonly stickerId: string | null
  readonly name: string
  readonly rarity: string | null
  readonly image: string | null
  readonly flavorText: string
  readonly sound: string | null
  readonly foil: boolean
  readonly isBlank: boolean
  /**
   * A card can be mechanically real but visually withheld: the AI plays
   * complete decks in Collection Match, and design 19.3 only promises
   * unique art and name "when owned or in Sandbox".
   */
  readonly revealed: boolean
  /** A stand-in for a card the acting side is not allowed to see at all. */
  readonly hidden: boolean
}

export function cardCost(card: CardInstance): number {
  return card.template.cost
}

/** Three distinct characters with explicit lane assignments. */
export interface SquadSelection {
  readonly left: string
  readonly right: string
  readonly reserve: string
}

export function squadTuple(squad: SquadSelection): [string, string, string] {
  return [squad.left, squad.right, squad.reserve]
}

export function squadIsValid(squad: SquadSelection): boolean {
  const ids = squadTuple(squad)
  return new Set(ids).size === 3 && ids.every((id) => Boolean(id))
}

export interface MatchSetup {
  readonly mode: MatchMode
  readonly seed: number
  readonly player: SquadSelection
  readonly ai: SquadSelection
}

export interface CharacterRef {
  readonly id: string
  readonly name: string
  readonly collectionId: string
  readonly collectionName: string
  readonly portraitImage: string | null
  readonly ownedSlots: number
}

export type SquadRole = 'left' | 'right' | 'reserve'

/**
 * Everything the engine needs to deal a match, already resolved against the
 * catalog and (for Collection Match) the player's inventory.
 */
export interface MatchCards {
  readonly setup: MatchSetup
  readonly opening: Record<Side, readonly CardInstance[]>
  readonly reserve: Record<Side, readonly CardInstance[]>
  readonly characters: Record<Side, Record<SquadRole, CharacterRef>>
  readonly profiles: Record<string, CharacterProfile>
}

export interface MatchResult {
  readonly winner: Side | null
  readonly reason: 'opening' | 'sudden_death' | 'unresolved'
  readonly detail: string
}

/**
 * A complete legal move: a pass, or a card into a lane with its full target
 * selection already made.
 */
export interface Action {
  readonly kind: 'pass' | 'play'
  readonly instanceId: string | null
  readonly laneId: LaneId | null
  readonly targets: ReadonlyArray<readonly string[]>
}

export const PASS_ACTION: Action = { kind: 'pass', instanceId: null, laneId: null, targets: [] }

/** Stable description used for deterministic AI tie-breaking. */
export function actionKey(action: Action): string {
  const targets = action.targets.map((step) => step.join(',')).join('|')
  return `${action.kind}:${action.instanceId ?? ''}:${action.laneId ?? ''}:${targets}`
}

/** One outstanding choice the acting side still has to make. */
export interface TargetStep {
  readonly effect: Effect
  readonly candidates: readonly string[]
  readonly minimum: number
  readonly maximum: number
  readonly prompt: string
}

export function stepIsOptional(step: TargetStep): boolean {
  return step.minimum === 0
}

// ---------------------------------------------------------------------------
// Mutable match state
// ---------------------------------------------------------------------------

export interface CharacterState {
  characterId: string
  name: string
  health: number
  shield: number
}

export function isAlive(character: CharacterState): boolean {
  return character.health > 0
}

export interface StuckSticker {
  readonly instance: CardInstance
  readonly side: Side
  readonly sequence: number
  modifier: number
  /** Cosmetic only: where the sticker landed inside its lane field. */
  dropX: number
  dropY: number
  rotation: number
}

/** Design 11.3: Current Strength has a minimum of 0. */
export function currentStrength(sticker: StuckSticker): number {
  return Math.max(0, sticker.instance.template.strength + sticker.modifier)
}

export interface LaneState {
  readonly id: LaneId
  characters: Record<Side, CharacterState>
  stuck: Record<Side, StuckSticker[]>
  isOpen: boolean
  winner: Side | 'draw' | null
  closedReason: string
}

export function lanePower(lane: LaneState, side: Side): number {
  return lane.stuck[side].reduce((sum, s) => sum + currentStrength(s), 0)
}

export function allStuck(lane: LaneState): StuckSticker[] {
  return SIDES.flatMap((side) => lane.stuck[side])
}

export interface SideState {
  readonly id: Side
  hand: CardInstance[]
  deck: CardInstance[]
  discard: CardInstance[]
  adhesive: number
  maxAdhesive: number
  personalTurn: number
}

/**
 * One ordered, animatable thing that happened. The UI replays these; the
 * match log records them verbatim.
 */
export interface GameEvent {
  readonly kind: string
  readonly data: Record<string, unknown>
}

export type LogEntry = Record<string, unknown>

export type MatchPhase = 'opening' | 'sudden_death' | 'finished'

export interface MatchState {
  readonly setup: MatchSetup
  phase: MatchPhase
  sides: Record<Side, SideState>
  lanes: Partial<Record<LaneId, LaneState>>
  active: Side
  result: MatchResult | null
  readonly cards: MatchCards
  readonly seed: number
  turnCount: number
  sequence: number
  rng: GameRng
  cosmeticRng: GameRng
  log: LogEntry[]
  events: GameEvent[]
}

// ---- queries -----------------------------------------------------------

export function isFinished(state: MatchState): boolean {
  return state.phase === 'finished'
}

export function lanesOf(state: MatchState): LaneState[] {
  return Object.values(state.lanes) as LaneState[]
}

export function openLanes(state: MatchState): LaneState[] {
  return lanesOf(state).filter((lane) => lane.isOpen)
}

export function openLaneIds(state: MatchState): LaneId[] {
  return openLanes(state).map((lane) => lane.id)
}

export function laneOf(state: MatchState, instanceId: string): LaneState | null {
  for (const lane of lanesOf(state)) {
    for (const sticker of allStuck(lane)) {
      if (sticker.instance.instanceId === instanceId) return lane
    }
  }
  return null
}

export function findStuck(state: MatchState, instanceId: string): StuckSticker | null {
  for (const lane of lanesOf(state)) {
    for (const sticker of allStuck(lane)) {
      if (sticker.instance.instanceId === instanceId) return sticker
    }
  }
  return null
}

export function opponentOf(side: Side): Side {
  return side === PLAYER ? AI : PLAYER
}

/**
 * Design 6.1 / 10: maximum Adhesive is the personal turn number, capped at
 * 6; sudden death starts the curve at 3 instead of 1.
 */
export function adhesiveCap(state: MatchState, personalTurn: number): number {
  const base = state.phase === 'sudden_death' ? personalTurn + 2 : personalTurn
  return Math.min(MAXIMUM_ADHESIVE, base)
}

// ---- copying -----------------------------------------------------------

function copyCharacter(character: CharacterState): CharacterState {
  return { ...character }
}

function copySticker(sticker: StuckSticker): StuckSticker {
  return { ...sticker }
}

function copyLane(lane: LaneState): LaneState {
  return {
    id: lane.id,
    characters: {
      player: copyCharacter(lane.characters.player),
      ai: copyCharacter(lane.characters.ai)
    },
    stuck: {
      player: lane.stuck.player.map(copySticker),
      ai: lane.stuck.ai.map(copySticker)
    },
    isOpen: lane.isOpen,
    winner: lane.winner,
    closedReason: lane.closedReason
  }
}

function copySide(side: SideState): SideState {
  return {
    id: side.id,
    hand: [...side.hand],
    deck: [...side.deck],
    discard: [...side.discard],
    adhesive: side.adhesive,
    maxAdhesive: side.maxAdhesive,
    personalTurn: side.personalTurn
  }
}

/**
 * Deep-copy the mutable layer only. Frozen definitions are shared.
 *
 * `forSimulation` drops the log and event history: an AI considering
 * thousands of futures should not pay to copy them, and nothing it does may
 * show up in the player's match log.
 */
export function cloneState(state: MatchState, forSimulation = false): MatchState {
  const lanes: Partial<Record<LaneId, LaneState>> = {}
  for (const lane of lanesOf(state)) lanes[lane.id] = copyLane(lane)
  return {
    setup: state.setup,
    phase: state.phase,
    sides: { player: copySide(state.sides.player), ai: copySide(state.sides.ai) },
    lanes,
    active: state.active,
    result: state.result,
    cards: state.cards,
    seed: state.seed,
    turnCount: state.turnCount,
    sequence: state.sequence,
    rng: state.rng.clone(),
    cosmeticRng: state.cosmeticRng.clone(),
    log: forSimulation ? [] : [...state.log],
    events: forSimulation ? [] : [...state.events]
  }
}

/**
 * A clone with the opponent's private information removed.
 *
 * The AI plans against this, so it cannot read the player's hand or future
 * deck order even by accident. Hidden cards keep their count by being
 * replaced with face-down placeholders.
 */
export function redactedFor(state: MatchState, side: Side): MatchState {
  const clone = cloneState(state, true)
  const other = opponentOf(side)
  const opponent = clone.sides[other]
  opponent.hand = opponent.hand.map((_, i) => faceDown(other, 'hand', i))
  opponent.deck = opponent.deck.map((_, i) => faceDown(other, 'deck', i))
  return clone
}

const HIDDEN_TEMPLATE: CardTemplate = {
  id: 'hidden.face_down',
  kind: 'blank',
  group: 'hidden',
  index: 1,
  slot: 0,
  cost: 0,
  strength: 0,
  text: 'Face-down card.',
  effects: []
}

function faceDown(side: Side, zone: string, index: number): CardInstance {
  return {
    instanceId: `${side}:hidden:${zone}:${index}`,
    side,
    characterId: '',
    characterName: '',
    slot: 0,
    template: HIDDEN_TEMPLATE,
    stickerId: null,
    name: 'Face-down card',
    rarity: null,
    image: null,
    flavorText: '',
    sound: null,
    foil: false,
    isBlank: true,
    revealed: false,
    hidden: true
  }
}

/**
 * A Blank keeps the slot number for presentation but reveals nothing about
 * the sticker the player has not collected.
 */
export function blankInstance(
  template: CardTemplate,
  side: Side,
  character: CharacterRef,
  slot: number
): CardInstance {
  return {
    instanceId: `${side}:${character.id}:${slot}`,
    side,
    characterId: character.id,
    characterName: character.name,
    slot,
    template,
    stickerId: null,
    name: 'Missing sticker',
    rarity: null,
    image: null,
    flavorText: '',
    sound: null,
    foil: false,
    isBlank: true,
    revealed: false,
    hidden: false
  }
}
