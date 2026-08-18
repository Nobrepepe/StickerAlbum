import { existsSync, readFileSync, renameSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import {
  inventoryKey,
  newUserState,
  SCHEMA_VERSION,
  splitInventoryKey,
  type UserState,
  type ViceOffering
} from '@shared/models/userState'
import { STYLES, isStyle, type Style } from '@shared/models/rarity'
import { AppError, StateSaveError } from '@shared/errors'
import { atomicWriteJson } from './atomicJson'

function timestamp(): string {
  const now = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  return (
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Owns the mutable user state and its JSON file. The on-disk payload uses the
 * exact snake_case schema (version 2) of the Python app, so existing files
 * and progress backups load unchanged.
 *
 * Mutating methods do NOT save automatically; callers (services) decide the
 * commit point and call save(), so a pack opening persists atomically.
 */
export class UserStateRepository {
  readonly loadWarnings: string[] = []
  state: UserState

  constructor(
    readonly path: string,
    private readonly knownStickerIds: ReadonlySet<string> | null = null
  ) {
    this.state = this.load()
  }

  // ---- loading -------------------------------------------------------

  private load(): UserState {
    if (!existsSync(this.path)) return newUserState()
    let raw: unknown
    try {
      raw = JSON.parse(readFileSync(this.path, 'utf-8'))
      if (!isRecord(raw)) throw new Error('state root is not an object')
    } catch {
      const stem = basename(this.path, extname(this.path))
      const backup = join(dirname(this.path), `${stem}.corrupt-${timestamp()}.json`)
      let message: string
      try {
        renameSync(this.path, backup)
        message = `Saved data was corrupted; backed it up to ${basename(backup)} and started fresh.`
      } catch {
        message = 'Saved data was corrupted and could not be backed up; started fresh.'
      }
      this.loadWarnings.push(message)
      return newUserState()
    }
    return this.parse(raw)
  }

  private parse(raw: Record<string, unknown>): UserState {
    const state = newUserState()

    const version = Number(raw['schema_version'] ?? SCHEMA_VERSION)
    state.schemaVersion = Number.isInteger(version) ? version : SCHEMA_VERSION

    const fav = raw['favorite_character_id']
    state.favoriteCharacterId = fav ? String(fav) : null

    const total = raw['total_saved'] ?? 0
    state.totalSaved = typeof total === 'number' && Number.isInteger(total) && total >= 0 ? total : 0

    const last = raw['last_collection_id']
    state.lastCollectionId = last ? String(last) : null

    const points = raw['vice_points'] ?? 0
    state.vicePoints =
      typeof points === 'number' && Number.isInteger(points) && points >= 0 ? points : 0

    const seenOfferings = new Set<string>()
    for (const item of asArray(raw['vice_offerings'])) {
      const offering = parseOffering(item, seenOfferings)
      if (offering) {
        state.viceOfferings.push(offering)
        seenOfferings.add(offering.id)
      } else {
        this.warn(`Ignored malformed vice offering: ${JSON.stringify(item)}`)
      }
    }

    for (const item of asArray(raw['inventory'])) {
      if (!isRecord(item)) {
        this.warn(`Ignored inventory entry with bad style/id: ${JSON.stringify(item)}`)
        continue
      }
      const sid = item['sticker_id']
      const style = item['style']
      const qty = item['quantity']
      if (!sid || !isStyle(style)) {
        this.warn(`Ignored inventory entry with bad style/id: ${JSON.stringify(item)}`)
        continue
      }
      if (typeof qty !== 'number' || !Number.isInteger(qty) || qty <= 0) {
        this.warn(`Ignored inventory entry with invalid quantity: ${JSON.stringify(item)}`)
        continue
      }
      if (this.knownStickerIds !== null && !this.knownStickerIds.has(String(sid))) {
        this.warn(`Ignored inventory entry for unknown sticker '${String(sid)}'`)
        continue
      }
      const key = inventoryKey(String(sid), style)
      state.inventory[key] = (state.inventory[key] ?? 0) + qty
    }

    for (const item of asArray(raw['placements'])) {
      if (!isRecord(item)) {
        this.warn(`Ignored placement with bad style/id: ${JSON.stringify(item)}`)
        continue
      }
      const sid = item['sticker_id']
      const style = item['style']
      if (!sid || !isStyle(style)) {
        this.warn(`Ignored placement with bad style/id: ${JSON.stringify(item)}`)
        continue
      }
      if (this.knownStickerIds !== null && !this.knownStickerIds.has(String(sid))) {
        this.warn(`Ignored placement for unknown sticker '${String(sid)}'`)
        continue
      }
      if ((state.inventory[inventoryKey(String(sid), style)] ?? 0) < 1) {
        this.warn(`Ignored placement of unowned style: ${String(sid)} (${style})`)
        continue
      }
      state.placements[String(sid)] = style
    }

    return state
  }

  private warn(message: string): void {
    this.loadWarnings.push(message)
  }

  // ---- backup / restore ----------------------------------------------

  /**
   * Replace the current state with imported data (validated the same way as
   * a normal load), persist it, and return any warnings.
   */
  importData(raw: unknown): string[] {
    if (!isRecord(raw)) throw new AppError('progress backup root is not an object')
    const before = this.loadWarnings.length
    this.state = this.parse(raw)
    this.save()
    return this.loadWarnings.slice(before)
  }

  reset(): void {
    this.state = newUserState()
    this.save()
  }

  /**
   * Erase progress tied to a collection leaving play (its stickers' owned
   * copies and placements; the favorite/last-collection pointers if they
   * reference it). Savings are deliberately untouched — deposits happened
   * regardless. Returns [copiesRemoved, placementsRemoved].
   */
  purgeProgressFor(
    stickerIds: ReadonlySet<string>,
    characterIds: ReadonlySet<string> = new Set(),
    collectionId: string | null = null
  ): [number, number] {
    let copies = 0
    for (const [key, qty] of Object.entries(this.state.inventory)) {
      if (stickerIds.has(splitInventoryKey(key)[0])) copies += qty
    }
    const placements = Object.keys(this.state.placements).filter((sid) =>
      stickerIds.has(sid)
    ).length
    this.state.inventory = Object.fromEntries(
      Object.entries(this.state.inventory).filter(([key]) => !stickerIds.has(splitInventoryKey(key)[0]))
    )
    this.state.placements = Object.fromEntries(
      Object.entries(this.state.placements).filter(([sid]) => !stickerIds.has(sid))
    )
    if (this.state.favoriteCharacterId !== null && characterIds.has(this.state.favoriteCharacterId)) {
      this.state.favoriteCharacterId = null
    }
    if (collectionId !== null && this.state.lastCollectionId === collectionId) {
      this.state.lastCollectionId = null
    }
    this.save()
    return [copies, placements]
  }

  // ---- saving --------------------------------------------------------

  toPayload(): Record<string, unknown> {
    const inventory = Object.entries(this.state.inventory)
      .map(([key, quantity]) => {
        const [stickerId, style] = splitInventoryKey(key)
        return { sticker_id: stickerId, style, quantity }
      })
      .sort((a, b) =>
        a.sticker_id === b.sticker_id
          ? a.style.localeCompare(b.style)
          : a.sticker_id.localeCompare(b.sticker_id)
      )
    const placements = Object.entries(this.state.placements)
      .map(([sticker_id, style]) => ({ sticker_id, style }))
      .sort((a, b) => a.sticker_id.localeCompare(b.sticker_id))
    return {
      schema_version: this.state.schemaVersion,
      favorite_character_id: this.state.favoriteCharacterId,
      total_saved: this.state.totalSaved,
      last_collection_id: this.state.lastCollectionId,
      vice_points: this.state.vicePoints,
      vice_offerings: this.state.viceOfferings.map((o) => ({
        id: o.id,
        name: o.name,
        description: o.description,
        price: o.price,
        quantity: o.quantity
      })),
      inventory,
      placements
    }
  }

  /** Atomic write: temp file in the same directory, then rename. */
  save(): void {
    try {
      atomicWriteJson(this.path, this.toPayload())
    } catch (error) {
      throw new StateSaveError(`Could not save your progress: ${String(error)}`)
    }
  }

  // ---- inventory -----------------------------------------------------

  getQuantity(stickerId: string, style: Style): number {
    return this.state.inventory[inventoryKey(stickerId, style)] ?? 0
  }

  totalOwned(stickerId: string): number {
    return STYLES.reduce((sum, style) => sum + this.getQuantity(stickerId, style), 0)
  }

  ownedStyles(stickerId: string): Partial<Record<Style, number>> {
    const result: Partial<Record<Style, number>> = {}
    for (const style of STYLES) {
      const quantity = this.getQuantity(stickerId, style)
      if (quantity > 0) result[style] = quantity
    }
    return result
  }

  addCopy(stickerId: string, style: Style, count = 1): void {
    if (!isStyle(style)) throw new AppError(`Unsupported style: ${String(style)}`)
    if (count < 1) throw new AppError('count must be positive')
    const key = inventoryKey(stickerId, style)
    this.state.inventory[key] = (this.state.inventory[key] ?? 0) + count
  }

  removeCopy(stickerId: string, style: Style, count = 1): void {
    if (!isStyle(style) || count < 1) throw new AppError('Invalid copy removal')
    const key = inventoryKey(stickerId, style)
    const current = this.state.inventory[key] ?? 0
    if (current < count) throw new AppError('Not enough copies')
    const remaining = current - count
    if (remaining > 0) {
      this.state.inventory[key] = remaining
    } else {
      delete this.state.inventory[key]
    }
  }

  // ---- placements ----------------------------------------------------

  getPlacement(stickerId: string): Style | null {
    return this.state.placements[stickerId] ?? null
  }

  setPlacement(stickerId: string, style: Style): void {
    this.state.placements[stickerId] = style
  }

  // ---- misc state ----------------------------------------------------

  setFavoriteCharacter(characterId: string | null): void {
    this.state.favoriteCharacterId = characterId
    this.save()
  }

  addSavings(cents: number): void {
    this.state.totalSaved += cents
  }

  setLastCollection(collectionId: string | null): void {
    this.state.lastCollectionId = collectionId
    this.save()
  }
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function parseOffering(item: unknown, seen: ReadonlySet<string>): ViceOffering | null {
  if (!isRecord(item)) return null
  if (!('id' in item) || !('name' in item) || !('price' in item) || !('quantity' in item)) {
    return null
  }
  const id = String(item['id'])
  const name = String(item['name']).trim()
  const description = String(item['description'] ?? '').trim()
  const price = item['price']
  const quantity = item['quantity']
  if (
    !id ||
    seen.has(id) ||
    !name ||
    typeof price !== 'number' ||
    !Number.isInteger(price) ||
    price < 1 ||
    typeof quantity !== 'number' ||
    !Number.isInteger(quantity) ||
    quantity < 0
  ) {
    return null
  }
  return { id, name, description, price, quantity }
}
