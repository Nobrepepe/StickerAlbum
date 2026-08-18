/**
 * The single typed IPC contract between main and renderer.
 *
 * Every channel is invoke/handle. The renderer sees this API through
 * `window.stickerAlbum` (exposed by the preload); the main process registers
 * one handler per method. Both sides import these types so the surface can
 * never drift.
 *
 * Every method resolves to a Result envelope: expected failures (validation,
 * user-facing rules) arrive as { ok: false, error } with a presentable
 * message, never as thrown exceptions mangled by IPC serialization.
 */

import type { Character, Collection, Pack, Sticker } from './models/catalog'
import type { PackOpenResult } from './models/results'
import type { UserState, ViceOffering } from './models/userState'
import type { Style } from './models/rarity'

export type Result<T> = { ok: true; value: T } | { ok: false; error: string }

export interface CatalogSnapshot {
  collections: Collection[]
  characters: Character[]
  stickers: Sticker[]
  packs: Pack[]
  retiredStickerIds: string[]
  retiredCharacterIds: string[]
}

export interface InstalledProductionSummary {
  productionId: string
  publicationId: string
  previousPublicationId: string | null
  linkedFolder: string
  productionName: string
  productionRevision: number | null
  importedAt: string | null
}

export interface Bootstrap {
  hubMode: boolean
  catalog: CatalogSnapshot | null
  userState: UserState
  loadWarnings: string[]
  installed: InstalledProductionSummary[]
}

export interface UpdatePreviewDto {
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
  replaces: string[]
}

/** A validated package waiting for the user's go-ahead in the preview dialog. */
export interface StagedInfo {
  token: string
  preview: UpdatePreviewDto
}

export interface AppApi {
  ping(): Promise<string>
  getBootstrap(): Promise<Result<Bootstrap>>

  // ---- album / packs / vice -----------------------------------------
  openPack(packId: string): Promise<Result<{ result: PackOpenResult; userState: UserState }>>
  applySticker(
    stickerId: string,
    style: Style
  ): Promise<Result<{ progressIncreased: boolean; userState: UserState }>>
  setFavoriteCharacter(characterId: string | null): Promise<Result<UserState>>
  setLastCollection(collectionId: string | null): Promise<Result<UserState>>
  convertSpares(
    stickerId: string,
    count: number
  ): Promise<Result<{ converted: number; earned: number; userState: UserState }>>
  addViceOffering(
    name: string,
    description: string,
    price: number,
    quantity: number
  ): Promise<Result<UserState>>
  updateViceOffering(
    offeringId: string,
    name: string,
    description: string,
    price: number,
    quantity: number
  ): Promise<Result<UserState>>
  removeViceOffering(offeringId: string): Promise<Result<UserState>>
  claimViceOffering(
    offeringId: string
  ): Promise<Result<{ offering: ViceOffering; userState: UserState }>>

  // ---- progress backups ----------------------------------------------
  /** Opens a save dialog; null path when the user cancelled. */
  exportProgress(): Promise<Result<{ path: string | null }>>
  /** Opens an open dialog; a full reload follows a successful import. */
  importProgress(): Promise<Result<{ cancelled: boolean; warnings: string[]; bootstrap: Bootstrap | null }>>
  resetProgress(): Promise<Result<Bootstrap>>

  // ---- World Hub content ----------------------------------------------
  /** Pick a publication ZIP; stages + validates it, returns a preview. */
  worldhubStageZip(): Promise<Result<StagedInfo | null>>
  /** Pick a production folder; stages its active publication. */
  worldhubStageFolder(): Promise<Result<StagedInfo | null>>
  worldhubCheckForUpdate(productionId: string): Promise<Result<StagedInfo>>
  worldhubActivate(token: string): Promise<Result<Bootstrap>>
  worldhubCancel(token: string): Promise<Result<null>>
  worldhubRollback(productionId: string): Promise<Result<Bootstrap>>
  worldhubUninstall(productionId: string): Promise<Result<Bootstrap>>
}

export type ApiMethod = keyof AppApi

export const API_CHANNELS: Record<ApiMethod, string> = {
  ping: 'app:ping',
  getBootstrap: 'app:get-bootstrap',
  openPack: 'album:open-pack',
  applySticker: 'album:apply-sticker',
  setFavoriteCharacter: 'album:set-favorite',
  setLastCollection: 'album:set-last-collection',
  convertSpares: 'vice:convert-spares',
  addViceOffering: 'vice:add-offering',
  updateViceOffering: 'vice:update-offering',
  removeViceOffering: 'vice:remove-offering',
  claimViceOffering: 'vice:claim-offering',
  exportProgress: 'backup:export-progress',
  importProgress: 'backup:import-progress',
  resetProgress: 'backup:reset-progress',
  worldhubStageZip: 'worldhub:stage-zip',
  worldhubStageFolder: 'worldhub:stage-folder',
  worldhubCheckForUpdate: 'worldhub:check-for-update',
  worldhubActivate: 'worldhub:activate',
  worldhubCancel: 'worldhub:cancel',
  worldhubRollback: 'worldhub:rollback',
  worldhubUninstall: 'worldhub:uninstall'
}
