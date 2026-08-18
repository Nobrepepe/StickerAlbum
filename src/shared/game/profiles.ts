/**
 * Character mechanical profiles: one Core, one Style, one Signature.
 *
 * Every active character must be playable without anyone authoring
 * anything, so a character with no override derives its profile from the
 * SHA-256 digest of its stable id — identical across restarts and machines
 * (and byte-identical to the Python prototype's derivation).
 *
 * Explicit overrides always win. World Hub will author these three
 * assignments itself later; the contract is deliberately untouched for the
 * prototype.
 */

import { sha256 } from '@noble/hashes/sha2.js'
import { CORES, GAME_STYLES, SIGNATURES } from './constants'
import { ProfileError } from './errors'
import type { CharacterProfile } from './models'

function bigEndian(bytes: Uint8Array, start: number, end: number): bigint {
  let value = 0n
  for (let i = start; i < end; i += 1) {
    value = (value << 8n) | BigInt(bytes[i]!)
  }
  return value
}

/** The deterministic fallback from design section 17. */
export function deriveProfile(characterId: string): CharacterProfile {
  if (!characterId) throw new ProfileError('Cannot derive a profile for an empty character id')
  const digest = sha256(new TextEncoder().encode(characterId))
  const coreIndex = Number(bigEndian(digest, 0, 8) % BigInt(CORES.length))
  const styleIndex = Number(bigEndian(digest, 8, 16) % BigInt(GAME_STYLES.length))
  const signatureIndex = Number(bigEndian(digest, 16, 24) % BigInt(SIGNATURES.length))
  return {
    characterId,
    core: CORES[coreIndex]!,
    style: GAME_STYLES[styleIndex]!,
    signature: SIGNATURES[signatureIndex]!,
    origin: 'derived'
  }
}

export function parseOverrides(
  raw: unknown,
  source = 'character_profiles.json'
): Record<string, CharacterProfile> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new ProfileError(`${source}: expected an object at the root`)
  }
  const profiles = (raw as Record<string, unknown>)['profiles'] ?? {}
  if (typeof profiles !== 'object' || profiles === null || Array.isArray(profiles)) {
    throw new ProfileError(`${source}: 'profiles' must be an object`)
  }

  const result: Record<string, CharacterProfile> = {}
  for (const [characterId, record] of Object.entries(profiles as Record<string, unknown>)) {
    const label = `${source}: profile for '${characterId}'`
    if (typeof record !== 'object' || record === null || Array.isArray(record)) {
      throw new ProfileError(`${label} must be an object`)
    }
    const fields = record as Record<string, unknown>
    const core = requireChoice(fields['core'], CORES, `${label} core`)
    const style = requireChoice(fields['style'], GAME_STYLES, `${label} style`)
    const signature = requireChoice(fields['signature'], SIGNATURES, `${label} signature`)
    const unknown = Object.keys(fields).filter(
      (key) => key !== 'core' && key !== 'style' && key !== 'signature'
    )
    if (unknown.length > 0) {
      throw new ProfileError(`${label} has unknown keys ${JSON.stringify(unknown.sort())}`)
    }
    result[characterId] = { characterId, core, style, signature, origin: 'override' }
  }
  return result
}

/**
 * Resolves a stable character id to its profile: override first,
 * deterministic derivation otherwise.
 */
export class ProfileResolver {
  readonly overrides: Record<string, CharacterProfile>

  constructor(overrides: Record<string, CharacterProfile> = {}) {
    this.overrides = { ...overrides }
  }

  resolve(characterId: string): CharacterProfile {
    return this.overrides[characterId] ?? deriveProfile(characterId)
  }

  resolveAll(characterIds: Iterable<string>): Record<string, CharacterProfile> {
    const result: Record<string, CharacterProfile> = {}
    for (const characterId of characterIds) result[characterId] = this.resolve(characterId)
    return result
  }
}

function requireChoice(value: unknown, allowed: readonly string[], label: string): string {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new ProfileError(
      `${label} must be one of ${allowed.join(', ')} (got ${JSON.stringify(value)})`
    )
  }
  return value
}
