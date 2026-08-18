/**
 * World Hub package reading and protocol validation.
 *
 * Implements the consumer side of World Hub Package Protocol 1: safe ZIP
 * extraction, manifest and embedded-contract validation, full checksum
 * verification, and reference resolution — all before any application
 * state changes. This module knows the protocol, not the application; the
 * same behavioral rules are replicated in every World Hub consumer.
 */

import { createHash } from 'node:crypto'
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync
} from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import yauzl from 'yauzl'
import { AppError } from '@shared/errors'

export const SUPPORTED_PROTOCOL_VERSIONS = new Set([1])
/**
 * The *format* of the contract document, not the revision of the contract
 * itself. World Hub bumps `manifest.contract.version` every time the app's
 * contract is edited there — a new recipe, a renamed role — and none of that
 * changes how a package is read. Gating on it would reject every package the
 * moment the contract was touched.
 */
export const SUPPORTED_CONTRACT_FORMAT_VERSIONS = new Set([1])
export const PACKAGE_FORMAT = 'world-hub-package'
export const CONTRACT_FORMAT = 'world-hub-application-contract'

/** A package failed validation. The message is user-facing. */
export class PackageError extends AppError {}

/* Raw package JSON is inherently untyped; validation happens structurally
 * in loadPackage and the consumer's semantic checks, exactly as in the
 * protocol reference implementation. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type JsonObject = Record<string, any>

interface DeclaredSet {
  recipes: string[]
  roles: string[]
}

export class PackageInfo {
  constructor(
    readonly root: string,
    readonly manifest: JsonObject,
    readonly contract: JsonObject,
    readonly content: JsonObject,
    readonly entities: JsonObject[],
    readonly worlds: JsonObject[],
    readonly characters: JsonObject[],
    readonly relationships: JsonObject[],
    readonly documents: JsonObject[],
    readonly assetIndex: JsonObject[],
    readonly checksums: Record<string, string>,
    readonly tags: JsonObject[] = []
  ) {}

  get publicationId(): string {
    return this.manifest['publicationId']
  }

  get productionId(): string {
    return this.manifest['production']['id']
  }

  entitiesById(): Map<string, JsonObject> {
    return new Map(this.entities.map((entity) => [entity['id'], entity]))
  }

  assetEntries(assetId: string): JsonObject[] {
    return this.assetIndex.filter((entry) => entry['assetId'] === assetId)
  }

  /** The best index entry for an asset given a recipe preference order. */
  assetFile(assetId: string, preferredRecipes: readonly string[]): JsonObject | null {
    const entries = this.assetEntries(assetId)
    for (const recipe of preferredRecipes) {
      for (const entry of entries) {
        if (entry['recipeId'] === recipe) return entry
      }
    }
    return entries[0] ?? null
  }

  /**
   * The recipes the package's own contract declares for an asset set, best
   * first.
   *
   * Recipe names are World Hub's to choose, and they change: reading them
   * out of the embedded contract means a rename over there needs no code
   * change over here.
   */
  recipesFor(setId: string): string[] {
    const declared = declaredSets(this.contract).get(setId)
    return declared ? [...declared.recipes] : []
  }

  /**
   * The asset set carrying one of these roles, first match wins.
   *
   * The app asks for what art is *for* — a character tile, a full body —
   * rather than for a set id, so renaming a set in World Hub does not
   * strand the screen that renders it.
   */
  setForRole(...roles: string[]): string | null {
    const declared = declaredSets(this.contract)
    for (const role of roles) {
      for (const [setId, record] of declared) {
        if (record.roles.includes(role)) return setId
      }
    }
    return null
  }

  absolute(packagePath: string): string {
    return join(this.root, ...packagePath.split('/'))
  }
}

/**
 * Index every asset set and assetRef field in a contract by its id, keeping
 * the recipes and roles it declares.
 *
 * Covers the three places a contract can declare them: top-level asset
 * sets, the asset sets hanging off an entity selection, and assetRef
 * production fields (including the ones nested inside list fields).
 */
function declaredSets(contract: JsonObject): Map<string, DeclaredSet> {
  const found = new Map<string, DeclaredSet>()

  const remember = (record: JsonObject): void => {
    const setId = record['id']
    if (typeof setId !== 'string') return
    const recipes = record['recipes']
    const roles = record['roles']
    found.set(setId, {
      recipes: Array.isArray(recipes) ? recipes.map(String) : [],
      roles: Array.isArray(roles) ? roles.map(String) : []
    })
  }

  const walkFields = (fields: unknown): void => {
    for (const fieldRecord of asArray(fields)) {
      if (fieldRecord['type'] === 'assetRef') remember(fieldRecord)
      walkFields(fieldRecord['fields'] ?? fieldRecord['itemFields'])
    }
  }

  const walkSets = (sets: unknown): void => {
    for (const record of asArray(sets)) {
      remember(record)
      // A set's per-item fields can reference assets of their own
      // (a sticker's voice line, for instance).
      walkFields(record['itemFields'])
    }
  }

  walkSets(contract['assetSets'])
  for (const selection of asArray(contract['entitySelections'])) {
    walkSets(selection['assetSets'])
  }
  walkFields(contract['productionFields'])
  return found
}

