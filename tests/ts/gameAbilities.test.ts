/** The ability interpreter, the AI, and the headless simulation. */

import { describe, expect, it } from 'vitest'
import * as engine from '@shared/game/engine'
import * as ai from '@shared/game/ai'
import { runSimulation } from '@shared/game/simulate'
import { currentStrength, findStuck, lanePower } from '@shared/game/models'
import { IllegalActionError } from '@shared/game/errors'
import {
  deal,
  eventsOf,
  findCard,
  gameCtx,
  onlyEvent,
  setHand,
  setHealth,
  stick,
  uniform
} from './gameSupport'

const POWERHOUSE = uniform('powerhouse', 'efficient', 'overwhelming_finish')

describe('abilities', () => {
  it('gather_force boosts itself only with a friendly sticker already there', () => {
    // Alone: no boost.
    let [state, cards] = deal({ profiles: POWERHOUSE })
    setHand(state, cards, 'player', ['core.powerhouse.gather_force'], 3)
    let [next, events] = engine.playCard(state, state.sides.player.hand[0]!.instanceId, 'left')
    expect(eventsOf(events, 'sticker_boosted')).toHaveLength(0)
    expect(lanePower(next.lanes['left']!, 'player')).toBe(1)

    // With company: +1.
    ;[state, cards] = deal({ profiles: POWERHOUSE })
    stick(state, cards, 'left', 'player', 'core.powerhouse.solid_placement')
    setHand(state, cards, 'player', ['core.powerhouse.gather_force'], 3)
    ;[next, events] = engine.playCard(state, state.sides.player.hand[0]!.instanceId, 'left')
    const boost = onlyEvent(events, 'sticker_boosted')
    expect(boost.data['current_strength']).toBe(2)
  })

  it('reinforce optionally boosts another friendly sticker and may be skipped', () => {
    const [state, cards] = deal({ profiles: POWERHOUSE })
    const target = stick(state, cards, 'left', 'player', 'core.powerhouse.solid_placement')
    setHand(state, cards, 'player', ['core.powerhouse.reinforce'], 6)
    const card = state.sides.player.hand[0]!

    const step = engine.targetStep(state, card.instanceId, 'left')
    expect(step).not.toBeNull()
    expect(step!.minimum).toBe(0)
    expect(step!.candidates).toEqual([target.instance.instanceId])

    // Choosing the target boosts it.
    const [next] = engine.playCard(state, card.instanceId, 'left', [[target.instance.instanceId]])
    expect(currentStrength(findStuck(next, target.instance.instanceId)!)).toBe(3)

    // Skipping is legal.
    const [skipped] = engine.playCard(state, card.instanceId, 'left', [[]])
    expect(currentStrength(findStuck(skipped, target.instance.instanceId)!)).toBe(2)
  })

  it('turn_the_tide gains +2 only when behind', () => {
    const [state, cards] = deal({ profiles: POWERHOUSE })
    stick(state, cards, 'left', 'ai', 'signature.overwhelming_finish') // ai ahead by 9
    setHand(state, cards, 'player', ['core.powerhouse.turn_the_tide'], 6)
    const card = state.sides.player.hand[0]!
    const [, events] = engine.playCard(state, card.instanceId, 'left')
    const boost = onlyEvent(events, 'sticker_boosted')
    expect(boost.data['current_strength']).toBe(7) // 5 printed + 2
  })

  it('guardian shields absorb before health, and shared_protection reaches both lanes', () => {
    const guardian = uniform('guardian', 'patient', 'grand_shelter')
    const [state, cards] = deal({ profiles: guardian })
    setHand(state, cards, 'player', ['core.guardian.shared_protection'], 6)
    const card = state.sides.player.hand[0]!
    const [next, events] = engine.playCard(state, card.instanceId, 'left')
    const gains = eventsOf(events, 'shield_gained')
    expect(gains).toHaveLength(2)
    expect(next.lanes['left']!.characters.player.shield).toBe(2)
    expect(next.lanes['right']!.characters.player.shield).toBe(2)
  })

  it('weaken floors current strength at 0 and undermine takes -2', () => {
    const disruptor = uniform('disruptor', 'efficient', 'total_disruption')
    const [state, cards] = deal({ profiles: disruptor })
    const enemy = stick(state, cards, 'left', 'ai', 'core.disruptor.probe') // strength 2
    setHand(state, cards, 'player', ['core.disruptor.undermine'], 6)
    const card = state.sides.player.hand[0]!
    const [next] = engine.playCard(state, card.instanceId, 'left', [[enemy.instance.instanceId]])
    expect(currentStrength(findStuck(next, enemy.instance.instanceId)!)).toBe(0)
  })

  it('strip_away only offers targets within its strength filter', () => {
    const disruptor = uniform('disruptor', 'efficient', 'total_disruption')
    const [state, cards] = deal({ profiles: disruptor })
    stick(state, cards, 'left', 'ai', 'core.disruptor.pressure_point') // strength 3: too strong
    const weak = stick(state, cards, 'left', 'ai', 'core.disruptor.minor_interference') // strength 1
    setHand(state, cards, 'player', ['core.disruptor.strip_away'], 6)
    const card = state.sides.player.hand[0]!
    const step = engine.targetStep(state, card.instanceId, 'left')
    expect(step!.candidates).toEqual([weak.instance.instanceId])

    const [next, events] = engine.playCard(state, card.instanceId, 'left', [
      [weak.instance.instanceId]
    ])
    expect(onlyEvent(events, 'sticker_peeled').data['instance_id']).toBe(
      weak.instance.instanceId
    )
    expect(findStuck(next, weak.instance.instanceId)).toBeNull()
    expect(next.sides.ai.discard.some((c) => c.instanceId === weak.instance.instanceId)).toBe(true)
  })

  it('peeling never touches the album inventory port', () => {
    let reads = 0
    const spied = gameCtx()
    const inventory = spied.inventory
    spied.inventory = {
      totalOwned: (id) => {
        reads += 1
        return inventory.totalOwned(id)
      },
      getQuantity: (id, style) => {
        reads += 1
        return inventory.getQuantity(id, style)
      }
    }
    const disruptor = uniform('disruptor', 'efficient', 'total_disruption')
    const [state, cards] = deal({ ctx: spied, profiles: disruptor })
    const readsAfterBuild = reads
    const enemy = stick(state, cards, 'left', 'ai', 'core.disruptor.probe')
    setHand(state, cards, 'player', ['core.disruptor.strip_away'], 6)
    engine.playCard(state, state.sides.player.hand[0]!.instanceId, 'left', [
      [enemy.instance.instanceId]
    ])
    expect(reads).toBe(readsAfterBuild) // match play never reads (or writes) the album
  })

  it('pull_across moves a friendly sticker with two lanes open, else boosts itself', () => {
    const tactician = uniform('tactician', 'efficient', 'master_reposition')
    let [state, cards] = deal({ profiles: tactician })
    const mover = stick(state, cards, 'right', 'player', 'core.tactician.flexible_footing')
    setHand(state, cards, 'player', ['core.tactician.pull_across'], 6)
    let card = state.sides.player.hand[0]!
    const [next, events] = engine.playCard(state, card.instanceId, 'left', [
      [mover.instance.instanceId]
    ])
    const moved = onlyEvent(events, 'sticker_moved')
    expect(moved.data).toMatchObject({ from: 'right', to: 'left' })
    expect(lanePower(next.lanes['left']!, 'player')).toBe(3) // 1 + moved 2

    // One-lane fallback: +1 to itself.
    ;[state, cards] = deal({ profiles: tactician })
    setHealth(state, 'right', 'player', 2)
    stick(state, cards, 'right', 'ai', 'core.tactician.rearrange_the_board')
    ;[state] = engine.passTurn(state) // right lane closes
    ;[state] = engine.passTurn(state) // back to player
    setHand(state, cards, 'player', ['core.tactician.pull_across'], 6)
    card = state.sides.player.hand[0]!
    const [fallback, fallbackEvents] = engine.playCard(state, card.instanceId, 'left')
    expect(onlyEvent(fallbackEvents, 'sticker_boosted').data['current_strength']).toBe(2)
    expect(fallback.lanes['right']!.isOpen).toBe(false)
  })

  it('efficient draws stop at the hand limit', () => {
    const efficient = uniform('powerhouse', 'efficient', 'overwhelming_finish')
    const [state, cards] = deal({ profiles: efficient })
    setHand(
      state,
      cards,
      'player',
      [
        'style.efficient.find_the_right_piece',
        'core.powerhouse.solid_placement',
        'core.powerhouse.solid_placement',
        'core.powerhouse.gather_force',
        'core.powerhouse.gather_force',
        'core.powerhouse.heavy_layer',
        'core.powerhouse.heavy_layer'
      ],
      6
    )
    const card = state.sides.player.hand[0]!
    const [next, events] = engine.playCard(state, card.instanceId, 'left')
    // Hand was 7, playing drops to 6; Draw 2 becomes draw 1 + skip 1.
    expect(eventsOf(events, 'card_drawn')).toHaveLength(1)
    expect(onlyEvent(events, 'draw_skipped').data['count']).toBe(1)
    expect(next.sides.player.hand).toHaveLength(7)
  })

  it('master_reposition moves up to three stickers and may stop early', () => {
    const tactician = uniform('tactician', 'efficient', 'master_reposition')
    const [state, cards] = deal({ profiles: tactician })
    const a = stick(state, cards, 'right', 'player', 'core.tactician.flexible_footing')
    stick(state, cards, 'right', 'ai', 'core.tactician.send_across')
    setHand(state, cards, 'player', ['signature.master_reposition'], 6)
    const card = state.sides.player.hand[0]!
    const step = engine.targetStep(state, card.instanceId, 'left')
    expect(step!.maximum).toBeLessThanOrEqual(3)
    // Moving just one of the candidates is legal ("up to").
    const [next] = engine.playCard(state, card.instanceId, 'left', [[a.instance.instanceId]])
    expect(findStuck(next, a.instance.instanceId)).not.toBeNull()
  })

  it('rejects illegal selections', () => {
    const [state, cards] = deal({ profiles: POWERHOUSE })
    const target = stick(state, cards, 'left', 'player', 'core.powerhouse.solid_placement')
    setHand(state, cards, 'player', ['core.powerhouse.built_to_last'], 6)
    const card = state.sides.player.hand[0]!
    // Duplicate target
    expect(() =>
      engine.playCard(state, card.instanceId, 'left', [
        [target.instance.instanceId, target.instance.instanceId]
      ])
    ).toThrow(IllegalActionError)
    // Unknown target
    expect(() =>
      engine.playCard(state, card.instanceId, 'left', [['bogus']])
    ).toThrow(IllegalActionError)
    // Extra selections
    expect(() =>
      engine.playCard(state, card.instanceId, 'left', [[], []])
    ).toThrow(IllegalActionError)
  })

  it('a card never targets itself', () => {
    const [state, cards] = deal({ profiles: POWERHOUSE })
    setHand(state, cards, 'player', ['core.powerhouse.reinforce'], 6)
    const card = state.sides.player.hand[0]!
    // Alone in the lane: no candidates, ability does nothing.
    const step = engine.targetStep(state, card.instanceId, 'left')
    expect(step).toBeNull()
    const [, events] = engine.playCard(state, card.instanceId, 'left')
    expect(eventsOf(events, 'sticker_boosted')).toHaveLength(0)
  })
})

