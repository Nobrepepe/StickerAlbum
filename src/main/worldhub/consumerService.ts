/**
 * World Hub consumer for Sticker Album.
 *
 * One World Hub production is one sticker collection; several can be
 * installed side by side. Installed publications are copied into
 * <userData>/worldhub-content/<productionId>/ and their media into the
 * served media directory per publication, so the album keeps working when
 * the Hub library is unavailable and rollback can restore the prior
 * presentation. User state (ownership, placements, savings, vices) is
 * never touched by installs.
 *
 * Sticker identity is stable by construction: hub:<characterUuid>:<slot>.
 * Renames and art updates never change ownership.
 */

import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync
} from 'node:fs'
import { extname, join } from 'node:path'
import {
  loadPackage,
  PackageError,
  PackageInfo,
  readCurrentPointer,
  type JsonObject
} from '@worldhub-kit/js/package-reader.mjs'
import { extractZipSafely } from '@worldhub-kit/js/zip-reader.mjs'
import vocabulary from '@worldhub-kit/vocabulary.json'

/** What this build understands; a package from a newer vocabulary is refused. */
const READER_OPTIONS = {
  supportedVocabularyVersion: vocabulary.vocabularyVersion,
  renamedFrom: vocabulary.renamedFrom
}
import { atomicWriteText } from '../storage/atomicJson'
import type { UserStateRepository } from '../storage/userStateRepository'
import { inventoryKey, splitInventoryKey } from '@shared/models/userState'
import type { Style } from '@shared/models/rarity'

export const APP_TYPE = 'sticker-album.collection'

export function stickerIdentity(characterHubId: string, slot: number): string {
  return `hub:${characterHubId}:${slot}`
}

export function characterIdentity(characterHubId: string): string {
  return `hub:${characterHubId}`
}

export interface UpdatePreview {
  publicationId: string
  productionName: string
  productionRevision: number
  publishedAt: string
  addedCharacters: string[]
  updatedCharacters: string[]
  retiredCharacters: string[]
  ownedRetiringStickers: number
  changedArt: number
  alreadyActive: boolean
  /**
   * Installed productions this package supersedes: the same collection
   * republished from a new World Hub production.
   */
  replaces: string[]
}

export interface InstalledProduction {
  productionId: string
  publicationId: string
  previousPublicationId: string | null
  linkedFolder: string
  receipt: JsonObject | null
}

export interface ActivationResult {
  productionId: string
  publicationId: string
  replaced: string[]
}

export class StagedPackage {
  constructor(
    readonly package_: PackageInfo,
    readonly stagingDir: string,
    readonly sourceType: 'zip' | 'folder' | 'rollback',
    readonly sourcePath: string
  ) {}

  cleanup(): void {
    rmSync(this.stagingDir, { recursive: true, force: true })
  }
}

export interface ConsumerPaths {
  /** <userData>/worldhub-content */
  contentRoot: string
  /** <userData>/media/worldhub — per-publication media folders live here. */
  mediaRoot: string
  /** <userData>/user_state.json (for the legacy-mapping backup only). */
  userStateFile: string
}

export class WorldHubConsumer {
  constructor(readonly paths: ConsumerPaths) {}

  productionDir(productionId: string): string {
    return join(this.paths.contentRoot, productionId)
  }

  private tmpRoot(): string {
    const tmp = join(this.paths.contentRoot, 'tmp')
    mkdirSync(tmp, { recursive: true })
    return tmp
  }

  // ---- staging -------------------------------------------------------

  async stageZip(zipPath: string): Promise<StagedPackage> {
    const staging = mkdtempSync(join(this.tmpRoot(), 'worldhub-stage-'))
    try {
      extractZipSafely(zipPath, staging)
      const package_ = loadPackage(staging, APP_TYPE, READER_OPTIONS)
      semanticValidation(package_)
      return new StagedPackage(package_, staging, 'zip', zipPath)
    } catch (error) {
      rmSync(staging, { recursive: true, force: true })
      throw error
    }
  }

