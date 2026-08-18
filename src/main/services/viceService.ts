import { randomBytes } from 'node:crypto'
import type { Sticker } from '@shared/models/catalog'
import { STYLES, VICE_VALUES } from '@shared/models/rarity'
import type { ViceOffering } from '@shared/models/userState'
import type { UserStateRepository } from '../storage/userStateRepository'
import { ViceError } from './errors'

/** Explicit spare conversion and point-backed indulgence claims. */
export class ViceService {
  constructor(private readonly state: UserStateRepository) {}

  get points(): number {
    return this.state.state.vicePoints
  }

  spareCount(stickerId: string): number {
    return Math.max(0, this.state.totalOwned(stickerId) - 1)
  }

  conversionValue(sticker: Sticker): number {
    return VICE_VALUES[sticker.rarity]
  }

  /** Convert chosen spares while retaining one usable/applied copy. */
  convertSpares(sticker: Sticker, count: number | null = null): [converted: number, earned: number] {
    const spares = this.spareCount(sticker.id)
    if (spares < 1) throw new ViceError(`${sticker.name} has no spare copies to convert.`)
    const chosen = count === null ? spares : count
    if (!Number.isInteger(chosen) || chosen < 1 || chosen > spares) {
      throw new ViceError(`Choose between 1 and ${spares} spare copies.`)
    }

    const placement = this.state.getPlacement(sticker.id)
    // Prefer retaining foil when the sticker has not been applied yet.
    const keepStyle =
      placement ?? (this.state.getQuantity(sticker.id, 'foil') > 0 ? 'foil' : 'normal')

    let remainingToRemove = chosen
    // Consume normal spares first, preserving foil flexibility where
    // possible. The applied copy is always protected regardless of style.
    for (const style of STYLES) {
      const quantity = this.state.getQuantity(sticker.id, style)
      const removable = Math.min(remainingToRemove, quantity - (style === keepStyle ? 1 : 0))
      if (removable > 0) {
        this.state.removeCopy(sticker.id, style, removable)
        remainingToRemove -= removable
      }
      if (remainingToRemove === 0) break
    }

    const earned = chosen * this.conversionValue(sticker)
    this.state.state.vicePoints += earned
    this.state.save()
    return [chosen, earned]
  }

  listOfferings(): ViceOffering[] {
    return [...this.state.state.viceOfferings]
  }

  addOffering(name: string, description: string, price: number, quantity: number): ViceOffering {
    const offering = validated({
      id: randomBytes(16).toString('hex'),
      name,
      description,
      price,
      quantity
    })
    this.state.state.viceOfferings.push(offering)
    this.state.save()
    return offering
  }

  updateOffering(
    offeringId: string,
    name: string,
    description: string,
    price: number,
    quantity: number
  ): ViceOffering {
    const updated = validated({ id: offeringId, name, description, price, quantity })
    const index = this.index(offeringId)
    this.state.state.viceOfferings[index] = updated
    this.state.save()
    return updated
  }

  removeOffering(offeringId: string): void {
    const index = this.index(offeringId)
    this.state.state.viceOfferings.splice(index, 1)
    this.state.save()
  }

  claim(offeringId: string): ViceOffering {
    const index = this.index(offeringId)
    const offering = this.state.state.viceOfferings[index]!
    if (offering.quantity < 1) throw new ViceError(`${offering.name} is sold out.`)
    if (this.points < offering.price) {
      throw new ViceError(`You need ${offering.price - this.points} more vice points.`)
    }
    const claimed: ViceOffering = { ...offering, quantity: offering.quantity - 1 }
    this.state.state.vicePoints -= offering.price
    this.state.state.viceOfferings[index] = claimed
    this.state.save()
    return claimed
  }

  private index(offeringId: string): number {
    const index = this.state.state.viceOfferings.findIndex((o) => o.id === offeringId)
    if (index === -1) throw new ViceError('That vice offering no longer exists.')
    return index
  }
}

function validated(offering: ViceOffering): ViceOffering {
  const name = offering.name.trim()
  const description = offering.description.trim()
  if (!name) throw new ViceError('A vice needs a name.')
  if (!Number.isInteger(offering.price) || offering.price < 1) {
    throw new ViceError('Price must be a positive whole number.')
  }
  if (!Number.isInteger(offering.quantity) || offering.quantity < 0) {
    throw new ViceError('Quantity must be zero or greater.')
  }
  return { ...offering, name, description }
}
