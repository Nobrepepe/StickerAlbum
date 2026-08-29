/** World Hub consumer acceptance tests, driven by the shared fixtures. */

import {
  createWriteStream,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import yazl from 'yazl'
import {
  loadPackage,
  PackageError,
  readCurrentPointer
} from '@worldhub-kit/js/package-reader.mjs'
import { extractZipSafely } from '@worldhub-kit/js/zip-reader.mjs'
import {
  WorldHubConsumer,
  characterIdentity,
  type ConsumerPaths
} from '@main/worldhub/consumerService'
import { loadInstalledCatalog, type HubCatalog } from '@main/worldhub/catalogSource'
import { UserStateRepository } from '@main/storage/userStateRepository'
import { RARITY_PATTERN } from '@shared/models/rarity'
import type { Character, Sticker } from '@shared/models/catalog'

const FIXTURES = resolve(__dirname, '..', 'fixtures', 'worldhub')
const EXPECTED = JSON.parse(readFileSync(join(FIXTURES, 'expected.json'), 'utf-8'))

let paths: ConsumerPaths
let consumer: WorldHubConsumer

beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), 'worldhub-test-'))
  paths = {
    contentRoot: join(root, 'worldhub-content'),
    mediaRoot: join(root, 'media', 'worldhub'),
    userStateFile: join(root, 'user_state.json')
  }
  consumer = new WorldHubConsumer(paths)
})

async function install(name: string): Promise<ReturnType<WorldHubConsumer['activate']>> {
  const staged = await consumer.stageZip(join(FIXTURES, name))
  return consumer.activate(staged)
}

function catalog(): HubCatalog {
  const result = loadInstalledCatalog(consumer)
  if (result === null) throw new Error('no catalog installed')
  return result
}

function stateRepo(cat?: HubCatalog): UserStateRepository {
  const known = cat ? new Set(cat.stickers.map((s) => s.id)) : null
  return new UserStateRepository(paths.userStateFile, known)
}

function charactersOf(cat: HubCatalog, collectionId: string): Character[] {
  return cat.characters.filter((c) => c.collectionId === collectionId)
}

function stickersOf(cat: HubCatalog, characterId: string): Sticker[] {
  return cat.stickers
    .filter((s) => s.characterId === characterId)
    .sort((a, b) => a.number - b.number)
}

function mediaFileExists(relative: string): boolean {
  return existsSync(join(paths.mediaRoot, '..', relative))
}

describe('install and catalog', () => {
  it('creates collection, characters, stickers, and packs from a publication', async () => {
    await install('valid-v1.zip')
    const cat = catalog()

    expect(cat.collections).toHaveLength(1)
    const collection = cat.collections[0]!
    expect(collection.name).toBe('Emberfall Collection')
    expect(collection.id).toBe(EXPECTED.productionId)

    const characters = charactersOf(cat, collection.id)
    expect(characters).toHaveLength(EXPECTED.characterIds.length)
    for (const character of characters) {
      const stickers = stickersOf(cat, character.id)
      expect(stickers).toHaveLength(10)
      expect(stickers.map((s) => s.rarity)).toEqual([...RARITY_PATTERN])
      for (const sticker of stickers) {
        expect(sticker.image, 'sticker media copied into served assets').toBeTruthy()
      }
    }

    const packs = cat.packs.filter((p) => p.collectionId === collection.id)
    expect(packs).toHaveLength(2)
    const ember = packs.find((p) => p.name === 'Ember Pack')!
    expect(ember.price).toBe(250)
    expect(ember.distribution.reduce((n, d) => n + d.quantity, 0)).toBe(5)
    expect(ember.distribution[0]!.value).toBe('standard')
    expect(ember.distribution[0]!.pool).toBe(collection.id)

    const legendary = stickersOf(cat, characters[0]!.id).find((s) => s.number % 10 === 0)!
    expect(legendary.sound, 'legendary voice line included').toBeTruthy()
  })
})