  stageLinkedFolder(folder: string): StagedPackage {
    const pointer = readCurrentPointer(folder)
    if (pointer === null) {
      throw new PackageError('That folder is not a World Hub production folder (no current.json).')
    }
    const source = join(folder, 'publications', String(pointer['publicationId']))
    if (!existsSync(source) || !statSync(source).isDirectory()) {
      throw new PackageError("The linked folder's active publication is missing.")
    }
    const staging = mkdtempSync(join(this.tmpRoot(), 'worldhub-stage-'))
    try {
      cpSync(source, staging, { recursive: true })
      const package_ = loadPackage(staging, APP_TYPE, READER_OPTIONS)
      semanticValidation(package_)
      return new StagedPackage(package_, staging, 'folder', folder)
    } catch (error) {
      rmSync(staging, { recursive: true, force: true })
      throw error
    }
  }

  // ---- queries -------------------------------------------------------

  /**
   * Installed productions this package replaces.
   *
   * Two installs of the same collection would put the same sticker ids in
   * the catalog twice — the album would show the collection twice and every
   * character would appear to have twenty slots.
   */
  supersededProductions(package_: PackageInfo): InstalledProduction[] {
    const identity = collectionIdentity(package_)
    const superseded: InstalledProduction[] = []
    for (const install of this.installedProductions()) {
      if (install.productionId === package_.productionId) continue
      const other = this.activePackage(install.productionId)
      if (other === null) continue
      if (isSameCollection(identity, collectionIdentity(other))) {
        superseded.push(install)
      }
    }
    return superseded
  }

