import { useState, type ReactNode } from 'react'
import type { ViceOffering } from '@shared/models/userState'
import { useAppStore } from '../store/appStore'
import {
  ConfirmDialog,
  Dialog,
  DestructiveButton,
  GoldLabel,
  InkButton,
  OutlineButton,
  PageCaption,
  ToolButton
} from '../components/paper'

type Editing = { offering: ViceOffering | null } | null

export function ViceShopScreen(): ReactNode {
  const bootstrap = useAppStore((s) => s.bootstrap)
  const setUserState = useAppStore((s) => s.setUserState)
  const showError = useAppStore((s) => s.showError)
  const showInfo = useAppStore((s) => s.showInfo)
  const [editing, setEditing] = useState<Editing>(null)
  const [removing, setRemoving] = useState<ViceOffering | null>(null)
  const [claiming, setClaiming] = useState<ViceOffering | null>(null)

  if (!bootstrap) return null
  const points = bootstrap.userState.vicePoints
  const offerings = bootstrap.userState.viceOfferings

  const run = async (call: () => ReturnType<typeof window.stickerAlbum.removeViceOffering>): Promise<boolean> => {
    const result = await call()
    if (!result.ok) {
      showError(result.error)
      return false
    }
    setUserState(result.value)
    return true
  }

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <PageCaption>Vice Shop — indulgences paid with spare stickers</PageCaption>
        <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
          <GoldLabel>{points} VICE POINTS</GoldLabel>
          <InkButton onClick={() => setEditing({ offering: null })}>ADD VICE</InkButton>
        </div>
      </div>

      {offerings.length === 0 ? (
        <div className="panel" style={{ marginTop: 20, textAlign: 'center' }}>
          <p style={{ fontFamily: 'var(--meta-font)', color: 'var(--ink-soft)' }}>
            No indulgences yet. Add one — a coffee, an episode, a nap — and claim it with points
            from converted spare stickers.
          </p>
        </div>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))',
            gap: 14,
            marginTop: 16
          }}
        >
          {offerings.map((offering) => (
            <div key={offering.id} className="paper-card" style={{ padding: 14 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <h3 style={{ fontFamily: 'var(--display-font)' }}>{offering.name}</h3>
                <div style={{ display: 'flex', gap: 6 }}>
                  <ToolButton title="Edit" onClick={() => setEditing({ offering })}>
                    ✎
                  </ToolButton>
                  <ToolButton title="Remove" onClick={() => setRemoving(offering)}>
                    ✕
                  </ToolButton>
                </div>
              </div>
              <p style={{ fontSize: 13, color: 'var(--ink-soft)', margin: '8px 0' }}>
                {offering.description}
              </p>
              <p style={{ fontFamily: 'var(--meta-font)', fontSize: 12, marginBottom: 10 }}>
                {offering.price} points · {offering.quantity} available
              </p>
              <InkButton
                disabled={offering.quantity < 1 || points < offering.price}
                title={
                  offering.quantity < 1
                    ? 'Sold out'
                    : points < offering.price
                      ? `You need ${offering.price - points} more points`
                      : undefined
                }
                onClick={() => setClaiming(offering)}
              >
                CLAIM
              </InkButton>
            </div>
          ))}
        </div>
      )}

      {editing ? (
        <OfferingDialog
          offering={editing.offering}
          onClose={() => setEditing(null)}
          onSave={async (name, description, price, quantity) => {
            const saved = await run(() =>
              editing.offering
                ? window.stickerAlbum.updateViceOffering(
                    editing.offering.id,
                    name,
                    description,
                    price,
                    quantity
                  )
                : window.stickerAlbum.addViceOffering(name, description, price, quantity)
            )
            if (saved) setEditing(null)
          }}
        />
      ) : null}

      {removing ? (
        <ConfirmDialog
          title="Remove vice"
          message={
            <>
              Remove <strong>{removing.name}</strong> from the shop?
            </>
          }
          confirmLabel="Remove"
          destructive
          onConfirm={() => {
            void run(() => window.stickerAlbum.removeViceOffering(removing.id)).then(() =>
              setRemoving(null)
            )
          }}
          onCancel={() => setRemoving(null)}
        />
      ) : null}

      {claiming ? (
        <ConfirmDialog
          title="Claim indulgence"
          message={
            <>
              Spend <strong>{claiming.price} points</strong> on{' '}
              <strong>{claiming.name}</strong>? Enjoy it guilt-free — the stickers already paid for
              it.
            </>
          }
          confirmLabel="Claim"
          onConfirm={() => {
            void (async () => {
              const result = await window.stickerAlbum.claimViceOffering(claiming.id)
              if (!result.ok) showError(result.error)
              else {
                setUserState(result.value.userState)
                showInfo(`Claimed ${result.value.offering.name}. Enjoy!`)
              }
              setClaiming(null)
            })()
          }}
          onCancel={() => setClaiming(null)}
        />
      ) : null}
    </div>
  )
}

function OfferingDialog({
  offering,
  onClose,
  onSave
}: {
  offering: ViceOffering | null
  onClose: () => void
  onSave: (name: string, description: string, price: number, quantity: number) => Promise<void>
}): ReactNode {
  const [name, setName] = useState(offering?.name ?? '')
  const [description, setDescription] = useState(offering?.description ?? '')
  const [price, setPrice] = useState(offering?.price ?? 1)
  const [quantity, setQuantity] = useState(offering?.quantity ?? 1)

  return (
    <Dialog title={offering ? 'Edit vice' : 'Add vice'} onClose={onClose} width={420}>
      <div className="field">
        <label>Name</label>
        <input value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="field">
        <label>Description</label>
        <textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
      </div>
      <div style={{ display: 'flex', gap: 12 }}>
        <div className="field" style={{ flex: 1 }}>
          <label>Point price</label>
          <input
            type="number"
            min={1}
            value={price}
            onChange={(e) => setPrice(Number(e.target.value))}
          />
        </div>
        <div className="field" style={{ flex: 1 }}>
          <label>Quantity</label>
          <input
            type="number"
            min={0}
            value={quantity}
            onChange={(e) => setQuantity(Number(e.target.value))}
          />
        </div>
      </div>
      <div className="dialog-actions">
        <OutlineButton onClick={onClose}>Cancel</OutlineButton>
        <InkButton onClick={() => void onSave(name, description, price, quantity)}>Save</InkButton>
      </div>
    </Dialog>
  )
}
