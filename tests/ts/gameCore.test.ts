/** Templates, profiles, deck building, and core engine rules. */

import { describe, expect, it } from 'vitest'
import { defaultLibrary } from '@shared/game/defaultLibrary'
import { TemplateLibrary } from '@shared/game/templates'
import { deriveProfile, parseOverrides, ProfileResolver } from '@shared/game/profiles'
import { ProfileError, TemplateError, IllegalActionError, DeckError } from '@shared/game/errors'
import * as engine from '@shared/game/engine'
import { buildMatchCards } from '@shared/game/deckBuilder'
import { lanePower, openLaneIds, sourceLabel } from '@shared/game/models'
import { RARITY_PATTERN, slotRarity } from '@shared/models/rarity'
import {
  AI_SQUAD,
  deal,
  eventsOf,
  gameCtx,
  makeResolver,
  onlyEvent,
  PLAYER_SQUAD,
  setHand,
  setHealth,
  stick,
  uniform
} from './gameSupport'

describe('template library', () => {
  const library = defaultLibrary()

  it('ships 37 authored templates plus the Blank', () => {
    expect(library.all()).toHaveLength(38)
    expect(library.authored()).toHaveLength(37)
    expect(library.blank.cost).toBe(0)
    expect(library.blank.strength).toBe(0)
    expect(library.blank.effects).toHaveLength(0)
  })

  it('matches the design numbers for spot-checked cards', () => {
    expect(library.get('core.powerhouse.solid_placement')).toMatchObject({ cost: 1, strength: 2 })
    expect(library.get('core.powerhouse.gather_force')).toMatchObject({ cost: 1, strength: 1 })
    expect(library.get('core.guardian.hold_the_line')).toMatchObject({ cost: 4, strength: 4 })
    expect(library.get('core.disruptor.break_formation')).toMatchObject({ cost: 5, strength: 4 })
    expect(library.get('core.tactician.rearrange_the_board')).toMatchObject({ cost: 5, strength: 5 })
    expect(library.get('signature.overwhelming_finish')).toMatchObject({ cost: 6, strength: 9 })
    expect(library.get('signature.grand_shelter')).toMatchObject({ cost: 6, strength: 6 })
    expect(library.get('signature.total_disruption')).toMatchObject({ cost: 6, strength: 5 })
    expect(library.get('signature.master_reposition')).toMatchObject({ cost: 6, strength: 6 })
  })

  it('agrees with the slot rarity pattern for every profile', () => {
    const profile = deriveProfile('anyone')
    const slots = library.slotTemplates(profile)
    for (let slot = 1; slot <= 10; slot += 1) {
      expect(slots[slot]!.slot).toBe(slot)
      expect(slotRarity(slot)).toBe(RARITY_PATTERN[slot - 1])
    }
    expect(slots[10]!.kind).toBe('signature')
  })

  it('labels card sources for the inspection slip', () => {
    expect(sourceLabel(library.get('core.powerhouse.solid_placement'))).toBe('Powerhouse core 1')
    expect(sourceLabel(library.get('style.patient.prepare'))).toBe('Patient style 1')
    expect(sourceLabel(library.get('signature.grand_shelter'))).toBe('Grand Shelter signature')
    expect(sourceLabel(library.blank)).toBe('Missing sticker')
  })

  it('rejects malformed content instead of guessing', () => {
    const raw = JSON.parse(JSON.stringify({ version: 1, templates: library.all().map(toRaw) }))
    expect(() => TemplateLibrary.fromRaw({ version: 1, templates: [] })).toThrow(TemplateError)
    // Duplicate id
    expect(() =>
      TemplateLibrary.fromRaw({ version: 1, templates: [...raw.templates, raw.templates[0]] })
    ).toThrow(TemplateError)
    // Removing one card breaks group completeness
    expect(() =>
      TemplateLibrary.fromRaw({ version: 1, templates: raw.templates.slice(1) })
    ).toThrow(TemplateError)
    // Unknown op
    const bad = JSON.parse(JSON.stringify(raw))
    bad.templates[0].effects = [{ op: 'explode' }]
    expect(() => TemplateLibrary.fromRaw(bad)).toThrow(TemplateError)
  })
})

