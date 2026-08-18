import { useState, type ReactNode } from 'react'
import type { Sticker } from '@shared/models/catalog'
import {
  charactersOf,
  placementOf,
  stickersOfCharacter,
  totalOwned,
  useAppStore
} from '../store/appStore'
import { CharacterCard, CharacterTile, StickerSlot } from '../components/stickers'
import { StickerDialog } from '../components/StickerDialog'
import { OutlineButton, PageCaption } from '../components/paper'

export function HomeScreen(): ReactNode {
  const bootstrap = useAppStore((s) => s.bootstrap)
  const setUserState = useAppStore((s) => s.setUserState)
  const showError = useAppStore((s) => s.showError)
  const [picking, setPicking] = useState(false)
  const [inspecting, setInspecting] = useState<Sticker | null>(null)

  if (!bootstrap?.catalog) return null
  const catalog = bootstrap.catalog
  const state = bootstrap.userState
  const favorite = state.favoriteCharacterId
    ? catalog.characters.find((c) => c.id === state.favoriteCharacterId)
    : undefined

  const chooseFavorite = async (characterId: string): Promise<void> => {
    const result = await window.stickerAlbum.setFavoriteCharacter(characterId)
    if (!result.ok) {
      showError(result.error)
      return
    }
    setUserState(result.value)
    setPicking(false)
  }

  if (!favorite || picking) {
    return (
      <div>
        <PageCaption>Pick a favorite character</PageCaption>
        {catalog.collections.map((collection) => (
          <div key={collection.id} style={{ marginBottom: 24 }}>
            <h3 style={{ fontFamily: 'var(--display-font)', marginBottom: 10 }}>
              {collection.name}
            </h3>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
                gap: 12
              }}
            >
              {charactersOf(catalog, collection.id)
                .filter((c) => !catalog.retiredCharacterIds.includes(c.id))
                .map((character) => (
                  <CharacterTile
                    key={character.id}
                    character={character}
                    onClick={() => void chooseFavorite(character.id)}
                  />
                ))}
            </div>
          </div>
        ))}
      </div>
    )
  }

  const owned = stickersOfCharacter(catalog, favorite.id).filter((s) => totalOwned(state, s.id) > 0)

  return (
    <div style={{ display: 'flex', gap: 26, alignItems: 'flex-start' }}>
      <div style={{ width: 300, flexShrink: 0 }}>
        <div style={{ transform: 'rotate(-1.5deg)', boxShadow: 'var(--paper-shadow)' }}>
          <CharacterCard character={favorite} />
        </div>
        <div style={{ marginTop: 14 }}>
          <OutlineButton onClick={() => setPicking(true)}>CHANGE FAVORITE</OutlineButton>
        </div>
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <PageCaption>
          {favorite.name} — {owned.length} collected
        </PageCaption>
        <div className="sticker-board">
          {owned.length === 0 ? (
            <p style={{ fontFamily: 'var(--meta-font)', color: 'var(--ink-soft)', padding: 20 }}>
              No stickers of {favorite.name} yet — open a pack in the Shop.
            </p>
          ) : (
            <div
              className="sticker-grid"
              style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))' }}
            >
              {owned.map((sticker) => (
                <StickerSlot
                  key={sticker.id}
                  sticker={sticker}
                  view={placementOf(state, sticker.id) ? 'applied' : 'owned'}
                  appliedStyle={placementOf(state, sticker.id) as 'normal' | 'foil' | null}
                  duplicates={Math.max(0, totalOwned(state, sticker.id) - 1)}
                  onClick={() => setInspecting(sticker)}
                />
              ))}
            </div>
          )}
        </div>
      </div>
      {inspecting ? <StickerDialog sticker={inspecting} onClose={() => setInspecting(null)} /> : null}
    </div>
  )
}
