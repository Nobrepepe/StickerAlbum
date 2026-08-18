/**
 * Visual match verification: sandbox userData = real migrated data plus the
 * Emberfall fixture (3 characters total), then a sandbox match is started
 * and a card placed by tap-then-lane.
 *
 * Run with: npx tsx --tsconfig tsconfig.node.json scripts/e2e-match.ts
 */

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright-core'
import { appPaths } from '../src/main/paths'
import { migrateLegacyData } from '../src/main/storage/migration'
import { WorldHubConsumer } from '../src/main/worldhub/consumerService'

const repo = resolve(__dirname, '..')
const outDir = join(repo, 'out', 'shots')

async function main(): Promise<void> {
  const userData = mkdtempSync(join(tmpdir(), 'sticker-e2e-'))
  const paths = appPaths(userData)
  migrateLegacyData(paths, repo)
  const consumer = new WorldHubConsumer({
    contentRoot: paths.worldhubContentDir,
    mediaRoot: paths.worldhubMediaDir,
    userStateFile: paths.userStateFile
  })
  const staged = await consumer.stageZip(
    join(repo, 'tests', 'fixtures', 'worldhub', 'valid-v1.zip')
  )
  consumer.activate(staged)
  console.log('installed productions:', consumer.installedProductions().length)

  const app = await electron.launch({
    args: [join(repo, 'out', 'main', 'index.js')],
    env: { ...process.env, STICKER_ALBUM_USER_DATA: userData, STICKER_ALBUM_LEGACY_ROOT: repo }
  })
  const page = await app.firstWindow()
  await page.setViewportSize({ width: 1280, height: 860 })
  await page.waitForSelector('.masthead-title', { timeout: 15000 })

  await page.click('nav >> text=Play')
  await page.waitForSelector('text=START MATCH')
  await page.screenshot({ path: join(outDir, '21-game-setup-full.png') })
  await page.click('text=START MATCH')

  await page.waitForSelector('text=Your turn', { timeout: 10000 })
  await page.screenshot({ path: join(outDir, '22-match-start.png') })

  // Tap the cheapest hand card, then click the left lane's player field.
  const card = page.locator('[data-hand-card][data-cost="1"]').first()
  await card.click()
  await page.screenshot({ path: join(outDir, '22b-after-card-tap.png') })
  await page.click('[data-lane="left"]')
  await page.screenshot({ path: join(outDir, '22c-after-lane-click.png') })

  // Wait until the AI's reply is on the board (a second stuck sticker) or
  // it passed (its turn ended and it is ours again).
  // Poll from Node: the page's CSP forbids eval, so no in-page predicates.
  const deadline = Date.now() + 20000
  for (;;) {
    const stuck = await page.locator('[title*="strength"]').count()
    const yourTurn = await page.locator('text=Your turn').count()
    if (stuck >= 2 || yourTurn > 0) break
    if (Date.now() > deadline) throw new Error('the opponent never answered')
    await page.waitForTimeout(250)
  }
  await page.screenshot({ path: join(outDir, '23-match-after-play.png') })
  await page.waitForTimeout(2500)
  await page.screenshot({ path: join(outDir, '24-match-later.png') })

  console.log('match flow OK')
  await app.close()
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