function asArray(value: unknown): JsonObject[] {
  return Array.isArray(value) ? (value as JsonObject[]) : []
}

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

const S_IFMT = 0o170000
const S_IFLNK = 0o120000

/** Extract a package ZIP, refusing unsafe entries outright. */
export async function extractZipSafely(zipPath: string, destination: string): Promise<void> {
  mkdirSync(destination, { recursive: true })
  const resolvedDestination = resolve(destination)
  const seen = new Set<string>()

  let archive: yauzl.ZipFile
  try {
    archive = await new Promise<yauzl.ZipFile>((resolvePromise, reject) => {
      yauzl.open(zipPath, { lazyEntries: true, autoClose: false }, (error, file) => {
        if (error) reject(error)
        else resolvePromise(file)
      })
    })
  } catch {
    throw new PackageError('The file is not a readable ZIP archive.')
  }

  try {
    await new Promise<void>((resolvePromise, reject) => {
      archive.on('error', () => reject(new PackageError('The file is not a readable ZIP archive.')))
      archive.on('end', () => resolvePromise())
      archive.on('entry', (entry: yauzl.Entry) => {
        void (async () => {
          const name = entry.fileName
          if (name.endsWith('/')) {
            archive.readEntry()
            return
          }
          if (seen.has(name)) {
            throw new PackageError('The archive contains duplicate entries and was rejected.')
          }
          seen.add(name)
          const normalized = name.replaceAll('\\', '/')
          const segments = normalized.split('/')
          if (normalized.startsWith('/') || segments.includes('..') || segments[0]!.includes(':')) {
            throw new PackageError('The archive contains unsafe file paths and was rejected.')
          }
          if (((entry.externalFileAttributes >>> 16) & S_IFMT) === S_IFLNK) {
            throw new PackageError('The archive contains symbolic links and was rejected.')
          }
          const target = resolve(join(destination, ...segments))
          if (target !== resolvedDestination && !target.startsWith(resolvedDestination + sep)) {
            throw new PackageError('The archive contains unsafe file paths and was rejected.')
          }
          mkdirSync(join(target, '..'), { recursive: true })
          const stream = await new Promise<NodeJS.ReadableStream>((res, rej) => {
            archive.openReadStream(entry, (error, readStream) => {
              if (error) rej(error)
              else res(readStream)
            })
          })
          await pipeline(stream, createWriteStream(target))
          archive.readEntry()
        })().catch((error: unknown) => reject(error))
      })
      archive.readEntry()
    })
  } finally {
    archive.close()
  }
}

function readJson(root: string, packagePath: string): unknown {
  const path = join(root, ...packagePath.split('/'))
  if (!existsSync(path) || !statSync(path).isFile()) {
    throw new PackageError(`The package is missing ${packagePath}.`)
  }
  try {
    return JSON.parse(readFileSync(path, 'utf-8'))
  } catch {
    throw new PackageError(`The package file ${packagePath} is not valid JSON.`)
  }
}

function listFiles(root: string): string[] {
  const results: string[] = []
  const walk = (dir: string, prefix: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(join(dir, entry.name), relative)
      else if (entry.isFile()) results.push(relative)
    }
  }
  walk(root, '')
  return results.sort()
}

