/**
 * Builds the album catalog from installed World Hub publications.
 *
 * Produces typed catalog records validated by construction (slot rarity
 * follows the album's fixed 3/3/2/1/1 pattern). Sticker identity is
 * hub:<characterUuid>:<slot>. Owned stickers whose characters left the
 * active publication keep their last retained definition and media,
 * marked retired.
 */

import { existsSync, readFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { slotRarity } from '@shared/models/rarity'
import type { Character, Collection, Pack, Sticker } from '@shared/models/catalog'
import type { PackageInfo, JsonObject } from '@worldhub-kit/js/package-reader.mjs'
import { characterIdentity, stickerIdentity, type WorldHubConsumer } from './consumerService'

export interface HubCatalog {
  collections: Collection[]
  characters: Character[]
  stickers: Sticker[]
  packs: Pack[]
  retiredStickerIds: Set<string>
  retiredCharacterIds: Set<string>
}

function newHubCatalog(): HubCatalog {
  return {
    collections: [],
    characters: [],
    stickers: [],
    packs: [],
    retiredStickerIds: new Set(),
    retiredCharacterIds: new Set()
  }
}

function catalogStickerIds(catalog: HubCatalog): Set<string> {
  return new Set(catalog.stickers.map((record) => record.id))
}

/**
 * Sticker ids referenced by user state, read without the repository (the
 * catalog must exist before the state repository loads).
 */
function ownedHubStickerIds(userStateFile: string): Set<string> {
  let raw: JsonObject
  try {
    raw = JSON.parse(readFileSync(userStateFile, 'utf-8'))
  } catch {
    return new Set()
  }
  const owned = new Set<string>()
  for (const list of [raw['inventory'], raw['placements']]) {
    for (const item of Array.isArray(list) ? list : []) {
      const stickerId = String(item?.['sticker_id'] ?? '')
      if (stickerId.startsWith('hub:')) owned.add(stickerId)
    }
  }
  return owned
}

/**
 * Resolve one asset to a served file, preferring the recipes the package's
 * own contract declares for that set (best first). Paths are relative to
 * the media root, so the renderer turns them into media:// URLs directly.
 */
function media(
  consumer: WorldHubConsumer,
  package_: PackageInfo,
  assetId: string | null | undefined,
  setId: string
): string | null {
  if (!assetId) return null
  const entry = package_.assetFile(assetId, package_.recipesFor(setId))
  if (entry === null) return null
  const suffix = extname(String(entry['path']))
  const relative = consumer.mediaRelative(
    package_.publicationId,
    assetId,
    String(entry['recipeId']),
    suffix
  )
  return existsSync(join(consumer.paths.mediaRoot, '..', relative)) ? relative : null
}

/** Append one package's records; optionally only specific characters. */
function collectionRecords(
  consumer: WorldHubConsumer,
  package_: PackageInfo,
  catalog: HubCatalog,
  includeCharacters: ReadonlySet<string> | null = null,
  retired = false
): void {
  const content = package_.content
  const values = content['values'] ?? {}
  const selections = content['selections'] ?? {}
  const assetSets = content['assetSets'] ?? {}
  const entities = package_.entitiesById()
  const productionId = package_.productionId

  if (!retired) {
    const coverItems: JsonObject[] = assetSets['collection_cover'] ?? []
    const cover = media(
      consumer,
      package_,
      coverItems[0] ? String(coverItems[0]['assetId']) : null,
      'collection_cover'
    )
    catalog.collections.push({
      id: productionId,
      name: String(values['collection_title'] ?? 'Untitled collection'),
      description: String(values['collection_description'] ?? ''),
      coverImage: cover,
      themeColor: values['theme_color'] ?? null
    })
    const packs: JsonObject[] = values['packs'] ?? []
    packs.forEach((pack, index) => {
      catalog.packs.push({
        id: `hub_pack:${productionId}:${index + 1}`,
        collectionId: productionId,
        name: String(pack['pack_name'] ?? `Pack ${index + 1}`),
        description: String(pack['pack_description'] ?? ''),
        price: Math.trunc(Number(pack['pack_price'] ?? 0)),
        foilRate: Number(pack['pack_foil_rate'] ?? 0),
        image: media(consumer, package_, pack['pack_image'], 'pack_image'),
        distribution: ((pack['pack_distribution'] ?? []) as JsonObject[]).map((dist) => ({
          pool: productionId,
          value: String(dist['dist_selector'] ?? 'any'),
          quantity: Math.trunc(Number(dist['dist_quantity'] ?? 1)),
          pools: [],
          rarityWeights: [],
          include: [],
          exclude: []
        }))
      })
    })
  }

  // Which set carries which art is looked up by role, so renaming a set in
  // World Hub does not blank the screens that render it.
  const tileSet = package_.setForRole('character.tile')
  const bodySet = package_.setForRole('character.full_body')
  const portraitSet = package_.setForRole('character.portrait')

  const characters: string[] = selections['album_characters'] ?? []
  characters.forEach((characterHub, characterIndex) => {
    const order = characterIndex + 1
    if (includeCharacters !== null && !includeCharacters.has(characterHub)) return
    const entity = entities.get(characterHub) ?? {}
    const localCharacterId = characterIdentity(characterHub)

    const art = (setId: string | null): string | null => {
      if (!setId) return null
      const items: JsonObject[] = assetSets[`${setId}:${characterHub}`] ?? []
      return media(consumer, package_, items[0] ? String(items[0]['assetId']) : null, setId)
    }

    // A publication made against the older contract only has a portrait;
    // use it for both until it is republished with tile and full body.
    const portrait = art(portraitSet)
    catalog.characters.push({
      id: localCharacterId,
      collectionId: productionId,
      name: entity['name'] ?? 'Unknown',
      description: entity['summary'] ?? '',
      portraitImage: portrait,
      tileImage: art(tileSet) ?? portrait,
      fullBodyImage: art(bodySet) ?? portrait
    })
    if (retired) catalog.retiredCharacterIds.add(localCharacterId)

    const stickerItems: JsonObject[] = assetSets[`stickers:${characterHub}`] ?? []
    stickerItems.forEach((item, itemIndex) => {
      const slot = itemIndex + 1
      const itemValues = item['values'] ?? {}
      const stickerId = stickerIdentity(characterHub, slot)
      catalog.stickers.push({
        id: stickerId,
        collectionId: productionId,
        characterId: localCharacterId,
        number: (order - 1) * 10 + slot,
        name: String(itemValues['sticker_name'] ?? `Sticker ${slot}`),
        rarity: slotRarity(slot),
        image: media(consumer, package_, String(item['assetId']), 'stickers'),
        flavorText: String(itemValues['sticker_flavor'] ?? ''),
        sound: media(consumer, package_, itemValues['sticker_sound'], 'sticker_sound')
      })
      if (retired) catalog.retiredStickerIds.add(stickerId)
    })
  })
}

/**
 * The merged catalog of every installed production, or null when no
 * publication is installed.
 */
export function loadInstalledCatalog(consumer: WorldHubConsumer): HubCatalog | null {
  const installed = consumer.installedProductions()
  if (installed.length === 0) return null
  const catalog = newHubCatalog()
  const owned = ownedHubStickerIds(consumer.paths.userStateFile)

  for (const install of installed) {
    const package_ = consumer.activePackage(install.productionId)
    if (package_ === null) continue
    collectionRecords(consumer, package_, catalog)

    // Owned stickers whose characters left this production keep their last
    // retained definition (previous publication) as retired.
    const activeIds = catalogStickerIds(catalog)
    const missingOwned = new Set([...owned].filter((stickerId) => !activeIds.has(stickerId)))
    if (missingOwned.size > 0 && install.previousPublicationId) {
      const previous = consumer.retainedPackage(install.productionId, install.previousPublicationId)
      if (previous !== null) {
        const neededCharacters = new Set(
          [...missingOwned].map((stickerId) => stickerId.split(':')[1]!)
        )
        const previousCast = new Set<string>(
          (previous.content['selections'] ?? {})['album_characters'] ?? []
        )
        const include = new Set([...neededCharacters].filter((id) => previousCast.has(id)))
        collectionRecords(consumer, previous, catalog, include, true)
      }
    }
  }

  // Any still-unresolvable owned hub sticker keeps a placeholder record so
  // ownership is never dropped by the state loader.
  const resolved = catalogStickerIds(catalog)
  for (const stickerId of owned) {
    if (resolved.has(stickerId)) continue
    const parts = stickerId.split(':')
    if (parts.length !== 3) continue
    const characterId = characterIdentity(parts[1]!)
    const slot = /^\d+$/.test(parts[2]!) ? Number(parts[2]) : 1
    if (!catalog.characters.some((c) => c.id === characterId)) {
      if (catalog.collections.length === 0) {
        catalog.collections.push({
          id: 'hub-retired',
          name: 'Retired stickers',
          description: 'Stickers whose collections are no longer installed.',
          coverImage: null,
          themeColor: null
        })
      }
      catalog.characters.push({
        id: characterId,
        collectionId: catalog.collections[0]!.id,
        name: 'Retired character',
        description: "This character's publication is no longer installed.",
        portraitImage: null,
        tileImage: null,
        fullBodyImage: null
      })
      catalog.retiredCharacterIds.add(characterId)
    }
    catalog.stickers.push({
      id: stickerId,
      collectionId: catalog.characters[catalog.characters.length - 1]!.collectionId,
      characterId,
      number: 0,
      name: 'Retired sticker',
      rarity: slotRarity(Math.min(Math.max(slot, 1), 10)),
      image: null,
      flavorText: 'The publication that defined this sticker is no longer installed.',
      sound: null
    })
    catalog.retiredStickerIds.add(stickerId)
  }
  return catalog
}
