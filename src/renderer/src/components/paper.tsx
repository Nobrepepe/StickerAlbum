/** The Kraft & Tape component kit: flat, square, paper-shadowed. */

import type { PropsWithChildren, ReactNode } from 'react'
import { RARITY_LABELS, RARITY_PAPER, type Rarity } from '@shared/models/rarity'

type ButtonProps = PropsWithChildren<{
  onClick?: () => void
  disabled?: boolean
  title?: string
}>

export function InkButton({ children, onClick, disabled, title }: ButtonProps): ReactNode {
  return (
    <button className="ink-button" onClick={onClick} disabled={disabled} title={title}>
      {children}
    </button>
  )
}

export function OutlineButton({ children, onClick, disabled, title }: ButtonProps): ReactNode {
  return (
    <button className="outline-button" onClick={onClick} disabled={disabled} title={title}>
      {children}
    </button>
  )
}

export function DestructiveButton({ children, onClick, disabled, title }: ButtonProps): ReactNode {
  return (
    <button className="destructive-button" onClick={onClick} disabled={disabled} title={title}>
      {children}
    </button>
  )
}

export function ToolButton({ children, onClick, disabled, title }: ButtonProps): ReactNode {
  return (
    <button className="tool-button" onClick={onClick} disabled={disabled} title={title}>
      {children}
    </button>
  )
}

export function RarityLabel({ rarity }: { rarity: Rarity }): ReactNode {
  const [fill, edge] = RARITY_PAPER[rarity]
  return (
    <span className="paper-label" style={{ background: fill, borderColor: edge, color: 'var(--ink)' }}>
      {RARITY_LABELS[rarity]}
    </span>
  )
}

export function GoldLabel({ children }: PropsWithChildren): ReactNode {
  return (
    <span
      className="paper-label"
      style={{ background: 'var(--gold)', borderColor: 'var(--gold)', color: 'var(--ink)' }}
    >
      {children}
    </span>
  )
}

export function PaperProgress({ value, max }: { value: number; max: number }): ReactNode {
  const percent = max > 0 ? Math.min(100, (value / max) * 100) : 0
  return (
    <div className="paper-progress">
      <div style={{ width: `${percent}%` }} />
    </div>
  )
}

export function PageCaption({ children }: PropsWithChildren): ReactNode {
  return <div className="page-caption">{children}</div>
}

export function DashedRule(): ReactNode {
  return <hr className="dashed-rule" />
}

export function Dialog({
  title,
  onClose,
  children,
  width
}: PropsWithChildren<{ title?: string; onClose: () => void; width?: number }>): ReactNode {
  return (
    <div
      className="dialog-barrier"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="dialog" style={width ? { width } : undefined}>
        {title ? <h2>{title}</h2> : null}
        {children}
      </div>
    </div>
  )
}

export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  destructive,
  onConfirm,
  onCancel
}: {
  title: string
  message: ReactNode
  confirmLabel: string
  destructive?: boolean
  onConfirm: () => void
  onCancel: () => void
}): ReactNode {
  return (
    <Dialog title={title} onClose={onCancel} width={460}>
      <div style={{ fontSize: 14, lineHeight: 1.5 }}>{message}</div>
      <div className="dialog-actions">
        <OutlineButton onClick={onCancel}>Cancel</OutlineButton>
        {destructive ? (
          <DestructiveButton onClick={onConfirm}>{confirmLabel}</DestructiveButton>
        ) : (
          <InkButton onClick={onConfirm}>{confirmLabel}</InkButton>
        )}
      </div>
    </Dialog>
  )
}
