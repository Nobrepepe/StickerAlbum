import { app } from 'electron'
import { join } from 'node:path'

/**
 * All mutable app data lives in Electron's per-user data directory. The file
 * names and folder layout inside it are identical to the Python app's
 * `app_data/`, so existing files migrate by plain copy.
 */
export interface AppPaths {
  /** Root user-data directory. */
  root: string
  /** Mutable progress: inventory, placements, savings, vice. */
  userStateFile: string
  /** App settings. */
  settingsFile: string
  /** Installed World Hub productions (current.json, publications, receipts). */
  worldhubContentDir: string
  /** Media served to the renderer via the media:// protocol. */
  mediaDir: string
  /** World Hub publication media: media/worldhub/<publicationId>/... */
  worldhubMediaDir: string
}

export function appPaths(root: string = app.getPath('userData')): AppPaths {
  return {
    root,
    userStateFile: join(root, 'user_state.json'),
    settingsFile: join(root, 'settings.json'),
    worldhubContentDir: join(root, 'worldhub-content'),
    mediaDir: join(root, 'media'),
    worldhubMediaDir: join(root, 'media', 'worldhub')
  }
}
