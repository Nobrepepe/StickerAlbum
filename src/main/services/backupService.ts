/**
 * Export, import, and reset for playthrough progress (inventory,
 * placements, favorite, savings, vice). Imports are validated before
 * anything on disk is replaced.
 *
 * (The Python app also backed up the legacy authored catalog; that system
 * was retired with the Creator — World Hub is the catalog's source of
 * truth now.)
 */

import { readFileSync } from 'node:fs'
import { atomicWriteJson } from '../storage/atomicJson'
import type { UserStateRepository } from '../storage/userStateRepository'
import { BackupError } from './errors'

export const PROGRESS_FORMAT = 'sticker-album-progress'

export class BackupService {
  constructor(private readonly state: UserStateRepository) {}

  exportProgress(dest: string): void {
    const payload = { format: PROGRESS_FORMAT, ...this.state.toPayload() }
    try {
      atomicWriteJson(dest, payload)
    } catch (error) {
      throw new BackupError(`Could not write the backup: ${String(error)}`)
    }
  }

  importProgress(source: string): string[] {
    let raw: unknown
    try {
      raw = JSON.parse(readFileSync(source, 'utf-8'))
    } catch (error) {
      throw new BackupError(`Could not read the backup file: ${String(error)}`)
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new BackupError("That file doesn't look like an album backup.")
    }
    // Accept both exported backups and a raw user_state.json.
    if (!('inventory' in raw) && !('placements' in raw)) {
      throw new BackupError("That file doesn't contain album progress.")
    }
    return this.state.importData(raw)
  }

  resetProgress(): void {
    this.state.reset()
  }
}
