/**
 * Shared helpers for the Sticker Game tests, ported from the Python suite.
 *
 * Matches are dealt through the real engine; helpers only reach into the
 * mutable match state to set up a specific board, which is exactly what the
 * engine itself is allowed to do.
 */

import type { LaneId, MatchMode, Side } from '@shared/game/constants'
import * as engine from '@shared/game/engine'
import { buildMatchCards, type GameContext } from '@shared/game/deckBuilder'
import { defaultLibrary } from '@shared/game/defaultLibrary'
import {
  allStuck,
  lanesOf,
  type CardInstance,
  type CharacterProfile,
  type GameEvent,
  type MatchCards,
  type MatchState,
  type StuckSticker
} from '@shared/game/models'
import { ProfileResolver } from '@shared/game/profiles'
import { stickCard } from '@shared/game/zones'
import { RARITY_PATTERN } from '@shared/models/rarity'
import type { Character, Sticker } from '@shared/models/catalog'

export const PLAYER_SQUAD: [string, string, string] = ['TST_C01', 'TST_C02', 'TST_C03']
export const AI_SQUAD: [string, string, string] = ['TST_C04', 'TST_C05', 'TST_C06']

export type ProfileTriples = Record<string, [core: string, style: string, signature: string]>

/**
 * The synthetic 10×10 TST catalog with a pluggable inventory, mirroring the
 * Python conftest's game_ctx fixture.
 */
export function gameCtx(ownedStickerIds: ReadonlySet<string> | 'all' = 'all'): GameContext {
  const cast: Character[] = []
  const stickers: Sticker[] = []
  for (let c = 1; c <= 10; c += 1) {
    const characterId = `TST_C${String(c).padStart(2, '0')}`
    cast.push({
      id: characterId,
      collectionId: 'TST',
      name: `Char ${c}`,
      description: '',
      portraitImage: null,
      tileImage: null,
      fullBodyImage: null
    })
    for (let slot = 1; slot <= 10; slot += 1) {
      const number = (c - 1) * 10 + slot
      stickers.push({
        id: `TST_${String(number).padStart(3, '0')}`,
        collectionId: 'TST',
        characterId,
        number,
        name: `Sticker ${number}`,
        rarity: RARITY_PATTERN[slot - 1]!,
        image: null,
        flavorText: '',
        sound: null
      })
    }
  }
  const byId = new Map(cast.map((c) => [c.id, c]))
  const owned = (stickerId: string): boolean =>
    ownedStickerIds === 'all' || ownedStickerIds.has(stickerId)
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
      collectionName: () => 'Test Collection',
      retiredCharacterIds: new Set()
    },
    inventory: {
      totalOwned: (stickerId) => (owned(stickerId) ? 1 : 0),
      getQuantity: (stickerId, style) => (style === 'normal' && owned(stickerId) ? 1 : 0)
    }
  }
}

/** `profiles` maps character id -> [core, style, signature]. */
export function makeResolver(profiles: ProfileTriples = {}): ProfileResolver {
  const overrides: Record<string, CharacterProfile> = {}
  for (const [cid, [core, style, signature]] of Object.entries(profiles)) {
    overrides[cid] = { characterId: cid, core, style, signature, origin: 'override' }
  }
  return new ProfileResolver(overrides)
}

export interface DealOptions {
  seed?: number
  mode?: MatchMode
  player?: [string, string, string]
  ai?: [string, string, string]
  profiles?: ProfileTriples
  ctx?: GameContext
}

/** Start a real match and hand back the state and its card pool. */
export function deal(options: DealOptions = {}): [MatchState, MatchCards] {
  const {
    seed = 1,
    mode = 'sandbox',
    player = PLAYER_SQUAD,
    ai = AI_SQUAD,
    profiles = {},
    ctx = gameCtx()
  } = options
  const setup = {
    mode,
    seed,
    player: { left: player[0], right: player[1], reserve: player[2] },
    ai: { left: ai[0], right: ai[1], reserve: ai[2] }
  }
  const cards = buildMatchCards(ctx, setup, makeResolver(profiles), defaultLibrary())
  return [engine.startMatch(setup, cards), cards]
}

/** Give every character in both test squads the same profile. */
export function uniform(core: string, style: string, signature: string): ProfileTriples {
  const result: ProfileTriples = {}
  for (const cid of [...PLAYER_SQUAD, ...AI_SQUAD]) result[cid] = [core, style, signature]
  return result
}

export function cardPool(cards: MatchCards, side: Side): CardInstance[] {
  return [...cards.opening[side], ...cards.reserve[side]]
}

export function findCard(
  cards: MatchCards,
  side: Side,
  templateId: string,
  characterId: string | null = null
): CardInstance {
  for (const card of cardPool(cards, side)) {
    if (card.template.id !== templateId) continue
    if (characterId === null || card.characterId === characterId) return card
  }
  throw new Error(`No ${templateId} for ${side}`)
}

/** Replace a side's hand with specific cards, taken out of its deck. */
export function setHand(
  state: MatchState,
  cards: MatchCards,
  side: Side,
  templateIds: readonly string[],
  adhesive: number | null = null
): CardInstance[] {
  const chosen: CardInstance[] = []
  const used = new Set<string>()
  for (const templateId of templateIds) {
    const card = cardPool(cards, side).find(
      (c) => c.template.id === templateId && !used.has(c.instanceId)
    )
    if (!card) throw new Error(`No spare ${templateId} for ${side}`)
    used.add(card.instanceId)
    chosen.push(card)
  }
  state.sides[side].hand = chosen
  state.sides[side].deck = state.sides[side].deck.filter((c) => !used.has(c.instanceId))
  if (adhesive !== null) {
    state.sides[side].adhesive = adhesive
    state.sides[side].maxAdhesive = Math.max(state.sides[side].maxAdhesive, adhesive)
  }
  return chosen
}

/** Put a card straight onto the board, bypassing cost and abilities. */
export function stick(
  state: MatchState,
  cards: MatchCards,
  laneId: LaneId,
  side: Side,
  templateId: string,
  modifier = 0
): StuckSticker {
  const onBoard = new Set(
    lanesOf(state).flatMap((lane) => allStuck(lane).map((s) => s.instance.instanceId))
  )
  const card = cardPool(cards, side).find(
    (c) => c.template.id === templateId && !onBoard.has(c.instanceId)
  )
  if (!card) throw new Error(`No free ${templateId} for ${side}`)
  const sticker = stickCard(state, state.lanes[laneId]!, card, side)
  sticker.modifier = modifier
  return sticker
}

export function health(state: MatchState, laneId: LaneId, side: Side): number {
  return state.lanes[laneId]!.characters[side].health
}

export function setHealth(
  state: MatchState,
  laneId: LaneId,
  side: Side,
  value: number,
  shield = 0
): void {
  const character = state.lanes[laneId]!.characters[side]
  character.health = value
  character.shield = shield
}

export function eventKinds(events: readonly GameEvent[]): string[] {
  return events.map((event) => event.kind)
}

export function eventsOf(events: readonly GameEvent[], kind: string): GameEvent[] {
  return events.filter((event) => event.kind === kind)
}

export function onlyEvent(events: readonly GameEvent[], kind: string): GameEvent {
  const matching = eventsOf(events, kind)
  if (matching.length !== 1) throw new Error(`expected one ${kind}, got ${matching.length}`)
  return matching[0]!
}
