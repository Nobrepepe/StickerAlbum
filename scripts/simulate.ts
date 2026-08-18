/** CLI wrapper: npm run simulate -- --matches 200 --seed 1 */

import { runSimulation } from '../src/shared/game/simulate'

function argValue(name: string, fallback: number): number {
  const index = process.argv.indexOf(`--${name}`)
  if (index === -1 || index + 1 >= process.argv.length) return fallback
  const value = Number(process.argv[index + 1])
  return Number.isFinite(value) ? value : fallback
}

const matches = argValue('matches', 100)
const seed = argValue('seed', 1)
const characters = argValue('characters', 12)

const report = runSimulation(matches, seed, null, 'sandbox', characters)
console.log(report.format())
