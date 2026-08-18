/**
 * Sticker Game balance constants (design v0.1 section 23).
 *
 * Every number the rules depend on lives here rather than scattered through
 * the engine, so a tuning pass is one file and one diff.
 */

export const STARTING_HEALTH = 30
export const STARTING_HAND = 5
export const MAXIMUM_HAND = 7
export const OPENING_ADHESIVE_START = 1
export const SUDDEN_DEATH_ADHESIVE_START = 3
export const MAXIMUM_ADHESIVE = 6
export const CARDS_PLAYED_PER_TURN = 1
export const NORMAL_DRAW_PER_TURN = 1

/**
 * Cards a starter character contributes to the opening deck (one per stable
 * sticker slot), and therefore the size of a reserve's sudden-death deck.
 */
export const CARDS_PER_CHARACTER = 10
export const OPENING_DECK_SIZE = CARDS_PER_CHARACTER * 2

/**
 * The design has no rule that ends a match where both sides hold playable
 * cards, both lanes are tied, and both sides keep passing. Rather than
 * invent a tiebreaker (design section 9 forbids it), the engine stops and
 * reports an unresolved match so the situation shows up in testing.
 */
export const MAX_PERSONAL_TURNS = 200

/**
 * Fixed v0.1 ordering. The SHA-256 profile fallback indexes into these, so
 * the order is part of the template library version and must not be
 * shuffled.
 */
export const CORES = ['powerhouse', 'guardian', 'disruptor', 'tactician'] as const
export const GAME_STYLES = ['aggressive', 'patient', 'efficient'] as const
export const SIGNATURES = [
  'overwhelming_finish',
  'grand_shelter',
  'total_disruption',
  'master_reposition'
] as const

export type Core = (typeof CORES)[number]
export type GameStyle = (typeof GAME_STYLES)[number]
export type Signature = (typeof SIGNATURES)[number]

export type TemplateKind = 'core' | 'style' | 'signature' | 'blank'

/**
 * Slot -> mechanical source (design section 12). Core/Style indexes are
 * 1-based positions inside that group's card list.
 */
export const SLOT_SOURCES: ReadonlyArray<readonly [slot: number, kind: TemplateKind, index: number]> = [
  [1, 'core', 1],
  [2, 'core', 2],
  [3, 'style', 1],
  [4, 'core', 3],
  [5, 'core', 4],
  [6, 'style', 2],
  [7, 'core', 5],
  [8, 'style', 3],
  [9, 'core', 6],
  [10, 'signature', 1]
]

export const BLANK_TEMPLATE_ID = 'blank.missing_slot'

export const LEFT = 'left'
export const RIGHT = 'right'
export const CENTER = 'center'
export type LaneId = 'left' | 'right' | 'center'
export const OPENING_LANES: readonly LaneId[] = [LEFT, RIGHT]

export const PLAYER = 'player'
export const AI = 'ai'
export type Side = 'player' | 'ai'
export const SIDES: readonly Side[] = [PLAYER, AI]

export const SANDBOX = 'sandbox'
export const COLLECTION = 'collection'
export type MatchMode = 'sandbox' | 'collection'
