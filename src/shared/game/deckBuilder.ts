/**
 * Catalog adapter: turns collected stickers into match cards.
 *
 * This is the only bridge between the album's catalog and the game. It
 * reads characters, stickers, collections and (for Collection Match) the
 * player's inventory, and it never writes: playing or peeling a card cannot
 * touch inventory, placements, savings or vice points.
 *
 * Cards are transient. Nothing built here is persisted, and no new save
 * format exists — a card is identified by the stable sticker/character ids
 * the album already owns.
 */

import type { Character, Sticker } from '../models/catalog'
import { RARITY_PATTERN } from '../models/rarity'
import { AI, CARDS_PER_CHARACTER, COLLECTION, PLAYER, SANDBOX, type Side } from './constants'
import { DeckError } from './errors'
import {
  blankInstance,
  squadIsValid,
  squadTuple,
  type CardInstance,
  type CharacterProfile,
  type CharacterRef,
  type MatchCards,
  type MatchSetup,
  type SquadRole,
  type SquadSelection
} from './models'
import type { ProfileResolver } from './profiles'
import type { TemplateLibrary } from './templates'

/** The read-only slice of the album the game needs. */
export interface GameCatalog {
  listAllCharacters(): Character[]
  /** Throws (any error) for an unknown id. */
  getCharacter(id: string): Character
  listStickersByCharacter(characterId: string): Sticker[]
  /** null when the collection left the catalog. */
  collectionName(collectionId: string): string | null
  readonly retiredCharacterIds: ReadonlySet<string>
}

export interface GameInventory {
  totalOwned(stickerId: string): number
  getQuantity(stickerId: string, style: string): number
}

export interface GameContext {
  catalog: GameCatalog
  inventory: GameInventory
}

/** A character as the setup screen sees it. */
export interface CharacterOption {
  readonly ref: CharacterRef
  readonly profile: CharacterProfile
  readonly ownedSlots: number
  readonly selectable: boolean
  readonly problem: string
}

/**
 * Map slots 1-10 to that character's stickers.
 *
 * Throws DeckError with a readable reason instead of crashing, so the setup
 * screen can grey the character out and say why.
 */
export function characterSlots(ctx: GameContext, characterId: string): Record<number, Sticker> {
  const stickers = ctx.catalog.listStickersByCharacter(characterId)
  if (stickers.length !== CARDS_PER_CHARACTER) {
    throw new DeckError(`has ${stickers.length} stickers, needs exactly ${CARDS_PER_CHARACTER}`)
  }

  const slots: Record<number, Sticker> = {}
  const sorted = [...stickers].sort((a, b) => a.number - b.number)
  sorted.forEach((sticker, i) => {
    const position = i + 1
    if (sticker.rarity !== RARITY_PATTERN[position - 1]) {
      throw new DeckError(
        `slot ${position} is ${sticker.rarity}, expected ${RARITY_PATTERN[position - 1]}`
      )
    }
    // Hub ids carry their own slot; if they disagree with the ordering,
    // the content is malformed and guessing would mis-assign mechanics.
    if (sticker.id.startsWith('hub:')) {
      const parts = sticker.id.split(':')
      if (parts.length === 3 && /^\d+$/.test(parts[2]!) && Number(parts[2]) !== position) {
        throw new DeckError(
          `sticker ${sticker.id} sits at slot ${position} but declares slot ${parts[2]}`
        )
      }
    }
    slots[position] = sticker
  })
  return slots
}

export function characterRef(
  ctx: GameContext,
  characterId: string,
  ownedSlots = CARDS_PER_CHARACTER
): CharacterRef {
  const character = ctx.catalog.getCharacter(characterId)
  const collectionName =
    ctx.catalog.collectionName(character.collectionId) ?? character.collectionId
  return {
    id: character.id,
    name: character.name,
    collectionId: character.collectionId,
    collectionName,
    portraitImage: character.portraitImage,
    ownedSlots
  }
}

/** How many of the character's ten slots the player has collected. */
export function ownedSlotCount(ctx: GameContext, characterId: string): number {
  let slots: Record<number, Sticker>
  try {
    slots = characterSlots(ctx, characterId)
  } catch (error) {
    if (error instanceof DeckError) return 0
    throw error
  }
  return Object.values(slots).filter((sticker) => ctx.inventory.totalOwned(sticker.id) >= 1).length
}

/**
 * Every active character, with the reason for any that cannot play.
 *
 * Retired characters are excluded outright (design section 17); malformed
 * ones stay visible but unselectable so bad content is obvious.
 */
export function listCharacterOptions(
  ctx: GameContext,
  resolver: ProfileResolver,
  library: TemplateLibrary
): CharacterOption[] {
  const retired = ctx.catalog.retiredCharacterIds

  const options: CharacterOption[] = []
  for (const character of ctx.catalog.listAllCharacters()) {
    if (retired.has(character.id)) continue
    let problem = ''
    let owned = 0
    try {
      const slots = characterSlots(ctx, character.id)
      owned = Object.values(slots).filter(
        (sticker) => ctx.inventory.totalOwned(sticker.id) >= 1
      ).length
    } catch (error) {
      if (error instanceof DeckError) problem = error.message
      else throw error
    }
    const profile = resolver.resolve(character.id)
    // A profile that cannot print ten slots is a library problem, not a
    // content problem; surface it the same way rather than crashing.
    if (!problem) {
      try {
        library.slotTemplates(profile)
      } catch (error) {
        problem = String(error)
      }
    }
    options.push({
      ref: characterRef(ctx, character.id, owned),
      profile,
      ownedSlots: owned,
      selectable: !problem,
      problem
    })
  }

  options.sort((a, b) =>
    a.ref.collectionName === b.ref.collectionName
      ? a.ref.name === b.ref.name
        ? a.ref.id.localeCompare(b.ref.id)
        : a.ref.name.localeCompare(b.ref.name)
      : a.ref.collectionName.localeCompare(b.ref.collectionName)
  )
  return options
}