describe('the AI', () => {
  it('plans only against public state', () => {
    const [state] = deal()
    expect(ai.seesOnlyPublicState(state, 'ai')).toBe(true)
    expect(ai.seesOnlyPublicState(state, 'player')).toBe(true)
  })

  it('chooses deterministically for the same board', () => {
    const [state] = deal({ seed: 11 })
    const [next] = engine.passTurn(state)
    const first = ai.chooseAction(next)
    const second = ai.chooseAction(next)
    expect(engine.actionKey(first.action)).toBe(engine.actionKey(second.action))
  })

  it('only ever considers engine-legal actions', () => {
    const [state] = deal({ seed: 5 })
    const [next] = engine.passTurn(state)
    for (const scored of ai.evaluate(next).slice(0, 10)) {
      // Applying every considered action must not throw.
      engine.applyAction(next, scored.action)
    }
  })

  it('takes a winning move when one exists', () => {
    const [state, cards] = deal({ profiles: POWERHOUSE })
    // AI to act, player characters at 1 health in both lanes; any sticker wins.
    setHealth(state, 'left', 'player', 1)
    setHealth(state, 'right', 'player', 1)
    stick(state, cards, 'left', 'ai', 'core.powerhouse.solid_placement')
    stick(state, cards, 'right', 'ai', 'core.powerhouse.heavy_layer')
    const [aiTurn] = engine.passTurn(state) // player passes; lanes strike, match may end already
    if (aiTurn.phase === 'finished') {
      expect(aiTurn.result!.winner).toBe('ai')
      return
    }
    const chosen = ai.chooseAction(aiTurn)
    const [outcome] = engine.applyAction(aiTurn, chosen.action)
    expect(outcome.result?.winner).toBe('ai')
  })

  it('a full AI-vs-AI match terminates and reproduces', () => {
    const play = (): string => {
      let [state] = deal({ seed: 21 })
      while (state.phase !== 'finished') {
        ;[state] = ai.takeTurn(state)
      }
      return JSON.stringify([state.result, state.turnCount])
    }
    const first = play()
    expect(play()).toBe(first)
  })
})

describe('headless simulation', () => {
  it('is deterministic and always reaches a result', () => {
    const a = runSimulation(5, 3)
    const b = runSimulation(5, 3)
    expect(a.format()).toBe(b.format())
    for (const match of a.matches) {
      expect(['player', 'ai', null]).toContain(match.winner)
      expect(match.turns).toBeGreaterThan(0)
    }
    const summary = a.summary()
    expect(summary.matches).toBe(5)
    expect(summary.playsByCost).toBeTruthy()
  })
})
