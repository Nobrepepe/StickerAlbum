/**
 * Install the repo's current World Hub publication into a sandboxed
 * userData, then play a Collection match with the real collection.
 *
 * npx tsx --tsconfig tsconfig.node.json scripts/e2e-real-match.ts
 */

import { mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'
import { appPaths } from '../src/main/paths'
import { migrateLegacyData } from '../src/main/storage/migration'
import { WorldHubConsumer } from '../src/main/worldhub/consumerService'

const repo = resolve(__dirname, '..')
const outDir = join(repo, 'out', 'shots')

async function main(): Promise<void> {
  const userData = mkdtempSync(join(tmpdir(), 'sticker-real-'))
  const paths = appPaths(userData)
  migrateLegacyData(paths, repo)

  const zip = readdirSync(repo)
    .filter((name) => /^stickeralbum-4-.*\.zip$/.test(name))
    .sort()[0]
  if (!zip) throw new Error('no publication zip in the repo root')
  const consumer = new WorldHubConsumer({
    contentRoot: paths.worldhubContentDir,
    mediaRoot: paths.worldhubMediaDir,
    userStateFile: paths.userStateFile
  })
  const staged = await consumer.stageZip(join(repo, zip))
  const preview = consumer.preview(staged)
  console.log(
    `installing ${zip}: rev ${preview.productionRevision}, ` +
      `added [${preview.addedCharacters.join(', ')}], updated [${preview.updatedCharacters.join(', ')}]`
  )
  consumer.activate(staged)

  const app = await electron.launch({
    args: [join(repo, 'out', 'main', 'index.js')],
    env: { ...process.env, STICKER_ALBUM_USER_DATA: userData, STICKER_ALBUM_LEGACY_ROOT: repo }
  })
  const page = await app.firstWindow()
  await page.setViewportSize({ width: 1280, height: 860 })
  await page.waitForSelector('.masthead-title', { timeout: 15000 })

  await page.click('nav >> text=Collections')
  await page.click('.paper-card')
  await page.waitForTimeout(500)
  await page.screenshot({ path: join(outDir, '40-real-album.png') })

  await page.click('nav >> text=Play')
  await page.waitForSelector('text=START MATCH')
  await page.click('text=Collection match')
  await page.waitForTimeout(200)
  await page.screenshot({ path: join(outDir, '41-real-setup.png') })

  const disabled = await page.locator('button.ink-button:disabled').count()
  console.log('start button disabled:', disabled > 0)
  await page.click('text=START MATCH')
  await page.waitForSelector('text=Your turn', { timeout: 10000 })
  await page.screenshot({ path: join(outDir, '42-real-match.png') })

  // Play any card affordable on turn 1 (one adhesive) into the left lane
  // and let the opponent answer. In Collection mode a hand can legally hold
  // only Blanks, so cost 0 counts too.
  await page
    .locator('[data-hand-card][data-cost="0"], [data-hand-card][data-cost="1"]')
    .first()
    .click()
  await page.click('[data-lane="left"]')
  // Poll from Node: the page's CSP forbids eval, so no in-page predicates.
  const deadline = Date.now() + 20000
  for (;;) {
    const stuck = await page.locator('[title*="strength"]').count()
    const thinking = await page.locator('text=Opponent is thinking').count()
    if (stuck >= 1 && thinking === 0) break
    if (Date.now() > deadline) throw new Error('the turn never came back to the player')
    await page.waitForTimeout(250)
  }
  await page.waitForTimeout(1500)
  await page.screenshot({ path: join(outDir, '43-real-match-played.png') })

  console.log('real-collection match OK')
  await app.close()
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