describe('ownership across updates', () => {
  function ownFirstStickers(): { character: Character; stickers: Sticker[] } {
    const cat = catalog()
    const collection = cat.collections[0]!
    const character = charactersOf(cat, collection.id)[0]!
    const stickers = stickersOf(cat, character.id)
    const repo = stateRepo(cat)
    for (const sticker of stickers.slice(0, 3)) {
      repo.addCopy(sticker.id, 'normal')
    }
    repo.setPlacement(stickers[0]!.id, 'normal')
    repo.save()
    return { character, stickers }
  }

  it('keeps ownership and placements across an update with renames', async () => {
    await install('valid-v1.zip')
    const { character, stickers } = ownFirstStickers()

    await install('valid-v2.zip')
    const cat2 = catalog()
    const repo2 = stateRepo(cat2)

    // Identity is (character uuid, slot): renames change nothing.
    const renamed = charactersOf(cat2, cat2.collections[0]!.id).find((c) => c.id === character.id)!
    expect(renamed.name).toContain('Rekindled')
    for (const sticker of stickers.slice(0, 3)) {
      expect(repo2.totalOwned(sticker.id), 'ownership keyed by stable id').toBeGreaterThanOrEqual(1)
    }
    expect(repo2.state.placements[stickers[0]!.id]).toBe('normal')
  })

  it('keeps the last definition of retired owned stickers', async () => {
    await install('valid-v1.zip')
    const cat = catalog()
    const collection = cat.collections[0]!
    const retiredCharId = characterIdentity(EXPECTED.retiredCharacterIds[0])
    const retiredSticker = stickersOf(cat, retiredCharId)[0]!
    const repo = stateRepo(cat)
    repo.addCopy(retiredSticker.id, 'normal')
    repo.save()

    await install('valid-v2.zip')
    const cat2 = catalog()
    const repo2 = stateRepo(cat2)

    expect(cat2.retiredStickerIds.has(retiredSticker.id)).toBe(true)
    const kept = cat2.stickers.find((s) => s.id === retiredSticker.id)!
    expect(kept.name).toBe(retiredSticker.name)
    expect(repo2.totalOwned(retiredSticker.id), 'ownership preserved').toBe(1)

    // Unowned stickers of the retired character are simply gone.
    const activeChars = new Set(
      charactersOf(cat2, collection.id)
        .filter((c) => !cat2.retiredCharacterIds.has(c.id))
        .map((c) => c.id)
    )
    expect(activeChars.has(retiredCharId)).toBe(false)
  })

  it('rollback restores the prior presentation', async () => {
    const names = (): Set<string> => {
      const cat = catalog()
      return new Set(charactersOf(cat, cat.collections[0]!.id).map((c) => c.name))
    }

    await install('valid-v1.zip')
    const v1Names = names()
    await install('valid-v2.zip')
    expect([...names()].some((name) => name.includes('Rekindled'))).toBe(true)
    consumer.rollback(EXPECTED.productionId)
    expect(names()).toEqual(v1Names)
  })
})

describe('safety', () => {
  it.each([
    'corrupt-checksum.zip',
    'unlisted-file.zip',
    'missing-asset.zip',
    'wrong-apptype.zip',
    'unsupported-protocol.zip',
    'traversal.zip'
  ])('%s changes neither catalog nor progress', async (fixture) => {
    await install('valid-v1.zip')
    const cat = catalog()
    const stickerId = [...cat.stickers.map((s) => s.id)].sort()[0]!
    const repo = stateRepo(cat)
    repo.addCopy(stickerId, 'normal')
    repo.save()

    await expect(install(fixture)).rejects.toThrow(PackageError)

    const cat2 = catalog()
    expect(new Set(cat2.stickers.map((s) => s.id))).toEqual(new Set(cat.stickers.map((s) => s.id)))
    expect(stateRepo(cat2).totalOwned(stickerId)).toBe(1)
  })
})