  /** Every installed production with its active pointer and receipt. */
  installedProductions(): InstalledProduction[] {
    const result: InstalledProduction[] = []
    const root = this.paths.contentRoot
    if (!existsSync(root) || !statSync(root).isDirectory()) return result
    const entries = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name !== 'tmp')
      .map((entry) => entry.name)
      .sort()
    for (const name of entries) {
      const pointer = readCurrentPointer(join(root, name))
      if (pointer === null) continue
      let receipt: JsonObject | null = null
      const receiptPath = join(root, name, 'receipts', `${pointer['publicationId']}.json`)
      try {
        receipt = JSON.parse(readFileSync(receiptPath, 'utf-8'))
      } catch {
        // receipts are informational
      }
      result.push({
        productionId: name,
        publicationId: String(pointer['publicationId']),
        previousPublicationId: pointer['previousPublicationId'] ?? null,
        linkedFolder: pointer['linkedFolder'] ?? '',
        receipt
      })
    }
    return result
  }

  hubMode(): boolean {
    return this.installedProductions().length > 0
  }

  activePackage(productionId: string): PackageInfo | null {
    const base = this.productionDir(productionId)
    const pointer = readCurrentPointer(base)
    if (pointer === null) return null
    const packageDir = join(base, 'publications', String(pointer['publicationId']))
    if (!existsSync(packageDir) || !statSync(packageDir).isDirectory()) return null
    return loadPackage(packageDir, APP_TYPE)
  }

  retainedPackage(productionId: string, publicationId: string): PackageInfo | null {
    const packageDir = join(this.productionDir(productionId), 'publications', publicationId)
    if (!existsSync(packageDir) || !statSync(packageDir).isDirectory()) return null
    try {
      return loadPackage(packageDir, APP_TYPE)
    } catch (error) {
      if (error instanceof PackageError) return null
      throw error
    }
  }

  preview(staged: StagedPackage, ownedHubIds: ReadonlySet<string> | null = null): UpdatePreview {
    const package_ = staged.package_
    const entities = package_.entitiesById()
    const selections = package_.content['selections'] ?? {}
    const existing = this.activePackage(package_.productionId)
    const knownCharacters = new Set<string>(
      existing ? ((existing.content['selections'] ?? {})['album_characters'] ?? []) : []
    )

    const result: UpdatePreview = {
      publicationId: package_.publicationId,
      productionName: package_.manifest['production']['name'],
      productionRevision: package_.manifest['production']['revision'],
      publishedAt: package_.manifest['publishedAt'],
      addedCharacters: [],
      updatedCharacters: [],
      retiredCharacters: [],
      ownedRetiringStickers: 0,
      changedArt: 0,
      alreadyActive: existing !== null && existing.publicationId === package_.publicationId,
      replaces: this.supersededProductions(package_).map(
        (install) => install.receipt?.['productionName'] ?? install.productionId
      )
    }
    const newCharacters: string[] = selections['album_characters'] ?? []
    for (const characterId of newCharacters) {
      const name = entities.get(characterId)?.['name'] ?? characterId
      if (knownCharacters.has(characterId)) result.updatedCharacters.push(name)
      else result.addedCharacters.push(name)
    }
    const retiring = [...knownCharacters].filter((id) => !newCharacters.includes(id))
    if (existing) {
      const oldEntities = existing.entitiesById()
      for (const characterId of retiring) {
        result.retiredCharacters.push(oldEntities.get(characterId)?.['name'] ?? characterId)
      }
    }
    if (ownedHubIds) {
      for (const characterId of retiring) {
        for (let slot = 1; slot <= 10; slot += 1) {
          if (ownedHubIds.has(stickerIdentity(characterId, slot))) {
            result.ownedRetiringStickers += 1
          }
        }
      }
    }
    if (existing) {
      const oldChecks = existing.checksums
      for (const entry of package_.assetIndex) {
        const oldEntry = existing.assetFile(entry['assetId'], [entry['recipeId']])
        if (oldEntry && oldChecks[oldEntry['path']] !== package_.checksums[entry['path']]) {
          result.changedArt += 1
        }
      }
    }
    return result
  }

  // ---- lifecycle -----------------------------------------------------

  /** Install the staged package as this production's active publication. */
  activate(staged: StagedPackage): ActivationResult {
    const package_ = staged.package_
    const productionId = package_.productionId
    const publicationId = package_.publicationId
    const base = this.productionDir(productionId)
    const previousPointer = readCurrentPointer(base)
    const mediaDir = join(this.paths.mediaRoot, publicationId)

    let pointer: JsonObject
    try {
      this.copyAllMedia(package_, mediaDir)
      const publications = join(base, 'publications')
      mkdirSync(publications, { recursive: true })
      const destination = join(publications, publicationId)
      if (!existsSync(destination)) {
        renameSync(staged.stagingDir, destination)
      } else {
        staged.cleanup()
      }
      this.writeReceipt(base, package_, staged)
      pointer = {
        publicationId,
        previousPublicationId:
          previousPointer && previousPointer['publicationId'] !== publicationId
            ? previousPointer['publicationId']
            : (previousPointer?.['previousPublicationId'] ?? null),
        linkedFolder:
          staged.sourceType === 'folder'
            ? staged.sourcePath
            : (previousPointer?.['linkedFolder'] ?? null),
        activatedAt: new Date().toISOString()
      }
      atomicWriteText(join(base, 'current.json'), JSON.stringify(pointer, null, 2))
    } catch (error) {
      staged.cleanup()
      rmSync(mediaDir, { recursive: true, force: true })
      throw error
    }

    // The install itself is committed by this point; tidying up after it is
    // best-effort and must never take it back down.
    let replaced: string[] = []
    try {
      replaced = this.supersededProductions(package_).map((install) => install.productionId)
      for (const production of replaced) {
        this.uninstall(production)
      }
      this.prunePublications(base, new Set([publicationId, pointer['previousPublicationId']]))
    } catch (error) {
      console.warn(`Could not clean up superseded publications: ${String(error)}`)
    }
    return { productionId, publicationId, replaced }
  }

  /**
   * Drop publications this production no longer needs.
   *
   * The active one and the one behind it stay — rollback needs that — and
   * everything older goes, with its copied media. Otherwise every publish
   * leaves another full copy of the artwork on disk forever.
   */
  private prunePublications(base: string, keep: ReadonlySet<string | null>): void {
    const publications = join(base, 'publications')
    if (!existsSync(publications) || !statSync(publications).isDirectory()) return
    const wanted = new Set([...keep].filter((publication) => publication))
    for (const entry of readdirSync(publications, { withFileTypes: true })) {
      if (entry.isDirectory() && !wanted.has(entry.name)) {
        rmSync(join(publications, entry.name), { recursive: true, force: true })
        rmSync(join(this.paths.mediaRoot, entry.name), { recursive: true, force: true })
      }
    }
  }

  rollback(productionId: string): ActivationResult {
    const base = this.productionDir(productionId)
    const pointer = readCurrentPointer(base)
    const previous = pointer?.['previousPublicationId']
    if (!previous) {
      throw new PackageError('There is no previous publication to roll back to.')
    }
    const source = join(base, 'publications', String(previous))
    if (!existsSync(source) || !statSync(source).isDirectory()) {
      throw new PackageError("The previous publication's files are no longer available.")
    }
    const staging = mkdtempSync(join(this.tmpRoot(), 'worldhub-stage-'))
    try {
      cpSync(source, staging, { recursive: true })
      const package_ = loadPackage(staging, APP_TYPE, READER_OPTIONS)
      semanticValidation(package_)
      return this.activate(new StagedPackage(package_, staging, 'rollback', source))
    } catch (error) {
      rmSync(staging, { recursive: true, force: true })
      throw error
    }
  }

  /**
   * Remove an installed production's cache and its copied media.
   *
   * User state is never touched: ownership is keyed by
   * hub:<characterUuid>:<slot>, so it survives an uninstall and reattaches
   * when the same characters are installed again.
   */
  uninstall(productionId: string): void {
    const base = this.productionDir(productionId)
    const publications = join(base, 'publications')
    if (existsSync(publications) && statSync(publications).isDirectory()) {
      for (const entry of readdirSync(publications, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          rmSync(join(this.paths.mediaRoot, entry.name), { recursive: true, force: true })
        }
      }
    }
    rmSync(base, { recursive: true, force: true })
  }

  checkForUpdate(productionId: string): StagedPackage {
    const pointer = readCurrentPointer(this.productionDir(productionId))
    const linked = pointer?.['linkedFolder']
    if (!linked) {
      throw new PackageError('This production has no linked folder; install updates from a ZIP.')
    }
    return this.stageLinkedFolder(String(linked))
  }

  // ---- media ---------------------------------------------------------

  mediaPath(publicationId: string, assetId: string, recipeId: string, suffix: string): string {
    return join(this.paths.mediaRoot, publicationId, `${assetId}-${recipeId}${suffix}`)
  }

  /**
   * Path relative to the served media root (the Python app used the same
   * `worldhub/<publicationId>/<assetId>-<recipeId><ext>` shape relative to
   * its assets directory).
   */
  mediaRelative(publicationId: string, assetId: string, recipeId: string, suffix: string): string {
    return `worldhub/${publicationId}/${assetId}-${recipeId}${suffix}`
  }

  private copyAllMedia(package_: PackageInfo, mediaDir: string): void {
    mkdirSync(mediaDir, { recursive: true })
    for (const entry of package_.assetIndex) {
      const suffix = extname(String(entry['path']))
      const target = this.mediaPath(
        package_.publicationId,
        String(entry['assetId']),
        String(entry['recipeId']),
        suffix
      )
      copyFileSync(package_.absolute(String(entry['path'])), target)
    }
  }

  // ---- legacy sticker-ID mapping -------------------------------------

  /**
   * One-time, explicit migration of user state from legacy sticker ids to
   * Hub Production sticker ids. The mapping is never guessed; every key
   * must be a legacy id and every value a hub:<uuid>:<slot> id. A JSON
   * backup of the previous state is written first.
   */
  applyLegacyStickerMapping(stateRepo: UserStateRepository, mapping: Record<string, string>): number {
    for (const [oldId, newId] of Object.entries(mapping)) {
      if (oldId.startsWith('hub:')) {
        throw new PackageError(`“${oldId}” is already a Hub sticker id.`)
      }
      if (!newId.startsWith('hub:')) {
        throw new PackageError(`“${newId}” is not a Hub sticker id.`)
      }
    }
    const stamp = new Date()
    const pad = (n: number): string => String(n).padStart(2, '0')
    const suffix =
      `${stamp.getUTCFullYear()}${pad(stamp.getUTCMonth() + 1)}${pad(stamp.getUTCDate())}` +
      `-${pad(stamp.getUTCHours())}${pad(stamp.getUTCMinutes())}${pad(stamp.getUTCSeconds())}`
    if (existsSync(this.paths.userStateFile)) {
      copyFileSync(
        this.paths.userStateFile,
        join(this.paths.userStateFile, '..', `user_state.pre-hub-mapping-${suffix}.json`)
      )
    }

    const state = stateRepo.state
    let moved = 0
    const newInventory: Record<string, number> = {}
    for (const [key, quantity] of Object.entries(state.inventory)) {
      const [stickerId, style] = splitInventoryKey(key)
      const target = mapping[stickerId] ?? stickerId
      if (target !== stickerId) moved += 1
      const newKey = inventoryKey(target, style)
      newInventory[newKey] = (newInventory[newKey] ?? 0) + quantity
    }
    state.inventory = newInventory
    const newPlacements: Record<string, Style> = {}
    for (const [stickerId, style] of Object.entries(state.placements)) {
      newPlacements[mapping[stickerId] ?? stickerId] = style
    }
    state.placements = newPlacements
    stateRepo.save()
    return moved
  }

  // ---- receipts ------------------------------------------------------

  private writeReceipt(base: string, package_: PackageInfo, staged: StagedPackage): void {
    const receipts = join(base, 'receipts')
    mkdirSync(receipts, { recursive: true })
    const manifest = package_.manifest
    const receipt = {
      sourceLibraryId: manifest['sourceLibraryId'],
      productionId: manifest['production']['id'],
      productionName: manifest['production']['name'],
      productionRevision: manifest['production']['revision'],
      publicationId: manifest['publicationId'],
      applicationType: manifest['applicationType'],
      contractId: manifest['contract']['id'],
      contractVersion: manifest['contract']['version'],
      publishedAt: manifest['publishedAt'],
      importedAt: new Date().toISOString(),
      sourceType: staged.sourceType,
      sourcePath: staged.sourcePath,
      packageFingerprint: package_.checksums['manifest.json'] ?? ''
    }
    atomicWriteText(
      join(receipts, `${package_.publicationId}.json`),
      JSON.stringify(receipt, null, 2)
    )
  }
}

