import type { Character, Collection, Sticker } from '@shared/models/catalog'
import { splitInventoryKey } from '@shared/models/userState'
import type { Style } from '@shared/models/rarity'
import type { CatalogIndex } from '../catalog/catalogIndex'
import type { UserStateRepository } from '../storage/userStateRepository'
import type { AlbumService } from './albumService'

export interface HomeSummary {
  uniqueOwned: number
  totalApplied: number
  completedCollections: number
  totalCollections: number
  /** Cents. */
  totalSaved: number
}

export interface FavoriteInfo {
  character: Character
  collection: Collection
  applied: number
  total: number
  /** Owned stickers of this character, with their owned styles. */
  ownedStickers: Array<{ sticker: Sticker; styles: Style[] }>
}

/** Aggregated statistics for the Home and Collections screens. */
export class SummaryService {
  constructor(
    private readonly catalog: CatalogIndex,
    private readonly state: UserStateRepository,
    private readonly album: AlbumService
  ) {}

  homeSummary(): HomeSummary {
    const ownedIds = new Set<string>()
    for (const [key, qty] of Object.entries(this.state.state.inventory)) {
      if (qty > 0) ownedIds.add(splitInventoryKey(key)[0])
    }
    const applied = Object.keys(this.state.state.placements).length
    const allCollections = this.catalog.collections
    const completed = allCollections.filter((c) => this.album.isCollectionComplete(c.id)).length
    return {
      uniqueOwned: ownedIds.size,
      totalApplied: applied,
      completedCollections: completed,
      totalCollections: allCollections.length,
      totalSaved: this.state.state.totalSaved
    }
  }

  favoriteInfo(): FavoriteInfo | null {
    const favId = this.state.state.favoriteCharacterId
    if (!favId) return null
    let character: Character
    try {
      character = this.catalog.getCharacter(favId)
    } catch {
      // Favorite points at a character no longer in the catalog.
      return null
    }
    const collection = this.catalog.getCollection(character.collectionId)
    const [applied, total] = this.album.characterProgress(favId)
    const owned: FavoriteInfo['ownedStickers'] = []
    for (const sticker of this.catalog.listStickersByCharacter(favId)) {
      const styles = Object.keys(this.state.ownedStyles(sticker.id)) as Style[]
      if (styles.length > 0) owned.push({ sticker, styles })
    }
    return { character, collection, applied, total, ownedStickers: owned }
  }
}