function toRaw(template: ReturnType<typeof defaultLibrary>['blank']): Record<string, unknown> {
  const effectRaw = (e: (typeof template.effects)[number]): Record<string, unknown> => {
    const out: Record<string, unknown> = { op: e.op }
    if (e.target !== null) out['target'] = e.target
    if (e.amount) out['amount'] = e.amount
    if (e.optional) out['optional'] = true
    if (e.upTo !== 1) out['up_to'] = e.upTo
    if (e.filter) {
      out['filter'] = {
        ...(e.filter.maxCurrentStrength !== null
          ? { max_current_strength: e.filter.maxCurrentStrength }
          : {}),
        ...(e.filter.maxPrintedCost !== null ? { max_printed_cost: e.filter.maxPrintedCost } : {})
      }
    }
    if (e.condition) {
      out['condition'] = {
        check: e.condition.check,
        ...(e.condition.value !== null ? { value: e.condition.value } : {})
      }
    }
    if (e.then.length) out['then'] = e.then.map(effectRaw)
    if (e.otherwise.length) out['otherwise'] = e.otherwise.map(effectRaw)
    return out
  }
  return {
    id: template.id,
    kind: template.kind,
    group: template.group,
    index: template.index,
    slot: template.slot,
    cost: template.cost,
    strength: template.strength,
    text: template.text,
    effects: template.effects.map(effectRaw)
  }
}

describe('profile derivation', () => {
  it('is byte-identical to the Python prototype', () => {
    // Expected values computed by the Python implementation.
    const expected: Record<string, [string, string, string]> = {
      SIM_C01: ['powerhouse', 'efficient', 'master_reposition'],
      SIM_C02: ['powerhouse', 'efficient', 'total_disruption'],
      TST_C01: ['disruptor', 'patient', 'overwhelming_finish'],
      'hub:8df5fe79-8614-4bef-9d90-0ff99a7a2f08': ['guardian', 'aggressive', 'total_disruption'],
      'hub:650a13ac-54d5-40f3-9d81-305d512c0682': ['powerhouse', 'efficient', 'total_disruption']
    }
    for (const [characterId, [core, style, signature]] of Object.entries(expected)) {
      const profile = deriveProfile(characterId)
      expect([profile.core, profile.style, profile.signature], characterId).toEqual([
        core,
        style,
        signature
      ])
      expect(profile.origin).toBe('derived')
    }
  })

  it('is stable and id-sensitive', () => {
    expect(deriveProfile('X')).toEqual(deriveProfile('X'))
    const a = deriveProfile('character-a')
    const b = deriveProfile('character-b')
    expect(JSON.stringify(a) === JSON.stringify({ ...b, characterId: 'character-a' })).toBe(false)
    expect(() => deriveProfile('')).toThrow(ProfileError)
  })

  it('lets explicit overrides win', () => {
    const overrides = parseOverrides({
      profiles: { X: { core: 'guardian', style: 'patient', signature: 'grand_shelter' } }
    })
    const resolver = new ProfileResolver(overrides)
    expect(resolver.resolve('X').core).toBe('guardian')
    expect(resolver.resolve('X').origin).toBe('override')
    expect(resolver.resolve('Y').origin).toBe('derived')
  })

  it('rejects invalid overrides', () => {
    expect(() => parseOverrides({ profiles: { X: { core: 'nope', style: 'patient', signature: 'grand_shelter' } } })).toThrow(ProfileError)
    expect(() => parseOverrides({ profiles: { X: { core: 'guardian', style: 'patient', signature: 'grand_shelter', extra: 1 } } })).toThrow(ProfileError)
    expect(() => parseOverrides([])).toThrow(ProfileError)
  })
})

describe('deck building', () => {
  it('deals 20-card opening decks and 10-card reserves', () => {
    const [state, cards] = deal()
    for (const side of ['player', 'ai'] as const) {
      expect(cards.opening[side]).toHaveLength(20)
      expect(cards.reserve[side]).toHaveLength(10)
      expect(state.sides[side].hand).toHaveLength(5)
      expect(state.sides[side].deck).toHaveLength(15)
    }
    const ids = new Set(
      [...cards.opening.player, ...cards.reserve.player].map((c) => c.instanceId)
    )
    expect(ids.size).toBe(30)
  })

  it('replaces the player’s unowned slots with Blanks in Collection mode', () => {
    // Own only the first three stickers of each squad character.
    const owned = new Set<string>()
    for (const cid of [...PLAYER_SQUAD, ...AI_SQUAD]) {
      const index = Number(cid.slice(-2))
      for (let slot = 1; slot <= 3; slot += 1) {
        owned.add(`TST_${String((index - 1) * 10 + slot).padStart(3, '0')}`)
      }
    }
    const ctx = gameCtx(owned)
    const [, cards] = deal({ ctx, mode: 'collection' })
    const playerBlanks = cards.opening.player.filter((c) => c.isBlank).length
    expect(playerBlanks).toBe(14) // 7 unowned slots × 2 starters
    // The AI plays complete decks, but unowned art stays hidden.
    expect(cards.opening.ai.every((c) => !c.isBlank)).toBe(true)
    const hiddenAi = cards.opening.ai.filter((c) => !c.revealed)
    expect(hiddenAi.length).toBe(14)
    expect(hiddenAi[0]!.name).toBe('Uncollected sticker')
  })

  it('refuses invalid squads', () => {
    const ctx = gameCtx()
    const resolver = makeResolver()
    const bad = {
      mode: 'sandbox' as const,
      seed: 1,
      player: { left: 'TST_C01', right: 'TST_C01', reserve: 'TST_C03' },
      ai: { left: 'TST_C04', right: 'TST_C05', reserve: 'TST_C06' }
    }
    expect(() => buildMatchCards(ctx, bad, resolver, defaultLibrary())).toThrow(DeckError)
    const unknown = { ...bad, player: { left: 'NOPE', right: 'TST_C02', reserve: 'TST_C03' } }
    expect(() => buildMatchCards(ctx, unknown, resolver, defaultLibrary())).toThrow(DeckError)
  })
})

