/** Immutable catalog entities: authored content the user collects. */

import type { Rarity } from './rarity'

export interface Collection {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly coverImage: string | null
  readonly themeColor: string | null
}

export interface Character {
  readonly id: string
  readonly collectionId: string
  readonly name: string
  readonly description: string
  readonly portraitImage: string | null
  /** 16:9 banner (World Hub supplies it). */
  readonly tileImage: string | null
  /** 9:16 full body (World Hub supplies it). */
  readonly fullBodyImage: string | null
}

export interface Sticker {
  readonly id: string
  readonly collectionId: string
  readonly characterId: string
  readonly number: number
  readonly name: string
  readonly rarity: Rarity
  readonly image: string | null
  readonly flavorText: string
  /** Optional voice line for the flavor text. */
  readonly sound: string | null
  /** The character left an update but the sticker is owned; kept visible. */
  readonly retired?: boolean
}

export interface PackPool {
  readonly pool: string
  readonly weight: number
}

/**
 * Legacy form: pool + value. Custom distributions use pools and
 * rarityWeights instead; both forms remain supported.
 */
export interface PackDistribution {
  readonly pool: string
  readonly value: string
  readonly quantity: number
  readonly pools: readonly PackPool[]
  readonly rarityWeights: ReadonlyArray<readonly [Rarity, number]>
  readonly include: readonly string[]
  readonly exclude: readonly string[]
}

export interface Pack {
  readonly id: string
  readonly collectionId: string
  readonly name: string
  readonly description: string
  /** Minor currency units (cents). */
  readonly price: number
  readonly foilRate: number
  readonly distribution: readonly PackDistribution[]
  readonly image: string | null
}

export function packStickerCount(pack: Pack): number {
  return pack.distribution.reduce((sum, d) => sum + d.quantity, 0)
}
