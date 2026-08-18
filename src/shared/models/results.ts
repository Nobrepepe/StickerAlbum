/** Result models returned by services to the UI. */

import type { Pack, Sticker } from './catalog'
import type { Style } from './rarity'

export interface OpenedSticker {
  readonly sticker: Sticker
  readonly style: Style
  /** No copy of this sticker (any style) existed before this one. */
  readonly isNew: boolean
}

export interface PackOpenResult {
  readonly pack: Pack
  readonly items: readonly OpenedSticker[]
  /** Cents recorded into savings. */
  readonly deposit: number
}
