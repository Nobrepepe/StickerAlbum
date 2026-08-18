import { useMemo, useState, type ReactNode } from 'react'
import type { MatchMode, Side } from '@shared/game/constants'
import { listCharacterOptions, type CharacterOption } from '@shared/game/deckBuilder'
import { defaultLibrary, defaultResolver } from '@shared/game/defaultLibrary'
import type { MatchSetup, SquadRole } from '@shared/game/models'
import { useAppStore } from '../store/appStore'
import { rendererGameContext } from '../game/context'
import { InkButton, OutlineButton, PageCaption } from '../components/paper'

type Selection = Record<Side, Record<SquadRole, string | null>>

const ROLES: Array<[SquadRole, string]> = [
  ['left', 'Left starter'],
  ['right', 'Right starter'],
  ['reserve', 'Reserve']
]

function randomSeed(): number {
  return Math.floor(Math.random() * 2 ** 31)
}

export function GameSetupScreen(): ReactNode {
  const bootstrap = useAppStore((s) => s.bootstrap)
  const navigate = useAppStore((s) => s.navigate)
  const [mode, setMode] = useState<MatchMode>('sandbox')
  const [seed, setSeed] = useState(() => randomSeed())

  const options = useMemo(() => {
    if (!bootstrap?.catalog) return []
    const ctx = rendererGameContext(bootstrap.catalog, bootstrap.userState)
    try {
      return listCharacterOptions(ctx, defaultResolver(), defaultLibrary())
    } catch {
      return []
    }
  }, [bootstrap])

  const [selection, setSelection] = useState<Selection>(() => {
    const playable = options.filter((o) => o.selectable)
    const pick = (index: number): string | null => playable[index]?.ref.id ?? null
    return {
      player: { left: pick(0), right: pick(1), reserve: pick(2) },
      ai: {
        left: pick(3) ?? pick(0),
        right: pick(4) ?? pick(1),
        reserve: pick(5) ?? pick(2)
      }
    }
  })

  if (!bootstrap?.catalog) return null

  const setChoice = (side: Side, role: SquadRole, characterId: string): void => {
    setSelection((current) => ({
      ...current,
      [side]: { ...current[side], [role]: characterId || null }
    }))
  }

  const squadProblem = (side: Side): string | null => {
    const roles = selection[side]
    const ids = [roles.left, roles.right, roles.reserve]
    if (ids.some((id) => !id)) return 'Choose three characters.'
    if (new Set(ids).size !== 3) return 'The three characters must be distinct.'
    return null
  }

  const problem = squadProblem('player') ?? squadProblem('ai')

  const start = (): void => {
    const setup: MatchSetup = {
      mode,
      seed,
      player: {
        left: selection.player.left!,
        right: selection.player.right!,
        reserve: selection.player.reserve!
      },
      ai: { left: selection.ai.left!, right: selection.ai.right!, reserve: selection.ai.reserve! }
    }
    navigate({ kind: 'match', setup })
  }

  const describeOption = (option: CharacterOption): string => {
    const profile = `${option.profile.core}/${option.profile.style}/${option.profile.signature}`
    const owned = mode === 'collection' ? ` · ${option.ownedSlots}/10 owned` : ''
    return `${option.ref.name} — ${profile}${owned}`
  }

  const squadPicker = (side: Side, title: string): ReactNode => (
    <div className="panel" style={{ flex: 1 }}>
      <h3 style={{ fontFamily: 'var(--display-font)', marginBottom: 10 }}>{title}</h3>
      {ROLES.map(([role, label]) => (
        <div className="field" key={role}>
          <label>{label}</label>
          <select
            value={selection[side][role] ?? ''}
            onChange={(e) => setChoice(side, role, e.target.value)}
            style={{ padding: 8, border: '1px solid var(--card-border)', background: '#fff' }}
          >
            <option value="">—</option>
            {options.map((option) => (
              <option
                key={option.ref.id}
                value={option.ref.id}
                disabled={!option.selectable}
              >
                {option.selectable ? describeOption(option) : `${option.ref.name} — ${option.problem}`}
              </option>
            ))}
          </select>
        </div>
      ))}
      {squadProblem(side) ? (
        <p style={{ color: 'var(--stamp-red)', fontSize: 12 }}>{squadProblem(side)}</p>
      ) : null}
    </div>
  )

  return (
    <div style={{ maxWidth: 900 }}>
      <PageCaption>Sticker Game — set up a match</PageCaption>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 16, flexWrap: 'wrap' }}>
        {(['sandbox', 'collection'] as const).map((m) => (
          <button
            key={m}
            className={`tab${mode === m ? ' active' : ''}`}
            style={{ borderBottom: '1px solid var(--card-border)' }}
            onClick={() => setMode(m)}
          >
            {m === 'sandbox' ? 'Sandbox match' : 'Collection match'}
          </button>
        ))}
        <span style={{ fontFamily: 'var(--meta-font)', fontSize: 12, marginLeft: 12 }}>
          Match seed
        </span>
        <input
          type="number"
          value={seed}
          onChange={(e) => setSeed(Math.abs(Math.trunc(Number(e.target.value))) || 0)}
          style={{ width: 130, padding: 6, border: '1px solid var(--card-border)' }}
        />
        <OutlineButton onClick={() => setSeed(randomSeed())}>New seed</OutlineButton>
      </div>
      <p style={{ fontFamily: 'var(--meta-font)', fontSize: 12, color: 'var(--ink-soft)', marginBottom: 14 }}>
        {mode === 'sandbox'
          ? 'Sandbox treats every sticker slot as owned — for rules and balance testing.'
          : 'Collection uses what you actually own; uncollected slots become Blanks.'}
        {'  '}You pick both squads in the prototype. Matches award nothing and change nothing.
      </p>
      <div style={{ display: 'flex', gap: 16 }}>
        {squadPicker('player', 'Your squad')}
        {squadPicker('ai', 'Opponent squad')}
      </div>
      <div style={{ marginTop: 16, display: 'flex', gap: 12, alignItems: 'center' }}>
        <InkButton disabled={problem !== null} onClick={start}>
          START MATCH
        </InkButton>
        {problem ? <span style={{ color: 'var(--stamp-red)', fontSize: 13 }}>{problem}</span> : null}
      </div>
    </div>
  )
}
