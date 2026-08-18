/**
 * The mechanical template library.
 *
 * 37 authored templates plus the Blank, loaded from declarative JSON and
 * validated at load time. Mechanics are authored once per archetype and
 * worn by every character that resolves to it — nothing here is
 * per-character.
 */

import {
  BLANK_TEMPLATE_ID,
  CORES,
  GAME_STYLES,
  SIGNATURES,
  SLOT_SOURCES,
  type TemplateKind
} from './constants'
import { TemplateError } from './errors'
import type { CardTemplate, CharacterProfile, Condition, Effect, TargetFilter } from './models'
import { slotRarity } from '../models/rarity'

/**
 * Effect vocabulary. Anything outside it is a content error, not a silent
 * no-op: an unrecognised op would quietly change what a card does.
 */
export const TARGETS_BY_OP: Record<string, ReadonlySet<string>> = {
  boost: new Set(['self', 'friendly_sticker_in_lane']),
  weaken: new Set(['enemy_sticker_in_lane']),
  peel: new Set(['enemy_sticker_in_lane']),
  move: new Set([
    'friendly_sticker_in_lane',
    'friendly_sticker_in_other_lane',
    'enemy_sticker_in_lane',
    'any_stuck_sticker'
  ]),
  shield: new Set([
    'allied_character_in_lane',
    'all_living_allied_characters',
    'allied_character_in_other_open_lane'
  ]),
  draw: new Set(),
  branch: new Set()
}

/** Targets the acting side chooses; everything else resolves automatically. */
export const CHOSEN_TARGETS: ReadonlySet<string> = new Set([
  'friendly_sticker_in_lane',
  'friendly_sticker_in_other_lane',
  'enemy_sticker_in_lane',
  'any_stuck_sticker'
])

/** check -> whether it needs a numeric value */
export const CONDITIONS: Record<string, boolean> = {
  friendly_sticker_in_lane: false,
  was_ahead: false,
  was_behind: false,
  two_lanes_open: false,
  enemy_character_health_at_most: true
}

const GROUPS_BY_KIND: Record<TemplateKind, readonly string[]> = {
  core: CORES,
  style: GAME_STYLES,
  signature: SIGNATURES,
  blank: ['blank']
}

const CARDS_PER_KIND: Record<TemplateKind, number> = { core: 6, style: 3, signature: 1, blank: 1 }

/** Validated templates, indexed for the fixed slot mapping. */
export class TemplateLibrary {
  readonly version: number
  readonly blank: CardTemplate
  private readonly byId = new Map<string, CardTemplate>()
  private readonly byGroup = new Map<string, Map<number, CardTemplate>>()

  constructor(templates: CardTemplate[], version = 1) {
    this.version = version
    for (const template of templates) {
      if (this.byId.has(template.id)) {
        throw new TemplateError(`Duplicate template id: ${template.id}`)
      }
      this.byId.set(template.id, template)
    }
    for (const template of templates) {
      const key = `${template.kind}${template.group}`
      let group = this.byGroup.get(key)
      if (!group) {
        group = new Map()
        this.byGroup.set(key, group)
      }
      if (group.has(template.index)) {
        throw new TemplateError(
          `${template.kind} ${template.group} has two cards at index ${template.index}`
        )
      }
      group.set(template.index, template)
    }
    this.validateCompleteness()
    this.blank = this.get(BLANK_TEMPLATE_ID)
  }

  // ---- loading -------------------------------------------------------

