/**
 * Centralized rarity, style, and pack-distribution selector rules.
 *
 * Every part of the app (UI, services, tests) imports these instead of
 * comparing rarity strings ad hoc.
 */

export const RARITIES = ['common', 'uncommon', 'rare', 'epic', 'legendary'] as const
export type Rarity = (typeof RARITIES)[number]

export const RARITY_ORDER: Record<Rarity, number> = {
  common: 0,
  uncommon: 1,
  rare: 2,
  epic: 3,
  legendary: 4
}

export function isRarity(value: unknown): value is Rarity {
  return typeof value === 'string' && (RARITIES as readonly string[]).includes(value)
}

export const RARITY_COLORS: Record<Rarity, string> = {
  common: '#c8bda6',
  uncommon: '#b6c2a4',
  rare: '#a8bdd2',
  epic: '#bfa9d4',
  legendary: '#b8973f'
}

/** Presentation only: rarity reads as the paper stock a label is printed on. */
export const RARITY_PAPER: Record<Rarity, readonly [fill: string, edge: string]> = {
  common: ['#ffffff', '#c8bda6'],
  uncommon: ['#edf0e4', '#b6c2a4'],
  rare: ['#e2eaf2', '#a8bdd2'],
  epic: ['#ebe2f2', '#bfa9d4'],
  legendary: ['#f1dfa8', '#b8973f']
}
export const RARITY_INK = '#2f2618'

export const RARITY_LABELS: Record<Rarity, string> = {
  common: 'Common',
  uncommon: 'Uncommon',
  rare: 'Rare',
  epic: 'Epic',
  legendary: 'Legendary'
}

/**
 * Per-character slot layout: slots 1-3 common, 4-6 uncommon, 7-8 rare,
 * 9 epic, 10 legendary (the required 3/3/2/1/1 distribution).
 */
export const RARITY_PATTERN: readonly Rarity[] = [
  'common',
  'common',
  'common',
  'uncommon',
  'uncommon',
  'uncommon',
  'rare',
  'rare',
  'epic',
  'legendary'
]

/** The fixed rarity for a character's numbered sticker slot. */
export function slotRarity(position: number): Rarity {
  const rarity = RARITY_PATTERN[position - 1]
  if (position >= 1 && position <= 10 && rarity !== undefined) return rarity
  throw new Error(`Invalid slot position: ${position}`)
}

/** Pack distribution selectors -> set of eligible rarities. */
export const SELECTORS: Record<string, ReadonlySet<Rarity>> = {
  common: new Set(['common']),
  uncommon: new Set(['uncommon']),
  rare: new Set(['rare']),
  epic: new Set(['epic']),
  legendary: new Set(['legendary']),
  standard: new Set(['common', 'uncommon']),
  'rare+': new Set(['rare', 'epic', 'legendary']),
  'epic+': new Set(['epic', 'legendary']),
  any: new Set(['common', 'uncommon', 'rare', 'epic', 'legendary'])
}

/**
 * Sticker copy styles. Foil is a style of the same sticker, not a separate
 * album slot: one placement of either style completes the slot.
 */
export const STYLES = ['normal', 'foil'] as const
export type Style = (typeof STYLES)[number]

export function isStyle(value: unknown): value is Style {
  return value === 'normal' || value === 'foil'
}

/**
 * Vice conversion values are inverse to expected rarity frequency in the
 * starter pack: 2 common, 2 uncommon, .7 rare, .25 epic, .05 legendary.
 */
export const VICE_VALUES: Record<Rarity, number> = {
  common: 1,
  uncommon: 1,
  rare: 3,
  epic: 8,
  legendary: 40
}
