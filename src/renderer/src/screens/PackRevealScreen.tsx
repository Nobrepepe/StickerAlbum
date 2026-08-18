/**
 * The pack reveal. State is already committed before this screen mounts, so
 * leaving mid-sequence can never lose anything. Beats: pack lands → crimp
 * tears → cards fan out face-down → REVEAL NEXT / REVEAL ALL with
 * rarity-scaled holds, then FILE INTO ALBUM.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { PackOpenResult } from '@shared/models/results'
import { formatMoney } from '@shared/models/money'
import { useAppStore, mediaUrl } from '../store/appStore'
import { InkButton, OutlineButton, RarityLabel, GoldLabel } from '../components/paper'
import { StickerArt, FoilShimmer } from '../components/stickers'
import { playCue, playCueThen, stopAllAudio } from '../components/audio'

type Beat = 'landing' | 'tearing' | 'fanned' | 'done'

export function PackRevealScreen({ result }: { result: PackOpenResult }): ReactNode {
  const navigate = useAppStore((s) => s.navigate)
  const [beat, setBeat] = useState<Beat>('landing')
  const [revealed, setRevealed] = useState(0)
  const [autoRevealing, setAutoRevealing] = useState(false)
  const cancelled = useRef(false)

  useEffect(() => {
    cancelled.current = false
    playCue('stamp')
    const tear = setTimeout(() => {
      if (cancelled.current) return
      playCue('tear')
      setBeat('tearing')
    }, 700)
    const fan = setTimeout(() => {
      if (cancelled.current) return
      setBeat('fanned')
    }, 1350)
    return () => {
      cancelled.current = true
      clearTimeout(tear)
      clearTimeout(fan)
      stopAllAudio()
    }
  }, [])

  const revealNext = (index: number): void => {
    const item = result.items[index]
    if (!item) return
    const voice = item.sticker.sound ? mediaUrl(item.sticker.sound) : null
    playCueThen(item.isNew ? 'new' : 'reveal', voice)
    setRevealed(index + 1)
    if (index + 1 >= result.items.length) setBeat('done')
  }

  const revealAll = async (): Promise<void> => {
    setAutoRevealing(true)
    for (let i = revealed; i < result.items.length; i += 1) {
      if (cancelled.current) return
      revealNext(i)
      const item = result.items[i]!
      // Hold longer on rare finds and specials, like the paper original.
      let hold = 380
      if (item.sticker.rarity === 'rare' || item.sticker.rarity === 'epic') hold += 80
      if (item.style === 'foil' || item.sticker.rarity === 'legendary') hold += 400
      await new Promise((resolve) => setTimeout(resolve, hold))
    }
    setAutoRevealing(false)
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 20 }}>
      <p style={{ fontFamily: 'var(--meta-font)', color: 'var(--ink-soft)' }}>
        {result.pack.name} — {formatMoney(result.deposit)} deposited
      </p>

      {beat === 'landing' || beat === 'tearing' ? (
        <div
          style={{
            width: 420,
            aspectRatio: '16 / 9',
            background: 'var(--card-bg)',
            border: '1px solid var(--card-border)',
            boxShadow: 'var(--paper-shadow)',
            position: 'relative',
            transform: beat === 'tearing' ? 'rotate(-2deg)' : 'rotate(1deg)',
            transition: 'transform 0.5s'
          }}
        >
          {mediaUrl(result.pack.image) ? (
            <img
              src={mediaUrl(result.pack.image)!}
              alt={result.pack.name}
              style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
            />
          ) : (
            <div className="tile-gradient" style={{ background: 'var(--ink)' }}>
              {result.pack.name}
            </div>
          )}
          <div
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              height: 26,
              background: 'var(--tape)',
              borderBottom: '2px dashed var(--card-border)',
              transform: beat === 'tearing' ? 'translateY(-40px) rotate(-6deg)' : 'none',
              opacity: beat === 'tearing' ? 0 : 1,
              transition: 'transform 0.6s, opacity 0.6s'
            }}
          />
        </div>
      ) : (
        <>
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', justifyContent: 'center' }}>
            {result.items.map((item, index) => {
              const isRevealed = index < revealed
              const vignette = item.style === 'foil' || item.sticker.rarity === 'legendary'
              return (
                <div
                  key={index}
                  style={{
                    width: 170,
                    transform: `rotate(${((index * 37) % 7) - 3}deg)`,
                    transition: 'transform 0.25s'
                  }}
                >
                  {isRevealed ? (
                    <div
                      className="paper-card"
                      style={{
                        padding: 8,
                        outline: vignette ? '3px solid var(--gold)' : undefined
                      }}
                    >
                      <div style={{ position: 'relative', aspectRatio: '1', overflow: 'hidden' }}>
                        <StickerArt
                          sticker={item.sticker}
                          style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                        />
                        {item.style === 'foil' ? <FoilShimmer image={item.sticker.image} /> : null}
                      </div>
                      <div style={{ marginTop: 6, display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                        <RarityLabel rarity={item.sticker.rarity} />
                        {item.style === 'foil' ? <GoldLabel>FOIL</GoldLabel> : null}
                        {item.isNew ? <GoldLabel>NEW</GoldLabel> : null}
                      </div>
                      <p style={{ fontFamily: 'var(--meta-font)', fontSize: 11, marginTop: 4 }}>
                        {item.sticker.name}
                      </p>
                    </div>
                  ) : (
                    <div
                      className="sticker-slot owned"
                      style={{ aspectRatio: '1', cursor: autoRevealing ? 'default' : 'pointer' }}
                      onClick={() => {
                        if (!autoRevealing && index === revealed) revealNext(index)
                      }}
                    >
                      <div className="back-label">STICKER</div>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
          <div style={{ display: 'flex', gap: 12 }}>
            {beat !== 'done' ? (
              <>
                <InkButton disabled={autoRevealing} onClick={() => revealNext(revealed)}>
                  REVEAL NEXT
                </InkButton>
                <OutlineButton disabled={autoRevealing} onClick={() => void revealAll()}>
                  REVEAL ALL
                </OutlineButton>
              </>
            ) : (
              <InkButton onClick={() => navigate({ kind: 'shop' })}>FILE INTO ALBUM</InkButton>
            )}
            <OutlineButton onClick={() => navigate({ kind: 'shop' })}>BACK TO SHOP</OutlineButton>
          </div>
        </>
      )}
    </div>
  )
}
