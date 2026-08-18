/**
 * Deterministic, serializable PRNG for match play (sfc32 seeded through
 * splitmix32). Python's Mersenne Twister was not ported: seeds are not
 * cross-compatible with the Flet prototype, but the guarantee that matters
 * is preserved — the same seed with the same squads deals exactly the same
 * match, on every machine.
 */

export type RngState = readonly [number, number, number, number]

export class GameRng {
  private a: number
  private b: number
  private c: number
  private d: number

  constructor(seed: number) {
    // Expand the integer seed into four state words with splitmix32.
    let s = seed >>> 0
    const next = (): number => {
      s = (s + 0x9e3779b9) | 0
      let t = s ^ (s >>> 16)
      t = Math.imul(t, 0x21f0aaad)
      t = t ^ (t >>> 15)
      t = Math.imul(t, 0x735a2d97)
      return (t ^ (t >>> 15)) >>> 0
    }
    this.a = next()
    this.b = next()
    this.c = next()
    this.d = next()
    // Warm up so nearby seeds diverge.
    for (let i = 0; i < 12; i += 1) this.random()
  }

  /** Uniform float in [0, 1). */
  random(): number {
    this.a >>>= 0
    this.b >>>= 0
    this.c >>>= 0
    this.d >>>= 0
    const t = (this.a + this.b) | 0
    this.a = this.b ^ (this.b >>> 9)
    this.b = (this.c + (this.c << 3)) | 0
    this.c = (this.c << 21) | (this.c >>> 11)
    this.d = (this.d + 1) | 0
    const out = (t + this.d) | 0
    this.c = (this.c + out) | 0
    return (out >>> 0) / 4294967296
  }

  /** Uniform integer in [0, bound). */
  below(bound: number): number {
    return Math.min(bound - 1, Math.floor(this.random() * bound))
  }

  /** In-place Fisher–Yates shuffle. */
  shuffle<T>(items: T[]): void {
    for (let i = items.length - 1; i > 0; i -= 1) {
      const j = this.below(i + 1)
      const tmp = items[i]!
      items[i] = items[j]!
      items[j] = tmp
    }
  }

  /** `count` distinct items, order randomized (like random.sample). */
  sample<T>(items: readonly T[], count: number): T[] {
    const pool = [...items]
    this.shuffle(pool)
    return pool.slice(0, count)
  }

  getState(): RngState {
    return [this.a, this.b, this.c, this.d]
  }

  setState(state: RngState): void {
    ;[this.a, this.b, this.c, this.d] = state
  }

  clone(): GameRng {
    const copy = new GameRng(0)
    copy.setState(this.getState())
    return copy
  }
}
