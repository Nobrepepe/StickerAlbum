/**
 * Shared atomic JSON writing: temp file in the same directory, fsync,
 * then rename so a crash can never leave a half-written file.
 */

import { closeSync, fsyncSync, mkdirSync, openSync, renameSync, unlinkSync, writeSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import { randomBytes } from 'node:crypto'

export function atomicWriteJson(path: string, payload: unknown): void {
  atomicWriteText(path, JSON.stringify(payload, null, 2))
}

export function atomicWriteText(path: string, text: string): void {
  const dir = dirname(path)
  mkdirSync(dir, { recursive: true })
  const stem = basename(path, extname(path))
  const tmp = join(dir, `.${stem}-${randomBytes(6).toString('hex')}.tmp`)
  const fd = openSync(tmp, 'w')
  try {
    writeSync(fd, text, null, 'utf-8')
    fsyncSync(fd)
    closeSync(fd)
    renameSync(tmp, path)
  } catch (error) {
    try {
      closeSync(fd)
    } catch {
      // already closed
    }
    try {
      unlinkSync(tmp)
    } catch {
      // best effort
    }
    throw error
  }
}
