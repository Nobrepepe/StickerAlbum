/**
 * The match screen. It owns no rules: commands go to the engine, and the
 * returned events are replayed with paced pauses. Drag a hand sticker onto
 * a lane (or click card, then lane); targeting highlights legal stickers.
 */

import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import * as engine from '@shared/game/engine'
import * as gameAi from '@shared/game/ai'
import { formatLog, recordAiDecision } from '@shared/game/matchLog'
import { buildMatchCards } from '@shared/game/deckBuilder'
import { defaultLibrary, defaultResolver } from '@shared/game/defaultLibrary'
import type { LaneId, Side } from '@shared/game/constants'
import {
  currentStrength,
  lanePower,
  lanesOf,
  sourceLabel,
  stepIsOptional,
  type CardInstance,
  type GameEvent,
  type MatchSetup,
  type MatchState,
  type StuckSticker,
  type TargetStep
} from '@shared/game/models'
import { GameError } from '@shared/game/errors'
import { useAppStore, mediaUrl } from '../store/appStore'
import { rendererGameContext } from '../game/context'
import { Dialog, InkButton, OutlineButton } from '../components/paper'
import { playCue } from '../components/audio'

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
  const fieldRefs = useRef<Partial<Record<LaneId, HTMLDivElement | null>>>({})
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

  const laneAtPoint = (x: number, y: number): LaneId | null => {
    for (const lane of lanesOf(state)) {
      if (!lane.isOpen) continue
      const field = fieldRefs.current[lane.id]
      if (!field) continue
      const rect = field.getBoundingClientRect()
      if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return lane.id
    }
    return null
  }

  const onCardPointerDown = (card: CardInstance, event: React.PointerEvent): void => {
    if (busy || state.active !== 'player' || pending) return
    event.preventDefault()
    setDrag({ card, x: event.clientX, y: event.clientY })
    const move = (e: PointerEvent): void => {
      setDrag({ card, x: e.clientX, y: e.clientY })
      setDragLane(laneAtPoint(e.clientX, e.clientY))
    }
    const up = (e: PointerEvent): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      setDrag(null)
      setDragLane(null)
      const lane = laneAtPoint(e.clientX, e.clientY)
      const moved = Math.hypot(e.clientX - event.clientX, e.clientY - event.clientY)
      if (lane) {
        const rect = fieldRefs.current[lane]!.getBoundingClientRect()
        const drop: [number, number] = [
          Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
          Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height))
        ]
        beginPlay(card.instanceId, lane, drop)
      } else if (moved < 6) {
        // A tap: select the card; the next lane click places it.
        setSelectedId((id) => (id === card.instanceId ? null : card.instanceId))
      }
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const onFieldClick = (lane: LaneId): void => {
    if (selectedId) beginPlay(selectedId, lane, null)
  }

  // ---- rendering ------------------------------------------------------

  const orderedLanes: LaneId[] =
    state.phase === 'opening'
      ? ['left', 'right']
      : (['left', 'center', 'right'].filter((id) => state.lanes[id as LaneId]) as LaneId[])

  const targetable = new Set(currentStep?.candidates ?? [])

  const stuckStickerView = (sticker: StuckSticker): ReactNode => {
    const modified = currentStrength(sticker) !== sticker.instance.template.strength
    const highlight = targetable.has(sticker.instance.instanceId)
    const picked = stepPicks.includes(sticker.instance.instanceId)
    return (
      <div
        key={sticker.instance.instanceId}
        onClick={(e) => {
          e.stopPropagation()
          if (highlight) toggleTarget(sticker.instance.instanceId)
          else setInspecting({ card: sticker.instance, strength: currentStrength(sticker) })
        }}
        style={{
          position: 'absolute',
          left: `calc(${(sticker.dropX * 100).toFixed(1)}% - 27px)`,
          top: `calc(${(sticker.dropY * 100).toFixed(1)}% - 27px)`,
          width: 54,
          height: 54,
          transform: `rotate(${sticker.rotation}rad)`,
          outline: picked
            ? '3px solid var(--stamp-red)'
            : highlight
              ? '3px solid var(--gold)'
              : undefined,
          zIndex: highlight ? 6 : 3,
          cursor: 'pointer',
          boxShadow: '1px 2px 3px rgba(47,38,24,0.35)'
        }}
        title={`${sticker.instance.name} — strength ${currentStrength(sticker)}`}
      >
        <CardFace card={sticker.instance} strength={currentStrength(sticker)} modified={modified} />
      </div>
    )
  }

  const laneView = (laneId: LaneId): ReactNode => {
    const lane = state.lanes[laneId]!
    const playerPower = lanePower(lane, 'player')
    const aiPower = lanePower(lane, 'ai')
    const closed = !lane.isOpen
    const highlight = dragLane === laneId || (selectedId !== null && !closed)
    return (
      <div
        key={laneId}
        style={{
          flex: 1,
          opacity: closed ? 0.45 : 1,
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          minWidth: 0
        }}
      >
        <CharacterPlate lane={lane} side="ai" active={state.active === 'ai'} />
        <Field stickers={lane.stuck.ai.map(stuckStickerView)} closed={closed} />
        <div
          style={{
            display: 'flex',
            justifyContent: 'center',
            gap: 14,
            fontFamily: 'var(--display-font)',
            fontWeight: 800,
            fontSize: 15,
            padding: '2px 0'
          }}
        >
          <span>{playerPower}</span>
          <span style={{ color: 'var(--ink-soft)', fontFamily: 'var(--meta-font)', fontSize: 11, alignSelf: 'center' }}>
            {closed
              ? `closed — ${String(lane.winner ?? 'draw')}`
              : playerPower === aiPower
                ? 'tied'
                : playerPower > aiPower
                  ? `you strike ${playerPower - aiPower}`
                  : `they strike ${aiPower - playerPower}`}
          </span>
          <span>{aiPower}</span>
        </div>
        <Field
          dataLane={laneId}
          fieldRef={(el) => {
            fieldRefs.current[laneId] = el
          }}
          stickers={[
            ...lane.stuck.player.map(stuckStickerView),
            pending && pending.lane === laneId ? pendingGhost(pending) : null
          ]}
          closed={closed}
          highlighted={highlight && !closed}
          onClick={() => onFieldClick(laneId)}
        />
        <CharacterPlate lane={lane} side="player" active={state.active === 'player'} />
      </div>
    )
  }

  const pendingGhost = (play: Pending): ReactNode => (
    <div
      key="pending"
      style={{
        position: 'absolute',
        left: `calc(${((play.drop?.[0] ?? 0.5) * 100).toFixed(1)}% - 27px)`,
        top: `calc(${((play.drop?.[1] ?? 0.5) * 100).toFixed(1)}% - 27px)`,
        width: 54,
        height: 54,
        opacity: 0.85,
        outline: '2px dashed var(--ink)',
        zIndex: 5
      }}
    >
      <CardFace card={play.card} strength={play.card.template.strength} modified={false} />
    </div>
  )

  const player = state.sides.player
  const ai = state.sides.ai

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, height: '100%' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <OutlineButton onClick={() => navigate({ kind: 'play' })}>← Setup</OutlineButton>
        <div style={{ fontFamily: 'var(--meta-font)', fontSize: 12, color: 'var(--ink-soft)' }}>
          seed {state.seed} · {setup.mode} · opponent hand {ai.hand.length} · deck {ai.deck.length}
        </div>
        <OutlineButton onClick={() => setShowLog(true)}>Match log</OutlineButton>
      </div>

      <div style={{ display: 'flex', gap: 18, flex: 1, minHeight: 0 }}>
        {orderedLanes.map(laneView)}
      </div>

      <div style={{ minHeight: 22, textAlign: 'center', fontFamily: 'var(--meta-font)', fontSize: 13 }}>
        {state.phase === 'finished' ? null : flash || (state.active === 'player' ? (pending ? currentStep?.prompt : 'Your turn — drag a sticker into a lane, or pass.') : 'Opponent is thinking…')}
      </div>

      {pending && currentStep ? (
        <div style={{ display: 'flex', gap: 10, justifyContent: 'center' }}>
          <InkButton
            disabled={stepPicks.length < currentStep.minimum}
            onClick={confirmTargets}
          >
            Confirm {stepPicks.length ? `(${stepPicks.length})` : ''}
          </InkButton>
          {stepIsOptional(currentStep) ? (
            <OutlineButton onClick={skipTargets}>Skip</OutlineButton>
          ) : null}
        </div>
      ) : null}

      <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', justifyContent: 'center' }}>
        <AdhesiveMeter current={player.adhesive} maximum={player.maxAdhesive} />
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
          {player.hand.map((card) => {
            const affordable = card.template.cost <= player.adhesive
            return (
              <div
                key={card.instanceId}
                data-hand-card={card.instanceId}
                data-cost={card.template.cost}
                onPointerDown={(e) => onCardPointerDown(card, e)}
                onContextMenu={(e) => {
                  e.preventDefault()
                  setInspecting({ card, strength: null })
                }}
                style={{
                  width: 76,
                  height: 76,
                  cursor: busy ? 'default' : 'grab',
                  outline: selectedId === card.instanceId ? '3px solid var(--gold)' : undefined,
                  opacity: affordable && !busy ? 1 : 0.55,
                  touchAction: 'none'
                }}
                title={`${card.name} — cost ${card.template.cost}. Right-click to inspect.`}
              >
                <CardFace card={card} strength={card.template.strength} modified={false} showCost />
              </div>
            )
          })}
        </div>
        <OutlineButton disabled={busy || state.active !== 'player' || pending !== null} onClick={passNow}>
          Pass
        </OutlineButton>
      </div>

      {drag ? (
        <div
          style={{
            position: 'fixed',
            left: drag.x - 38,
            top: drag.y - 38,
            width: 76,
            height: 76,
            pointerEvents: 'none',
            zIndex: 50,
            opacity: 0.9,
            transform: 'rotate(-2deg)'
          }}
        >
          <CardFace card={drag.card} strength={drag.card.template.strength} modified={false} showCost />
        </div>
      ) : null}

      {state.phase === 'finished' && state.result ? (
        <div
          className="paper-card"
          style={{
            position: 'fixed',
            top: '38%',
            left: '50%',
            transform: 'translate(-50%, -50%) rotate(-1.5deg)',
            padding: '26px 40px',
            textAlign: 'center',
            zIndex: 40
          }}
        >
          <h2 style={{ fontFamily: 'var(--display-font)', fontSize: 26, marginBottom: 6 }}>
            {state.result.winner === 'player'
              ? 'VICTORY'
              : state.result.winner === 'ai'
                ? 'DEFEAT'
                : 'DRAW'}
          </h2>
          <p style={{ fontFamily: 'var(--meta-font)', fontSize: 12, marginBottom: 14 }}>
            {state.result.reason} · {state.result.detail}
          </p>
          <div style={{ display: 'flex', gap: 10, justifyContent: 'center' }}>
            <InkButton onClick={() => navigate({ kind: 'play' })}>Back to setup</InkButton>
            <OutlineButton onClick={() => setShowLog(true)}>Match log</OutlineButton>
          </div>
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

function CardFace({
  card,
  strength,
  modified,
  showCost
}: {
  card: CardInstance
  strength: number
  modified: boolean
  showCost?: boolean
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
      <span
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
      </span>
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

function Field({
  stickers,
  closed,
  highlighted,
  onClick,
  fieldRef,
  dataLane
}: {
  stickers: ReactNode[]
  closed: boolean
  highlighted?: boolean
  onClick?: () => void
  fieldRef?: (el: HTMLDivElement | null) => void
  dataLane?: string
}): ReactNode {
  return (
    <div
      ref={fieldRef}
      data-lane={dataLane}
      onClick={onClick}
      style={{
        position: 'relative',
        flex: 1,
        minHeight: 110,
        background: closed ? '#eceae4' : 'var(--board-bg)',
        border: highlighted ? '2px solid var(--gold)' : '1px solid var(--card-border)',
        overflow: 'hidden'
      }}
    >
      {stickers}
    </div>
  )
}

function CharacterPlate({
  lane,
  side,
  active
}: {
  lane: { characters: Record<Side, { name: string; health: number; shield: number }> }
  side: Side
  active: boolean
}): ReactNode {
  const character = lane.characters[side]
  return (
    <div
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        background: 'var(--card-bg)',
        border: `1px solid ${active ? 'var(--ink)' : 'var(--card-border)'}`,
        padding: '5px 10px'
      }}
    >
      <span style={{ fontFamily: 'var(--display-font)', fontWeight: 750, fontSize: 13 }}>
        {character.name}
      </span>
      <span style={{ fontFamily: 'var(--meta-font)', fontSize: 12 }}>
        ❤ {character.health}
        {character.shield > 0 ? `  🛡 ${character.shield}` : ''}
      </span>
    </div>
  )
}

function AdhesiveMeter({ current, maximum }: { current: number; maximum: number }): ReactNode {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 3, alignItems: 'center' }}>
      <div style={{ display: 'flex', gap: 3 }}>
        {Array.from({ length: Math.max(maximum, 1) }, (_, i) => (
          <span
            key={i}
            style={{
              width: 10,
              height: 14,
              background: i < current ? 'var(--gold)' : 'var(--track-bg)',
              border: '1px solid var(--card-border)'
            }}
          />
        ))}
      </div>
      <span style={{ fontFamily: 'var(--meta-font)', fontSize: 10, color: 'var(--ink-soft)' }}>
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
