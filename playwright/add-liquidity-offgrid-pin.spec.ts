import { test, expect } from '@playwright/test'
import { MAINNET, prepare } from './helpers/app'
import { proxyTradeApi } from './helpers/tradeApiProxy'

/**
 * Freeze regression (#110, anti-freeze rule 3): a pinned range that is not on the current
 * tick grid - here 0.02-0.022 (narrow-tick boundaries) while the grid is wide - made the
 * max-price watcher snap 0.022 to the wide boundary 0.05 and the pin re-assert 0.022, for
 * ever: the tab hung (page.evaluate never returned). In the bin shapes the pin now moves onto
 * the grid with the snap, so the range shown and checked is the range funded.
 */

declare global {
  interface Window {
    Cypress?: object
    __ADD_LIQUIDITY_DEBUG?: {
      state: {
        shape: string
        minPriceTrade: number
        maxPriceTrade: number
        prices: number[]
        distribution: { min: { toNumber(): number }[]; max: { toNumber(): number }[] } | null
      }
      store: { state: { liquidityPriceRange: { min: number; max: number } | null } }
    }
  }
}

test('an off-grid pinned range on wide ticks keeps the tab responsive and lands on the bins', async ({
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
      const d = s.distribution
      return {
        min: s.minPriceTrade,
        max: s.maxPriceTrade,
        fundedMin: d?.min[s.prices[0]!]?.toNumber(),
        fundedMax: d?.max[s.prices[1]!]?.toNumber()
      }
    }),
    new Promise<'hung'>((resolve) => setTimeout(() => resolve('hung'), 10_000))
  ])
  expect(answer, 'the tab froze').not.toBe('hung')
  if (answer === 'hung') return
  // The bin shape funds whole wide bins: the inputs show exactly the funded range (0.022 is
  // not a wide boundary), never one range while another would be funded.
  expect(answer.min).toBe(answer.fundedMin)
  expect(answer.max).toBe(answer.fundedMax)
  expect(answer.max).not.toBe(0.022)
})

// Review (#110): the exact pinned bounds survive a round trip through a bin shape: 'single'
// funds exactly them, the bin shape shows (and funds) the grid bins, 'single' again restores
// the exact bounds from the link.
test('an off-grid pin is exact in single, on the bins in a bin shape, exact again in single', async ({
  page
}) => {
  test.setTimeout(180_000)
  await prepare(page, { bypassAuth: true })
  await page.addInitScript(() => {
    window.Cypress = {}
  })
  await proxyTradeApi(page)
  // A pool link (route low/high pin on the add-liquidity route): 0.14-0.16 is off the wide
  // grid (0.1 / 0.2 boundaries).
  await page.goto(
    `/en/liquidity/${MAINNET}/vote/ALGO/3136517663/add?tick=wide&shape=single&low=0.14&high=0.16`,
    { waitUntil: 'domcontentloaded' }
  )
  const bounds = () =>
    page.evaluate(() => {
      const s = window.__ADD_LIQUIDITY_DEBUG?.state
      if (!s) return { min: NaN, max: NaN, fundedMin: undefined, fundedMax: undefined }
      const d = s.distribution
      return {
        min: s.minPriceTrade,
        max: s.maxPriceTrade,
        fundedMin: d?.min[s.prices[0]!]?.toNumber(),
        fundedMax: d?.max[s.prices[1]!]?.toNumber()
      }
    })
  await expect
    .poll(
      async () => {
        const b = await bounds()
        return [b.min, b.max]
      },
      { timeout: 90_000 }
    )
    .toEqual([0.14, 0.16])

  await page.evaluate(() => {
    window.__ADD_LIQUIDITY_DEBUG!.state.shape = 'focused'
  })
  await expect
    .poll(
      async () => {
        const b = await bounds()
        return b.max !== 0.16 && b.min === b.fundedMin && b.max === b.fundedMax
      },
      { timeout: 15_000 }
    )
    .toBe(true)

  await page.evaluate(() => {
    window.__ADD_LIQUIDITY_DEBUG!.state.shape = 'single'
  })
  await expect
    .poll(
      async () => {
        const b = await bounds()
        return [b.min, b.max]
      },
      { timeout: 15_000 }
    )
    .toEqual([0.14, 0.16])
})

