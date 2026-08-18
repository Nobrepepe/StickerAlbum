/** Drive a sandbox match in the real app: start, click-place a card, pass. */

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'

const repo = resolve(__dirname, '..')
const outDir = join(repo, 'out', 'shots')
const userData = mkdtempSync(join(tmpdir(), 'sticker-e2e-'))

async function main(): Promise<void> {
  const app = await electron.launch({
    args: [join(repo, 'out', 'main', 'index.js')],
    env: { ...process.env, STICKER_ALBUM_USER_DATA: userData, STICKER_ALBUM_LEGACY_ROOT: repo }
  })
  const page = await app.firstWindow()
  await page.setViewportSize({ width: 1280, height: 860 })
  await page.waitForSelector('.masthead-title', { timeout: 15000 })

  await page.click('nav >> text=Play')
  await page.waitForSelector('text=START MATCH')
  await page.screenshot({ path: join(outDir, '20-game-setup.png') })

  // Only one character is installed (Ayame): mirror squads are impossible,
  // so the setup should refuse — unless more characters exist. Check state.
  const problem = await page.locator('text=distinct').count()
  console.log('setup shows distinct-characters problem:', problem > 0)

  await app.close()
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
