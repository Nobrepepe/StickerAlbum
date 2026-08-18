import type { Sticker } from '@shared/models/catalog'
import { isStyle, type Style } from '@shared/models/rarity'
import type { CatalogIndex } from '../catalog/catalogIndex'
import type { UserStateRepository } from '../storage/userStateRepository'
import { ApplyError } from './errors'

/** Slot states used by the UI. */
export type SlotState = 'missing' | 'owned' | 'applied'

/** Placement rules and progress, always derived from actual placements. */
export class AlbumService {
  constructor(
    private readonly catalog: CatalogIndex,
    private readonly state: UserStateRepository
  ) {}

  // ---- slot state ----------------------------------------------------

  slotState(stickerId: string): SlotState {
    if (this.state.getPlacement(stickerId) !== null) return 'applied'
    if (this.state.totalOwned(stickerId) > 0) return 'owned'
    return 'missing'
  }

  appliedStyle(stickerId: string): Style | null {
    return this.state.getPlacement(stickerId)
  }

  ownedStyles(stickerId: string): Partial<Record<Style, number>> {
    return this.state.ownedStyles(stickerId)
  }

  /** Copies beyond the one conceptually used by the album placement. */
  duplicateCount(stickerId: string): number {
    const total = this.state.totalOwned(stickerId)
    return this.state.getPlacement(stickerId) ? Math.max(0, total - 1) : total
  }

  /**
   * Whether an unapplied copy in the spare pile is foil.
   *
   * Inventory is not consumed when a sticker is placed, so the foil copy on
   * the board must be subtracted from the owned foil quantity.
   */
  hasFoilSpare(stickerId: string): boolean {
    const foilOwned = this.state.getQuantity(stickerId, 'foil')
    const foilOnBoard = this.state.getPlacement(stickerId) === 'foil'
    return foilOwned - (foilOnBoard ? 1 : 0) > 0
  }

  // ---- applying ------------------------------------------------------

  /**
   * Apply (or restyle) a sticker. Returns true when an empty slot became
   * applied (i.e. progress increased).
   */
  apply(sticker: Sticker, style: Style): boolean {
    if (!isStyle(style)) throw new ApplyError(`Unsupported style: ${String(style)}`)
    if (this.state.getQuantity(sticker.id, style) < 1) {
      if (this.state.totalOwned(sticker.id) < 1) {
        throw new ApplyError(`You don't own ${sticker.name} yet.`)
      }
      throw new ApplyError(`You don't own a ${style} copy of ${sticker.name}.`)
    }
    const previous = this.state.getPlacement(sticker.id)
    this.state.setPlacement(sticker.id, style)
    this.state.save()
    return previous === null
  }

  // ---- progress ------------------------------------------------------

  characterProgress(characterId: string): [applied: number, total: number] {
    const stickers = this.catalog.listStickersByCharacter(characterId)
    const applied = stickers.filter((s) => this.state.getPlacement(s.id)).length
    return [applied, stickers.length]
  }

  isCharacterComplete(characterId: string): boolean {
    const [applied, total] = this.characterProgress(characterId)
    return total > 0 && applied === total
  }

  collectionProgress(collectionId: string): [applied: number, total: number] {
    const stickers = this.catalog.listStickersByCollection(collectionId)
    const applied = stickers.filter((s) => this.state.getPlacement(s.id)).length
    return [applied, stickers.length]
  }

  isCollectionComplete(collectionId: string): boolean {
    const [applied, total] = this.collectionProgress(collectionId)
    return total > 0 && applied === total
  }

  completedCharacters(collectionId: string): [done: number, total: number] {
    const characters = this.catalog.listCharacters(collectionId)
    const done = characters.filter((c) => this.isCharacterComplete(c.id)).length
    return [done, characters.length]
  }
}