/**
 * The character's ten cards: template mechanics wearing sticker skins.
 *
 * Sandbox treats every slot as owned. Collection Match replaces the
 * player's uncollected slots with Blanks; the AI always gets complete decks
 * in v0.1, but a sticker the player has never collected still keeps its art
 * hidden (design 19.3).
 */
export function buildCharacterCards(
  ctx: GameContext,
  side: Side,
  characterId: string,
  profile: CharacterProfile,
  library: TemplateLibrary,
  mode: string
): CardInstance[] {
  const slots = characterSlots(ctx, characterId)
  const ref = characterRef(ctx, characterId)
  const templates = library.slotTemplates(profile)

  const cards: CardInstance[] = []
  for (let slot = 1; slot <= CARDS_PER_CHARACTER; slot += 1) {
    const sticker = slots[slot]!
    const owned = ctx.inventory.totalOwned(sticker.id) >= 1
    if (mode === COLLECTION && side === PLAYER && !owned) {
      cards.push(blankInstance(library.blank, side, ref, slot))
      continue
    }
    // Foil is cosmetic and follows what the person at the keyboard owns,
    // never who is playing the card.
    const foil = ctx.inventory.getQuantity(sticker.id, 'foil') >= 1
    const revealed = mode === SANDBOX || owned
    cards.push({
      instanceId: `${side}:${ref.id}:${slot}`,
      side,
      characterId: ref.id,
      characterName: ref.name,
      slot,
      template: templates[slot]!,
      stickerId: sticker.id,
      name: revealed ? sticker.name : 'Uncollected sticker',
      rarity: sticker.rarity,
      image: revealed ? sticker.image : null,
      flavorText: revealed ? sticker.flavorText : '',
      sound: revealed ? sticker.sound : null,
      foil: foil && revealed,
      isBlank: false,
      revealed,
      hidden: false
    })
  }
  return cards
}

/** Resolve a validated setup into every card instance the match needs. */
export function buildMatchCards(
  ctx: GameContext,
  setup: MatchSetup,
  resolver: ProfileResolver,
  library: TemplateLibrary
): MatchCards {
  if (setup.mode !== SANDBOX && setup.mode !== COLLECTION) {
    throw new DeckError(`Unknown match mode: ${String(setup.mode)}`)
  }

  const retired = ctx.catalog.retiredCharacterIds
  const squads: Record<Side, SquadSelection> = { player: setup.player, ai: setup.ai }

  const opening = { player: [] as CardInstance[], ai: [] as CardInstance[] }
  const reserve = { player: [] as CardInstance[], ai: [] as CardInstance[] }
  const characters = {
    player: {} as Record<SquadRole, CharacterRef>,
    ai: {} as Record<SquadRole, CharacterRef>
  }
  const profiles: Record<string, CharacterProfile> = {}

  for (const side of [PLAYER, AI] as const) {
    const squad = squads[side]
    validateSquad(ctx, side, squad, retired)
    const roles: Array<[SquadRole, string]> = [
      ['left', squad.left],
      ['right', squad.right],
      ['reserve', squad.reserve]
    ]
    for (const [role, characterId] of roles) {
      const profile = resolver.resolve(characterId)
      profiles[characterId] = profile
      let cards: CardInstance[]
      try {
        cards = buildCharacterCards(ctx, side, characterId, profile, library, setup.mode)
      } catch (error) {
        if (error instanceof DeckError) {
          throw new DeckError(`${safeName(ctx, characterId)} cannot play: ${error.message}`)
        }
        throw error
      }
      characters[side][role] = characterRef(ctx, characterId, ownedSlotCount(ctx, characterId))
      if (role === 'reserve') reserve[side] = cards
      else opening[side].push(...cards)
    }
  }

  return { setup, opening, reserve, characters, profiles }
}

function validateSquad(
  ctx: GameContext,
  side: Side,
  squad: SquadSelection,
  retired: ReadonlySet<string>
): void {
  if (!squadIsValid(squad)) {
    throw new DeckError(`The ${side} squad needs three distinct characters`)
  }
  for (const characterId of squadTuple(squad)) {
    try {
      ctx.catalog.getCharacter(characterId)
    } catch {
      throw new DeckError(`Unknown character: ${characterId}`)
    }
    if (retired.has(characterId)) {
      throw new DeckError(`${safeName(ctx, characterId)} is retired and cannot be selected`)
    }
  }
}

function safeName(ctx: GameContext, characterId: string): string {
  try {
    return ctx.catalog.getCharacter(characterId).name
  } catch {
    return characterId
  }
}
