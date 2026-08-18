/**
 * Card movement between the zones a match owns: deck, hand, board, discard.
 *
 * Kept apart from the engine so the ability interpreter can draw and peel
 * without importing the engine (and without either one reaching into the
 * other's internals).
 */

import { MAXIMUM_HAND, type Side } from './constants'
import {
  currentStrength,
  type CardInstance,
  type GameEvent,
  type LaneState,
  type MatchState,
  type StuckSticker
} from './models'

/**
 * Draw up to `count`, stopping at the hand limit and at an empty deck.
 *
 * Design 6.2: excess draws are skipped and those cards stay in the deck;
 * there is no reshuffle and no retrieval from discard in v0.1.
 */
export function drawCards(state: MatchState, side: Side, count: number): GameEvent[] {
  const hand = state.sides[side].hand
  const deck = state.sides[side].deck
  const events: GameEvent[] = []
  let skipped = 0
  for (let i = 0; i < count; i += 1) {
    if (hand.length >= MAXIMUM_HAND) {
      skipped += 1
      continue
    }
    const card = deck.shift()
    if (!card) {
      skipped += 1
      continue
    }
    hand.push(card)
    events.push({
      kind: 'card_drawn',
      data: { side, instance_id: card.instanceId, deck_remaining: deck.length }
    })
  }
  if (skipped) {
    events.push({
      kind: 'draw_skipped',
      data: { side, count: skipped, hand_size: hand.length, deck_remaining: deck.length }
    })
  }
  return events
}

/**
 * Put a card on the board. Position is cosmetic only.
 *
 * When the UI cannot supply a real drop point, a deterministic jitter is
 * drawn from the cosmetic RNG — a separate stream, so how a sticker looks
 * can never shift the gameplay shuffle.
 */
export function stickCard(
  state: MatchState,
  lane: LaneState,
  card: CardInstance,
  side: Side,
  drop: [number, number] | null = null
): StuckSticker {
  state.sequence += 1
  let dropX: number
  let dropY: number
  if (drop === null) {
    dropX = 0.18 + state.cosmeticRng.random() * 0.64
    dropY = 0.22 + state.cosmeticRng.random() * 0.56
  } else {
    dropX = Math.min(1, Math.max(0, drop[0]))
    dropY = Math.min(1, Math.max(0, drop[1]))
  }
  const sticker: StuckSticker = {
    instance: card,
    side,
    sequence: state.sequence,
    modifier: 0,
    dropX,
    dropY,
    rotation: (state.cosmeticRng.random() - 0.5) * 0.09
  }
  lane.stuck[side].push(sticker)
  return sticker
}

/**
 * Remove a stuck sticker to its owner's discard pile.
 *
 * Board modifiers are lost with it; nothing in v0.1 brings it back. This
 * is a match-only pile — the player's collected copies are untouched.
 */
export function peel(state: MatchState, lane: LaneState, sticker: StuckSticker): GameEvent {
  const pile = lane.stuck[sticker.side]
  pile.splice(pile.indexOf(sticker), 1)
  state.sides[sticker.side].discard.push(sticker.instance)
  return {
    kind: 'sticker_peeled',
    data: { instance_id: sticker.instance.instanceId, lane: lane.id, owner: sticker.side }
  }
}

/**
 * Move a stuck sticker between two open lanes, keeping its modifiers and
 * its play sequence (design 11.3).
 */
export function moveSticker(
  state: MatchState,
  source: LaneState,
  destination: LaneState,
  sticker: StuckSticker
): GameEvent {
  const pile = source.stuck[sticker.side]
  pile.splice(pile.indexOf(sticker), 1)
  destination.stuck[sticker.side].push(sticker)
  // Re-roll the cosmetic pose only: it has to land somewhere in the new
  // field, and position carries no meaning.
  sticker.dropX = 0.18 + state.cosmeticRng.random() * 0.64
  sticker.dropY = 0.22 + state.cosmeticRng.random() * 0.56
  return {
    kind: 'sticker_moved',
    data: {
      instance_id: sticker.instance.instanceId,
      from: source.id,
      to: destination.id,
      owner: sticker.side,
      current_strength: currentStrength(sticker)
    }
  }
}
