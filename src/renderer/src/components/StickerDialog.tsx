/**
 * The sticker inspection "catalogue slip": art with normal/foil variants,
 * apply-on-click variant buttons, spare-to-vice conversion, voice line.
 */

import { useState, type ReactNode } from 'react'
import type { Sticker } from '@shared/models/catalog'
import { VICE_VALUES, type Style } from '@shared/models/rarity'
import { inventoryQuantity, placementOf, totalOwned, useAppStore, mediaUrl } from '../store/appStore'
import { Dialog, DashedRule, GoldLabel, InkButton, OutlineButton, RarityLabel } from './paper'
import { StickerArt, FoilShimmer } from './stickers'
import { playCue } from './audio'

export function StickerDialog({
  sticker,
  onClose,
  onApplied
}: {
  sticker: Sticker
  onClose: () => void
  onApplied?: (stickerId: string) => void
}): ReactNode {
  const bootstrap = useAppStore((s) => s.bootstrap)
  const setUserState = useAppStore((s) => s.setUserState)
  const showError = useAppStore((s) => s.showError)
  const showInfo = useAppStore((s) => s.showInfo)
  const [converting, setConverting] = useState(false)
  const [convertCount, setConvertCount] = useState(1)
  const [shownStyle, setShownStyle] = useState<Style>(() => {
    const state = bootstrap!.userState
    return placementOf(state, sticker.id) === 'foil' ||
      (inventoryQuantity(state, sticker.id, 'foil') > 0 &&
        inventoryQuantity(state, sticker.id, 'normal') === 0)
      ? 'foil'
      : 'normal'
  })

  if (!bootstrap) return null
  const state = bootstrap.userState
  const owned = totalOwned(state, sticker.id)
  const placement = placementOf(state, sticker.id)
  const spares = Math.max(0, owned - 1)
  const viceValue = VICE_VALUES[sticker.rarity]

  const applyStyle = async (style: Style): Promise<void> => {
    const result = await window.stickerAlbum.applySticker(sticker.id, style)
    if (!result.ok) {
      showError(result.error)
      return
    }
    setUserState(result.value.userState)
    setShownStyle(style)
    playCue('stamp')
    if (sticker.sound) {
      const url = mediaUrl(sticker.sound)
      if (url) setTimeout(() => new Audio(url).play().catch(() => undefined), 350)
    }
    onApplied?.(sticker.id)
  }

  const convert = async (): Promise<void> => {
    const result = await window.stickerAlbum.convertSpares(sticker.id, convertCount)
    if (!result.ok) {
      showError(result.error)
      return
    }
    setUserState(result.value.userState)
    showInfo(`Converted ${result.value.converted} spare(s) into +${result.value.earned} vice points.`)
    setConverting(false)
  }

  const variantButton = (style: Style): ReactNode => {
    const quantity = inventoryQuantity(state, sticker.id, style)
    const label = style === 'foil' ? 'FOIL' : 'NORMAL'
    const active = placement === style
    return (
      <OutlineButton
        key={style}
        disabled={quantity < 1}
        title={quantity < 1 ? `You don't own a ${style} copy.` : `Apply the ${style} copy`}
        onClick={() => void applyStyle(style)}
      >
        {label}
        {active ? ' ✓' : ''}
      </OutlineButton>
    )
  }

  return (
    <Dialog onClose={onClose} width={780}>
      <div style={{ display: 'flex', gap: 22 }}>
        <div style={{ width: 300, flexShrink: 0 }}>
          <div
            className="sticker-board"
            style={{ position: 'relative', aspectRatio: '1', padding: 0, overflow: 'hidden' }}
          >
            <StickerArt
              sticker={sticker}
              style={{ width: '100%', height: '100%', objectFit: 'cover' }}
            />
            {shownStyle === 'foil' ? <FoilShimmer image={sticker.image} /> : null}
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
            {variantButton('normal')}
            {variantButton('foil')}
          </div>
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <RarityLabel rarity={sticker.rarity} />
            <span style={{ fontFamily: 'var(--meta-font)', fontSize: 11, color: 'var(--ink-soft)' }}>
              {sticker.id}
            </span>
          </div>
          <h2 style={{ marginTop: 10 }}>{sticker.name}</h2>
          {sticker.flavorText ? (
            <>
              <DashedRule />
              <p style={{ fontStyle: 'italic', fontSize: 14, lineHeight: 1.5 }}>
                “{sticker.flavorText}”
              </p>
              <DashedRule />
            </>
          ) : (
            <DashedRule />
          )}
          <p style={{ fontFamily: 'var(--meta-font)', fontSize: 12, color: 'var(--ink-soft)' }}>
            Owned: {owned} · Spares: {spares}
            {placement ? ` · Applied (${placement})` : ' · Not applied'}
          </p>
          <div style={{ display: 'flex', gap: 10, marginTop: 14, alignItems: 'center', flexWrap: 'wrap' }}>
            {spares > 0 ? (
              converting ? (
                <>
                  <input
                    type="number"
                    min={1}
                    max={spares}
                    value={convertCount}
                    onChange={(e) => setConvertCount(Number(e.target.value))}
                    style={{ width: 70, padding: 6, border: '1px solid var(--card-border)' }}
                  />
                  <InkButton onClick={() => void convert()}>
                    CONVERT → +{convertCount * viceValue} VICE
                  </InkButton>
                  <OutlineButton onClick={() => setConverting(false)}>Cancel</OutlineButton>
                </>
              ) : (
                <OutlineButton onClick={() => { setConvertCount(spares); setConverting(true) }}>
                  CONVERT SPARES → +{spares * viceValue} VICE
                </OutlineButton>
              )
            ) : (
              <GoldLabel>One copy is always protected</GoldLabel>
            )}
            {sticker.sound ? (
              <OutlineButton
                onClick={() => {
                  const url = mediaUrl(sticker.sound)
                  if (url) void new Audio(url).play().catch(() => undefined)
                }}
              >
                ▶ VOICE LINE
              </OutlineButton>
            ) : null}
          </div>
        </div>
      </div>
    </Dialog>
  )
}
