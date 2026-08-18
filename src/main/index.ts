import { app, BrowserWindow } from 'electron'
import { join } from 'node:path'
import { appPaths } from './paths'
import { installMediaProtocol, registerMediaScheme } from './media-protocol'
import { migrateLegacyData } from './storage/migration'
import { MainApp } from './appContext'
import { registerIpcHandlers } from './ipc-handlers'

registerMediaScheme()

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    title: 'Sticker Album',
    width: 1280,
    height: 860,
    minWidth: 1000,
    minHeight: 700,
    backgroundColor: '#c8b9a2',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js')
    }
  })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    void window.loadURL(devUrl)
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'))
  }
  return window
}

app.whenReady().then(() => {
  // Test harnesses point the app at a sandboxed data directory.
  const paths = appPaths(process.env['STICKER_ALBUM_USER_DATA'] || undefined)
  // Dev runs from the repo; a packaged app finds no legacy folder and skips.
  const migration = migrateLegacyData(
    paths,
    process.env['STICKER_ALBUM_LEGACY_ROOT'] || app.getAppPath()
  )
  if (migration.migrated) {
    console.log(`Migrated legacy data into ${paths.root}: ${migration.copied.join(', ')}`)
  }
  installMediaProtocol(paths.mediaDir)

  const mainApp = new MainApp(paths)
  registerIpcHandlers(mainApp)

  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  app.quit()
})
