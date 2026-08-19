/** Sticker artwork, album slots, and character tiles. */

import type { CSSProperties, ReactNode } from 'react'
import type { Character, Sticker } from '@shared/models/catalog'
import { RARITY_COLORS, RARITY_PAPER, type Style } from '@shared/models/rarity'
import { mediaUrl } from '../store/appStore'

/** Sticker art, or a rarity-papered placeholder with number and name. */
export function StickerArt({
  sticker,
  style
}: {
  sticker: Sticker
  style?: CSSProperties
}): ReactNode {
  const url = mediaUrl(sticker.image)
  if (url) {
    return <img className="art" src={url} alt={sticker.name} draggable={false} style={style} />
  }
  const [fill, edge] = RARITY_PAPER[sticker.rarity]
  return (
    <div
      className="art"
      style={{
        background: fill,
        border: `2px solid ${edge}`,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        width: '100%',
        height: '100%',
        boxSizing: 'border-box',
        ...style
      }}
    >
      <div style={{ fontFamily: 'var(--display-font)', fontWeight: 800, fontSize: 18 }}>
        #{String(sticker.number).padStart(2, '0')}
      </div>
      <div
        style={{
          fontFamily: 'var(--meta-font)',
          fontSize: 9,
          textAlign: 'center',
          padding: '0 4px',
          overflow: 'hidden'
        }}
      >
        {sticker.name}
      </div>
    </div>
  )
}

export type SlotView = 'missing' | 'owned' | 'applied'

/**
 * One album slot. APPLIED shows bare artwork blending into the white board,
 * with floating signs (FOIL, +N duplicates, rarity-colored name) that
 * deliberately overflow the slot. OWNED shows a dark sticker back. MISSING
 * shows a silhouette-toned placeholder.
 */
export function StickerSlot({
  sticker,
  view,
  appliedStyle,
  duplicates,
  justApplied,
  onClick
}: {
  sticker: Sticker
  view: SlotView
  appliedStyle: Style | null
  duplicates: number
  justApplied?: boolean
  onClick?: () => void
}): ReactNode {
  if (view === 'applied') {
    return (
      <div
        className={`sticker-slot applied${justApplied ? ' stamp-in' : ''}`}
        onClick={onClick}
        style={{ overflow: 'visible' }}
      >
        <StickerArt sticker={sticker} />
        {appliedStyle === 'foil' ? <FoilShimmer image={sticker.image} /> : null}
        {appliedStyle === 'foil' ? <span className="slot-sign foil">FOIL</span> : null}
        {duplicates > 0 ? <span className="slot-sign dupes">+{duplicates}</span> : null}
        <span className="slot-sign name" style={{ background: RARITY_COLORS[sticker.rarity] }}>
          {sticker.name}
        </span>
      </div>
    )
  }
  if (view === 'owned') {
    return (
      <div className="sticker-slot owned" onClick={onClick}>
        <div className="back-label">
          READY TO
          <br />
          APPLY
        </div>
        {duplicates > 1 ? <span className="slot-sign dupes">+{duplicates - 1}</span> : null}
      </div>
    )
  }
  return (
    <div className="sticker-slot missing" onClick={onClick}>
      <div className="number">{String(sticker.number).padStart(2, '0')}</div>
      <div style={{ fontFamily: 'var(--meta-font)', fontSize: 9 }}>{sticker.id.slice(-12)}</div>
    </div>
  )
}

/**
 * Foil shimmer: an animated gold gradient clipped to the sticker's own
 * artwork (its alpha acts as the mask), with a random phase offset so
 * multiple foils never blink in unison.
 */
export function FoilShimmer({ image }: { image: string | null }): ReactNode {
  const url = mediaUrl(image)
  const mask = url ? { WebkitMaskImage: `url(${url})`, WebkitMaskSize: 'cover' } : {}
  return (
    <div
      className="foil-shimmer"
      style={{ animationDelay: `${-(Math.random() * 1.2).toFixed(2)}s`, ...mask }}
    />
  )
}

export function themeGradient(seedText: string): string {
  let hash = 0
  for (const ch of seedText) hash = (hash * 31 + ch.charCodeAt(0)) | 0
  const hue = ((hash % 360) + 360) % 360
  return `linear-gradient(140deg, hsl(${hue}, 30%, 45%), hsl(${(hue + 40) % 360}, 35%, 30%))`
}

/** 16:9 character banner. Hub art wins; theme gradient as fallback. */
export function CharacterTile({
  character,
  sign,
  onClick,
  selected
}: {
  character: Character
  sign?: string
  onClick?: () => void
  selected?: boolean
}): ReactNode {
  const url = mediaUrl(character.tileImage)
  return (
    <div
      className="character-tile"
      onClick={onClick}
      style={selected ? { outline: '2px solid var(--ink)' } : undefined}
    >
      {url ? (
        <img src={url} alt={character.name} draggable={false} />
      ) : (
        <div className="tile-gradient" style={{ background: themeGradient(character.id) }}>
          {character.name}
        </div>
      )}
      <span className="tile-sign">{sign ?? character.name}</span>
    </div>
  )
}

/** 9:16 full-body card. */
export function CharacterCard({
  character,
  sign
}: {
  character: Character
  sign?: string
}): ReactNode {
  const url = mediaUrl(character.fullBodyImage)
  return (
    <div className="character-card">
      {url ? (
        <img src={url} alt={character.name} draggable={false} />
      ) : (
        <div className="tile-gradient" style={{ background: themeGradient(character.id) }}>
          {character.name}
        </div>
      )}
      <span className="tile-sign">{sign ?? character.name}</span>
    </div>
  )
}
