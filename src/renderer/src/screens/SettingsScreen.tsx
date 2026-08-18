import { useState, type ReactNode } from 'react'
import type { Bootstrap, Result, StagedInfo } from '@shared/ipc'
import { useAppStore } from '../store/appStore'
import {
  ConfirmDialog,
  DashedRule,
  Dialog,
  DestructiveButton,
  InkButton,
  OutlineButton,
  PageCaption
} from '../components/paper'

export function SettingsScreen(): ReactNode {
  const bootstrap = useAppStore((s) => s.bootstrap)
  const setBootstrap = useAppStore((s) => s.setBootstrap)
  const showError = useAppStore((s) => s.showError)
  const showInfo = useAppStore((s) => s.showInfo)
  const [staged, setStaged] = useState<StagedInfo | null>(null)
  const [resetting, setResetting] = useState(false)
  const [uninstalling, setUninstalling] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  if (!bootstrap) return null

  const withBusy = async <T,>(call: () => Promise<Result<T>>): Promise<T | null> => {
    setBusy(true)
    try {
      const result = await call()
      if (!result.ok) {
        showError(result.error)
        return null
      }
      return result.value
    } finally {
      setBusy(false)
    }
  }

  const stage = async (call: () => Promise<Result<StagedInfo | null>>): Promise<void> => {
    const info = await withBusy(call)
    if (info) setStaged(info)
  }

  const applyBootstrap = (fresh: Bootstrap | null, message: string): void => {
    if (fresh) {
      setBootstrap(fresh)
      showInfo(message)
    }
  }

  return (
    <div style={{ maxWidth: 780 }}>
      <PageCaption>Settings</PageCaption>

      <section className="panel">
        <h3 style={{ fontFamily: 'var(--display-font)', marginBottom: 6 }}>World Hub content</h3>
        <p style={{ fontSize: 13, color: 'var(--ink-soft)', marginBottom: 12 }}>
          {bootstrap.hubMode
            ? 'Collections come from installed World Hub publications.'
            : 'No publication installed yet — install one to fill the album.'}
        </p>
        {bootstrap.installed.map((install) => (
          <div
            key={install.productionId}
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 12,
              padding: '10px 0',
              borderBottom: '1px solid var(--card-border)'
            }}
          >
            <div>
              <strong>{install.productionName}</strong>
              <span style={{ fontFamily: 'var(--meta-font)', fontSize: 11, color: 'var(--ink-soft)' }}>
                {'  '}rev {install.productionRevision ?? '?'} ·{' '}
                {install.importedAt?.slice(0, 10) ?? 'unknown import date'}
              </span>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              {install.linkedFolder ? (
                <OutlineButton
                  disabled={busy}
                  onClick={() =>
                    void withBusy(() =>
                      window.stickerAlbum.worldhubCheckForUpdate(install.productionId)
                    ).then((info) => info && setStaged(info))
                  }
                >
                  Check for updates
                </OutlineButton>
              ) : null}
              <OutlineButton
                disabled={busy || !install.previousPublicationId}
                title={
                  install.previousPublicationId
                    ? 'Return to the previous publication'
                    : 'No previous publication retained'
                }
                onClick={() =>
                  void withBusy(() =>
                    window.stickerAlbum.worldhubRollback(install.productionId)
                  ).then((fresh) => applyBootstrap(fresh, 'Rolled back to the previous publication.'))
                }
              >
                Roll back
              </OutlineButton>
              <DestructiveButton disabled={busy} onClick={() => setUninstalling(install.productionId)}>
                Uninstall
              </DestructiveButton>
            </div>
          </div>
        ))}
        <div style={{ display: 'flex', gap: 10, marginTop: 14 }}>
          <InkButton disabled={busy} onClick={() => void stage(() => window.stickerAlbum.worldhubStageZip())}>
            Install publication ZIP…
          </InkButton>
          <OutlineButton
            disabled={busy}
            onClick={() => void stage(() => window.stickerAlbum.worldhubStageFolder())}
          >
            Install from production folder…
          </OutlineButton>
        </div>
      </section>

      <section className="panel" style={{ marginTop: 18 }}>
        <h3 style={{ fontFamily: 'var(--display-font)', marginBottom: 6 }}>Playthrough progress</h3>
        <p style={{ fontSize: 13, color: 'var(--ink-soft)', marginBottom: 12 }}>
          Inventory, placements, favorite, savings record, and vice points. Separate from the
          catalog — installing or removing publications never touches it.
        </p>
        <div style={{ display: 'flex', gap: 10 }}>
          <OutlineButton
            disabled={busy}
            onClick={() =>
              void withBusy(() => window.stickerAlbum.exportProgress()).then(
                (value) => value?.path && showInfo(`Progress exported to ${value.path}`)
              )
            }
          >
            Export progress…
          </OutlineButton>
          <OutlineButton
            disabled={busy}
            onClick={() =>
              void withBusy(() => window.stickerAlbum.importProgress()).then((value) => {
                if (!value || value.cancelled) return
                applyBootstrap(value.bootstrap, 'Progress imported.')
                for (const warning of value.warnings) showInfo(warning)
              })
            }
          >
            Import progress…
          </OutlineButton>
          <DestructiveButton disabled={busy} onClick={() => setResetting(true)}>
            Reset progress…
          </DestructiveButton>
        </div>
      </section>

      {staged ? (
        <ActivationPreviewDialog
          staged={staged}
          busy={busy}
          onCancel={() => {
            void window.stickerAlbum.worldhubCancel(staged.token)
            setStaged(null)
          }}
          onConfirm={() =>
            void withBusy(() => window.stickerAlbum.worldhubActivate(staged.token)).then((fresh) => {
              setStaged(null)
              applyBootstrap(fresh, 'Publication installed.')
            })
          }
        />
      ) : null}

      {resetting ? (
        <ConfirmDialog
          title="Reset progress"
          message="Erase all inventory, placements, favorite, savings record, vice points, and vice offerings? This cannot be undone."
          confirmLabel="Reset everything"
          destructive
          onConfirm={() =>
            void withBusy(() => window.stickerAlbum.resetProgress()).then((fresh) => {
              setResetting(false)
              applyBootstrap(fresh, 'Progress reset.')
            })
          }
          onCancel={() => setResetting(false)}
        />
      ) : null}

      {uninstalling ? (
        <ConfirmDialog
          title="Uninstall publication"
          message="Remove this installed publication and its media? Your progress is kept and reattaches if the same characters are installed again."
          confirmLabel="Uninstall"
          destructive
          onConfirm={() =>
            void withBusy(() => window.stickerAlbum.worldhubUninstall(uninstalling)).then((fresh) => {
              setUninstalling(null)
              applyBootstrap(fresh, 'Publication uninstalled.')
            })
          }
          onCancel={() => setUninstalling(null)}
        />
      ) : null}
    </div>
  )
}