describe('legacy mapping', () => {
  it('moves ownership explicitly and writes a backup first', async () => {
    await install('valid-v1.zip')
    const cat = catalog()
    const hubSticker = [...cat.stickers.map((s) => s.id)].sort()[0]!
    // Simulate pre-Hub ownership under a legacy id (no known-ids filter).
    const repo = stateRepo()
    repo.addCopy('TST_001', 'normal', 2)
    repo.setPlacement('TST_001', 'normal')
    repo.save()

    const moved = consumer.applyLegacyStickerMapping(repo, { TST_001: hubSticker })
    expect(moved).toBe(1)
    expect(repo.getQuantity(hubSticker, 'normal')).toBe(2)
    expect(repo.state.placements[hubSticker]).toBe('normal')
    const backups = readdirSync(join(paths.userStateFile, '..')).filter((name) =>
      name.startsWith('user_state.pre-hub-mapping-')
    )
    expect(backups.length).toBeGreaterThan(0)

    expect(() => consumer.applyLegacyStickerMapping(repo, { X: 'not-hub-id' })).toThrow(
      PackageError
    )
  })
})

describe('linked folder', () => {
  it('supports check-for-update from a linked production folder', async () => {
    const productionDir = join(mkdtempSync(join(tmpdir(), 'linked-')), 'linked-production')
    extractZipSafely(
      join(FIXTURES, 'valid-v2.zip'),
      join(productionDir, 'publications', EXPECTED.publicationV2)
    )
    writeFileSync(
      join(productionDir, 'current.json'),
      JSON.stringify({ publicationId: EXPECTED.publicationV2 })
    )

    const stagedV1 = await consumer.stageZip(join(FIXTURES, 'valid-v1.zip'))
    consumer.activate(stagedV1)
    const staged = consumer.stageLinkedFolder(productionDir)
    const preview = consumer.preview(staged, new Set())
    expect(preview.publicationId).toBe(EXPECTED.publicationV2)
    expect(preview.retiredCharacters.length).toBeGreaterThan(0)
    consumer.activate(staged)

    rmSync(productionDir, { recursive: true, force: true })
    expect(consumer.hubMode(), 'works offline from the installed cache').toBe(true)
    expect(consumer.installedProductions()[0]!.publicationId).toBe(EXPECTED.publicationV2)
  })
})

