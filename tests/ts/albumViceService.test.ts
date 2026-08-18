import { describe, expect, it } from 'vitest'
import { UserStateRepository } from '@main/storage/userStateRepository'
import { AlbumService } from '@main/services/albumService'
import { ViceService } from '@main/services/viceService'
import { ApplyError, ViceError } from '@main/services/errors'
import { makeTestCatalog, tempStateRepo } from './support'

const catalog = makeTestCatalog()
const sticker = (id: string) => catalog.getSticker(id)

describe('AlbumService', () => {
  it('reports slot states from placement and inventory', () => {
    const state = tempStateRepo()
    const album = new AlbumService(catalog, state)
    expect(album.slotState('TST_001')).toBe('missing')
    state.addCopy('TST_001', 'normal')
    expect(album.slotState('TST_001')).toBe('owned')
    album.apply(sticker('TST_001'), 'normal')
    expect(album.slotState('TST_001')).toBe('applied')
  })

  it('refuses to apply what is not owned, with distinct messages', () => {
    const state = tempStateRepo()
    const album = new AlbumService(catalog, state)
    expect(() => album.apply(sticker('TST_001'), 'normal')).toThrow(/don't own Sticker 1 yet/)
    state.addCopy('TST_001', 'normal')
    expect(() => album.apply(sticker('TST_001'), 'foil')).toThrow(/don't own a foil copy/)
  })

  it('applying returns true only when the slot was empty', () => {
    const state = tempStateRepo()
    const album = new AlbumService(catalog, state)
    state.addCopy('TST_001', 'normal')
    state.addCopy('TST_001', 'foil')
    expect(album.apply(sticker('TST_001'), 'normal')).toBe(true)
    expect(album.apply(sticker('TST_001'), 'foil')).toBe(false) // restyle
    expect(album.appliedStyle('TST_001')).toBe('foil')
  })

  it('applying never consumes inventory', () => {
    const state = tempStateRepo()
    const album = new AlbumService(catalog, state)
    state.addCopy('TST_001', 'normal', 2)
    album.apply(sticker('TST_001'), 'normal')
    expect(state.getQuantity('TST_001', 'normal')).toBe(2)
  })

  it('counts duplicates beyond the placed copy', () => {
    const state = tempStateRepo()
    const album = new AlbumService(catalog, state)
    state.addCopy('TST_001', 'normal', 3)
    expect(album.duplicateCount('TST_001')).toBe(3)
    album.apply(sticker('TST_001'), 'normal')
    expect(album.duplicateCount('TST_001')).toBe(2)
  })

  it('subtracts the on-board foil from the spare-foil check', () => {
    const state = tempStateRepo()
    const album = new AlbumService(catalog, state)
    state.addCopy('TST_001', 'foil')
    album.apply(sticker('TST_001'), 'foil')
    expect(album.hasFoilSpare('TST_001')).toBe(false)
    state.addCopy('TST_001', 'foil')
    expect(album.hasFoilSpare('TST_001')).toBe(true)
  })

  it('derives character and collection progress from placements', () => {
    const state = tempStateRepo()
    const album = new AlbumService(catalog, state)
    for (let n = 1; n <= 10; n += 1) {
      const id = `TST_${String(n).padStart(3, '0')}`
      state.addCopy(id, 'normal')
      album.apply(sticker(id), 'normal')
    }
    expect(album.characterProgress('TST_C01')).toEqual([10, 10])
    expect(album.isCharacterComplete('TST_C01')).toBe(true)
    expect(album.collectionProgress('TST')).toEqual([10, 100])
    expect(album.isCollectionComplete('TST')).toBe(false)
    expect(album.completedCharacters('TST')).toEqual([1, 10])
  })

  it('rejects unsupported styles', () => {
    const album = new AlbumService(catalog, tempStateRepo())
    expect(() => album.apply(sticker('TST_001'), 'holo' as never)).toThrow(ApplyError)
  })
})

describe('ViceService', () => {
  it('values conversions by rarity', () => {
    const vice = new ViceService(tempStateRepo())
    expect(vice.conversionValue(sticker('TST_001'))).toBe(1) // common
    expect(vice.conversionValue(sticker('TST_007'))).toBe(3) // rare
    expect(vice.conversionValue(sticker('TST_009'))).toBe(8) // epic
    expect(vice.conversionValue(sticker('TST_010'))).toBe(40) // legendary
  })

  it('only spares can convert; one copy is always protected', () => {
    const state = tempStateRepo()
    const vice = new ViceService(state)
    state.addCopy('TST_010', 'normal')
    expect(() => vice.convertSpares(sticker('TST_010'))).toThrow(ViceError)
    state.addCopy('TST_010', 'normal', 2)
    const [converted, earned] = vice.convertSpares(sticker('TST_010'))
    expect(converted).toBe(2)
    expect(earned).toBe(80)
    expect(state.totalOwned('TST_010')).toBe(1)
  })

  it('protects the applied style and consumes normals first', () => {
    const state = tempStateRepo()
    const album = new AlbumService(catalog, state)
    const vice = new ViceService(state)
    state.addCopy('TST_001', 'normal', 2)
    state.addCopy('TST_001', 'foil')
    album.apply(sticker('TST_001'), 'foil')
    const [converted] = vice.convertSpares(sticker('TST_001'), 2)
    expect(converted).toBe(2)
    // The applied foil survives; the two normals went.
    expect(state.getQuantity('TST_001', 'foil')).toBe(1)
    expect(state.getQuantity('TST_001', 'normal')).toBe(0)
  })

  it('prefers keeping foil when unapplied', () => {
    const state = tempStateRepo()
    const vice = new ViceService(state)
    state.addCopy('TST_001', 'normal')
    state.addCopy('TST_001', 'foil')
    vice.convertSpares(sticker('TST_001'), 1)
    expect(state.getQuantity('TST_001', 'foil')).toBe(1)
    expect(state.getQuantity('TST_001', 'normal')).toBe(0)
  })

  it('validates conversion counts', () => {
    const state = tempStateRepo()
    const vice = new ViceService(state)
    state.addCopy('TST_001', 'normal', 3)
    expect(() => vice.convertSpares(sticker('TST_001'), 0)).toThrow(ViceError)
    expect(() => vice.convertSpares(sticker('TST_001'), 3)).toThrow(ViceError) // only 2 spares
  })

  it('manages offerings and claims with validation', () => {
    const state = tempStateRepo()
    const vice = new ViceService(state)
    expect(() => vice.addOffering('', '', 1, 1)).toThrow(ViceError)
    expect(() => vice.addOffering('Coffee', '', 0, 1)).toThrow(ViceError)
    expect(() => vice.addOffering('Coffee', '', 1, -1)).toThrow(ViceError)

    const offering = vice.addOffering('Coffee', 'One espresso', 3, 2)
    expect(vice.listOfferings()).toHaveLength(1)

    expect(() => vice.claim(offering.id)).toThrow(/more vice points/)
    state.state.vicePoints = 5
    const claimed = vice.claim(offering.id)
    expect(claimed.quantity).toBe(1)
    expect(vice.points).toBe(2)

    const updated = vice.updateOffering(offering.id, 'Espresso', '', 2, 0)
    expect(updated.name).toBe('Espresso')
    expect(() => vice.claim(offering.id)).toThrow(/sold out/)

    vice.removeOffering(offering.id)
    expect(vice.listOfferings()).toHaveLength(0)
    expect(() => vice.claim(offering.id)).toThrow(/no longer exists/)
  })

  it('persists conversions', () => {
    const state = tempStateRepo()
    const vice = new ViceService(state)
    state.addCopy('TST_009', 'normal', 3)
    vice.convertSpares(sticker('TST_009'), 2)
    const reloaded = new UserStateRepository(state.path)
    expect(reloaded.state.vicePoints).toBe(16)
    expect(reloaded.totalOwned('TST_009')).toBe(1)
  })
})
