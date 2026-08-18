import { describe, expect, it } from 'vitest'
import { SELECTORS } from '@shared/models/rarity'
import { PackOpeningService } from '@main/services/packService'
import { PackConfigError } from '@main/services/errors'
import { UserStateRepository } from '@main/storage/userStateRepository'
import { makePack, makeTestCatalog, seededRng, tempStateRepo, withPack } from './support'
import type { Pack } from '@shared/models/catalog'

const catalog = makeTestCatalog()

function service(pack: Pack, state = tempStateRepo(), seed = 1): PackOpeningService {
  return new PackOpeningService(withPack(catalog, pack), state, seededRng(seed))
}

describe('PackOpeningService', () => {
  it('resolves selectors to the documented rarity sets', () => {
    expect(SELECTORS['standard']).toEqual(new Set(['common', 'uncommon']))
    expect(SELECTORS['rare+']).toEqual(new Set(['rare', 'epic', 'legendary']))
  })

  it('standard packs only yield allowed rarities', () => {
    const pack = makePack([{ pool: 'TST', value: 'standard', quantity: 20 }])
    const result = service(pack).openPack('P')
    expect(result.items.every((i) => i.sticker.rarity === 'common' || i.sticker.rarity === 'uncommon')).toBe(true)
  })

  it('rare+ packs only yield rare or better', () => {
    const pack = makePack([{ pool: 'TST', value: 'rare+', quantity: 20 }])
    const result = service(pack).openPack('P')
    expect(
      result.items.every((i) => ['rare', 'epic', 'legendary'].includes(i.sticker.rarity))
    ).toBe(true)
  })

  it('applies custom rarity weights before card selection', () => {
    const pack = makePack([
      {
        quantity: 10000,
        pools: [{ pool: 'TST', weight: 1 }],
        rarityWeights: [
          ['rare', 0.7],
          ['epic', 0.25],
          ['legendary', 0.05]
        ]
      }
    ])
    const result = service(pack, tempStateRepo(), 17).openPack('P')
    const count = (rarity: string): number =>
      result.items.filter((i) => i.sticker.rarity === rarity).length
    expect(count('rare') / 10000).toBeGreaterThan(0.68)
    expect(count('rare') / 10000).toBeLessThan(0.72)
    expect(count('epic') / 10000).toBeGreaterThan(0.23)
    expect(count('epic') / 10000).toBeLessThan(0.27)
    expect(count('legendary') / 10000).toBeGreaterThan(0.04)
    expect(count('legendary') / 10000).toBeLessThan(0.06)
  })

  it('mixes character pools by weight', () => {
    const pack = makePack([
      {
        quantity: 4000,
        pools: [
          { pool: 'TST_C01', weight: 0.75 },
          { pool: 'TST_C02', weight: 0.25 }
        ],
        rarityWeights: [['common', 1.0]]
      }
    ])
    const result = service(pack, tempStateRepo(), 23).openPack('P')
    const first = result.items.filter((i) => i.sticker.characterId === 'TST_C01').length
    expect(first / 4000).toBeGreaterThan(0.72)
    expect(first / 4000).toBeLessThan(0.78)
  })

  it('include and exclude limit cards', () => {
    const pack = makePack([
      {
        quantity: 30,
        pools: [{ pool: 'TST', weight: 1 }],
        rarityWeights: [['rare', 1.0]],
        include: ['TST_007', 'TST_008'],
        exclude: ['TST_008']
      }
    ])
    const result = service(pack).openPack('P')
    expect(new Set(result.items.map((i) => i.sticker.id))).toEqual(new Set(['TST_007']))
  })

  it('respects quantities', () => {
    const pack = makePack([
      { pool: 'TST', value: 'standard', quantity: 4 },
      { pool: 'TST', value: 'rare+', quantity: 1 }
    ])
    expect(service(pack).openPack('P').items).toHaveLength(5)
  })

  it('produces duplicates from a small pool', () => {
    const pack = makePack([{ pool: 'TST', value: 'legendary', quantity: 50 }])
    const ids = service(pack).openPack('P').items.map((i) => i.sticker.id)
    expect(new Set(ids).size).toBeLessThan(ids.length)
  })

  it('is deterministic under the same seed', () => {
    const run = (): Array<[string, string]> => {
      const pack = makePack([{ pool: 'TST', value: 'any', quantity: 10 }], 0.5)
      const result = service(pack, tempStateRepo(), 99).openPack('P')
      return result.items.map((i) => [i.sticker.id, i.style])
    }
    expect(run()).toEqual(run())
  })

  it('foil rate 0 produces no foils; 1 produces only foils', () => {
    const none = service(makePack([{ pool: 'TST', value: 'any', quantity: 30 }], 0)).openPack('P')
    expect(none.items.every((i) => i.style === 'normal')).toBe(true)
    const all = service(makePack([{ pool: 'TST', value: 'any', quantity: 30 }], 1)).openPack('P')
    expect(all.items.every((i) => i.style === 'foil')).toBe(true)
  })

  it('raises config errors for unknown selectors and empty pools', () => {
    expect(() => service(makePack([{ pool: 'TST', value: 'mythic', quantity: 1 }])).openPack('P')).toThrow(
      PackConfigError
    )
    expect(() => service(makePack([{ pool: 'NOPE', value: 'any', quantity: 1 }])).openPack('P')).toThrow(
      PackConfigError
    )
  })

  it('marks the same sticker New then Duplicate within one pack', () => {
    const pack = makePack([{ pool: 'TST_C01', value: 'legendary', quantity: 3 }]) // 1-sticker pool
    const flags = service(pack).openPack('P').items.map((i) => i.isNew)
    expect(flags).toEqual([true, false, false])
  })

  it('judges New against prior inventory', () => {
    const state = tempStateRepo()
    state.addCopy('TST_010', 'normal') // legendary of character 1
    const pack = makePack([{ pool: 'TST_C01', value: 'legendary', quantity: 1 }])
    const result = service(pack, state).openPack('P')
    expect(result.items[0]!.isNew).toBe(false)
  })

  it('records savings and persists in one commit', () => {
    const state = tempStateRepo()
    const pack = makePack([{ pool: 'TST', value: 'any', quantity: 5 }])
    service(pack, state).openPack('P')
    expect(state.state.totalSaved).toBe(1000)
    // Reload from disk to prove it was committed.
    const reloaded = new UserStateRepository(state.path)
    expect(reloaded.state.totalSaved).toBe(1000)
    expect(Object.values(reloaded.state.inventory).reduce((a, b) => a + b, 0)).toBe(5)
  })
})
