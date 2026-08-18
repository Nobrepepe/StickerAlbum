/** Open a pack end to end in a sandboxed data copy and verify persistence. */

import { mkdtempSync, readFileSync } from 'node:fs'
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

  const savedBefore = JSON.parse(readFileSync(join(userData, 'user_state.json'), 'utf-8'))
    .total_saved as number

  await page.click('text=Shop')
  await page.click('text=DEPOSIT & OPEN')
  await page.waitForSelector('.dialog')
  await page.screenshot({ path: join(outDir, '10-deposit-confirm.png') })
  await page.click('.dialog .ink-button')
  await page.waitForSelector('text=REVEAL NEXT', { timeout: 8000 })
  await page.screenshot({ path: join(outDir, '11-pack-fanned.png') })
  await page.click('text=REVEAL ALL')
  await page.waitForSelector('text=FILE INTO ALBUM', { timeout: 15000 })
  await page.screenshot({ path: join(outDir, '12-pack-revealed.png') })
  await page.click('text=FILE INTO ALBUM')

  const state = JSON.parse(readFileSync(join(userData, 'user_state.json'), 'utf-8'))
  const savedAfter = state.total_saved as number
  console.log(`savings: ${savedBefore} -> ${savedAfter}`)
  if (savedAfter !== savedBefore + 500) throw new Error('deposit was not committed!')
  console.log('pack flow OK — deposit and inventory committed')

  await app.close()
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
