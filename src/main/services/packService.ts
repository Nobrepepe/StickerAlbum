import type { Pack, PackDistribution, PackPool, Sticker } from '@shared/models/catalog'
import { RARITY_ORDER, SELECTORS, isRarity, type Rarity, type Style } from '@shared/models/rarity'
import type { OpenedSticker, PackOpenResult } from '@shared/models/results'
import type { CatalogIndex } from '../catalog/catalogIndex'
import type { UserStateRepository } from '../storage/userStateRepository'
import { PackConfigError } from './errors'

/** Injectable RNG so tests reproduce rolls exactly. */
export interface Rng {
  random(): number
}

function choice<T>(rng: Rng, items: readonly T[]): T {
  const index = Math.min(items.length - 1, Math.floor(rng.random() * items.length))
  return items[index]!
}

function weightedChoice<T>(rng: Rng, items: readonly T[], weights: readonly number[]): T {
  const total = weights.reduce((sum, w) => sum + w, 0)
  let mark = rng.random() * total
  for (let i = 0; i < items.length; i += 1) {
    mark -= weights[i]!
    if (mark < 0) return items[i]!
  }
  return items[items.length - 1]!
}

/**
 * Resolves pack distributions, rolls stickers/styles, updates inventory and
 * savings, and commits everything in one save.
 */
export class PackOpeningService {
  constructor(
    private readonly catalog: CatalogIndex,
    private readonly state: UserStateRepository,
    private readonly rng: Rng = Math
  ) {}

  /** Pure selection: returns (sticker, style) picks without side effects. */
  roll(pack: Pack): Array<[Sticker, Style]> {
    const picks: Array<[Sticker, Style]> = []
    for (const dist of pack.distribution) {
      for (let i = 0; i < dist.quantity; i += 1) {
        const sticker = this.rollDistribution(pack, dist)
        const style: Style = this.rng.random() < pack.foilRate ? 'foil' : 'normal'
        picks.push([sticker, style])
      }
    }
    return picks
  }

  private rollDistribution(pack: Pack, dist: PackDistribution): Sticker {
    if (dist.pools.length === 0 && dist.rarityWeights.length === 0) {
      const allowed = SELECTORS[dist.value]
      if (allowed === undefined) {
        throw new PackConfigError(
          `Pack '${pack.id}': unknown distribution selector '${dist.value}'`
        )
      }
      const eligible = this.eligible(dist.pool, allowed, dist.include, dist.exclude)
      if (eligible.length === 0) {
        throw new PackConfigError(
          `Pack '${pack.id}': no stickers in pool '${dist.pool}' match selector '${dist.value}'`
        )
      }
      return choice(this.rng, eligible)
    }

    const sources: readonly PackPool[] =
      dist.pools.length > 0 ? dist.pools : dist.pool ? [{ pool: dist.pool, weight: 1.0 }] : []
    const weights = new Map<Rarity, number>()
    const unknown: string[] = []
    for (const [rarity, weight] of dist.rarityWeights) {
      if (isRarity(rarity) && rarity in RARITY_ORDER) weights.set(rarity, weight)
      else unknown.push(rarity)
    }
    if (sources.length === 0 || dist.rarityWeights.length === 0) {
      throw new PackConfigError(
        `Pack '${pack.id}': custom distribution requires pools and rarity_weights`
      )
    }
    if (unknown.length > 0) {
      throw new PackConfigError(
        `Pack '${pack.id}': invalid rarity weights: ${JSON.stringify(unknown.sort())}`
      )
    }
    validateWeights(pack, sources.map((s) => s.weight), 'pool')
    validateWeights(pack, [...weights.values()], 'rarity')

    // Only choose source/rarity combinations that can actually produce a
    // sticker, renormalizing their configured weights when some are empty.
    const choices: Sticker[][] = []
    const choiceWeights: number[] = []
    for (const source of sources) {
      for (const [rarity, rarityWeight] of weights) {
        const eligible = this.eligible(source.pool, new Set([rarity]), dist.include, dist.exclude)
        if (eligible.length > 0 && source.weight > 0 && rarityWeight > 0) {
          choices.push(eligible)
          choiceWeights.push(source.weight * rarityWeight)
        }
      }
    }
    if (choices.length === 0) {
      throw new PackConfigError(`Pack '${pack.id}': custom distribution has no eligible stickers`)
    }
    return choice(this.rng, weightedChoice(this.rng, choices, choiceWeights))
  }

  private eligible(
    pool: string,
    rarities: ReadonlySet<Rarity>,
    include: readonly string[],
    exclude: readonly string[]
  ): Sticker[] {
    const included = new Set(include)
    const excluded = new Set(exclude)
    return this.catalog
      .resolvePool(pool)
      .filter(
        (s) =>
          rarities.has(s.rarity) && (included.size === 0 || included.has(s.id)) && !excluded.has(s.id)
      )
  }

  openPack(packId: string): PackOpenResult {
    const pack = this.catalog.getPack(packId)
    const picks = this.roll(pack)

    // New/Duplicate is judged against inventory immediately before each copy
    // is added, so two identical copies in one pack are New then Duplicate.
    const items: OpenedSticker[] = []
    for (const [sticker, style] of picks) {
      const isNew = this.state.totalOwned(sticker.id) === 0
      this.state.addCopy(sticker.id, style)
      items.push({ sticker, style, isNew })
    }

    this.state.addSavings(pack.price)
    // Single commit: inventory + savings persist together, before any
    // reveal animation begins.
    this.state.save()
    return { pack, items, deposit: pack.price }
  }
}

function validateWeights(pack: Pack, weights: readonly number[], label: string): void {
  if (
    weights.length === 0 ||
    weights.some((w) => !Number.isFinite(w) || w < 0) ||
    !weights.some((w) => w > 0)
  ) {
    throw new PackConfigError(`Pack '${pack.id}': invalid ${label} weights`)
  }
}
