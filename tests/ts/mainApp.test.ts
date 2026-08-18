/**
 * End-to-end main-process smoke test: migrate the repo's real legacy data
 * (app_data + assets/worldhub, when present) into a fresh user-data dir,
 * then boot the composition root on it and exercise the bootstrap.
 */

import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MainApp } from '@main/appContext'
import { migrateLegacyData } from '@main/storage/migration'
import type { AppPaths } from '@main/paths'

const REPO = resolve(__dirname, '..', '..')

function tempPaths(): AppPaths {
  const root = mkdtempSync(join(tmpdir(), 'sticker-userdata-'))
  return {
    root,
    userStateFile: join(root, 'user_state.json'),
    settingsFile: join(root, 'settings.json'),
    worldhubContentDir: join(root, 'worldhub-content'),
    mediaDir: join(root, 'media'),
    worldhubMediaDir: join(root, 'media', 'worldhub')
  }
}

describe('MainApp', () => {
  it('boots with no data at all (empty state, no catalog)', () => {
    const app = new MainApp(tempPaths())
    const bootstrap = app.bootstrap()
    expect(bootstrap.hubMode).toBe(false)
    expect(bootstrap.catalog).toBeNull()
    expect(bootstrap.userState.totalSaved).toBe(0)
  })

  it('migrates the repo legacy data and serves a working bootstrap', () => {
    if (!existsSync(join(REPO, 'app_data', 'user_state.json'))) return // no legacy data present
    const paths = tempPaths()
    const report = migrateLegacyData(paths, REPO)
    expect(report.migrated).toBe(true)
    expect(report.copied).toContain('user_state.json')

    const app = new MainApp(paths)
    const bootstrap = app.bootstrap()
    expect(bootstrap.hubMode).toBe(true)
    expect(bootstrap.catalog).not.toBeNull()
    expect(bootstrap.catalog!.collections.length).toBeGreaterThan(0)
    expect(bootstrap.catalog!.stickers.length).toBeGreaterThan(0)
    expect(bootstrap.loadWarnings).toEqual([])
    expect(bootstrap.installed.length).toBeGreaterThan(0)

    // A second migration must be a no-op (never overwrite an install).
    expect(migrateLegacyData(paths, REPO).migrated).toBe(false)

    // The pack service works against the migrated catalog and commits.
    const pack = bootstrap.catalog!.packs[0]
    if (pack) {
      const before = app.state.state.totalSaved
      const result = app.packService!.openPack(pack.id)
      expect(result.items.length).toBeGreaterThan(0)
      expect(app.state.state.totalSaved).toBe(before + pack.price)
    }
  })
})