/** Validate a package directory completely; throw PackageError otherwise. */
export function loadPackage(root: string, expectedAppType: string): PackageInfo {
  const manifest = readJson(root, 'manifest.json') as JsonObject
  if (typeof manifest !== 'object' || manifest === null || manifest['format'] !== PACKAGE_FORMAT) {
    throw new PackageError('This is not a World Hub package.')
  }
  const protocolVersion = manifest['protocolVersion']
  if (!SUPPORTED_PROTOCOL_VERSIONS.has(protocolVersion)) {
    throw new PackageError('This package uses a newer World Hub protocol than this app understands.')
  }
  if (manifest['complete'] !== true) {
    throw new PackageError('The package is marked incomplete.')
  }
  if (manifest['applicationType'] !== expectedAppType) {
    throw new PackageError(
      `This package is for “${manifest['applicationType']}”, not for this app.`
    )
  }
  for (const key of [
    'publicationId',
    'production',
    'contract',
    'sourceLibraryId',
    'publishedAt',
    'entities',
    'sections'
  ]) {
    if (!(key in manifest)) {
      throw new PackageError(`The package manifest is missing ${key}.`)
    }
  }

  const contract = readJson(root, 'production/contract.json') as JsonObject
  if (typeof contract !== 'object' || contract === null || contract['format'] !== CONTRACT_FORMAT) {
    throw new PackageError('The embedded application contract is not valid.')
  }
  if (contract['appType'] !== manifest['applicationType']) {
    throw new PackageError("The embedded contract does not match the package's application type.")
  }
  if (!SUPPORTED_CONTRACT_FORMAT_VERSIONS.has(contract['contractVersion'])) {
    throw new PackageError('This package uses a contract format this app does not support.')
  }
  // The authored revision is recorded on the receipt, never gated on.
  if (typeof manifest['contract']['id'] !== 'string' || !manifest['contract']['id']) {
    throw new PackageError('The package manifest does not name its application contract.')
  }
  if (!Number.isInteger(manifest['contract']['version'])) {
    throw new PackageError('The package manifest has no application contract version.')
  }
  const supportedProtocols: unknown[] = Array.isArray(contract['supportedProtocolVersions'])
    ? contract['supportedProtocolVersions']
    : [1]
  if (!supportedProtocols.includes(protocolVersion)) {
    throw new PackageError("The embedded contract does not support this package's protocol version.")
  }

  const checksums = readJson(root, 'checksums.json')
  if (typeof checksums !== 'object' || checksums === null || Array.isArray(checksums)) {
    throw new PackageError('The package checksum list is unreadable.')
  }
  const checksumMap = checksums as Record<string, string>
  for (const [packagePath, expected] of Object.entries(checksumMap)) {
    const filePath = join(root, ...packagePath.split('/'))
    if (!existsSync(filePath) || !statSync(filePath).isFile()) {
      throw new PackageError(`The package is missing ${packagePath}.`)
    }
    if (sha256File(filePath) !== expected) {
      throw new PackageError(`A package file failed its checksum: ${packagePath}.`)
    }
  }
  const listed = new Set([...Object.keys(checksumMap), 'checksums.json'])
  for (const relative of listFiles(root)) {
    if (!listed.has(relative)) {
      throw new PackageError(`The package contains an unlisted file: ${relative}.`)
    }
  }

  const entities = readJson(root, 'catalog/entities.json') as JsonObject[]
  const worlds = readJson(root, 'catalog/worlds.json') as JsonObject[]
  const characters = readJson(root, 'catalog/characters.json') as JsonObject[]
  const relationships = readJson(root, 'catalog/relationships.json') as JsonObject[]
  const documents = readJson(root, 'catalog/documents.json') as JsonObject[]
  const tags = readJson(root, 'catalog/tags.json') as JsonObject[]
  const assetIndex = readJson(root, 'assets/index.json') as JsonObject[]
  const content = readJson(root, 'production/content.json') as JsonObject

  const entityIds = new Set(entities.map((entity) => entity['id']))
  for (const relationship of relationships) {
    if (!entityIds.has(relationship['sourceId']) || !entityIds.has(relationship['targetId'])) {
      throw new PackageError('A packaged relationship references a missing record.')
    }
  }
  for (const document of documents) {
    for (const entityId of asArray(document['entityIds'])) {
      if (!entityIds.has(entityId)) {
        throw new PackageError('A packaged document references a missing record.')
      }
    }
    const documentPath = join(root, ...String(document['path']).split('/'))
    if (!existsSync(documentPath) || !statSync(documentPath).isFile()) {
      throw new PackageError(`A document file is missing: ${document['path']}.`)
    }
  }
  const assetIds = new Set(assetIndex.map((entry) => entry['assetId']))
  for (const entry of assetIndex) {
    const assetPath = join(root, ...String(entry['path']).split('/'))
    if (!existsSync(assetPath) || !statSync(assetPath).isFile()) {
      throw new PackageError(`An asset file is missing: ${entry['path']}.`)
    }
  }
  for (const world of worlds) {
    for (const ref of [world['coverAssetId'], world['backgroundAssetId']]) {
      if (ref && !assetIds.has(ref)) {
        throw new PackageError('A world profile references a missing asset.')
      }
    }
  }
  for (const character of characters) {
    for (const ref of [character['portraitAssetId'], character['fullBodyAssetId']]) {
      if (ref && !assetIds.has(ref)) {
        throw new PackageError('A character profile references a missing asset.')
      }
    }
  }
  for (const [slot, selected] of Object.entries(content['selections'] ?? {})) {
    for (const entityId of selected as unknown[]) {
      if (!entityIds.has(entityId)) {
        throw new PackageError(`Selection “${slot}” references a missing record.`)
      }
    }
  }
  for (const [setKey, items] of Object.entries(content['assetSets'] ?? {})) {
    for (const item of items as JsonObject[]) {
      if (!assetIds.has(item['assetId'])) {
        throw new PackageError(`Asset set “${setKey}” references a missing asset.`)
      }
    }
  }

  return new PackageInfo(
    root,
    manifest,
    contract,
    content,
    entities,
    worlds,
    characters,
    relationships,
    documents,
    assetIndex,
    checksumMap,
    tags
  )
}

/** Read current.json from a World Hub production folder. */
export function readCurrentPointer(productionDir: string): JsonObject | null {
  const pointerPath = join(productionDir, 'current.json')
  let pointer: unknown
  try {
    pointer = JSON.parse(readFileSync(pointerPath, 'utf-8'))
  } catch {
    return null
  }
  if (typeof pointer !== 'object' || pointer === null || Array.isArray(pointer)) return null
  if (!('publicationId' in pointer)) return null
  return pointer as JsonObject
}