describe('contract evolution', () => {
  // World Hub can rename recipes and revise the contract; a package that
  // still speaks Package Protocol 1 has to keep installing.

  it('installs a publication with a revised contract', async () => {
    await install('renamed-recipes.zip')
    const staged = consumer.activePackage(
      consumer.installedProductions()[0]!.productionId
    )!
    // The contract was edited in the Hub four times. Its *format* is still 1,
    // and that is the only thing compatibility depends on. Protocol 2 renamed
    // the counter to `revision` precisely so the two cannot be confused.
    expect(staged.manifest['contract']['revision']).toBe(4)
    expect(staged.contract['contractFormatVersion']).toBe(1)

    const cat = catalog()
    const collection = cat.collections[0]!
    expect(collection.name).toBe('Hidden Village')
    const characters = charactersOf(cat, collection.id)
    expect(characters.map((c) => c.name)).toEqual(['Ayame'])
    const stickers = stickersOf(cat, characters[0]!.id)
    expect(stickers).toHaveLength(10)
    expect(stickers.map((s) => s.rarity)).toEqual([...RARITY_PATTERN])
  })

  it('media follows the recipes the contract declares', async () => {
    await install('renamed-recipes.zip')
    const cat = catalog()
    const collection = cat.collections[0]!
    const character = charactersOf(cat, collection.id)[0]!
    const stickers = stickersOf(cat, character.id)

    // Every sticker takes the full-size art the contract names first,
    // not the thumbnail that also ships for it.
    for (const sticker of stickers) {
      expect(sticker.image).toMatch(/-square\.webp$/)
    }
    expect(character.portraitImage).toMatch(/-portrait_3x4\.webp$/)
    expect(collection.coverImage).toMatch(/-tile_16x9\.webp$/)
    for (const relative of [
      ...stickers.map((s) => s.image!),
      character.portraitImage!,
      collection.coverImage!
    ]) {
      expect(mediaFileExists(relative), relative).toBe(true)
    }
  })

  it('reads recipe preference from the package, not hardcoded', async () => {
    const staged = await consumer.stageZip(join(FIXTURES, 'renamed-recipes.zip'))
    try {
      const pkg = staged.package_
      expect(pkg.recipesFor('stickers')).toEqual(['square', 'thumbnail_square'])
      expect(pkg.recipesFor('char_portrait')).toEqual(['portrait_3x4', 'thumbnail_square'])
      expect(pkg.recipesFor('collection_cover')).toEqual(['tile_16x9'])
      expect(pkg.recipesFor('pack_image')).toEqual(['tile_16x9'])
      // Nested per-item asset fields are declared too.
      expect(pkg.recipesFor('sticker_sound')).toEqual([])
      expect(pkg.recipesFor('nonexistent_set')).toEqual([])
    } finally {
      staged.cleanup()
    }
  })

  it('still installs a Protocol 1 publication that names retired recipes', async () => {
    // Packages published before the recipe rename are still on disk and still
    // installable: the reader resolves them through the kit's renamedFrom map
    // rather than losing the art to a name that moved.
    await install('legacy-protocol-1.zip')
    const cat = catalog()
    const collection = cat.collections[0]!
    const character = charactersOf(cat, collection.id)[0]!
    const sticker = stickersOf(cat, character.id)[0]!
    expect(sticker.image).toBeTruthy()
    expect(collection.coverImage).toContain('-landscape_16x9.')
  })

  it('still refuses a contract format the app cannot read', async () => {
    // Loosening the version gate must not loosen the format gate.
    const extractDir = mkdtempSync(join(tmpdir(), 'contract-format-'))
    extractZipSafely(join(FIXTURES, 'renamed-recipes.zip'), extractDir)
    const contractPath = join(extractDir, 'production', 'contract.json')
    const contract = JSON.parse(readFileSync(contractPath, 'utf-8'))
    contract.contractVersion = 2 // a format this app does not know
    writeFileSync(contractPath, JSON.stringify(contract))

    // Rebuild checksums for the tampered tree, then zip it back up.
    const files: string[] = []
    const walk = (dir: string, prefix: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name
        if (entry.isDirectory()) walk(join(dir, entry.name), rel)
        else files.push(rel)
      }
    }
    walk(extractDir, '')
    const checks: Record<string, string> = {}
    for (const rel of files.sort()) {
      if (rel === 'checksums.json') continue
      checks[rel] = createHash('sha256')
        .update(readFileSync(join(extractDir, ...rel.split('/'))))
        .digest('hex')
    }
    writeFileSync(join(extractDir, 'checksums.json'), JSON.stringify(checks))

    const brokenZip = join(mkdtempSync(join(tmpdir(), 'broken-')), 'bad-contract-format.zip')
    await new Promise<void>((resolvePromise, reject) => {
      const zip = new yazl.ZipFile()
      for (const rel of [...files.filter((f) => f !== 'checksums.json'), 'checksums.json']) {
        zip.addFile(join(extractDir, ...rel.split('/')), rel)
      }
      zip.outputStream
        .pipe(createWriteStream(brokenZip))
        .on('close', () => resolvePromise())
        .on('error', reject)
      zip.end()
    })

    await expect(consumer.stageZip(brokenZip)).rejects.toThrow(/contract format/)
    expect(consumer.hubMode()).toBe(false)
  })
})

