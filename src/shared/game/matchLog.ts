/**
 * The in-memory match log (design section 20).
 *
 * Everything a tuning pass needs and nothing it does not: the seed and
 * setup, resolved profiles, deck order after each shuffle, every draw,
 * play, target, move, peel, boost, weakness, Shield gain and pass, Power
 * before and after, Shield absorbed and Health lost, lane closures, the
 * sudden-death transition, the final result, and the AI's reasoning for
 * each move it made.
 *
 * No user state is ever included, and nothing here is persisted: closing
 * the match drops the log with it.
 */

import { actionKey, type LogEntry, type MatchState } from './models'
import type { ScoredAction } from './ai'
import { formatNumber } from './ai'

/* eslint-disable @typescript-eslint/no-explicit-any */
type EventData = Record<string, any>

const LINES: Record<string, (d: EventData) => string> = {
  deck_shuffled: (d) => `${d.side} deck shuffled: ${d.order.join(' ')}`,
  opening_hand_redrawn: (d) =>
    `${d.side} opening hand had no cheap real card; redrawn once (returned ${d.returned.join(' ')})`,
  card_drawn: (d) => `${d.side} drew ${d.instance_id} (${d.deck_remaining} left)`,
  draw_skipped: (d) =>
    `${d.side} skipped ${d.count} draw(s) (hand ${d.hand_size}, deck ${d.deck_remaining})`,
  turn_started: (d) =>
    `-- ${d.side} turn ${d.personal_turn} (${d.phase}), adhesive ${d.adhesive}`,
  passed: (d) => `${d.side} passed`,
  card_played: (d) =>
    `${d.side} played ${d.instance_id} [${d.template}] into ${d.lane} for ${d.cost} (${d.adhesive_left} adhesive left)`,
  sticker_stuck: (d) => `    stuck at (${d.drop_x}, ${d.drop_y}) strength ${d.strength}`,
  sticker_boosted: (d) => `    ${d.instance_id} +${d.amount} -> ${d.current_strength}`,
  sticker_weakened: (d) => `    ${d.instance_id} -${d.amount} -> ${d.current_strength}`,
  shield_gained: (d) =>
    `    ${d.side} character in ${d.lane} +${d.amount} shield -> ${d.shield}`,
  sticker_peeled: (d) => `    peeled ${d.instance_id} from ${d.lane} to ${d.owner} discard`,
  sticker_moved: (d) =>
    `    moved ${d.instance_id} ${d.from} -> ${d.to} (strength ${d.current_strength})`,
  lane_power: (d) => `    power ${d.lane}: player ${d.player} / ai ${d.ai}`,
  lane_strike: (d) =>
    `    strike ${d.lane}: ${d.attacker} deals ${d.amount} (${d.shield_absorbed} absorbed, ${d.health_damage} health) -> ${d.defender} at ${d.health} hp / ${d.shield} shield`,
  lane_closed: (d) =>
    `** lane ${d.lane} closed by ${d.reason}: winner ${d.winner} (player ${d.player_health} hp, ai ${d.ai_health} hp)`,
  sudden_death_started: (d) => `** sudden death: ${d.player_reserve} vs ${d.ai_reserve}`,
  match_ended: (d) =>
    `** match over: winner ${d.winner || 'draw'} (${d.reason}; ${d.detail}) after ${d.player_turns} player / ${d.ai_turns} ai turns`
}

/**
 * Store why the AI chose what it chose, so a bad move can be diagnosed
 * instead of guessed at.
 */
export function recordAiDecision(state: MatchState, scored: ScoredAction): void {
  state.log.push({
    kind: 'ai_decision',
    action: actionKey(scored.action),
    score: scored.score,
    components: { ...scored.components }
  })
}

export function describe(entry: LogEntry): string {
  if (entry['kind'] === 'setup') {
    const squads = Object.entries(entry['squads'] as Record<string, EventData>)
      .map(
        ([side, roles]) => `${side} ${roles.left}/${roles.right} (reserve ${roles.reserve})`
      )
      .join(', ')
    const profiles = Object.entries(entry['profiles'] as Record<string, EventData>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([cid, p]) => `${cid}: ${p.core}/${p.style}/${p.signature} (${p.origin})`)
      .join(', ')
    return `seed ${entry['seed']} mode ${entry['mode']}\nsquads: ${squads}\nprofiles: ${profiles}`
  }
  if (entry['kind'] === 'ai_decision') {
    const parts = Object.entries(entry['components'] as Record<string, number>)
      .filter(([, value]) => value !== 0)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, value]) => `${name}=${formatNumber(value)}`)
      .join(', ')
    return `AI chose ${entry['action']} scoring ${formatNumber(entry['score'] as number)} [${parts}]`
  }
  const formatter = LINES[entry['event'] as string]
  if (!formatter) return `${String(entry['event'])}: ${JSON.stringify(entry['data'])}`
  try {
    return formatter(entry['data'] as EventData)
  } catch {
    return `${String(entry['event'])}: ${JSON.stringify(entry['data'])}`
  }
}

export function formatLog(state: MatchState): string {
  return state.log.map(describe).join('\n')
}

/** The headline facts, for the debug panel and the headless report. */
export function summary(state: MatchState): Record<string, unknown> {
  return {
    seed: state.seed,
    mode: state.setup.mode,
    phase: state.phase,
    winner: state.result?.winner ?? null,
    reason: state.result?.reason ?? null,
    detail: state.result?.detail ?? '',
    player_turns: state.sides.player.personalTurn,
    ai_turns: state.sides.ai.personalTurn,
    lanes: Object.fromEntries(
      Object.entries(state.lanes).map(([laneId, lane]) => [
        laneId,
        { open: lane!.isOpen, winner: lane!.winner, reason: lane!.closedReason }
      ])
    )
  }
}
