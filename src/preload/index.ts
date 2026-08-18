import { contextBridge, ipcRenderer } from 'electron'
import { API_CHANNELS, type AppApi } from '@shared/ipc'

/**
 * Every AppApi method forwards its arguments to its invoke channel; the
 * handler table in the main process is keyed by the same contract, so the
 * two sides cannot drift.
 */
const api = Object.fromEntries(
  Object.entries(API_CHANNELS).map(([method, channel]) => [
    method,
    (...args: unknown[]) => ipcRenderer.invoke(channel, ...args)
  ])
) as unknown as AppApi

contextBridge.exposeInMainWorld('stickerAlbum', api)
