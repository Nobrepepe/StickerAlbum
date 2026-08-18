import { cpSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import type { AppPaths } from '../paths'

export interface MigrationReport {
  migrated: boolean
  copied: string[]
}

/**
 * One-time migration from the Python app's repo-relative layout
 * (`<root>/app_data`, `<root>/assets/worldhub`) into the Electron user-data
 * directory. File formats are identical, so this is a plain copy.
 *
 * Runs only when the destination has no user_state.json yet — an existing
 * install is never overwritten.
 */
export function migrateLegacyData(paths: AppPaths, legacyRoot: string): MigrationReport {
  const report: MigrationReport = { migrated: false, copied: [] }
  if (existsSync(paths.userStateFile)) return report

  const legacyAppData = join(legacyRoot, 'app_data')
  const legacyState = join(legacyAppData, 'user_state.json')
  if (!existsSync(legacyState)) return report

  cpSync(legacyState, paths.userStateFile)
  report.copied.push('user_state.json')

  const legacySettings = join(legacyAppData, 'settings.json')
  if (existsSync(legacySettings)) {
    cpSync(legacySettings, paths.settingsFile)
    report.copied.push('settings.json')
  }

  const legacyHubContent = join(legacyAppData, 'worldhub-content')
  if (existsSync(legacyHubContent)) {
    cpSync(legacyHubContent, paths.worldhubContentDir, { recursive: true })
    report.copied.push('worldhub-content/')
  }

  const legacyHubMedia = join(legacyRoot, 'assets', 'worldhub')
  if (existsSync(legacyHubMedia)) {
    cpSync(legacyHubMedia, paths.worldhubMediaDir, { recursive: true })
    report.copied.push('assets/worldhub/')
  }

  report.migrated = true
  return report
}