describe('character art', () => {
  // The contract asks for a 16:9 tile and a 9:16 full body per character,
  // and an installed production outranks any local file.

  it('hub tile and full body reach the catalog', async () => {
    await install('character-art.zip')
    const cat = catalog()
    const character = cat.characters[0]!

    expect(character.tileImage).toMatch(/-tile_16x9\.webp$/)
    expect(character.fullBodyImage).toMatch(/-full_body_9x16\.webp$/)
    for (const relative of [character.tileImage!, character.fullBodyImage!]) {
      expect(mediaFileExists(relative), relative).toBe(true)
    }
  })

  it('finds sets by role, not by name', async () => {
    const staged = await consumer.stageZip(join(FIXTURES, 'character-art.zip'))
    try {
      const pkg = staged.package_
      expect(pkg.setForRole('character.tile')).toBe('char_tile')
      expect(pkg.setForRole('character.full_body')).toBe('char_full_body')
      expect(pkg.setForRole('character.collectible')).toBe('stickers')
      expect(pkg.setForRole('world.cover')).toBe('collection_cover')
      expect(pkg.setForRole('character.portrait')).toBeNull()
      // First match wins, so a fallback chain can be expressed in one call.
      expect(pkg.setForRole('character.portrait', 'character.tile')).toBe('char_tile')
      expect(pkg.recipesFor('char_full_body')).toEqual(['full_body_9x16', 'thumbnail_square'])
    } finally {
      staged.cleanup()
    }
  })

  it('falls back to the portrait for an older publication', async () => {
    await install('renamed-recipes.zip')
    const cat = catalog()
    const character = cat.characters[0]!

    expect(character.portraitImage).toMatch(/-portrait_3x4\.webp$/)
    expect(character.tileImage).toBe(character.portraitImage)
    expect(character.fullBodyImage).toBe(character.portraitImage)
  })

  it('ships a contract that asks for the art the app renders', () => {
    const contract = JSON.parse(
      readFileSync(resolve(__dirname, '..', '..', 'worldhub', 'application-contract.json'), 'utf-8')
    )
    const sets: Record<string, { roles: string[]; recipes: string[] }> = {}
    for (const selection of contract.entitySelections) {
      for (const record of selection.assetSets) {
        sets[record.id] = record
      }
    }
    expect(sets['char_portrait']).toBeUndefined()
    expect(sets['char_tile']!.roles).toEqual(['character.tile'])
    expect(sets['char_tile']!.recipes[0]).toBe('tile_16x9')
    expect(sets['char_full_body']!.roles).toEqual(['character.full_body'])
    expect(sets['char_full_body']!.recipes[0]).toBe('full_body_9x16')
    expect(sets['stickers']!.recipes[0]).toBe('square')
    // Every recipe the app actually renders is required of a publication.
    expect(new Set(contract.requiredRecipes)).toEqual(
      new Set(['square', 'thumbnail_square', 'tile_16x9', 'full_body_9x16'])
    )
  })
})

describe('one copy per collection', () => {
  // World Hub can republish a collection from a brand-new production.
  // The album must end up with one copy of it, not two.

  it('republishing from a new production replaces the old install', async () => {
    await install('character-art.zip')
    const first = catalog()
    const collection = first.collections[0]!
    const character = first.characters[0]!
    const sticker = stickersOf(first, character.id)[0]!
    const repo = stateRepo(first)
    repo.addCopy(sticker.id, 'normal', 2)
    repo.setPlacement(sticker.id, 'normal')
    repo.save()

    const result = await install('republished.zip')

    expect(result.replaced).toEqual([collection.id])
    expect(consumer.installedProductions()).toHaveLength(1)

    const cat = catalog()
    expect(cat.collections).toHaveLength(1)
    expect(cat.characters).toHaveLength(1)
    // The album's own invariant: ten slots per character, not twenty.
    expect(stickersOf(cat, character.id)).toHaveLength(10)
    expect(cat.stickers).toHaveLength(10)
    // Ownership is keyed by the character uuid, so it rides across.
    const repo2 = stateRepo(cat)
    expect(repo2.totalOwned(sticker.id)).toBe(2)
    expect(repo2.state.placements[sticker.id]).toBe('normal')
  })

  it('the replaced production leaves nothing behind', async () => {
    await install('character-art.zip')
    const old = consumer.installedProductions()[0]!
    const oldMedia = join(paths.mediaRoot, old.publicationId)
    expect(existsSync(oldMedia)).toBe(true)

    await install('republished.zip')

    expect(existsSync(consumer.productionDir(old.productionId))).toBe(false)
    expect(existsSync(oldMedia), 'copied media went with it').toBe(false)
    const remaining = readdirSync(paths.mediaRoot).sort()
    expect(remaining).toEqual([consumer.installedProductions()[0]!.publicationId])
  })

  it('a different collection still installs alongside', async () => {
    await install('character-art.zip')
    await install('valid-v1.zip')

    const cat = catalog()
    expect(consumer.installedProductions()).toHaveLength(2)
    expect(cat.collections).toHaveLength(2)
    expect(new Set(cat.collections.map((c) => c.name))).toEqual(
      new Set(['Hidden Village', 'Emberfall Collection'])
    )
  })

  it('reinstalling the same publication changes nothing', async () => {
    const pointers = (): unknown[] =>
      consumer
        .installedProductions()
        .map((i) => [i.productionId, i.publicationId, i.previousPublicationId])

    await install('character-art.zip')
    const before = pointers()

    const result = await install('character-art.zip')

    expect(result.replaced).toEqual([])
    expect(pointers()).toEqual(before)
    expect(catalog().stickers).toHaveLength(10)
  })

  it('the preview names the collection it will replace', async () => {
    await install('character-art.zip')
    const staged = await consumer.stageZip(join(FIXTURES, 'republished.zip'))
    try {
      const preview = consumer.preview(staged)
      expect(preview.replaces).toEqual(['StickerAlbum'])
    } finally {
      staged.cleanup()
    }

    const fresh = await consumer.stageZip(join(FIXTURES, 'valid-v1.zip'))
    try {
      expect(consumer.preview(fresh).replaces).toEqual([])
    } finally {
      fresh.cleanup()
    }
  })
})