// ---- module-level helpers (no filesystem state) -------------------------

function semanticValidation(package_: PackageInfo): void {
  const content = package_.content
  const values = content['values'] ?? {}
  if (!String(values['collection_title'] ?? '').trim()) {
    throw new PackageError('The package has no collection title.')
  }
  const selections = content['selections'] ?? {}
  const characters: string[] = selections['album_characters'] ?? []
  if (characters.length === 0) {
    throw new PackageError('The package selects no characters.')
  }
  const assetSets = content['assetSets'] ?? {}
  for (const characterId of characters) {
    const stickers: JsonObject[] = assetSets[`stickers:${characterId}`] ?? []
    if (stickers.length !== 10) {
      throw new PackageError(
        'A character does not have exactly ten sticker slots; the package was refused.'
      )
    }
    for (const item of stickers) {
      if (!String((item['values'] ?? {})['sticker_name'] ?? '').trim()) {
        throw new PackageError('A sticker slot is missing its name.')
      }
    }
  }
  for (const pack of values['packs'] ?? []) {
    for (const dist of pack['pack_distribution'] ?? []) {
      if (Math.trunc(Number(dist['dist_quantity'] ?? 0)) < 1) {
        throw new PackageError('A pack distribution draws no stickers.')
      }
    }
  }
}

type CollectionIdentity = [worldId: string | null, characters: Set<string>]

/**
 * What makes two packages the same album collection.
 *
 * The production id is not it: republishing from a new World Hub production
 * changes that while the content stays the same collection. The world
 * entity and the character uuids do identify it — sticker identity is
 * built out of those uuids, so two installs that share a character are the
 * same collection by construction.
 */
function collectionIdentity(package_: PackageInfo): CollectionIdentity {
  const worlds = package_.entities
    .filter((entity) => entity['type'] === 'world')
    .map((entity) => String(entity['id']))
  const characters = new Set<string>(
    (package_.content['selections'] ?? {})['album_characters'] ?? []
  )
  return [worlds[0] ?? null, characters]
}

function isSameCollection(left: CollectionIdentity, right: CollectionIdentity): boolean {
  const [leftWorld, leftCharacters] = left
  const [rightWorld, rightCharacters] = right
  if (leftWorld && rightWorld && leftWorld === rightWorld) return true
  return [...leftCharacters].some((id) => rightCharacters.has(id))
}

export { semanticValidation }
