import { test, expect, type Page } from '@playwright/test'
import { AUTH_EMAIL, AUTH_PASSWORD, MAINNET, login, prepare } from './helpers/app'
import { proxyTradeApi } from './helpers/tradeApiProxy'

/**
 * FOLKS/VOTE froze the tab in production (1.2026.11.17) for a signed-in user who came from the
 * Liquidity provider dashboard and switched the LP fee (10 % / 1 %) and the tick width (wide /
 * normal) in Add Liquidity and in the depth chart.
 *
 * The dashboard opens the pair's most liquid pool (`.../<ammAppId>/add`), whose bounds pin the
 * range: 3720385982 is 0.006-0.007, a `normal` bin that is not on the `wide` grid (wide bin
 * 0.005-0.01). Once the form was on `wide` (after sign-in the width was re-derived), the
 * `maxPriceTrade` watcher re-applied the 0.007 pin and the grid snap moved it to 0.01 again, for
 * ever (dev build: "Maximum recursive updates exceeded in component <AddLiquidity>"; production
 * Vue has no cap, so the tab hung). Fixed by #110 (a bin-shape pin is placed on the grid bins it
 * lands on and the snap never moves a pinned bound); this spec is the end-to-end regression.
 *
 * A heartbeat measures main-thread stalls after every step; a dev build's recursion error
 * fails the test too.
 */

const POOL_ADD = `/en/liquidity/${MAINNET}/folks/vote/3720385982/add`

async function installHeartbeat(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __hb: { last: number; maxGap: number } }
    w.__hb = { last: performance.now(), maxGap: 0 }
    setInterval(() => {
      const now = performance.now()
      const gap = now - w.__hb.last
      if (gap > w.__hb.maxGap) w.__hb.maxGap = gap
      w.__hb.last = now
    }, 50)
  })
}

/** Fails when the page no longer answers or its main thread was blocked since the last check. */
async function expectResponsive(page: Page, label: string): Promise<void> {
  await page.waitForTimeout(1500)
  const gap = await Promise.race([
    page.evaluate(() => {
      const hb = (window as unknown as { __hb: { maxGap: number } }).__hb
      const max = hb.maxGap
      hb.maxGap = 0
      return max
    }),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 15_000))
  ])
  expect(gap, `page unresponsive after ${label}`).not.toBeNull()
  expect(gap ?? 0, `main thread blocked after ${label}`).toBeLessThan(3000)
}

async function dragOnChart(page: Page, from: number, to: number): Promise<void> {
  const canvas = page.locator('[data-cy="pools-liquidity-chart"] canvas').first()
  const box = await canvas.boundingBox()
  expect(box, 'depth chart canvas').not.toBeNull()
  if (!box) return
  const y = box.y + box.height * 0.6
  await page.mouse.move(box.x + box.width * from, y)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * ((from + to) / 2), y, { steps: 4 })
  await page.mouse.move(box.x + box.width * to, y, { steps: 4 })
  await page.mouse.up()
}

test('signed in on a FOLKS/VOTE pool: switching fee and tick width never freezes', async ({
  page
}) => {
  test.setTimeout(300_000)
  const recursion: string[] = []
  page.on('pageerror', (e) => {
    if (/Maximum recursive updates/i.test(e.message)) recursion.push(e.message)
  })
  page.on('console', (m) => {
    if (/Maximum recursive updates/i.test(m.text())) recursion.push(m.text())
  })
  await prepare(page)
  await installHeartbeat(page)
  await proxyTradeApi(page)

  // The Liquidity provider dashboard's "Deposit Liquidity" row action pushes the pair's most
  // liquid pool without a query (onAddLiquidityForAsset); for FOLKS/VOTE that is 3720385982. The
  // test account holds neither asset, so its dashboard has no such row: open the same URL.
  await page.goto(POOL_ADD, { waitUntil: 'domcontentloaded' })
  await expect(page.locator('[data-cy="tick-type-wide"]')).toBeVisible({ timeout: 90_000 })
  await expect(page.locator('[data-cy="lp-fee-100000000"]')).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(3000)
  await login(page, AUTH_EMAIL, AUTH_PASSWORD)
  // The production freeze started here, while the form settled after sign-in.
  await page.waitForTimeout(6000)
  await expectResponsive(page, 'opening the pool')

  const steps: [string, () => Promise<void>][] = [
    ['fee 10 %', () => page.locator('[data-cy="lp-fee-100000000"]').click()],
    ['form wide', () => page.locator('[data-cy="tick-type-wide"]').click()],
    ['fee 1 %', () => page.locator('[data-cy="lp-fee-10000000"]').click()],
    ['form normal', () => page.locator('[data-cy="tick-type-normal"]').click()],
    ['chart drag', () => dragOnChart(page, 0.4, 0.55)],
    ['chart wide', () => page.locator('[data-cy="chart-tick-type-wide"]').click()],
    ['fee 10 %', () => page.locator('[data-cy="lp-fee-100000000"]').click()],
    ['chart drag', () => dragOnChart(page, 0.3, 0.6)],
    ['chart normal', () => page.locator('[data-cy="chart-tick-type-normal"]').click()],
    ['fee 1 %', () => page.locator('[data-cy="lp-fee-10000000"]').click()],
    ['form wide', () => page.locator('[data-cy="tick-type-wide"]').click()]
  ]
  for (const [label, step] of steps) {
    await step()
    await expectResponsive(page, label)
  }
  expect(recursion).toEqual([])
})
