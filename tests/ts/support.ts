/** Shared test fixtures: the synthetic TST catalog (10 characters × 10
 * stickers on the fixed rarity pattern) and helpers, mirroring the Python
 * suite's conftest. */

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Character, Collection, Pack, PackDistribution, Sticker } from '@shared/models/catalog'
import { RARITY_PATTERN } from '@shared/models/rarity'
import { CatalogIndex } from '@main/catalog/catalogIndex'
import type { HubCatalog } from '@main/worldhub/catalogSource'
import { UserStateRepository } from '@main/storage/userStateRepository'

export function makeTestCatalog(characterCount = 10): CatalogIndex {
  const collection: Collection = {
    id: 'TST',
    name: 'Test Collection',
    description: '',
    coverImage: null,
    themeColor: null
  }
  const characters: Character[] = []
  const stickers: Sticker[] = []
  for (let c = 1; c <= characterCount; c += 1) {
    const characterId = `TST_C${String(c).padStart(2, '0')}`
    characters.push({
      id: characterId,
      collectionId: 'TST',
      name: `Char ${c}`,
      description: '',
      portraitImage: null,
      tileImage: null,
      fullBodyImage: null
    })
    for (let position = 1; position <= 10; position += 1) {
      const number = (c - 1) * 10 + position
      stickers.push({
        id: `TST_${String(number).padStart(3, '0')}`,
        collectionId: 'TST',
        characterId,
        number,
        name: `Sticker ${number}`,
        rarity: RARITY_PATTERN[position - 1]!,
        image: null,
        flavorText: '',
        sound: null
      })
    }
  }
  const source: HubCatalog = {
    collections: [collection],
    characters,
    stickers,
    packs: [
      makePack([{ pool: 'TST', value: 'standard', quantity: 4 }, { pool: 'TST', value: 'rare+', quantity: 1 }], 0.1, 'TST_standard')
    ],
    retiredStickerIds: new Set(),
    retiredCharacterIds: new Set()
  }
  return new CatalogIndex(source)
}

export function makePack(
  distribution: Array<Partial<PackDistribution> & { quantity: number }>,
  foilRate = 0,
  packId = 'P'
): Pack {
  return {
    id: packId,
    collectionId: 'TST',
    name: 'P',
    description: '',
    price: 1000,
    foilRate,
    distribution: distribution.map((d) => ({
      pool: d.pool ?? '',
      value: d.value ?? '',
      quantity: d.quantity,
      pools: d.pools ?? [],
      rarityWeights: d.rarityWeights ?? [],
      include: d.include ?? [],
      exclude: d.exclude ?? []
    })),
    image: null
  }
}

/** Catalog index with one extra pack injected (packs are read-only data). */
export function withPack(catalog: CatalogIndex, pack: Pack): CatalogIndex {
  return new CatalogIndex({
    collections: [...catalog.collections],
    characters: [...catalog.characters],
    stickers: [...catalog.stickers],
    packs: [...catalog.packs, pack],
    retiredStickerIds: new Set(catalog.retiredStickerIds),
    retiredCharacterIds: new Set(catalog.retiredCharacterIds)
  })
}

export function tempStateRepo(knownIds: ReadonlySet<string> | null = null): UserStateRepository {
  const dir = mkdtempSync(join(tmpdir(), 'sticker-state-'))
  return new UserStateRepository(join(dir, 'user_state.json'), knownIds)
}

/** Small deterministic PRNG (mulberry32) for seeded service tests. */
export function seededRng(seed: number): { random(): number } {
  let a = seed >>> 0
  return {
    random(): number {
      a |= 0
      a = (a + 0x6d2b79f5) | 0
      let t = Math.imul(a ^ (a >>> 15), 1 | a)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }
}
