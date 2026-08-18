/**
 * Indexed, read-only view over the installed hub catalog. Replaces the
 * Python app's four catalog repositories with one lookup structure (the
 * records are already validated by the World Hub loader).
 */

import type { Character, Collection, Pack, Sticker } from '@shared/models/catalog'
import { UnknownIdError } from '@shared/errors'
import type { HubCatalog } from '../worldhub/catalogSource'

export class CatalogIndex {
  readonly collections: readonly Collection[]
  readonly characters: readonly Character[]
  readonly stickers: readonly Sticker[]
  readonly packs: readonly Pack[]
  readonly retiredStickerIds: ReadonlySet<string>
  readonly retiredCharacterIds: ReadonlySet<string>

  private readonly collectionById = new Map<string, Collection>()
  private readonly characterById = new Map<string, Character>()
  private readonly stickerById = new Map<string, Sticker>()
  private readonly packById = new Map<string, Pack>()
  private readonly charactersByCollection = new Map<string, Character[]>()
  private readonly stickersByCollection = new Map<string, Sticker[]>()
  private readonly stickersByCharacter = new Map<string, Sticker[]>()

  constructor(source: HubCatalog) {
    this.collections = [...source.collections]
    this.characters = [...source.characters]
    this.stickers = [...source.stickers]
    this.packs = [...source.packs]
    this.retiredStickerIds = new Set(source.retiredStickerIds)
    this.retiredCharacterIds = new Set(source.retiredCharacterIds)

    for (const collection of this.collections) this.collectionById.set(collection.id, collection)
    for (const character of this.characters) {
      this.characterById.set(character.id, character)
      push(this.charactersByCollection, character.collectionId, character)
    }
    for (const sticker of this.stickers) {
      this.stickerById.set(sticker.id, sticker)
      push(this.stickersByCollection, sticker.collectionId, sticker)
      push(this.stickersByCharacter, sticker.characterId, sticker)
    }
    for (const list of this.stickersByCollection.values()) {
      list.sort((a, b) => a.number - b.number)
    }
    for (const list of this.stickersByCharacter.values()) {
      list.sort((a, b) => a.number - b.number)
    }
    for (const pack of this.packs) this.packById.set(pack.id, pack)
  }

  allStickerIds(): Set<string> {
    return new Set(this.stickerById.keys())
  }

  getCollection(id: string): Collection {
    const found = this.collectionById.get(id)
    if (!found) throw new UnknownIdError(`Unknown collection: ${id}`)
    return found
  }

  getCharacter(id: string): Character {
    const found = this.characterById.get(id)
    if (!found) throw new UnknownIdError(`Unknown character: ${id}`)
    return found
  }

  getSticker(id: string): Sticker {
    const found = this.stickerById.get(id)
    if (!found) throw new UnknownIdError(`Unknown sticker: ${id}`)
    return found
  }

  getPack(id: string): Pack {
    const found = this.packById.get(id)
    if (!found) throw new UnknownIdError(`Unknown pack: ${id}`)
    return found
  }

  listCharacters(collectionId: string): Character[] {
    return [...(this.charactersByCollection.get(collectionId) ?? [])]
  }

  listStickersByCollection(collectionId: string): Sticker[] {
    return [...(this.stickersByCollection.get(collectionId) ?? [])]
  }

  listStickersByCharacter(characterId: string): Sticker[] {
    return [...(this.stickersByCharacter.get(characterId) ?? [])]
  }

  /** A pack pool string names either a collection or a character. */
  resolvePool(pool: string): Sticker[] {
    if (this.collectionById.has(pool)) return this.listStickersByCollection(pool)
    if (this.characterById.has(pool)) return this.listStickersByCharacter(pool)
    return []
  }
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key)
  if (list) list.push(value)
  else map.set(key, [value])
}
