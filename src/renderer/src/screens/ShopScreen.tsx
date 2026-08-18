import { useState, type ReactNode } from 'react'
import type { Pack } from '@shared/models/catalog'
import { packStickerCount } from '@shared/models/catalog'
import { formatMoney } from '@shared/models/money'
import { useAppStore, mediaUrl } from '../store/appStore'
import { ConfirmDialog, InkButton, PageCaption } from '../components/paper'
import { playCue } from '../components/audio'

export function ShopScreen(): ReactNode {
  const bootstrap = useAppStore((s) => s.bootstrap)
  const navigate = useAppStore((s) => s.navigate)
  const setUserState = useAppStore((s) => s.setUserState)
  const showError = useAppStore((s) => s.showError)
  const [confirming, setConfirming] = useState<Pack | null>(null)
  const [busy, setBusy] = useState(false)

  if (!bootstrap?.catalog) return null
  const catalog = bootstrap.catalog

  const openPack = async (pack: Pack): Promise<void> => {
    setBusy(true)
    // The deposit and inventory are committed here, before any reveal
    // animation begins — interrupting the reveal can never lose anything.
    const result = await window.stickerAlbum.openPack(pack.id)
    setBusy(false)
    setConfirming(null)
    if (!result.ok) {
      showError(result.error)
      return
    }
    setUserState(result.value.userState)
    playCue('stamp')
    navigate({ kind: 'packResult', result: result.value.result })
  }

  return (
    <div>
      <PageCaption>Shop — every pack records a real savings deposit</PageCaption>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))',
          gap: 18
        }}
      >
        {catalog.packs.map((pack) => {
          const image = mediaUrl(pack.image)
          return (
            <div key={pack.id} className="paper-card" style={{ overflow: 'hidden' }}>
              <div style={{ aspectRatio: '16 / 9', background: 'var(--card-bg)', position: 'relative' }}>
                {image ? (
                  <img
                    src={image}
                    alt={pack.name}
                    style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                  />
                ) : null}
                <div
                  style={{
                    position: 'absolute',
                    top: 10,
                    right: 10,
                    transform: 'rotate(4deg)',
                    background: 'var(--stamp-red)',
                    color: 'var(--page-bg)',
                    fontFamily: 'var(--display-font)',
                    fontWeight: 800,
                    padding: '4px 10px'
                  }}
                >
                  {formatMoney(pack.price)}
                </div>
              </div>
              <div style={{ padding: 14 }}>
                <h3 style={{ fontFamily: 'var(--display-font)', marginBottom: 6 }}>{pack.name}</h3>
                <p style={{ fontSize: 13, color: 'var(--ink-soft)', marginBottom: 6 }}>
                  {pack.description}
                </p>
                <p style={{ fontFamily: 'var(--meta-font)', fontSize: 11, marginBottom: 12 }}>
                  {packStickerCount(pack)} stickers · foil chance{' '}
                  {(pack.foilRate * 100).toFixed(0)}%
                </p>
                <InkButton onClick={() => setConfirming(pack)}>DEPOSIT &amp; OPEN</InkButton>
              </div>
            </div>
          )
        })}
      </div>
      {confirming ? (
        <ConfirmDialog
          title="Confirm your deposit"
          message={
            <>
              Opening <strong>{confirming.name}</strong> records a real{' '}
              <strong>{formatMoney(confirming.price)}</strong> deposit into your savings. Confirm
              that you have made (or will make) this deposit.
            </>
          }
          confirmLabel={busy ? 'Opening…' : `Deposit ${formatMoney(confirming.price)}`}
          onConfirm={() => void openPack(confirming)}
          onCancel={() => setConfirming(null)}
        />
      ) : null}
    </div>
  )
}
