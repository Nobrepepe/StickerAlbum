// @vitest-environment jsdom
/**
 * The match screen drives the real engine: place a card by tap-then-lane,
 * watch the AI respond, and reach a working board — no rules in the UI.
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { GameMatchScreen } from '../../src/renderer/src/screens/GameMatchScreen'
import { GameSetupScreen } from '../../src/renderer/src/screens/GameSetupScreen'
import { useAppStore } from '../../src/renderer/src/store/appStore'
import type { Bootstrap, CatalogSnapshot } from '@shared/ipc'
import { newUserState } from '@shared/models/userState'
import { RARITY_PATTERN } from '@shared/models/rarity'
import type { MatchSetup } from '@shared/game/models'

function syntheticBootstrap(): Bootstrap {
  const catalog: CatalogSnapshot = {
    collections: [
      { id: 'TST', name: 'Test Collection', description: '', coverImage: null, themeColor: null }
    ],
    characters: [],
    stickers: [],
    packs: [],
    retiredStickerIds: [],
    retiredCharacterIds: []
  }
  for (let c = 1; c <= 6; c += 1) {
    const characterId = `TST_C${String(c).padStart(2, '0')}`
    catalog.characters.push({
      id: characterId,
      collectionId: 'TST',
      name: `Char ${c}`,
      description: '',
      portraitImage: null,
      tileImage: null,
      fullBodyImage: null
    })
    for (let slot = 1; slot <= 10; slot += 1) {
      const number = (c - 1) * 10 + slot
      catalog.stickers.push({
        id: `TST_${String(number).padStart(3, '0')}`,
        collectionId: 'TST',
        characterId,
        number,
        name: `Sticker ${number}`,
        rarity: RARITY_PATTERN[slot - 1]!,
        image: null,
        flavorText: '',
        sound: null
      })
    }
  }
  return {
    hubMode: true,
    catalog,
    userState: newUserState(),
    loadWarnings: [],
    installed: []
  }
}

const SETUP: MatchSetup = {
  mode: 'sandbox',
  seed: 42,
  player: { left: 'TST_C01', right: 'TST_C02', reserve: 'TST_C03' },
  ai: { left: 'TST_C04', right: 'TST_C05', reserve: 'TST_C06' }
}

afterEach(cleanup)

describe('GameSetupScreen', () => {
  it('lists characters with their profiles and validates squads', () => {
    useAppStore.setState({ bootstrap: syntheticBootstrap() })
    render(<GameSetupScreen />)
    expect(screen.getByText('START MATCH')).toBeTruthy()
    // Six selectable characters prefill both squads: no validation problem.
    expect(screen.queryByText('Choose three characters.')).toBeNull()
    // Profile summaries come from the real derivation.
    expect(screen.getAllByText(/disruptor|guardian|powerhouse|tactician/).length).toBeGreaterThan(0)
  })
})

describe('GameMatchScreen', () => {
  it('starts a match, places a card via tap-then-lane, and the AI responds', async () => {
    useAppStore.setState({ bootstrap: syntheticBootstrap() })
    const { container } = render(<GameMatchScreen setup={SETUP} />)

    // The deal happened through the real engine: 5 hand cards, seed shown.
    expect(screen.getByText(/seed 42/)).toBeTruthy()
    await screen.findByText(/Your turn/)

    // Tap the first affordable hand card (cost <= 1 exists by design 4.4).
    const hand = [...container.querySelectorAll('[title*="cost 1"]')]
    expect(hand.length).toBeGreaterThan(0)
    const card = hand[0]!
    fireEvent.pointerDown(card, { clientX: 10, clientY: 10 })
    fireEvent.pointerUp(window, { clientX: 12, clientY: 11 })

    // Click the left player field to place it (fields follow the plates).
    const fields = [...container.querySelectorAll('div')].filter(
      (el) => el.style.position === 'relative' && el.style.flex === '1 1 0%'
    )
    expect(fields.length).toBeGreaterThan(0)

    // The player field for the left lane is registered via ref; find it by
    // clicking every candidate until the board shows a stuck sticker.
    for (const field of fields) {
      fireEvent.click(field)
      if (container.querySelector('[title*="strength"]')) break
    }

    await waitFor(
      () => {
        expect(container.querySelector('[title*="strength"]')).toBeTruthy()
      },
      { timeout: 4000 }
    )

    // The AI takes its visible turn afterwards.
    await waitFor(
      () => {
        expect(screen.queryAllByText(/Opponent (sticks|passes)/).length).toBeGreaterThan(0)
      },
      { timeout: 8000 }
    )
  }, 20000)

  it('passing keeps the match legal and eventually reaches the AI', async () => {
    useAppStore.setState({ bootstrap: syntheticBootstrap() })
    render(<GameMatchScreen setup={SETUP} />)
    await screen.findByText(/Your turn/)
    fireEvent.click(screen.getByText('Pass'))
    await waitFor(
      () => {
        expect(screen.queryAllByText(/Opponent (sticks|passes)/).length).toBeGreaterThan(0)
      },
      { timeout: 8000 }
    )
  }, 20000)

  it('shows the match log dialog with the full record', async () => {
    useAppStore.setState({ bootstrap: syntheticBootstrap() })
    render(<GameMatchScreen setup={SETUP} />)
    fireEvent.click(screen.getByText('Match log'))
    const log = await screen.findByText(/seed 42 mode sandbox/)
    expect(log.textContent).toContain('deck shuffled')
  })
})
