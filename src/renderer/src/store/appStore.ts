import { create } from 'zustand'
import type { Bootstrap, CatalogSnapshot } from '@shared/ipc'
import type { Character, Collection, Pack, Sticker } from '@shared/models/catalog'
import type { UserState } from '@shared/models/userState'
import type { PackOpenResult } from '@shared/models/results'
import type { MatchSetup } from '@shared/game/models'

/** Which screen the shell shows. Not URL-based, mirroring the Python shell. */
export type Screen =
  | { kind: 'home' }
  | { kind: 'collections' }
  | { kind: 'album'; collectionId: string }
  | { kind: 'shop' }
  | { kind: 'packResult'; result: PackOpenResult }
  | { kind: 'vice' }
  | { kind: 'play' }
  | { kind: 'match'; setup: MatchSetup }
  | { kind: 'settings' }

export type TabKey = 'home' | 'collections' | 'shop' | 'vice' | 'play' | 'settings'

export function tabForScreen(screen: Screen): TabKey {
  switch (screen.kind) {
    case 'album':
      return 'collections'
    case 'packResult':
      return 'shop'
    case 'match':
      return 'play'
    default:
      return screen.kind as TabKey
  }
}

interface Toast {
  id: number
  kind: 'error' | 'info'
  message: string
}

interface AppStore {
  bootstrap: Bootstrap | null
  bootError: string | null
  screen: Screen
  toasts: Toast[]

  initialize(): Promise<void>
  setBootstrap(bootstrap: Bootstrap): void
  setUserState(userState: UserState): void
  navigate(screen: Screen): void
  showError(message: string): void
  showInfo(message: string): void
  dismissToast(id: number): void
}

let toastCounter = 0

export const useAppStore = create<AppStore>((set, get) => ({
  bootstrap: null,
  bootError: null,
  screen: { kind: 'home' },
  toasts: [],

  async initialize() {
    if (!('stickerAlbum' in window)) {
      set({ bootError: 'The main process bridge is unavailable (running outside Electron).' })
      return
    }
    const result = await window.stickerAlbum.getBootstrap()
    if (result.ok) {
      set({ bootstrap: result.value, bootError: null })
      for (const warning of result.value.loadWarnings) get().showInfo(warning)
    } else {
      set({ bootError: result.error })
    }
  },

  setBootstrap(bootstrap) {
    set({ bootstrap })
  },

  setUserState(userState) {
    const current = get().bootstrap
    if (current) set({ bootstrap: { ...current, userState } })
  },

  navigate(screen) {
    set({ screen })
  },

  showError(message) {
    const toast: Toast = { id: (toastCounter += 1), kind: 'error', message }
    set((state) => ({ toasts: [...state.toasts, toast] }))
    setTimeout(() => get().dismissToast(toast.id), 6000)
  },

  showInfo(message) {
    const toast: Toast = { id: (toastCounter += 1), kind: 'info', message }
    set((state) => ({ toasts: [...state.toasts, toast] }))
    setTimeout(() => get().dismissToast(toast.id), 4000)
  },

  dismissToast(id) {
    set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) }))
  }
}))

// ---- catalog lookups over the snapshot ---------------------------------

export function catalogOf(bootstrap: Bootstrap | null): CatalogSnapshot | null {
  return bootstrap?.catalog ?? null
}

export function collectionById(catalog: CatalogSnapshot, id: string): Collection | undefined {
  return catalog.collections.find((c) => c.id === id)
}

export function charactersOf(catalog: CatalogSnapshot, collectionId: string): Character[] {
  return catalog.characters.filter((c) => c.collectionId === collectionId)
}

export function characterById(catalog: CatalogSnapshot, id: string): Character | undefined {
  return catalog.characters.find((c) => c.id === id)
}

export function stickersOfCharacter(catalog: CatalogSnapshot, characterId: string): Sticker[] {
  return catalog.stickers
    .filter((s) => s.characterId === characterId)
    .sort((a, b) => a.number - b.number)
}

export function stickersOfCollection(catalog: CatalogSnapshot, collectionId: string): Sticker[] {
  return catalog.stickers
    .filter((s) => s.collectionId === collectionId)
    .sort((a, b) => a.number - b.number)
}

export function packsOfCollection(catalog: CatalogSnapshot, collectionId: string): Pack[] {
  return catalog.packs.filter((p) => p.collectionId === collectionId)
}

// ---- user-state lookups (same rules as the main-process repository) ----

export function inventoryQuantity(state: UserState, stickerId: string, style: string): number {
  return state.inventory[`${stickerId} ${style}`] ?? 0
}

export function totalOwned(state: UserState, stickerId: string): number {
  return inventoryQuantity(state, stickerId, 'normal') + inventoryQuantity(state, stickerId, 'foil')
}

export function placementOf(state: UserState, stickerId: string): string | null {
  return state.placements[stickerId] ?? null
}

/** Unique sticker ids with at least one owned copy of any style. */
export function splitOwnedIds(state: UserState): Set<string> {
  const owned = new Set<string>()
  for (const [key, quantity] of Object.entries(state.inventory)) {
    if (quantity > 0) owned.add(key.slice(0, key.lastIndexOf(' ')))
  }
  return owned
}

export function mediaUrl(relative: string | null): string | null {
  if (!relative) return null
  const clean = relative
    .split(/[\\/]/)
    .map(encodeURIComponent)
    .join('/')
  return `media://local/${clean}`
}