  static fromRaw(raw: unknown, source = 'sticker_templates.json'): TemplateLibrary {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new TemplateError(`${source}: expected an object at the root`)
    }
    const record = raw as Record<string, unknown>
    const records = record['templates']
    if (!Array.isArray(records) || records.length === 0) {
      throw new TemplateError(`${source}: 'templates' must be a non-empty list`)
    }
    const version = record['version'] ?? 1
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
      throw new TemplateError(`${source}: 'version' must be a positive integer`)
    }
    return new TemplateLibrary(records.map((r) => parseTemplate(r, source)), version)
  }

  // ---- validation ----------------------------------------------------

  private group(kind: TemplateKind, group: string): Map<number, CardTemplate> | undefined {
    return this.byGroup.get(`${kind}${group}`)
  }

  private validateCompleteness(): void {
    for (const kind of Object.keys(GROUPS_BY_KIND) as TemplateKind[]) {
      const expected = CARDS_PER_KIND[kind]
      for (const groupName of GROUPS_BY_KIND[kind]) {
        const cards = this.group(kind, groupName) ?? new Map<number, CardTemplate>()
        if (cards.size !== expected) {
          throw new TemplateError(
            `${kind} '${groupName}' has ${cards.size} cards, expected ${expected}`
          )
        }
        for (let index = 1; index <= expected; index += 1) {
          if (!cards.has(index)) {
            throw new TemplateError(`${kind} '${groupName}' card indexes must be 1..${expected}`)
          }
        }
      }
    }

    // Slot mapping and the album's fixed rarity pattern must agree, or a
    // Legendary signature could end up printed on a Common slot.
    for (const [slot, kind, index] of SLOT_SOURCES) {
      const rarity = slotRarity(slot)
      for (const groupName of GROUPS_BY_KIND[kind]) {
        const template = this.group(kind, groupName)!.get(index)!
        if (template.slot !== slot) {
          throw new TemplateError(
            `${template.id} declares slot ${template.slot}, ` +
              `but ${kind} card ${index} belongs to slot ${slot}`
          )
        }
        if (slotRarity(template.slot) !== rarity) {
          throw new TemplateError(`${template.id} contradicts the slot rarity pattern`)
        }
      }
    }
  }

  // ---- queries -------------------------------------------------------

  get(templateId: string): CardTemplate {
    const found = this.byId.get(templateId)
    if (!found) throw new TemplateError(`Missing template: ${templateId}`)
    return found
  }

  all(): CardTemplate[] {
    return [...this.byId.values()]
  }

  /** Every template except the Blank. */
  authored(): CardTemplate[] {
    return this.all().filter((t) => t.kind !== 'blank')
  }

  /** The ten templates a profile prints onto a character's slots. */
  slotTemplates(profile: CharacterProfile): Record<number, CardTemplate> {
    const groups: Record<'core' | 'style' | 'signature', string> = {
      core: profile.core,
      style: profile.style,
      signature: profile.signature
    }
    const result: Record<number, CardTemplate> = {}
    for (const [slot, kind, index] of SLOT_SOURCES) {
      const groupName = groups[kind as 'core' | 'style' | 'signature']
      const cards = this.group(kind, groupName)
      if (!cards) throw new TemplateError(`Unknown ${kind}: ${groupName}`)
      result[slot] = cards.get(index)!
    }
    return result
  }
}

function parseTemplate(raw: unknown, source: string): CardTemplate {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new TemplateError(`${source}: template records must be objects`)
  }
  const record = raw as Record<string, unknown>
  const templateId = String(record['id'] ?? '').trim()
  if (!templateId) throw new TemplateError(`${source}: a template is missing its id`)

  const kind = String(record['kind'] ?? '') as TemplateKind
  if (!(kind in GROUPS_BY_KIND)) {
    throw new TemplateError(`${templateId}: unknown kind '${String(record['kind'])}'`)
  }
  const group = String(record['group'] ?? '')
  if (!GROUPS_BY_KIND[kind].includes(group)) {
    throw new TemplateError(`${templateId}: unknown ${kind} group '${group}'`)
  }

  const index = positiveInt(record['index'], `${templateId}.index`)
  const cost = nonNegativeInt(record['cost'], `${templateId}.cost`)
  const strength = nonNegativeInt(record['strength'], `${templateId}.strength`)
  const slot = record['slot']
  if (typeof slot !== 'number' || !Number.isInteger(slot) || slot < 0 || slot > 10) {
    throw new TemplateError(`${templateId}: slot must be 0-10`)
  }
  const text = String(record['text'] ?? '').trim()
  if (!text) throw new TemplateError(`${templateId}: rules text is required`)

  const effectRecords = Array.isArray(record['effects']) ? record['effects'] : []
  const effects = effectRecords.map((e) => parseEffect(e, templateId))
  return { id: templateId, kind, group, index, slot, cost, strength, text, effects }
}

