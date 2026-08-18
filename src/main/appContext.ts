/**
 * Composition root for the main process: catalog + state + services,
 * rebuilt wholesale after anything that changes the installed catalog or
 * replaces the user state (install, rollback, import, reset) — the same
 * coarse invalidation model the Python app used.
 */

import { randomBytes } from 'node:crypto'
import type { AppPaths } from './paths'
import { CatalogIndex } from './catalog/catalogIndex'
import { UserStateRepository } from './storage/userStateRepository'
import { WorldHubConsumer, type StagedPackage } from './worldhub/consumerService'
import { loadInstalledCatalog } from './worldhub/catalogSource'
import { AlbumService } from './services/albumService'
import { PackOpeningService } from './services/packService'
import { SummaryService } from './services/summaryService'
import { ViceService } from './services/viceService'
import { BackupService } from './services/backupService'
import type { Bootstrap, CatalogSnapshot, InstalledProductionSummary } from '@shared/ipc'
import { AppError } from '@shared/errors'

export class MainApp {
  readonly consumer: WorldHubConsumer
  catalog: CatalogIndex | null = null
  state!: UserStateRepository
  album: AlbumService | null = null
  packService: PackOpeningService | null = null
  summary: SummaryService | null = null
  vice!: ViceService
  backup!: BackupService

  /** Validated packages awaiting the user's confirmation, keyed by token. */
  readonly stagedPackages = new Map<string, StagedPackage>()

  constructor(readonly paths: AppPaths) {
    this.consumer = new WorldHubConsumer({
      contentRoot: paths.worldhubContentDir,
      mediaRoot: paths.worldhubMediaDir,
      userStateFile: paths.userStateFile
    })
    this.reload()
  }

  /** Rebuild catalog, state, and services from disk. */
  reload(): void {
    const hubCatalog = loadInstalledCatalog(this.consumer)
    this.catalog = hubCatalog ? new CatalogIndex(hubCatalog) : null
    this.state = new UserStateRepository(
      this.paths.userStateFile,
      this.catalog ? this.catalog.allStickerIds() : null
    )
    this.vice = new ViceService(this.state)
    this.backup = new BackupService(this.state)
    if (this.catalog) {
      this.album = new AlbumService(this.catalog, this.state)
      this.packService = new PackOpeningService(this.catalog, this.state)
      this.summary = new SummaryService(this.catalog, this.state, this.album)
    } else {
      this.album = null
      this.packService = null
      this.summary = null
    }
  }

  requireCatalog(): CatalogIndex {
    if (!this.catalog) throw new AppError('No collection is installed yet.')
    return this.catalog
  }

  stageToken(staged: StagedPackage): string {
    const token = randomBytes(12).toString('hex')
    this.stagedPackages.set(token, staged)
    return token
  }

  takeStaged(token: string): StagedPackage {
    const staged = this.stagedPackages.get(token)
    if (!staged) throw new AppError('That staged package is no longer available.')
    this.stagedPackages.delete(token)
    return staged
  }

  bootstrap(): Bootstrap {
    const catalog: CatalogSnapshot | null = this.catalog
      ? {
          collections: [...this.catalog.collections],
          characters: [...this.catalog.characters],
          stickers: [...this.catalog.stickers],
          packs: [...this.catalog.packs],
          retiredStickerIds: [...this.catalog.retiredStickerIds],
          retiredCharacterIds: [...this.catalog.retiredCharacterIds]
        }
      : null
    const installed: InstalledProductionSummary[] = this.consumer
      .installedProductions()
      .map((install) => ({
        productionId: install.productionId,
        publicationId: install.publicationId,
        previousPublicationId: install.previousPublicationId,
        linkedFolder: install.linkedFolder,
        productionName: String(
          install.receipt?.['productionName'] ?? install.productionId
        ),
        productionRevision: (install.receipt?.['productionRevision'] as number | undefined) ?? null,
        importedAt: (install.receipt?.['importedAt'] as string | undefined) ?? null
      }))
    return {
      hubMode: this.catalog !== null,
      catalog,
      userState: this.state.state,
      loadWarnings: [...this.state.loadWarnings],
      installed
    }
  }
}