describe('publication retention', () => {
  it('keeps only the active and previous publications', async () => {
    await install('valid-v1.zip')
    await install('valid-v2.zip')
    await install('valid-v1.zip') // a third publish of the same production

    const base = consumer.productionDir(EXPECTED.productionId)
    const kept = new Set(readdirSync(join(base, 'publications')))
    const pointer = readCurrentPointer(base)!

    expect(kept).toEqual(new Set([pointer['publicationId'], pointer['previousPublicationId']]))
    const media = new Set(readdirSync(paths.mediaRoot))
    expect(media, 'media follows the publications that are kept').toEqual(kept)
  })

  it('rollback still works after pruning', async () => {
    await install('valid-v1.zip')
    const v1Characters = new Set(catalog().characters.map((c) => c.name))
    await install('valid-v2.zip')
    expect(new Set(catalog().characters.map((c) => c.name))).not.toEqual(v1Characters)

    consumer.rollback(EXPECTED.productionId)

    expect(new Set(catalog().characters.map((c) => c.name))).toEqual(v1Characters)
  })

  it('uninstall removes the copied media too', async () => {
    await install('valid-v1.zip')
    const publication = consumer.installedProductions()[0]!.publicationId
    expect(existsSync(join(paths.mediaRoot, publication))).toBe(true)

    consumer.uninstall(EXPECTED.productionId)

    expect(existsSync(join(paths.mediaRoot, publication))).toBe(false)
    expect(consumer.hubMode()).toBe(false)
  })
})

describe('the real publication package', () => {
  it('installs the repo-root stickeralbum-4 zip end to end', async () => {
    // Whatever revision currently sits in the repo root; the file name
    // carries its publication id, so it changes on every republish.
    const repoRoot = resolve(__dirname, '..', '..')
    const realZip = readdirSync(repoRoot)
      .filter((name) => /^stickeralbum-4-.*\.zip$/.test(name))
      .sort()
      .map((name) => join(repoRoot, name))[0]
    if (!realZip) return // optional artifact

    const staged = await consumer.stageZip(realZip)
    consumer.activate(staged)

    const cat = catalog()
    expect(cat.collections).toHaveLength(1)
    expect(cat.collections[0]!.name).toBe('Hidden Village')
    // Every selected character brings a complete, illustrated ten-slot page.
    expect(cat.characters.length).toBeGreaterThan(0)
    expect(cat.stickers).toHaveLength(cat.characters.length * 10)
    for (const character of cat.characters) {
      const stickers = stickersOf(cat, character.id)
      expect(stickers, character.name).toHaveLength(10)
      expect(stickers.map((s) => s.rarity)).toEqual([...RARITY_PATTERN])
      expect(character.tileImage && mediaFileExists(character.tileImage)).toBeTruthy()
      expect(character.fullBodyImage && mediaFileExists(character.fullBodyImage)).toBeTruthy()
    }
    expect(cat.stickers.every((s) => s.image && mediaFileExists(s.image))).toBe(true)
    expect(cat.packs.length).toBeGreaterThan(0)
  })
})
