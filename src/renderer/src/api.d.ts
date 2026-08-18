import type { AppApi } from '@shared/ipc'

declare global {
  interface Window {
    stickerAlbum: AppApi
  }
}

export {}
