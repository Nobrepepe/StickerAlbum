/**
 * Mutable user progress. Inventory is keyed by (stickerId, style);
 * placements by stickerId — each sticker has exactly one album slot.
 *
 * The state object is a plain JSON-friendly structure so it can cross IPC
 * unchanged. Inventory uses a composite string key via `inventoryKey`.
 */

import type { Style } from './rarity'

export const SCHEMA_VERSION = 2

export interface ViceOffering {
  id: string
  name: string
  description: string
  price: number
  quantity: number
}

export interface UserState {
  schemaVersion: number
  favoriteCharacterId: string | null
  /** Minor currency units (cents). */
  totalSaved: number
  /**
   * inventoryKey(stickerId, style) -> quantity owned (never destructively
   * reduced by applying; duplicates are derived from quantity and placement).
   */
  inventory: Record<string, number>
  /** stickerId -> applied style */
  placements: Record<string, Style>
  lastCollectionId: string | null
  vicePoints: number
  viceOfferings: ViceOffering[]
}

export function newUserState(): UserState {
  return {
    schemaVersion: SCHEMA_VERSION,
    favoriteCharacterId: null,
    totalSaved: 0,
    inventory: {},
    placements: {},
    lastCollectionId: null,
    vicePoints: 0,
    viceOfferings: []
  }
}

/**
 * Composite inventory key. " " can never appear in a sticker id
 * (legacy ids are `HGT_001`-style, hub ids are `hub:<uuid>:<slot>`).
 */
export function inventoryKey(stickerId: string, style: Style): string {
  return `${stickerId} ${style}`
}

export function splitInventoryKey(key: string): [stickerId: string, style: Style] {
  const index = key.lastIndexOf(' ')
  return [key.slice(0, index), key.slice(index + 1) as Style]
}
