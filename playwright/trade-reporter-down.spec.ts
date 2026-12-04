import { test, expect, type Page } from '@playwright/test'
import { login, prepare } from './helpers/app'

/**
 * #108: the DEX must stay usable when the AVMTradeReporter trade API is unavailable.
 * The reporter (api.<network>.scan.biatec.io - REST and the SignalR hub) is blocked in four
 * ways a real outage looks like: hanging (no answer at all), connection refused, 503, and a
 * warming-up reporter answering 200 with nothing. Everything else (algod, Biatec / Folks
 * Router) stays real, read-only mainnet. Nothing is ever signed or sent.
 */

type OutageMode = 'hang' | 'refused' | '503' | 'empty'

const REPORTER = /\/\/api\.(algorand|testnet)\.scan\.biatec\.io\//

async function breakReporter(page: Page, mode: OutageMode): Promise<void> {
  await page.route(REPORTER, async (route) => {
    if (mode === 'refused') return route.abort('connectionrefused')
    if (mode === '503') return route.fulfill({ status: 503, body: 'down' })
    if (mode === 'empty') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: '[]'
      })
    }
    // hang: never answer (the request stays pending until the page closes)
  })
}

for (const mode of ['hang', 'refused', '503', 'empty'] as const) {
  test.describe(`trade reporter ${mode}`, () => {
    test.beforeEach(async ({ page }) => {
      await prepare(page, { bypassAuth: true })
      await breakReporter(page, mode)
    })

    test('the trade page shows the pair and fills the market depth', async ({ page }) => {
      test.setTimeout(180_000)
      await page.goto('/en/trade/mainnet-v1.0/ALGO/USD', { waitUntil: 'domcontentloaded' })
      // The header follows the route even while the pair list is still loading (it used to
      // show the store's initial EUR/USD pair for as long as the reporter hung).
      await expect(page.locator('[data-cy="pair-select"]')).toContainText(/Algo\s*\/\s*USD/i, {
        timeout: 30_000
      })
      await expect(page.locator('[data-cy="depth-offer"]').first()).toBeVisible({
        timeout: 120_000
      })
      await expect(page.locator('[data-cy="depth-bid"]').first()).toBeVisible({
        timeout: 120_000
      })
    })

    test('the liquidity page lists the pair pools from the chain', async ({ page }) => {
      test.setTimeout(180_000)
      await page.goto('/en/liquidity/mainnet-v1.0/ALGO/USD', { waitUntil: 'domcontentloaded' })
      // An APP ID cell of a pool row (the pools table renders one row per pool).
      await expect(page.getByText(/^37257762\d\d$/).first()).toBeVisible({ timeout: 120_000 })
    })

    test('Explore Assets lists the pooled assets from the chain', async ({ page }) => {
      test.setTimeout(240_000)
      await page.goto('/en/explore-assets', { waitUntil: 'domcontentloaded' })
      await expect(page.locator('[data-cy^="asset-add-"]').first()).toBeVisible({
        timeout: 150_000
      })
      // The degraded-data banner tells the user the numbers come from the chain.
      await expect(page.getByText(/temporarily unavailable/i).first()).toBeVisible()
    })
  })
}

test('a signed-in user can build a market order while the reporter hangs', async ({ page }) => {
  test.setTimeout(300_000)
  // Throwaway ARC-76 account (unfunded, see auth-login.spec.ts) - the order is built and
  // the password prompt appears, which is as far as the test goes: nothing is signed.
  const email = process.env.AUTH_TEST_EMAIL ?? 'testtesttest@biatec.io'
  const password = process.env.AUTH_TEST_PASSWORD ?? 'testtesttest@biatec.io'
  await prepare(page)
  await breakReporter(page, 'hang')
  await page.goto('/en/trade/mainnet-v1.0/ALGO/USD', { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => !!window.__authStore, undefined, { timeout: 60_000 })
  await login(page, email, password)

  await expect(page.locator('[data-cy="depth-offer"]').first()).toBeVisible({ timeout: 120_000 })
  await expect(page.locator('[data-cy="market-order-authenticate-buy"]')).toHaveCount(0)
  const quantity = page.locator('#quantity-bid')
  await quantity.fill('1')
  await quantity.press('Tab')
  await page.getByRole('button', { name: /^buy/i }).first().click()

  // Building the order needs only the routers and algod: the ARC-76 password prompt opens.
  const signDialog = page.getByTestId('aa-sign-dialog')
  await expect(signDialog).toBeVisible({ timeout: 120_000 })
  await page.keyboard.press('Escape')
})

test('the trader dashboard shows the portfolio while the reporter hangs', async ({ page }) => {
  test.setTimeout(240_000)
  const email = process.env.AUTH_TEST_EMAIL ?? 'testtesttest@biatec.io'
  const password = process.env.AUTH_TEST_PASSWORD ?? 'testtesttest@biatec.io'
  await prepare(page)
  await breakReporter(page, 'hang')
  await page.goto('/en/trader', { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => !!window.__authStore, undefined, { timeout: 60_000 })
  await login(page, email, password)

  // Balances come from algod; without USD prices the dashboard says why instead of
  // staying on its skeleton (the load used to wait for the reporter forever).
  await expect(page.locator('[data-cy="trader-valuations-unavailable"]')).toBeVisible({
    timeout: 90_000
  })
  await expect(page.getByRole('cell', { name: /algo/i }).first()).toBeVisible()
})
