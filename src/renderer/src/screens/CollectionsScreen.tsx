import type { ReactNode } from 'react'
import { placementOf, stickersOfCollection, useAppStore, mediaUrl } from '../store/appStore'
import { PageCaption, PaperProgress } from '../components/paper'

export function CollectionsScreen(): ReactNode {
  const bootstrap = useAppStore((s) => s.bootstrap)
  const navigate = useAppStore((s) => s.navigate)
  if (!bootstrap?.catalog) return null
  const catalog = bootstrap.catalog
  const state = bootstrap.userState

  return (
    <div>
      <PageCaption>Collections</PageCaption>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))',
          gap: 18
        }}
      >
        {catalog.collections.map((collection) => {
          const stickers = stickersOfCollection(catalog, collection.id)
          const applied = stickers.filter((s) => placementOf(state, s.id)).length
          const cover = mediaUrl(collection.coverImage)
          return (
            <div
              key={collection.id}
              className="paper-card"
              style={{ cursor: 'pointer', overflow: 'hidden' }}
              onClick={() => {
                void window.stickerAlbum.setLastCollection(collection.id)
                navigate({ kind: 'album', collectionId: collection.id })
              }}
            >
              <div style={{ aspectRatio: '16 / 9', background: collection.themeColor ?? 'var(--card-bg)' }}>
                {cover ? (
                  <img
                    src={cover}
                    alt={collection.name}
                    style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                  />
                ) : null}
              </div>
              <div style={{ padding: 14 }}>
                <h3 style={{ fontFamily: 'var(--display-font)', marginBottom: 6 }}>
                  {collection.name}
                </h3>
                <p style={{ fontSize: 13, color: 'var(--ink-soft)', marginBottom: 10 }}>
                  {collection.description}
                </p>
                <PaperProgress value={applied} max={stickers.length} />
                <p style={{ fontFamily: 'var(--meta-font)', fontSize: 11, marginTop: 6 }}>
                  {applied} of {stickers.length} applied
                </p>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