function ActivationPreviewDialog({
  staged,
  busy,
  onConfirm,
  onCancel
}: {
  staged: StagedInfo
  busy: boolean
  onConfirm: () => void
  onCancel: () => void
}): ReactNode {
  const p = staged.preview
  return (
    <Dialog title="Activate publication?" onClose={onCancel} width={520}>
      <p style={{ fontSize: 14 }}>
        <strong>{p.productionName}</strong> — revision {p.productionRevision}, published{' '}
        {p.publishedAt.slice(0, 10)}
      </p>
      {p.alreadyActive ? (
        <p style={{ fontFamily: 'var(--meta-font)', fontSize: 12, marginTop: 8 }}>
          This publication is already active; reinstalling changes nothing.
        </p>
      ) : null}
      <DashedRule />
      <ul style={{ fontSize: 13, lineHeight: 1.7, listStyle: 'none' }}>
        {p.addedCharacters.length > 0 ? <li>＋ Adds: {p.addedCharacters.join(', ')}</li> : null}
        {p.updatedCharacters.length > 0 ? <li>↻ Updates: {p.updatedCharacters.join(', ')}</li> : null}
        {p.retiredCharacters.length > 0 ? (
          <li style={{ color: 'var(--stamp-red)' }}>
            − Retires: {p.retiredCharacters.join(', ')}
            {p.ownedRetiringStickers > 0
              ? ` (you own ${p.ownedRetiringStickers} of their stickers — they stay visible as retired)`
              : ''}
          </li>
        ) : null}
        {p.changedArt > 0 ? <li>🖼 {p.changedArt} art file(s) change</li> : null}
        {p.replaces.length > 0 ? (
          <li style={{ color: 'var(--stamp-red)' }}>Replaces installed: {p.replaces.join(', ')}</li>
        ) : null}
      </ul>
      <div className="dialog-actions">
        <OutlineButton onClick={onCancel} disabled={busy}>
          Cancel
        </OutlineButton>
        <InkButton onClick={onConfirm} disabled={busy}>
          {busy ? 'Installing…' : 'Activate'}
        </InkButton>
      </div>
    </Dialog>
  )
}
