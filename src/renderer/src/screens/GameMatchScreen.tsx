/**
 * The match screen. It owns no rules: commands go to the engine, and the
 * returned events are replayed with paced pauses. Drag a hand sticker onto
 * a lane (or click card, then lane); targeting highlights legal stickers.
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import * as engine from '@shared/game/engine'
import * as gameAi from '@shared/game/ai'
import { formatLog, recordAiDecision } from '@shared/game/matchLog'
import { buildMatchCards } from '@shared/game/deckBuilder'
import { defaultLibrary, defaultResolver } from '@shared/game/defaultLibrary'
import { STARTING_HEALTH, type LaneId, type Side } from '@shared/game/constants'
import {
  currentStrength,
  lanePower,
  sourceLabel,
  stepIsOptional,
  type CardInstance,
  type GameEvent,
  type LaneState,
  type MatchSetup,
  type MatchState,
  type StuckSticker,
  type TargetStep
} from '@shared/game/models'
import { GameError } from '@shared/game/errors'
import type { Character } from '@shared/models/catalog'
import { useAppStore, mediaUrl } from '../store/appStore'
import { rendererGameContext } from '../game/context'
import { Dialog, InkButton, OutlineButton } from '../components/paper'
import { playCue } from '../components/audio'
import { themeGradient } from '../components/stickers'

const WASH_SETTLED = true
const STRIKE_MARKS = true
const PLAYER_HALF_START = 0.53
const HAND_ROTATIONS = [-3, 1.5, -1, 2.5, -2]

const STICK_PAUSE = 300
const ABILITY_PAUSE = 350
const STRIKE_PAUSE = 500
const AI_THINKING_PAUSE = 650

interface Pending {
  instanceId: string
  lane: LaneId
  drop: [number, number] | null
  card: CardInstance
}

interface DragState {
  card: CardInstance
  x: number
  y: number
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

export function GameMatchScreen({ setup }: { setup: MatchSetup }): ReactNode {
  const bootstrap = useAppStore((s) => s.bootstrap)
  const navigate = useAppStore((s) => s.navigate)

  const initial = useMemo(() => {
    if (!bootstrap?.catalog) return { error: 'No catalog installed.', state: null }
    try {
      const ctx = rendererGameContext(bootstrap.catalog, bootstrap.userState)
      const cards = buildMatchCards(ctx, setup, defaultResolver(), defaultLibrary())
      return { error: null, state: engine.startMatch(setup, cards) }
    } catch (error) {
      if (error instanceof GameError) return { error: error.message, state: null }
      throw error
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const [state, setState] = useState<MatchState | null>(initial.state)
  const [busy, setBusy] = useState(false)
  const [flash, setFlash] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [pending, setPending] = useState<Pending | null>(null)
  const [chosen, setChosen] = useState<Array<readonly string[]>>([])
  const [currentStep, setCurrentStep] = useState<TargetStep | null>(null)
  const [stepPicks, setStepPicks] = useState<string[]>([])
  const [inspecting, setInspecting] = useState<{ card: CardInstance; strength: number | null } | null>(null)
  const [showLog, setShowLog] = useState(false)
  const [drag, setDrag] = useState<DragState | null>(null)
  const [dragLane, setDragLane] = useState<LaneId | null>(null)
  const boardRef = useRef<HTMLDivElement | null>(null)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  if (initial.error !== null) {
    return (
      <div className="panel" style={{ maxWidth: 520, margin: '40px auto' }}>
        <h3 style={{ fontFamily: 'var(--display-font)', marginBottom: 8 }}>
          The match could not start
        </h3>
        <p style={{ fontSize: 13, marginBottom: 14 }}>{initial.error}</p>
        <OutlineButton onClick={() => navigate({ kind: 'play' })}>← Back to setup</OutlineButton>
      </div>
    )
  }
  if (!state) return null

  // ---- command flow ---------------------------------------------------

  const flashFor = (event: GameEvent): [string | null, number] => {
    const d = event.data
    switch (event.kind) {
      case 'sticker_boosted':
        return [`+${d['amount']} strength`, ABILITY_PAUSE]
      case 'sticker_weakened':
        return [`-${d['amount']} strength`, ABILITY_PAUSE]
      case 'shield_gained':
        return [`+${d['amount']} shield (${d['side']})`, ABILITY_PAUSE]
      case 'sticker_peeled':
        return ['Sticker peeled away', ABILITY_PAUSE]
      case 'sticker_moved':
        return [`Sticker moved ${d['from']} → ${d['to']}`, ABILITY_PAUSE]
      case 'lane_strike':
        return [
          `${d['attacker']} strikes ${d['lane']} for ${d['amount']}`,
          STRIKE_PAUSE
        ]
      case 'lane_closed':
        return [`Lane ${d['lane']} closed — ${String(d['winner'] ?? 'draw')}`, STRIKE_PAUSE]
      case 'sudden_death_started':
        return ['Sudden death! The reserves step in.', STRIKE_PAUSE]
      case 'match_ended':
        return [null, STRIKE_PAUSE]
      default:
        return [null, 0]
    }
  }

  const animate = async (events: readonly GameEvent[]): Promise<void> => {
    for (const event of events) {
      if (!mounted.current) return
      const [message, pause] = flashFor(event)
      if (message) {
        setFlash(message)
        await sleep(pause)
      }
    }
    setFlash('')
  }

  const aiTurns = async (from: MatchState): Promise<void> => {
    let current = from
    while (mounted.current && current.active === 'ai' && current.phase !== 'finished') {
      await sleep(AI_THINKING_PAUSE)
      if (!mounted.current) return
      const scored = gameAi.chooseAction(current)
      const [next, events] = engine.applyAction(current, scored.action)
      recordAiDecision(next, scored)
      const played = scored.action.kind === 'play'
        ? current.sides.ai.hand.find((c) => c.instanceId === scored.action.instanceId)
        : null
      setFlash(played ? `Opponent sticks ${played.name}` : 'Opponent passes')
      playCue('stamp')
      setState(next)
      current = next
      await sleep(STICK_PAUSE)
      await animate(events)
    }
  }

  const resolveCommand = async (next: MatchState, events: readonly GameEvent[]): Promise<void> => {
    setBusy(true)
    setState(next)
    await sleep(STICK_PAUSE)
    await animate(events)
    await aiTurns(next)
    if (mounted.current) setBusy(false)
  }

  const commitPlay = (play: Pending, selections: Array<readonly string[]>): void => {
    try {
      const [next, events] = engine.playCard(
        state,
        play.instanceId,
        play.lane,
        selections,
        play.drop
      )
      clearTargeting()
      playCue('stamp')
      void resolveCommand(next, events)
    } catch (error) {
      clearTargeting()
      setFlash(error instanceof GameError ? error.message : String(error))
    }
  }

  const advanceTargeting = (
    play: Pending,
    selections: Array<readonly string[]>
  ): void => {
    const step = engine.targetStep(state, play.instanceId, play.lane, selections)
    if (step === null) {
      commitPlay(play, selections)
      return
    }
    setPending(play)
    setChosen(selections)
    setCurrentStep(step)
    setStepPicks([])
  }

  const beginPlay = (instanceId: string, lane: LaneId, drop: [number, number] | null): void => {
    if (busy || state.active !== 'player' || state.phase === 'finished') return
    const card = state.sides.player.hand.find((c) => c.instanceId === instanceId)
    if (!card) return
    if (card.template.cost > state.sides.player.adhesive) {
      setFlash(`${card.name} costs ${card.template.cost} adhesive; you have ${state.sides.player.adhesive}.`)
      return
    }
    const laneState = state.lanes[lane]
    if (!laneState?.isOpen) {
      setFlash('That lane is closed.')
      return
    }
    setSelectedId(null)
    advanceTargeting({ instanceId, lane, drop, card }, [])
  }

  const clearTargeting = (): void => {
    setPending(null)
    setChosen([])
    setCurrentStep(null)
    setStepPicks([])
  }

  const toggleTarget = (instanceId: string): void => {
    if (!currentStep || !currentStep.candidates.includes(instanceId)) return
    setStepPicks((picks) =>
      picks.includes(instanceId)
        ? picks.filter((p) => p !== instanceId)
        : picks.length < currentStep.maximum
          ? [...picks, instanceId]
          : picks
    )
  }

  const confirmTargets = (): void => {
    if (!pending || !currentStep) return
    if (stepPicks.length < currentStep.minimum) return
    advanceTargeting(pending, [...chosen, stepPicks])
  }

  const skipTargets = (): void => {
    if (!pending || !currentStep || !stepIsOptional(currentStep)) return
    advanceTargeting(pending, [...chosen, []])
  }

  const passNow = (): void => {
    if (busy || state.active !== 'player' || state.phase === 'finished' || pending) return
    const [next, events] = engine.passTurn(state)
    void resolveCommand(next, events)
  }

  // ---- drag and drop --------------------------------------------------

  const boardPoint = (x: number, y: number): { lane: LaneId | null; drop: [number, number] | null } => {
    const board = boardRef.current
    if (!board) return { lane: null, drop: null }
    const rect = board.getBoundingClientRect()
    if (!rect.width || !rect.height || x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) {
      return { lane: null, drop: null }
    }
    const nx = (x - rect.left) / rect.width
    const ny = (y - rect.top) / rect.height
    if (ny < PLAYER_HALF_START) return { lane: null, drop: null }
    const lane = laneForBoardPoint(state, nx, ny)
    if (!lane) return { lane: null, drop: null }
    return { lane, drop: boardToLaneDrop(lane, nx, ny) }
  }

  const onCardPointerDown = (card: CardInstance, event: React.PointerEvent): void => {
    if (busy || state.active !== 'player' || pending) return
    event.preventDefault()
    setDrag({ card, x: event.clientX, y: event.clientY })
    const move = (e: PointerEvent): void => {
      setDrag({ card, x: e.clientX, y: e.clientY })
      setDragLane(boardPoint(e.clientX, e.clientY).lane)
    }
    const up = (e: PointerEvent): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      setDrag(null)
      setDragLane(null)
      const point = boardPoint(e.clientX, e.clientY)
      const moved = Math.hypot(e.clientX - event.clientX, e.clientY - event.clientY)
      if (point.lane && point.drop) {
        beginPlay(card.instanceId, point.lane, point.drop)
      } else if (moved < 6) {
        // A tap: select the card; the next lane click places it.
        setSelectedId((id) => (id === card.instanceId ? null : card.instanceId))
      } else {
        const rect = boardRef.current?.getBoundingClientRect()
        if (rect && e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom) {
          setFlash(
            e.clientY < rect.top + rect.height * PLAYER_HALF_START
              ? 'That half is theirs — stick below the tape.'
              : 'That lane is closed.'
          )
        }
      }
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const onBoardClick = (event: React.MouseEvent<HTMLDivElement>): void => {
    if (!selectedId) return
    const point = boardPoint(event.clientX, event.clientY)
    if (point.lane && point.drop) {
      beginPlay(selectedId, point.lane, point.drop)
      return
    }
    const rect = boardRef.current?.getBoundingClientRect()
    if (rect && event.clientY < rect.top + rect.height * PLAYER_HALF_START) {
      setFlash('That half is theirs — stick below the tape.')
    } else {
      setFlash('That lane is closed.')
    }
  }

  // ---- rendering ------------------------------------------------------
  const targetable = new Set(currentStep?.candidates ?? [])
  const centerLane = state.lanes.center
  const suddenBoard = centerLane !== undefined
  const finished = state.phase === 'finished'
  const player = state.sides.player
  const ai = state.sides.ai
  const catalogCharacters = new Map(bootstrap?.catalog?.characters.map((character) => [character.id, character]) ?? [])

  const stuckStickerView = (sticker: StuckSticker, laneId: LaneId, settled = false): ReactNode => {
    const modified = currentStrength(sticker) !== sticker.instance.template.strength
    const highlight = targetable.has(sticker.instance.instanceId)
    const picked = stepPicks.includes(sticker.instance.instanceId)
    const position = projectStickerPosition(laneId, sticker.side, sticker.dropX, sticker.dropY)
    const strengthSide = position.x < 0.5 ? 'right' : 'left'
    return (
      <div
        key={sticker.instance.instanceId}
        className={`match-stuck${highlight ? ' targetable' : ''}${picked ? ' picked' : ''}`}
        onClick={(e) => {
          e.stopPropagation()
          if (highlight) toggleTarget(sticker.instance.instanceId)
          else setInspecting({ card: sticker.instance, strength: currentStrength(sticker) })
        }}
        style={{
          left: position.left,
          top: position.top,
          transform: `rotate(${sticker.rotation}rad)`,
          zIndex: settled ? 3 : laneId === 'center' ? 4 : 3
        }}
        title={`${sticker.instance.name} — strength ${currentStrength(sticker)}`}
      >
        <BareSticker card={sticker.instance} />
        <span
          className={`match-stuck-strength ${sticker.side === 'ai' ? 'below' : 'above'} ${strengthSide}`}
          style={{ color: modified ? 'var(--stamp-red)' : 'var(--ink)' }}
        >
          {currentStrength(sticker)}
        </span>
      </div>
    )
  }

  const pendingGhost = (play: Pending): ReactNode => {
    const position = projectStickerPosition(play.lane, 'player', play.drop?.[0] ?? 0.5, play.drop?.[1] ?? 0.5)
    return (
    <div
      key="pending"
      className="match-stuck pending"
      style={{
        left: position.left,
        top: position.top
      }}
    >
      <BareSticker card={play.card} />
    </div>
    )
  }

  const openingStickers = (['left', 'right'] as const).flatMap((laneId) => {
    const lane = state.lanes[laneId]
    if (!lane) return []
    return [
      ...lane.stuck.ai.map((sticker) => stuckStickerView(sticker, laneId, suddenBoard)),
      ...lane.stuck.player.map((sticker) => stuckStickerView(sticker, laneId, suddenBoard))
    ]
  })
  const centerStickers = centerLane
    ? [...centerLane.stuck.ai, ...centerLane.stuck.player].map((sticker) => stuckStickerView(sticker, 'center'))
    : []
  const boardStatus = flash || (state.active === 'player'
    ? pending
      ? currentStep?.prompt
      : suddenBoard
        ? 'One lane now. Whoever leads when the turn ends strikes the reserve.'
        : 'Your turn — stick a sticker anywhere on your half, or pass.'
    : 'Opponent is thinking…')
  const laneWins = (side: Side): number =>
    (Object.values(state.lanes) as LaneState[]).filter((lane) => !lane.isOpen && lane.winner === side).length

  return (
    <div className="match-screen">
      <div
        ref={boardRef}
        data-board
        className={`match-board${dragLane ? ' drag-ready' : ''}`}
        onClick={onBoardClick}
      >
        <OpeningCharacters
          state={state}
          characterFor={(id) => catalogCharacters.get(id)}
          dimmed={suddenBoard}
        />

        {openingStickers}
        {suddenBoard && WASH_SETTLED ? <div className="match-settled-wash" /> : null}
        {centerStickers}

        {suddenBoard ? <div className="match-tape-residue" /> : <div className="match-tape vertical" />}
        <div className="match-tape horizontal" />

        {!finished && !suddenBoard ? <OpeningPower state={state} /> : null}
        {!finished && suddenBoard && centerLane ? <SuddenPower lane={centerLane} /> : null}

        {suddenBoard && centerLane ? (
          <ReserveCharacters
            lane={centerLane}
            characterFor={(id) => catalogCharacters.get(id)}
          />
        ) : null}
        {suddenBoard && STRIKE_MARKS ? <StrikeMarks /> : null}

        <div className="match-chrome">
          <button onClick={(event) => { event.stopPropagation(); navigate({ kind: 'play' }) }}>← Setup</button>
          <span>seed {state.seed} · {setup.mode} · opponent hand {ai.hand.length} · deck {ai.deck.length}</span>
          <button onClick={(event) => { event.stopPropagation(); setShowLog(true) }}>Match log</button>
        </div>
        {!finished ? <div className="match-status">{boardStatus}</div> : null}
        {pending ? pendingGhost(pending) : null}

        {finished && state.result ? (
          <div className="match-result">
            <div className="match-result-veil" />
            <div className="match-result-stamp">
              <div className="match-result-title">
                {state.result.winner === 'player' ? 'VICTORY' : state.result.winner === 'ai' ? 'DEFEAT' : 'DRAW'}
              </div>
              <div className="match-result-score">{laneWins('player')} – {laneWins('ai')}</div>
              <div className="match-result-detail">{state.result.reason} · {state.result.detail}</div>
              <div className="match-result-actions">
                <InkButton onClick={() => navigate({ kind: 'play' })}>Back to setup</InkButton>
                <OutlineButton onClick={() => setShowLog(true)}>Match log</OutlineButton>
              </div>
            </div>
          </div>
        ) : null}
      </div>

      <div className="match-pen-line" />
      <div className="match-hand-band">
        <AdhesiveMeter current={player.adhesive} maximum={player.maxAdhesive} />
        <div className="match-hand">
          {player.hand.map((card, index) => {
            const affordable = card.template.cost <= player.adhesive
            return (
              <div
                key={card.instanceId}
                className="match-hand-card"
                data-hand-card={card.instanceId}
                data-cost={card.template.cost}
                onPointerDown={(e) => onCardPointerDown(card, e)}
                onContextMenu={(e) => {
                  e.preventDefault()
                  setInspecting({ card, strength: null })
                }}
                style={{
                  transform: `rotate(${HAND_ROTATIONS[index % HAND_ROTATIONS.length]}deg)`,
                  cursor: busy ? 'default' : 'grab',
                  outline: selectedId === card.instanceId ? '2px solid var(--gold)' : undefined,
                  outlineOffset: selectedId === card.instanceId ? 4 : undefined,
                  opacity: affordable && !busy ? 1 : 0.22,
                  touchAction: 'none'
                }}
                title={`${card.name} — cost ${card.template.cost}. Right-click to inspect.`}
              >
                <CardFace card={card} strength={card.template.strength} modified={false} showCost showStrength={false} />
                <span className="match-hand-strength">{card.template.strength}</span>
              </div>
            )
          })}
        </div>
        <div className="match-hand-actions">
          {pending && currentStep ? (
            <>
              <button disabled={stepPicks.length < currentStep.minimum} onClick={confirmTargets}>
                Confirm{stepPicks.length ? ` ${stepPicks.length}` : ''}
              </button>
              {stepIsOptional(currentStep) ? <button onClick={skipTargets}>Skip</button> : null}
            </>
          ) : (
            <button disabled={busy || state.active !== 'player'} onClick={passNow}>Pass</button>
          )}
        </div>
      </div>

      {drag ? (
        <div
          style={{
            position: 'fixed',
            left: drag.x - 52,
            top: drag.y - 52,
            width: 104,
            height: 104,
            pointerEvents: 'none',
            zIndex: 50,
            opacity: 0.9,
            transform: 'rotate(-2deg)'
          }}
        >
          <CardFace card={drag.card} strength={drag.card.template.strength} modified={false} showCost showStrength={false} />
        </div>
      ) : null}

      {inspecting ? (
        <Dialog onClose={() => setInspecting(null)} width={430}>
          <RulesSlip card={inspecting.card} strength={inspecting.strength} />
        </Dialog>
      ) : null}

      {showLog ? (
        <Dialog title="Match log" onClose={() => setShowLog(false)} width={720}>
          <pre
            style={{
              fontFamily: 'var(--meta-font)',
              fontSize: 11,
              whiteSpace: 'pre-wrap',
              maxHeight: '55vh',
              overflowY: 'auto',
              background: '#fff',
              border: '1px solid var(--card-border)',
              padding: 10,
              userSelect: 'text'
            }}
          >
            {formatLog(state)}
          </pre>
          <div className="dialog-actions">
            <OutlineButton
              onClick={() => {
                void navigator.clipboard.writeText(formatLog(state))
              }}
            >
              Copy to clipboard
            </OutlineButton>
            <InkButton onClick={() => setShowLog(false)}>Close</InkButton>
          </div>
        </Dialog>
      ) : null}
    </div>
  )
}

// ---- small stateless pieces ----------------------------------------------

export function laneForBoardPoint(state: MatchState, x: number, y: number): LaneId | null {
  if (y < PLAYER_HALF_START) return null
  if (state.lanes.center?.isOpen) return 'center'
  const laneId: LaneId = x < 0.5 ? 'left' : 'right'
  return state.lanes[laneId]?.isOpen ? laneId : null
}

export function boardToLaneDrop(lane: LaneId, x: number, y: number): [number, number] {
  const localX = lane === 'left' ? x * 2 : lane === 'right' ? (x - 0.5) * 2 : x
  const localY = (y - PLAYER_HALF_START) / (1 - PLAYER_HALF_START)
  return [Math.min(1, Math.max(0, localX)), Math.min(1, Math.max(0, localY))]
}

export function projectStickerPosition(
  lane: LaneId,
  side: Side,
  dropX: number,
  dropY: number
): { left: string; top: string; x: number; y: number } {
  const xStart = lane === 'right' ? 0.5 : 0
  const xSize = lane === 'center' ? 1 : 0.5
  const yStart = side === 'player' ? PLAYER_HALF_START : 0
  const ySize = side === 'player' ? 1 - PLAYER_HALF_START : PLAYER_HALF_START
  const x = xStart + dropX * xSize
  const y = yStart + dropY * ySize
  const leftPx = 42 - dropX * 84
  const topPx = 42 - dropY * 84
  return {
    left: `calc(${(x * 100).toFixed(3)}% + ${leftPx.toFixed(2)}px)`,
    top: `calc(${(y * 100).toFixed(3)}% + ${topPx.toFixed(2)}px)`,
    x,
    y
  }
}

function verdict(lane: LaneState): string {
  if (!lane.isOpen) return `closed — ${String(lane.winner ?? 'draw')}`
  const player = lanePower(lane, 'player')
  const ai = lanePower(lane, 'ai')
  if (player === ai) return 'held · no strike'
  return player > ai ? `you strike ${player - ai}` : `they strike ${ai - player}`
}

function OpeningPower({ state }: { state: MatchState }): ReactNode {
  return (
    <>
      {(['left', 'right'] as const).map((laneId) => {
        const lane = state.lanes[laneId]!
        const ai = lanePower(lane, 'ai')
        const player = lanePower(lane, 'player')
        return (
          <div key={laneId} className={`match-power-group ${laneId}`}>
            <span className="match-power ai" style={{ opacity: ai >= player ? 1 : 0.36 }}>{ai}</span>
            <span className="match-power player" style={{ opacity: player >= ai ? 1 : 0.36 }}>{player}</span>
            <span className="match-verdict">{verdict(lane)}</span>
          </div>
        )
      })}
    </>
  )
}

function SuddenPower({ lane }: { lane: LaneState }): ReactNode {
  const ai = lanePower(lane, 'ai')
  const player = lanePower(lane, 'player')
  return (
    <>
      <span className="match-sudden-power ai" style={{ opacity: ai >= player ? 1 : 0.36 }}>{ai}</span>
      <span className="match-sudden-power player" style={{ opacity: player >= ai ? 1 : 0.36 }}>{player}</span>
      <span className="match-sudden-verdict">sudden death · {verdict(lane)}</span>
    </>
  )
}

type CharacterLookup = (id: string) => Character | undefined

function OpeningCharacters({
  state,
  characterFor,
  dimmed
}: {
  state: MatchState
  characterFor: CharacterLookup
  dimmed: boolean
}): ReactNode {
  return (
    <>
      {(['left', 'right'] as const).flatMap((laneId) => {
        const lane = state.lanes[laneId]!
        return (['ai', 'player'] as const).map((side) => (
          <CharacterCorner
            key={`${laneId}-${side}`}
            laneId={laneId}
            side={side}
            character={lane.characters[side]}
            catalogCharacter={characterFor(lane.characters[side].characterId)}
            dimmed={dimmed}
          />
        ))
      })}
    </>
  )
}

function CharacterCorner({
  laneId,
  side,
  character,
  catalogCharacter,
  dimmed
}: {
  laneId: 'left' | 'right'
  side: Side
  character: LaneState['characters'][Side]
  catalogCharacter: Character | undefined
  dimmed: boolean
}): ReactNode {
  const url = mediaUrl(catalogCharacter?.tileImage ?? null)
  const corner = `${side === 'ai' ? 'top' : 'bottom'}-${laneId}`
  const health = Math.max(0, Math.min(100, character.health / STARTING_HEALTH * 100))
  return (
    <div className={`match-character ${corner}`}>
      <div className="match-character-art">
        {url ? <img src={url} alt={character.name} draggable={false} /> : (
          <div className="match-character-fallback" style={{ background: themeGradient(character.characterId) }} />
        )}
      </div>
      <div className="match-character-info">
        {side === 'player' ? <HealthLine character={character} percent={health} right={laneId === 'right'} /> : null}
        <div className="match-character-name">{character.name}</div>
        {side === 'ai' ? <HealthLine character={character} percent={health} right={laneId === 'right'} /> : null}
      </div>
      {dimmed && WASH_SETTLED ? <div className="match-corner-veil" /> : null}
    </div>
  )
}

function HealthLine({
  character,
  percent,
  right
}: {
  character: LaneState['characters'][Side]
  percent: number
  right: boolean
}): ReactNode {
  const number = <span>{character.health}{character.shield > 0 ? `  🛡 ${character.shield}` : ''}</span>
  const rule = <span className="match-health-rule"><span style={{ width: `${percent}%` }} /></span>
  return <div className={`match-health${right ? ' right' : ''}`}>{right ? <>{number}{rule}</> : <>{rule}{number}</>}</div>
}

function ReserveCharacters({ lane, characterFor }: { lane: LaneState; characterFor: CharacterLookup }): ReactNode {
  return (
    <>
      {(['ai', 'player'] as const).map((side) => {
        const character = lane.characters[side]
        const url = mediaUrl(characterFor(character.characterId)?.tileImage ?? null)
        return (
          <div key={side} className={`match-reserve ${side}`}>
            <div className="match-reserve-art">
              {url ? <img src={url} alt={character.name} draggable={false} /> : (
                <div className="match-character-fallback" style={{ background: themeGradient(character.characterId) }} />
              )}
            </div>
            <div className="match-reserve-info">
              {side === 'player' ? <span>RESERVE IN · {character.health}</span> : null}
              <strong>{character.name}</strong>
              {side === 'ai' ? <span>RESERVE IN · {character.health}</span> : null}
            </div>
          </div>
        )
      })}
    </>
  )
}

function StrikeMarks(): ReactNode {
  return <>{['top-left', 'top-right', 'bottom-left', 'bottom-right'].map((corner) => <i key={corner} className={`match-strike ${corner}`} />)}</>
}

function BareSticker({ card }: { card: CardInstance }): ReactNode {
  const url = card.revealed ? mediaUrl(card.image) : null
  if (url) return <img src={url} alt={card.name} draggable={false} />
  return <div className={`match-bare-fallback${card.isBlank ? ' blank' : ''}`}>{card.isBlank ? `Missing · slot ${card.slot}` : card.name}</div>
}

function CardFace({
  card,
  strength,
  modified,
  showCost,
  showStrength = true
}: {
  card: CardInstance
  strength: number
  modified: boolean
  showCost?: boolean
  showStrength?: boolean
}): ReactNode {
  const url = card.revealed ? mediaUrl(card.image) : null
  return (
    <div
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        background: card.isBlank
          ? 'repeating-linear-gradient(45deg, #efe9dc, #efe9dc 6px, #e6dfd0 6px, #e6dfd0 12px)'
          : 'var(--card-bg)',
        border: '1px solid var(--card-border)',
        overflow: 'hidden'
      }}
    >
      {url ? (
        <img
          src={url}
          alt={card.name}
          draggable={false}
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
        />
      ) : (
        <div
          style={{
            width: '100%',
            height: '100%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontFamily: 'var(--meta-font)',
            fontSize: 9,
            color: 'var(--ink-soft)',
            textAlign: 'center',
            padding: 2
          }}
        >
          {card.isBlank ? `Missing · slot ${card.slot}` : card.name}
        </div>
      )}
      {showCost ? (
        <span
          style={{
            position: 'absolute',
            top: 1,
            left: 1,
            background: 'var(--ink)',
            color: 'var(--page-bg)',
            fontFamily: 'var(--display-font)',
            fontWeight: 800,
            fontSize: 11,
            padding: '1px 5px'
          }}
        >
          {card.template.cost}
        </span>
      ) : null}
      {showStrength ? <span
        style={{
          position: 'absolute',
          bottom: 1,
          right: 1,
          background: modified ? 'var(--stamp-red)' : 'var(--gold)',
          color: modified ? 'var(--page-bg)' : 'var(--ink)',
          fontFamily: 'var(--display-font)',
          fontWeight: 800,
          fontSize: 11,
          padding: '1px 5px'
        }}
      >
        {strength}
      </span> : null}
      {card.foil ? (
        <span
          style={{
            position: 'absolute',
            top: 1,
            right: 1,
            width: 8,
            height: 8,
            background: 'var(--gold)',
            borderRadius: 0
          }}
        />
      ) : null}
    </div>
  )
}

function AdhesiveMeter({ current, maximum }: { current: number; maximum: number }): ReactNode {
  return (
    <div className="match-adhesive">
      <div>
        {Array.from({ length: Math.max(maximum, 1) }, (_, i) => (
          <span
            key={i}
            style={{
              background: i < current ? 'var(--gold)' : 'rgba(47,38,24,0.12)'
            }}
          />
        ))}
      </div>
      <span>
        ADHESIVE {current}/{maximum}
      </span>
    </div>
  )
}

function RulesSlip({ card, strength }: { card: CardInstance; strength: number | null }): ReactNode {
  return (
    <div>
      <div style={{ display: 'flex', gap: 14 }}>
        <div style={{ width: 110, height: 110, flexShrink: 0 }}>
          <CardFace card={card} strength={strength ?? card.template.strength} modified={false} showCost />
        </div>
        <div style={{ minWidth: 0 }}>
          <h2 style={{ marginBottom: 4 }}>{card.name}</h2>
          <p style={{ fontFamily: 'var(--meta-font)', fontSize: 11, color: 'var(--ink-soft)' }}>
            {sourceLabel(card.template)}
            {card.foil ? ' · FOIL' : ''}
          </p>
          <p style={{ fontFamily: 'var(--meta-font)', fontSize: 12, marginTop: 8 }}>
            Cost {card.template.cost} · Strength {card.template.strength}
            {strength !== null && strength !== card.template.strength
              ? ` (currently ${strength})`
              : ''}
          </p>
        </div>
      </div>
      <p style={{ fontSize: 13, lineHeight: 1.5, marginTop: 12 }}>{card.template.text}</p>
      {card.flavorText ? (
        <p style={{ fontSize: 12, fontStyle: 'italic', color: 'var(--ink-soft)', marginTop: 8 }}>
          “{card.flavorText}”
        </p>
      ) : null}
    </div>
  )
}
