/** Adapts the renderer's bootstrap snapshot to the game's catalog ports. */

import type { CatalogSnapshot } from '@shared/ipc'
import type { UserState } from '@shared/models/userState'
import type { GameContext } from '@shared/game/deckBuilder'
import { inventoryQuantity, totalOwned } from '../store/appStore'

export function rendererGameContext(catalog: CatalogSnapshot, state: UserState): GameContext {
  const byId = new Map(catalog.characters.map((c) => [c.id, c]))
  const collectionNames = new Map(catalog.collections.map((c) => [c.id, c.name]))
  return {
    catalog: {
      listAllCharacters: () => [...catalog.characters],
      getCharacter: (id) => {
        const found = byId.get(id)
        if (!found) throw new Error(`Unknown character: ${id}`)
        return found
      },
      listStickersByCharacter: (characterId) =>
        catalog.stickers
          .filter((s) => s.characterId === characterId)
          .sort((a, b) => a.number - b.number),
      collectionName: (collectionId) => collectionNames.get(collectionId) ?? null,
      retiredCharacterIds: new Set(catalog.retiredCharacterIds)
    },
    inventory: {
      totalOwned: (stickerId) => totalOwned(state, stickerId),
      getQuantity: (stickerId, style) => inventoryQuantity(state, stickerId, style)
    }
  }
}