// Review (#110): a pool link outside the grid window (around the current price) was clamped to
// an edge bin near the price in the bin shapes; the window now widens to cover it first.
test('a pool link outside the grid window lands on its own bins, not an edge bin', async ({
  page
}) => {
  test.setTimeout(180_000)
  await prepare(page, { bypassAuth: true })
  await page.addInitScript(() => {
    window.Cypress = {}
  })
  await proxyTradeApi(page)
  // VOTE/ALGO trades around 0.15; 0.05-0.06 is far outside a narrow-tick window there.
  await page.goto(
    `/en/liquidity/${MAINNET}/vote/ALGO/3136517663/add?tick=narrow&shape=focused&low=0.05&high=0.06`,
    { waitUntil: 'domcontentloaded' }
  )
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const s = window.__ADD_LIQUIDITY_DEBUG?.state
          const d = s?.distribution
          if (!s || !d) return 'loading'
          const fundedMin = d.min[s.prices[0]!]?.toNumber()
          const fundedMax = d.max[s.prices[1]!]?.toNumber()
          const consistent = s.minPriceTrade === fundedMin && s.maxPriceTrade === fundedMax
          // narrow bins are ~1 %: the funded range stays at the requested one
          const near =
            Math.abs(s.minPriceTrade - 0.05) / 0.05 < 0.03 &&
            Math.abs(s.maxPriceTrade - 0.06) / 0.06 < 0.03
          return consistent && near ? 'ok' : JSON.stringify([s.minPriceTrade, s.maxPriceTrade])
        }),
      { timeout: 90_000 }
    )
    .toBe('ok')
})

// Review (#110): a range inside one grid bin is placed on THAT bin (low rounds down, high
// rounds up) - rounding each bound to its nearest boundary added a bin it never touches.
test('a range inside one bin is placed on exactly that bin', async ({ page }) => {
  test.setTimeout(180_000)
  await prepare(page, { bypassAuth: true })
  await page.addInitScript(() => {
    window.Cypress = {}
  })
  await proxyTradeApi(page)
  // VOTE/ALGO ~0.15; normal ticks around it: ... 0.14, 0.16 ...
  await page.goto(`/en/liquidity/${MAINNET}/vote/ALGO?tick=normal`, {
    waitUntil: 'domcontentloaded'
  })
  await expect(page.locator('[data-cy="mid-price-summary"]')).toBeVisible({ timeout: 90_000 })
  await page.evaluate(() => {
    window.__ADD_LIQUIDITY_DEBUG!.store.state.liquidityPriceRange = { min: 0.145, max: 0.146 }
  })
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const s = window.__ADD_LIQUIDITY_DEBUG?.state
          return s ? `${s.minPriceTrade}-${s.maxPriceTrade}` : 'loading'
        }),
      { timeout: 30_000 }
    )
    .toBe('0.14-0.16')
})

// Review (#110): a width the user picks replaces a link's range for good - the link's
// low/high leave the URL, so a later fee or shape change does not pin the old range again.
test('picking a tick width drops the link range from the URL', async ({ page }) => {
  test.setTimeout(180_000)
  await prepare(page, { bypassAuth: true })
  await page.addInitScript(() => {
    window.Cypress = {}
  })
  await proxyTradeApi(page)
  await page.goto(
    `/en/liquidity/${MAINNET}/vote/ALGO/3136517663/add?tick=wide&shape=focused&low=0.1&high=0.2`,
    { waitUntil: 'domcontentloaded' }
  )
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const s = window.__ADD_LIQUIDITY_DEBUG?.state
          return s ? `${s.minPriceTrade}-${s.maxPriceTrade}` : 'loading'
        }),
      { timeout: 90_000 }
    )
    .toBe('0.1-0.2')
  await page.locator('[data-cy="tick-type-narrow"]').click()
  await expect
    .poll(() => new URL(page.url()).searchParams.get('low'), { timeout: 15_000 })
    .toBe(null)
  expect(new URL(page.url()).searchParams.get('high')).toBeNull()
  expect(new URL(page.url()).searchParams.get('tick')).toBe('narrow')
})
