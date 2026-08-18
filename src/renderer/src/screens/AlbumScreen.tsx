import { useState, type ReactNode } from 'react'
import type { Sticker } from '@shared/models/catalog'
import type { Style } from '@shared/models/rarity'
import {
  characterById,
  charactersOf,
  collectionById,
  placementOf,
  stickersOfCharacter,
  stickersOfCollection,
  totalOwned,
  useAppStore
} from '../store/appStore'
import { CharacterCard, CharacterTile, StickerSlot } from '../components/stickers'
import { StickerDialog } from '../components/StickerDialog'
import { OutlineButton, PageCaption, PaperProgress } from '../components/paper'

export function AlbumScreen({ collectionId }: { collectionId: string }): ReactNode {
  const bootstrap = useAppStore((s) => s.bootstrap)
  const navigate = useAppStore((s) => s.navigate)
  const [selectedCharacter, setSelectedCharacter] = useState<string | null>(null)
  const [inspecting, setInspecting] = useState<Sticker | null>(null)
  const [justApplied, setJustApplied] = useState<string | null>(null)

  if (!bootstrap?.catalog) return null
  const catalog = bootstrap.catalog
  const state = bootstrap.userState
  const collection = collectionById(catalog, collectionId)
  if (!collection) return <p>This collection is no longer installed.</p>

  const characters = charactersOf(catalog, collectionId).filter(
    (c) => !catalog.retiredCharacterIds.includes(c.id) || stickersOfCharacter(catalog, c.id).some((s) => totalOwned(state, s.id) > 0)
  )
  const focused = selectedCharacter ? characterById(catalog, selectedCharacter) : undefined
  const stickers = focused
    ? stickersOfCharacter(catalog, focused.id)
    : stickersOfCollection(catalog, collectionId)
  const appliedCount = stickers.filter((s) => placementOf(state, s.id)).length

  const slotSize = focused ? 225 : 150

  return (
    <div style={{ display: 'flex', gap: 24, alignItems: 'flex-start' }}>
      <div style={{ width: 260, flexShrink: 0 }}>
        <OutlineButton onClick={() => navigate({ kind: 'collections' })}>← COLLECTIONS</OutlineButton>
        <div style={{ marginTop: 14 }}>
          {focused ? (
            <>
              <CharacterCard character={focused} />
              <div style={{ marginTop: 10 }}>
                <OutlineButton onClick={() => setSelectedCharacter(null)}>
                  ← ALL CHARACTERS
                </OutlineButton>
              </div>
            </>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {characters.map((character) => {
                const [applied, total] = characterProgress(character.id)
                return (
                  <CharacterTile
                    key={character.id}
                    character={character}
                    sign={`${character.name} · ${applied}/${total}`}
                    onClick={() => setSelectedCharacter(character.id)}
                  />
                )
              })}
            </div>
          )}
        </div>
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <PageCaption>
          {collection.name}
          {focused ? ` — ${focused.name}` : ''} · {appliedCount} of {stickers.length} applied
        </PageCaption>
        <PaperProgress value={appliedCount} max={stickers.length} />
        <div className="sticker-board" style={{ marginTop: 14 }}>
          <div
            className="sticker-grid"
            style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${slotSize}px, 1fr))` }}
          >
            {stickers.map((sticker) => {
              const placement = placementOf(state, sticker.id) as Style | null
              const owned = totalOwned(state, sticker.id)
              return (
                <StickerSlot
                  key={sticker.id}
                  sticker={sticker}
                  view={placement ? 'applied' : owned > 0 ? 'owned' : 'missing'}
                  appliedStyle={placement}
                  duplicates={placement ? Math.max(0, owned - 1) : owned}
                  justApplied={justApplied === sticker.id}
                  onClick={() => setInspecting(sticker)}
                />
              )
            })}
          </div>
        </div>
      </div>
      {inspecting ? (
        <StickerDialog
          sticker={inspecting}
          onClose={() => setInspecting(null)}
          onApplied={(stickerId) => {
            setJustApplied(stickerId)
            setInspecting(null)
            setTimeout(() => setJustApplied(null), 400)
          }}
        />
      ) : null}
    </div>
  )

  function characterProgress(characterId: string): [number, number] {
    const list = stickersOfCharacter(catalog!, characterId)
    return [list.filter((s) => placementOf(state, s.id)).length, list.length]
  }
}