describe('engine core rules', () => {
  it('starts with two 30-health lanes and the player active', () => {
    const [state] = deal()
    expect(openLaneIds(state)).toEqual(['left', 'right'])
    for (const laneId of ['left', 'right'] as const) {
      expect(state.lanes[laneId]!.characters.player.health).toBe(30)
      expect(state.lanes[laneId]!.characters.ai.health).toBe(30)
    }
    expect(state.active).toBe('player')
    expect(state.sides.player.personalTurn).toBe(1)
    expect(state.sides.player.adhesive).toBe(1)
  })

  it('reproduces identical deals from the same seed', () => {
    const [a] = deal({ seed: 7 })
    const [b] = deal({ seed: 7 })
    const order = (state: typeof a): string[] =>
      eventsOf(state.events, 'deck_shuffled').flatMap((e) => e.data['order'] as string[])
    expect(order(a)).toEqual(order(b))
    const [c] = deal({ seed: 8 })
    expect(order(a)).not.toEqual(order(c))
  })

  it('follows the adhesive curve and never banks it', () => {
    let [state] = deal({ profiles: uniform('powerhouse', 'efficient', 'overwhelming_finish') })
    for (let i = 0; i < 16 && state.phase === 'opening'; i += 1) {
      const side = state.sides[state.active]
      // Design 6.1: maximum equals the personal turn number, capped at 6,
      // and it is refilled (never banked) at the start of every turn.
      expect(side.adhesive).toBe(Math.min(6, side.personalTurn))
      ;[state] = engine.passTurn(state)
    }
  })

  it('draws one card per turn after the first, respecting the hand limit', () => {
    let [state] = deal()
    // Neither side draws on its first personal turn: hands were just dealt.
    const aiBefore = state.sides.ai.hand.length
    ;[state] = engine.passTurn(state) // player passes; AI turn 1 begins
    expect(state.sides.ai.hand.length).toBe(aiBefore)

    const playerBefore = state.sides.player.hand.length
    ;[state] = engine.passTurn(state) // AI passes; player turn 2 draws
    expect(state.sides.player.hand.length).toBe(playerBefore + 1)

    // Fill the player's hand to 7: the next turn draw is skipped.
    const player = state.sides.player
    while (player.hand.length < 7 && player.deck.length > 0) {
      player.hand.push(player.deck.shift()!)
    }
    const seven = player.hand.length
    let events
    ;[state, events] = engine.passTurn(state) // player passes
    ;[state, events] = engine.passTurn(state) // AI passes; player turn starts
    expect(eventsOf(events, 'draw_skipped').length).toBeGreaterThan(0)
    expect(state.sides.player.hand.length).toBe(seven)
  })

  it('validates play commands', () => {
    const [state, cards] = deal({ profiles: uniform('powerhouse', 'efficient', 'overwhelming_finish') })
    expect(() => engine.playCard(state, 'nonsense', 'left')).toThrow(IllegalActionError)
    setHand(state, cards, 'player', ['signature.overwhelming_finish'], 1)
    const expensive = state.sides.player.hand[0]!
    expect(() => engine.playCard(state, expensive.instanceId, 'left')).toThrow(/Adhesive/)
    expect(() => engine.playCard(state, expensive.instanceId, 'center' as never)).toThrow(
      IllegalActionError
    )
  })

  it('deals the full power difference, shield first', () => {
    const [state, cards] = deal({ profiles: uniform('powerhouse', 'efficient', 'overwhelming_finish') })
    setHand(state, cards, 'player', ['core.powerhouse.heavy_layer'], 6)
    setHealth(state, 'left', 'ai', 30, 2)
    const card = state.sides.player.hand[0]!
    const [next, events] = engine.playCard(state, card.instanceId, 'left')
    const strike = onlyEvent(events, 'lane_strike')
    expect(strike.data).toMatchObject({
      lane: 'left',
      attacker: 'player',
      amount: 3,
      shield_absorbed: 2,
      health_damage: 1
    })
    expect(next.lanes['left']!.characters.ai.health).toBe(29)
    expect(next.lanes['left']!.characters.ai.shield).toBe(0)
  })

  it('ties deal no damage', () => {
    const [state, cards] = deal({ profiles: uniform('powerhouse', 'efficient', 'overwhelming_finish') })
    stick(state, cards, 'left', 'player', 'core.powerhouse.heavy_layer')
    stick(state, cards, 'left', 'ai', 'core.powerhouse.heavy_layer')
    const [, events] = engine.passTurn(state)
    expect(eventsOf(events, 'lane_strike')).toHaveLength(0)
  })

  it('closes a lane on knockout and refuses plays into it', () => {
    const [state, cards] = deal({ profiles: uniform('powerhouse', 'efficient', 'overwhelming_finish') })
    setHealth(state, 'left', 'ai', 2)
    stick(state, cards, 'left', 'player', 'core.powerhouse.heavy_layer')
    const [next, events] = engine.passTurn(state)
    const closed = onlyEvent(events, 'lane_closed')
    expect(closed.data).toMatchObject({ lane: 'left', winner: 'player', reason: 'knockout' })
    expect(next.lanes['left']!.isOpen).toBe(false)

    setHand(next, cards, 'ai', ['core.powerhouse.solid_placement'], 6)
    const aiCard = next.sides.ai.hand[0]!
    expect(() => engine.playCard(next, aiCard.instanceId, 'left')).toThrow(/closed/)
  })

  it('wins the match by taking both lanes', () => {
    const [state, cards] = deal({ profiles: uniform('powerhouse', 'efficient', 'overwhelming_finish') })
    setHealth(state, 'left', 'ai', 1)
    setHealth(state, 'right', 'ai', 1)
    stick(state, cards, 'left', 'player', 'core.powerhouse.heavy_layer')
    stick(state, cards, 'right', 'player', 'core.powerhouse.solid_placement')
    const [next] = engine.passTurn(state)
    expect(next.phase).toBe('finished')
    expect(next.result).toMatchObject({ winner: 'player', reason: 'opening' })
  })

  it('splits into sudden death with fresh decks and adhesive 3', () => {
    const [state, cards] = deal({ profiles: uniform('powerhouse', 'efficient', 'overwhelming_finish') })
    setHealth(state, 'left', 'ai', 1)
    setHealth(state, 'right', 'player', 1)
    stick(state, cards, 'left', 'player', 'core.powerhouse.heavy_layer')
    stick(state, cards, 'right', 'ai', 'core.powerhouse.heavy_layer')
    const [next, events] = engine.passTurn(state)
    expect(next.phase).toBe('sudden_death')
    expect(eventsOf(events, 'sudden_death_started')).toHaveLength(1)
    expect(next.active).toBe('player')
    expect(next.lanes['center']!.characters.player.health).toBe(30)
    expect(next.sides.player.hand).toHaveLength(5)
    expect(next.sides.player.deck).toHaveLength(5)
    expect(next.sides.player.adhesive).toBe(3)
    // Only the center lane resolves now.
    const [, passEvents] = engine.passTurn(next)
    for (const event of eventsOf(passEvents, 'lane_power')) {
      expect(event.data['lane']).toBe('center')
    }
  })

  it('never mutates the previous state', () => {
    const [state, cards] = deal({ profiles: uniform('powerhouse', 'efficient', 'overwhelming_finish') })
    setHand(state, cards, 'player', ['core.powerhouse.solid_placement'], 3)
    const before = JSON.stringify({
      hand: state.sides.player.hand.map((c) => c.instanceId),
      power: lanePower(state.lanes['left']!, 'player'),
      turn: state.turnCount
    })
    engine.playCard(state, state.sides.player.hand[0]!.instanceId, 'left')
    const after = JSON.stringify({
      hand: state.sides.player.hand.map((c) => c.instanceId),
      power: lanePower(state.lanes['left']!, 'player'),
      turn: state.turnCount
    })
    expect(after).toBe(before)
  })
})
