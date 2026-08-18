import { BrowserWindow, dialog, ipcMain } from 'electron'
import { API_CHANNELS, type AppApi, type Result, type StagedInfo } from '@shared/ipc'
import { AppError } from '@shared/errors'
import type { MainApp } from './appContext'
import type { StagedPackage, UpdatePreview } from './worldhub/consumerService'

type Handlers = {
  [K in keyof AppApi]: (
    ...args: Parameters<AppApi[K]>
  ) => Awaited<ReturnType<AppApi[K]>> | Promise<Awaited<ReturnType<AppApi[K]>>>
}

function ok<T>(value: T): Result<T> {
  return { ok: true, value }
}

/** AppError messages are user-facing; anything else is a bug worth logging. */
async function guarded<T>(operation: () => T | Promise<T>): Promise<Result<T>> {
  try {
    return ok(await operation())
  } catch (error) {
    if (error instanceof AppError) return { ok: false, error: error.message }
    console.error(error)
    return { ok: false, error: `Something went wrong: ${String(error)}` }
  }
}

export function registerIpcHandlers(app: MainApp): void {
  const window = (): BrowserWindow | undefined => BrowserWindow.getAllWindows()[0]

  const ownedHubIds = (): Set<string> => {
    const owned = new Set<string>()
    for (const key of Object.keys(app.state.state.inventory)) {
      const id = key.slice(0, key.lastIndexOf(' '))
      if (id.startsWith('hub:')) owned.add(id)
    }
    for (const id of Object.keys(app.state.state.placements)) {
      if (id.startsWith('hub:')) owned.add(id)
    }
    return owned
  }

  const stagedInfo = (staged: StagedPackage, preview: UpdatePreview): StagedInfo => ({
    token: app.stageToken(staged),
    preview
  })

  const handlers: Handlers = {
    ping: () => Promise.resolve('pong'),
    getBootstrap: () => guarded(() => app.bootstrap()),

    openPack: (packId) =>
      guarded(() => {
        app.requireCatalog()
        const result = app.packService!.openPack(packId)
        return { result, userState: app.state.state }
      }),

    applySticker: (stickerId, style) =>
      guarded(() => {
        const sticker = app.requireCatalog().getSticker(stickerId)
        const progressIncreased = app.album!.apply(sticker, style)
        return { progressIncreased, userState: app.state.state }
      }),

    setFavoriteCharacter: (characterId) =>
      guarded(() => {
        app.state.setFavoriteCharacter(characterId)
        return app.state.state
      }),

    setLastCollection: (collectionId) =>
      guarded(() => {
        app.state.setLastCollection(collectionId)
        return app.state.state
      }),

    convertSpares: (stickerId, count) =>
      guarded(() => {
        const sticker = app.requireCatalog().getSticker(stickerId)
        const [converted, earned] = app.vice.convertSpares(sticker, count)
        return { converted, earned, userState: app.state.state }
      }),

    addViceOffering: (name, description, price, quantity) =>
      guarded(() => {
        app.vice.addOffering(name, description, price, quantity)
        return app.state.state
      }),

    updateViceOffering: (offeringId, name, description, price, quantity) =>
      guarded(() => {
        app.vice.updateOffering(offeringId, name, description, price, quantity)
        return app.state.state
      }),

    removeViceOffering: (offeringId) =>
      guarded(() => {
        app.vice.removeOffering(offeringId)
        return app.state.state
      }),

    claimViceOffering: (offeringId) =>
      guarded(() => {
        const offering = app.vice.claim(offeringId)
        return { offering, userState: app.state.state }
      }),

    exportProgress: () =>
      guarded(async () => {
        const chosen = await dialog.showSaveDialog(window()!, {
          title: 'Export progress',
          defaultPath: 'sticker-album-progress.json',
          filters: [{ name: 'JSON', extensions: ['json'] }]
        })
        if (chosen.canceled || !chosen.filePath) return { path: null }
        app.backup.exportProgress(chosen.filePath)
        return { path: chosen.filePath }
      }),

    importProgress: () =>
      guarded(async () => {
        const chosen = await dialog.showOpenDialog(window()!, {
          title: 'Import progress',
          filters: [{ name: 'JSON', extensions: ['json'] }],
          properties: ['openFile']
        })
        const path = chosen.filePaths[0]
        if (chosen.canceled || !path) return { cancelled: true, warnings: [], bootstrap: null }
        const warnings = app.backup.importProgress(path)
        // Ownership feeds catalog retirement projection: rebuild everything.
        app.reload()
        return { cancelled: false, warnings, bootstrap: app.bootstrap() }
      }),

    resetProgress: () =>
      guarded(() => {
        app.backup.resetProgress()
        app.reload()
        return app.bootstrap()
      }),

    worldhubStageZip: () =>
      guarded(async () => {
        const chosen = await dialog.showOpenDialog(window()!, {
          title: 'Install publication ZIP',
          filters: [{ name: 'World Hub package', extensions: ['zip'] }],
          properties: ['openFile']
        })
        const path = chosen.filePaths[0]
        if (chosen.canceled || !path) return null
        const staged = await app.consumer.stageZip(path)
        return stagedInfo(staged, app.consumer.preview(staged, ownedHubIds()))
      }),

    worldhubStageFolder: () =>
      guarded(async () => {
        const chosen = await dialog.showOpenDialog(window()!, {
          title: 'Install from production folder',
          properties: ['openDirectory']
        })
        const path = chosen.filePaths[0]
        if (chosen.canceled || !path) return null
        const staged = app.consumer.stageLinkedFolder(path)
        return stagedInfo(staged, app.consumer.preview(staged, ownedHubIds()))
      }),

    worldhubCheckForUpdate: (productionId) =>
      guarded(() => {
        const staged = app.consumer.checkForUpdate(productionId)
        return stagedInfo(staged, app.consumer.preview(staged, ownedHubIds()))
      }),

    worldhubActivate: (token) =>
      guarded(() => {
        const staged = app.takeStaged(token)
        app.consumer.activate(staged)
        app.reload()
        return app.bootstrap()
      }),

    worldhubCancel: (token) =>
      guarded(() => {
        app.takeStaged(token).cleanup()
        return null
      }),

    worldhubRollback: (productionId) =>
      guarded(() => {
        app.consumer.rollback(productionId)
        app.reload()
        return app.bootstrap()
      }),

    worldhubUninstall: (productionId) =>
      guarded(() => {
        app.consumer.uninstall(productionId)
        app.reload()
        return app.bootstrap()
      })
  }

  for (const [method, channel] of Object.entries(API_CHANNELS)) {
    const handler = handlers[method as keyof AppApi] as (...args: unknown[]) => unknown
    ipcMain.handle(channel, (_event, ...args) => handler(...args))
  }
}
