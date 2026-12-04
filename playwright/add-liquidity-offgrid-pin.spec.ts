import { test, expect } from '@playwright/test'
import { MAINNET, prepare } from './helpers/app'
import { proxyTradeApi } from './helpers/tradeApiProxy'

/**
 * Freeze regression (#110, anti-freeze rule 3): a pinned range that is not on the current
 * tick grid - here 0.02-0.022 (narrow-tick boundaries) while the grid is wide - made the
 * max-price watcher snap 0.022 to the wide boundary 0.05 and the pin re-assert 0.022, for
 * ever: the tab hung (page.evaluate never returned). The pin is exact by design, so the snap
 * must yield to it.
 */

declare global {
  interface Window {
    Cypress?: object
    __ADD_LIQUIDITY_DEBUG?: {
      state: { minPriceTrade: number; maxPriceTrade: number }
      store: { state: { liquidityPriceRange: { min: number; max: number } | null } }
    }
  }
}

test('an off-grid pinned range on wide ticks keeps the tab responsive and exact', async ({
  page
}) => {
  test.setTimeout(180_000)
  await prepare(page, { bypassAuth: true })
  await page.addInitScript(() => {
    window.Cypress = {}
  })
  await proxyTradeApi(page)
  await page.goto(`/en/liquidity/${MAINNET}/vote/GD?tick=wide`, { waitUntil: 'domcontentloaded' })
  await expect(page.locator('[data-cy="mid-price-summary"]')).toBeVisible({ timeout: 90_000 })

  // A manual price above the range, as in the original report.
  await page.locator('[data-cy="edit-mid-price"]').click()
  const input = page.locator('[data-cy="mid-price-input"] input')
  await input.fill('0.024')
  await input.press('Tab')
  await page.locator('[data-cy="mid-price-apply"]').click()
  await expect(page.locator('[data-cy="mid-price-summary"]')).toBeVisible()

  // Not awaited: with the bug the page never answers again.
  void page
    .evaluate(() => {
      window.__ADD_LIQUIDITY_DEBUG!.store.state.liquidityPriceRange = { min: 0.02, max: 0.022 }
    })
    .catch(() => undefined)
  await page.waitForTimeout(5000)

  const answer = await Promise.race([
    page.evaluate(() => {
      const s = window.__ADD_LIQUIDITY_DEBUG!.state
      return { min: s.minPriceTrade, max: s.maxPriceTrade }
    }),
    new Promise<'hung'>((resolve) => setTimeout(() => resolve('hung'), 10_000))
  ])
  expect(answer, 'the tab froze').not.toBe('hung')
  // The pin wins: exactly the published bounds, not snapped to the wide grid.
  expect(answer).toEqual({ min: 0.02, max: 0.022 })
})
