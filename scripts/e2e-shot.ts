/**
 * Drive the built Electron app against a sandboxed copy of the repo's data
 * and capture screenshots. Usage: npm run build && npx tsx scripts/e2e-shot.ts
 */

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'

const repo = resolve(__dirname, '..')
const outDir = process.env['SHOT_DIR'] ?? join(repo, 'out', 'shots')
const userData = mkdtempSync(join(tmpdir(), 'sticker-e2e-'))

async function main(): Promise<void> {
  const app = await electron.launch({
    args: [join(repo, 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      STICKER_ALBUM_USER_DATA: userData,
      STICKER_ALBUM_LEGACY_ROOT: repo
    }
  })
  const page = await app.firstWindow()
  await page.setViewportSize({ width: 1280, height: 860 })
  await page.waitForSelector('.masthead-title', { timeout: 15000 })
  await page.waitForTimeout(600)

  const shot = async (name: string): Promise<void> => {
    await page.screenshot({ path: join(outDir, `${name}.png`) })
    console.log(`shot: ${name}`)
  }

  await shot('01-home')
  await page.click('text=Collections')
  await page.waitForTimeout(300)
  await shot('02-collections')
  await page.click('.paper-card')
  await page.waitForTimeout(400)
  await shot('03-album')
  await page.click('text=Shop')
  await page.waitForTimeout(300)
  await shot('04-shop')
  await page.click('text=Vice')
  await page.waitForTimeout(300)
  await shot('05-vice')
  await page.click('text=Settings')
  await page.waitForTimeout(300)
  await shot('06-settings')

  await app.close()
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