function parseEffect(raw: unknown, templateId: string): Effect {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new TemplateError(`${templateId}: effects must be objects`)
  }
  const record = raw as Record<string, unknown>
  const op = String(record['op'] ?? '')
  if (!(op in TARGETS_BY_OP)) {
    throw new TemplateError(`${templateId}: unknown effect op '${op}'`)
  }

  const target = (record['target'] ?? null) as string | null
  const allowed = TARGETS_BY_OP[op]!
  if (allowed.size > 0) {
    if (target === null || !allowed.has(target)) {
      throw new TemplateError(`${templateId}: op '${op}' cannot target '${String(target)}'`)
    }
  } else if (target !== null) {
    throw new TemplateError(`${templateId}: op '${op}' takes no target`)
  }

  let amount = record['amount'] ?? 0
  if (op === 'boost' || op === 'weaken' || op === 'shield' || op === 'draw') {
    amount = positiveInt(amount, `${templateId}.amount`)
  } else if (amount) {
    throw new TemplateError(`${templateId}: op '${op}' takes no amount`)
  }

  const upTo = record['up_to'] ?? 1
  if (typeof upTo !== 'number' || !Number.isInteger(upTo) || upTo < 1) {
    throw new TemplateError(`${templateId}: up_to must be a positive integer`)
  }

  const filters = record['filter']
  let targetFilter: TargetFilter | null = null
  if (filters !== undefined && filters !== null) {
    if (
      typeof filters !== 'object' ||
      Array.isArray(filters) ||
      Object.keys(filters).length === 0
    ) {
      throw new TemplateError(`${templateId}: filter must be a non-empty object`)
    }
    const filterRecord = filters as Record<string, unknown>
    const unknown = Object.keys(filterRecord).filter(
      (key) => key !== 'max_current_strength' && key !== 'max_printed_cost'
    )
    if (unknown.length > 0) {
      throw new TemplateError(
        `${templateId}: unknown filter keys ${JSON.stringify(unknown.sort())}`
      )
    }
    targetFilter = {
      maxCurrentStrength: (filterRecord['max_current_strength'] as number | undefined) ?? null,
      maxPrintedCost: (filterRecord['max_printed_cost'] as number | undefined) ?? null
    }
  }

  const condition = parseCondition(record['condition'], templateId)

  let then: readonly Effect[] = []
  let otherwise: readonly Effect[] = []
  if (op === 'branch') {
    if (condition === null) throw new TemplateError(`${templateId}: a branch needs a condition`)
    then = (Array.isArray(record['then']) ? record['then'] : []).map((e) =>
      parseEffect(e, templateId)
    )
    otherwise = (Array.isArray(record['otherwise']) ? record['otherwise'] : []).map((e) =>
      parseEffect(e, templateId)
    )
    if (then.length === 0 && otherwise.length === 0) {
      throw new TemplateError(`${templateId}: a branch needs at least one outcome`)
    }
  } else if (record['then'] || record['otherwise']) {
    throw new TemplateError(`${templateId}: only a branch may declare then/otherwise`)
  }

  return {
    op,
    target,
    amount: amount as number,
    optional: Boolean(record['optional'] ?? false),
    upTo,
    filter: targetFilter,
    condition,
    then,
    otherwise
  }
}

function parseCondition(raw: unknown, templateId: string): Condition | null {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new TemplateError(`${templateId}: condition must be an object`)
  }
  const record = raw as Record<string, unknown>
  const check = String(record['check'] ?? '')
  if (!(check in CONDITIONS)) {
    throw new TemplateError(`${templateId}: unknown condition '${check}'`)
  }
  let value = (record['value'] as number | undefined) ?? null
  if (CONDITIONS[check]) {
    value = nonNegativeInt(record['value'], `${templateId}.condition.value`)
  } else if (value !== null) {
    throw new TemplateError(`${templateId}: condition '${check}' takes no value`)
  }
  return { check, value }
}

function positiveInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new TemplateError(`${label} must be a positive integer`)
  }
  return value
}

function nonNegativeInt(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new TemplateError(`${label} must be a non-negative integer`)
  }
  return value
}
