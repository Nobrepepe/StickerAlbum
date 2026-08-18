import { mkdtempSync, readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { UserStateRepository } from '@main/storage/userStateRepository'
import { formatMoney } from '@shared/models/money'
import { slotRarity, RARITY_PATTERN } from '@shared/models/rarity'

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'sticker-album-test-'))
}

describe('UserStateRepository', () => {
  it('round-trips saves and loads', () => {
    const path = join(tempDir(), 'state.json')
    const repo = new UserStateRepository(path)
    repo.addCopy('HGT_008', 'normal', 2)
    repo.addCopy('HGT_008', 'foil')
    repo.setPlacement('HGT_008', 'normal')
    repo.state.favoriteCharacterId = 'HGT_C01'
    repo.addSavings(2500)
    repo.save()

    const reloaded = new UserStateRepository(path)
    expect(reloaded.getQuantity('HGT_008', 'normal')).toBe(2)
    expect(reloaded.getQuantity('HGT_008', 'foil')).toBe(1)
    expect(reloaded.getPlacement('HGT_008')).toBe('normal')
    expect(reloaded.state.favoriteCharacterId).toBe('HGT_C01')
    expect(reloaded.state.totalSaved).toBe(2500)
    expect(reloaded.loadWarnings).toEqual([])
  })

  it('gives defaults for missing optional fields', () => {
    const path = join(tempDir(), 'state.json')
    writeFileSync(path, JSON.stringify({ schema_version: 1 }))
    const repo = new UserStateRepository(path)
    expect(repo.state.totalSaved).toBe(0)
    expect(repo.state.favoriteCharacterId).toBeNull()
    expect(repo.state.inventory).toEqual({})
    expect(repo.state.placements).toEqual({})
  })

  it('rejects negative quantities with a warning', () => {
    const path = join(tempDir(), 'state.json')
    writeFileSync(
      path,
      JSON.stringify({ inventory: [{ sticker_id: 'A', style: 'normal', quantity: -3 }] })
    )
    const repo = new UserStateRepository(path)
    expect(repo.state.inventory).toEqual({})
    expect(repo.loadWarnings.some((w) => w.includes('quantity'))).toBe(true)
  })

  it('rejects unsupported styles', () => {
    const path = join(tempDir(), 'state.json')
    writeFileSync(
      path,
      JSON.stringify({ inventory: [{ sticker_id: 'A', style: 'holo', quantity: 1 }] })
    )
    const repo = new UserStateRepository(path)
    expect(repo.state.inventory).toEqual({})
    expect(repo.loadWarnings.length).toBeGreaterThan(0)
  })

  it('ignores unknown stickers when the catalog is known', () => {
    const path = join(tempDir(), 'state.json')
    writeFileSync(
      path,
      JSON.stringify({
        inventory: [
          { sticker_id: 'GOOD', style: 'normal', quantity: 1 },
          { sticker_id: 'BAD', style: 'normal', quantity: 1 }
        ]
      })
    )
    const repo = new UserStateRepository(path, new Set(['GOOD']))
    expect(repo.getQuantity('GOOD', 'normal')).toBe(1)
    expect(repo.getQuantity('BAD', 'normal')).toBe(0)
    expect(repo.loadWarnings.some((w) => w.includes('BAD'))).toBe(true)
  })

  it('rejects placements of unowned styles', () => {
    const path = join(tempDir(), 'state.json')
    writeFileSync(
      path,
      JSON.stringify({
        inventory: [{ sticker_id: 'A', style: 'normal', quantity: 1 }],
        placements: [{ sticker_id: 'A', style: 'foil' }]
      })
    )
    const repo = new UserStateRepository(path)
    expect(repo.state.placements).toEqual({})
    expect(repo.loadWarnings.length).toBeGreaterThan(0)
  })

  it('backs up a corrupted file instead of destroying it', () => {
    const dir = tempDir()
    const path = join(dir, 'state.json')
    writeFileSync(path, '{this is not json')
    const repo = new UserStateRepository(path)
    expect(repo.state.totalSaved).toBe(0)
    expect(repo.loadWarnings.length).toBeGreaterThan(0)
    const backups = readdirSync(dir).filter(
      (name) => name.startsWith('state.corrupt-') && name.endsWith('.json')
    )
    expect(backups).toHaveLength(1)
    expect(readFileSync(join(dir, backups[0]!), 'utf-8')).toBe('{this is not json')
    expect(existsSync(path)).toBe(false)
  })

  it('leaves no temp files after an atomic save', () => {
    const dir = tempDir()
    const path = join(dir, 'state.json')
    const repo = new UserStateRepository(path)
    repo.addCopy('X', 'normal')
    repo.save()
    expect(readdirSync(dir)).toEqual(['state.json'])
    const payload = JSON.parse(readFileSync(path, 'utf-8'))
    expect(payload.inventory).toEqual([{ sticker_id: 'X', style: 'normal', quantity: 1 }])
  })

  it('reads the real migrated schema (snake_case, hub ids)', () => {
    const path = join(tempDir(), 'state.json')
    writeFileSync(
      path,
      JSON.stringify({
        schema_version: 2,
        favorite_character_id: 'hub:8df5fe79-0000-0000-0000-000000000000',
        total_saved: 1500,
        last_collection_id: 'bde58470-0145-4075-bf8d-26482876c964',
        vice_points: 7,
        vice_offerings: [
          { id: 'abc', name: 'Coffee', description: 'One espresso', price: 3, quantity: 2 }
        ],
        inventory: [
          { sticker_id: 'hub:8df5fe79-0000-0000-0000-000000000000:1', style: 'normal', quantity: 3 }
        ],
        placements: [
          { sticker_id: 'hub:8df5fe79-0000-0000-0000-000000000000:1', style: 'normal' }
        ]
      })
    )
    const repo = new UserStateRepository(path)
    expect(repo.loadWarnings).toEqual([])
    expect(repo.state.vicePoints).toBe(7)
    expect(repo.state.viceOfferings).toHaveLength(1)
    expect(repo.getQuantity('hub:8df5fe79-0000-0000-0000-000000000000:1', 'normal')).toBe(3)
    expect(repo.getPlacement('hub:8df5fe79-0000-0000-0000-000000000000:1')).toBe('normal')
    // Round-trip must preserve the schema exactly.
    repo.save()
    const payload = JSON.parse(readFileSync(path, 'utf-8'))
    expect(Object.keys(payload).sort()).toEqual([
      'favorite_character_id',
      'inventory',
      'last_collection_id',
      'placements',
      'schema_version',
      'total_saved',
      'vice_offerings',
      'vice_points'
    ])
  })
})

describe('formatMoney', () => {
  it('formats Brazilian style from integer cents', () => {
    expect(formatMoney(0)).toBe('R$ 0,00')
    expect(formatMoney(2500)).toBe('R$ 25,00')
    expect(formatMoney(123456)).toBe('R$ 1.234,56')
    expect(formatMoney(-123456)).toBe('-R$ 1.234,56')
    expect(formatMoney(5)).toBe('R$ 0,05')
  })
})

describe('rarity rules', () => {
  it('keeps the fixed 3/3/2/1/1 slot pattern', () => {
    expect(RARITY_PATTERN).toHaveLength(10)
    expect(slotRarity(1)).toBe('common')
    expect(slotRarity(4)).toBe('uncommon')
    expect(slotRarity(7)).toBe('rare')
    expect(slotRarity(9)).toBe('epic')
    expect(slotRarity(10)).toBe('legendary')
    expect(() => slotRarity(0)).toThrow()
    expect(() => slotRarity(11)).toThrow()
  })
})
