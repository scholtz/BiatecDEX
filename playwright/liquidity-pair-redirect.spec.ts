import { test, expect, type Page } from '@playwright/test'
import { MAINNET, prepare, switchNetwork, TESTNET } from './helpers/app'

/**
 * Regression test for the CODE_HANG freeze on the liquidity pages.
 *
 * Both tAlgo (testnet native) and testnet USDC are flagged isCurrency in the
 * asset catalog. AssetsService.selectPrimaryAsset() used to answer
 * `invert: true` for BOTH orderings of such a pair (and for pairs where
 * neither side matched any priority rule). The asset-pair ordering guard in
 * src/router/index.ts redirects whenever `invert` is true, so opening
 * /liquidity/testnet-v1.0/USDC/tAlgo swapped the pair back and forth forever —
 * an infinite redirect loop that froze the tab (browser CODE_HANG).
 *
 * These tests only need the router guard, not a wallet or on-chain data, so
 * they run without credentials.
 */

const PAIRS: Array<{ name: string; asset: string; currency: string }> = [
  // The exact pair from the bug report (LP dashboard "+" on USDC with tAlgo selected).
  { name: 'USDC/tAlgo (both isCurrency)', asset: 'USDC', currency: 'tAlgo' },
  { name: 'tAlgo/USDC (opposite order)', asset: 'tAlgo', currency: 'USDC' },
  // Two codes unknown to the catalog used to hit the invert:true fallback both ways.
  { name: 'unknown/unknown fallback', asset: 'zzz1', currency: 'zzz2' }
]

test.describe('liquidity pair ordering guard does not redirect forever', () => {
  for (const pair of PAIRS) {
    test(`settles on /liquidity/${pair.asset}/${pair.currency} — ${pair.name}`, async ({
      page
    }) => {
      await prepare(page, { bypassAuth: true, skipPriceFetch: true })

      // Count SPA navigations: vue-router drives history.pushState/replaceState,
      // so a redirect loop shows up as an unbounded call count.
      await page.addInitScript(() => {
        window.__navCount = 0
        for (const fn of ['pushState', 'replaceState'] as const) {
          const original = history[fn].bind(history)
          history[fn] = ((...args: Parameters<History['pushState']>) => {
            window.__navCount = (window.__navCount ?? 0) + 1
            return original(...args)
          }) as History['pushState']
        }
      })

      await page.goto(`/en/liquidity/${TESTNET}/${pair.asset}/${pair.currency}`, {
        waitUntil: 'domcontentloaded'
      })

      // Give the router time to run its guards (and to loop, if it is broken).
      // With the bug present the tab busy-loops here and the evaluate below
      // never resolves — the test then fails by timeout, which is the hang.
      await page.waitForTimeout(4000)

      const navCount = await page.evaluate(() => window.__navCount ?? 0)
      expect(navCount, `router performed ${navCount} history updates — redirect loop`).toBeLessThan(
        10
      )

      // The navigation must have settled on a liquidity URL for the same pair
      // (possibly with asset/currency swapped once by the ordering guard).
      // Path only: the page records its tick width / LP fee as ?tick=&lpFee= query params.
      const url = new URL(page.url()).pathname
      expect(url).toMatch(/\/en\/liquidity\/testnet-v1\.0\//)
      const tail = url.split(`/liquidity/${TESTNET}/`)[1] ?? ''
      const [first, second] = tail.split('/')
      expect(
        [pair.asset.toLowerCase(), pair.currency.toLowerCase()].sort(),
        'pair codes must survive the redirect'
      ).toEqual([first, second].map((s) => decodeURIComponent(s ?? '').toLowerCase()).sort())
    })
  }
})

test.describe('shared tick/fee route params survive routing', () => {
  test('?tick=&lpFee= is kept across the pair-ordering redirect and the URL settles', async ({
    page
  }) => {
    await prepare(page, { bypassAuth: true, skipPriceFetch: true })
    await page.addInitScript(() => {
      window.__navCount = 0
      for (const fn of ['pushState', 'replaceState'] as const) {
        const original = history[fn].bind(history)
        history[fn] = ((...args: Parameters<History['pushState']>) => {
          window.__navCount = (window.__navCount ?? 0) + 1
          return original(...args)
        }) as History['pushState']
      }
    })

    // USDC/tAlgo is re-ordered to tAlgo/USDC by the guard; the settings must ride along.
    await page.goto(`/en/liquidity/${TESTNET}/USDC/tAlgo?tick=wide&lpFee=2000000`, {
      waitUntil: 'domcontentloaded'
    })
    await page.waitForTimeout(5000)

    const url = new URL(page.url())
    expect(url.pathname.toLowerCase()).toContain(`/liquidity/${TESTNET}/talgo/usdc`)
    expect(url.searchParams.get('tick'), page.url()).toBe('wide')
    expect(url.searchParams.get('lpFee')).toBe('2000000')

    // tick/lpFee are two-way synced with the store: a broken sync would ping-pong here.
    const navCount = await page.evaluate(() => window.__navCount ?? 0)
    expect(navCount, `router performed ${navCount} history updates - sync loop`).toBeLessThan(10)
  })
})

test.describe('canonical pair orientation', () => {
  test('USDC/tAlgo redirects to tAlgo/USDC (stablecoin is the quote currency)', async ({
    page
  }) => {
    await prepare(page, { bypassAuth: true, skipPriceFetch: true })
    await page.goto(`/en/liquidity/${TESTNET}/USDC/tAlgo`, { waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(3000)
    // The ordering guard lowercases the codes when it swaps them.
    expect(page.url().toLowerCase()).toContain(`/en/liquidity/${TESTNET}/talgo/usdc`)
  })
})

test.describe('a dismissed auth prompt does not wall off other pages', () => {
  test('forceAuth opened from Trade is cleared once the user navigates to Explore', async ({
    page
  }) => {
    // Regression for the router.afterEach guard added alongside letting Trade/
    // Explore/Liquidity render for unauthenticated visitors: store.state.forceAuth
    // is a single global flag that "Authenticate" CTAs set to surface the sign-in
    // wall on demand, and used to only ever be cleared on logout. If a visitor
    // opened that wall (e.g. from the Buy button) and then navigated away instead
    // of completing auth, the flag stayed stuck on and would wall off every other
    // auth-optional page they browsed to next.
    await prepare(page, { skipPriceFetch: true })

    await page.addInitScript(() => {
      window.__navCount = 0
      for (const fn of ['pushState', 'replaceState'] as const) {
        const original = history[fn].bind(history)
        history[fn] = ((...args: Parameters<History['pushState']>) => {
          window.__navCount = (window.__navCount ?? 0) + 1
          return original(...args)
        }) as History['pushState']
      }
    })

    await page.goto('/en/trade', { waitUntil: 'domcontentloaded' })

    // Trade is auth-optional: only the Buy/Sell CTA prompts for auth, not the page.
    const authenticateCta = page.getByRole('button', { name: /authenticate first/i })
    await expect(authenticateCta).toBeVisible({ timeout: 15_000 })
    await authenticateCta.click()

    // Clicking it opens the sign-in wall (store.state.forceAuth = true).
    await expect(page.locator('#e')).toBeVisible({ timeout: 15_000 })

    // The wall replaces the whole page (including the header), so there is no
    // in-page link left to click - drive the SPA navigation directly through
    // the app's own router instance instead, the same way clicking a header
    // link would.
    await page.evaluate(() => {
      // window.__app (main.ts) is the Vue app instance; $router is vue-router's
      // own global property, both untyped here since this suite doesn't share
      // the app's Vue/router type declarations (see the file-level comment on
      // Window in helpers/app.ts for the same pattern).
      interface AppWithRouter {
        config: { globalProperties: { $router: { push: (path: string) => void } } }
      }
      const app = (window as unknown as { __app: AppWithRouter }).__app
      app.config.globalProperties.$router.push('/en/explore-assets')
    })
    await expect(page).toHaveURL(/\/en\/explore-assets/, { timeout: 15_000 })

    // The stale forceAuth flag must not wall off this unrelated, auth-optional page.
    await expect(page.locator('#e')).toHaveCount(0)

    const navCount = await page.evaluate(() => window.__navCount ?? 0)
    expect(navCount, `router performed ${navCount} history updates — redirect loop`).toBeLessThan(
      10
    )
  })
})

test.describe('routed network is applied and the pair resolves on testnet', () => {
  test('direct testnet liquidity URL switches the app to testnet and resolves both assets', async ({
    page
  }) => {
    await prepare(page, { bypassAuth: true, skipPriceFetch: true })
    await page.goto(`/en/liquidity/${TESTNET}/tAlgo/USDC`, { waitUntil: 'domcontentloaded' })

    // setChain exposes the active chain for E2E — the routed network must win
    // over any default (App.vue used to force use-wallet back to mainnet).
    await page.waitForFunction((env) => window.__BIATEC_ENV === env, TESTNET, { timeout: 30_000 })

    // tAlgo/USDC is canonical (USDC is a USD stablecoin and ranks as the quote
    // currency, like USD on mainnet) — the ordering guard must not rewrite it.
    await page.waitForTimeout(3000)
    expect(page.url()).toContain(`/en/liquidity/${TESTNET}/tAlgo/USDC`)

    // Regression: 'tAlgo'/'USDC' used to be unresolvable by code (registry-key
    // only lookup), surfacing an "Asset A not found" error toast.
    await expect(page.locator('.p-toast-message', { hasText: /asset a not found/i })).toHaveCount(0)
  })

  test('settings menu marks the active network with a checkmark', async ({ page }) => {
    await prepare(page, { bypassAuth: true, skipPriceFetch: true })
    await page.goto(`/en/liquidity/${TESTNET}/USDC/tAlgo`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction((env) => window.__BIATEC_ENV === env, TESTNET, { timeout: 30_000 })

    await page.locator('[data-cy="settings-button"]').click()
    const testnetItem = page.getByRole('menuitem', { name: 'Testnet', exact: true })
    await expect(testnetItem).toBeVisible()
    await expect(testnetItem.locator('.pi-check')).toBeVisible()
    // Non-active networks must not carry the checkmark.
    const mainnetItem = page.getByRole('menuitem', { name: 'Algorand', exact: true })
    await expect(mainnetItem.locator('.pi-check')).toHaveCount(0)
  })
})

/**
 * #108: an asset registered while the trade reporter was down carries decimalsUnknown
 * (decimals stored as 0). Opening its pair resolves it on algod, the corrected entry is
 * pushed into the store pair (setPairIfChanged now compares decimals; useRouteParams
 * watches the registry) - and the page must still settle, not ping-pong between the
 * placeholder and the corrected asset.
 */
test.describe('a decimals placeholder is corrected without a navigation loop', () => {
  test('goBTC placeholder on mainnet resolves to 8 decimals and the page settles', async ({
    page
  }) => {
    test.setTimeout(120_000)
    await prepare(page, { bypassAuth: true, skipPriceFetch: true })
    await page.addInitScript(() => {
      // AddLiquidity's debug handle (window.__ADD_LIQUIDITY_DEBUG) exposes the store.
      // `unknown` cast: the test-only window.Cypress flag has no type declaration.
      ;(window as unknown as { Cypress: object }).Cypress = {}
      window.localStorage.setItem('biatec.customAssets.version', '2')
      window.localStorage.setItem(
        'biatec.customAssets',
        JSON.stringify({
          'asa386192725@mainnet-v1.0': {
            assetId: 386192725,
            name: 'Asset #386192725',
            symbol: 'asa386192725',
            code: 'asa386192725',
            decimals: 0,
            decimalsUnknown: true,
            isCurrency: false,
            isAsa: true,
            isArc200: false,
            quotes: [1, 10, 100, 1000],
            network: 'mainnet-v1.0',
            precision: 1
          }
        })
      )
      window.__navCount = 0
      for (const fn of ['pushState', 'replaceState'] as const) {
        const original = history[fn].bind(history)
        history[fn] = ((...args: Parameters<History['pushState']>) => {
          window.__navCount = (window.__navCount ?? 0) + 1
          return original(...args)
        }) as History['pushState']
      }
    })

    await page.goto('/en/liquidity/mainnet-v1.0/asa386192725/ALGO', {
      waitUntil: 'domcontentloaded'
    })

    // The pair asset ends up with goBTC's real 8 decimals, no longer flagged.
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            // `unknown` cast: the debug handle is an untyped test-only window global.
            const debug = (
              window as unknown as {
                __ADD_LIQUIDITY_DEBUG?: {
                  store: {
                    state: { pair: { asset: { decimals: number; decimalsUnknown?: boolean } } }
                  }
                }
              }
            ).__ADD_LIQUIDITY_DEBUG
            const asset = debug?.store.state.pair.asset
            return asset ? `${asset.decimals}:${asset.decimalsUnknown === true}` : 'none'
          }),
        { timeout: 60_000 }
      )
      .toBe('8:false')

    await page.waitForTimeout(4000)
    const navCount = await page.evaluate(() => window.__navCount ?? 0)
    expect(navCount, `router performed ${navCount} history updates — loop`).toBeLessThan(10)
  })
})

// Anti-freeze rule 5 (#110): routes the outage follow-ups touched settle.
test.describe('#110 routes settle without a redirect loop', () => {
  const countNavigations = async (page: Page) => {
    await page.addInitScript(() => {
      window.__navCount = 0
      for (const fn of ['pushState', 'replaceState'] as const) {
        const original = history[fn].bind(history)
        history[fn] = ((...args: Parameters<History['pushState']>) => {
          window.__navCount = (window.__navCount ?? 0) + 1
          return original(...args)
        }) as History['pushState']
      }
    })
  }
  const expectSettled = async (page: Page) => {
    // The page's own one-off query writes (lpFee, then the default tick width once the pool
    // stats or their timeout resolve it) can land late on a busy run; a loop never stops.
    // Settled = 3 s without a history update, reached within 30 s, with a bounded total.
    const count = () => page.evaluate(() => window.__navCount ?? 0)
    const deadline = Date.now() + 30_000
    let last = await count()
    let quietSince = Date.now()
    while (Date.now() - quietSince < 3000) {
      expect(Date.now(), 'history kept changing for 30 s - redirect loop').toBeLessThan(deadline)
      await page.waitForTimeout(500)
      const now = await count()
      if (now !== last) {
        last = now
        quietSince = Date.now()
      }
    }
    expect(last, `router performed ${last} history updates`).toBeLessThan(15)
  }

  test('an alias code (USDC on mainnet) settles', async ({ page }) => {
    await prepare(page, { bypassAuth: true, skipPriceFetch: true })
    await countNavigations(page)
    await page.goto(`/en/liquidity/${MAINNET}/asa971384592/USDC`, {
      waitUntil: 'domcontentloaded'
    })
    await expectSettled(page)
  })

  test('an alias and the code of one asset (USDC/USD) settle', async ({ page }) => {
    await prepare(page, { bypassAuth: true, skipPriceFetch: true })
    await countNavigations(page)
    await page.goto(`/en/liquidity/${MAINNET}/USDC/USD`, { waitUntil: 'domcontentloaded' })
    await expectSettled(page)
    // The URL is put back on the pair the page shows (two different assets).
    const match = /\/liquidity\/mainnet-v1\.0\/([^/?]+)\/([^/?]+)/.exec(page.url())
    expect(match, page.url()).not.toBeNull()
    expect(`${match![1]}/${match![2]}`).not.toBe('USDC/USD')
  })

  test('a network switch from a pool page settles', async ({ page }) => {
    test.setTimeout(120_000)
    await prepare(page, { bypassAuth: true, skipPriceFetch: true })
    await countNavigations(page)
    await page.goto(`/en/liquidity/${MAINNET}/vote/ALGO/3136517663/add`, {
      waitUntil: 'domcontentloaded'
    })
    await page.waitForTimeout(3000)
    await switchNetwork(page, 'Testnet', TESTNET)
    await expectSettled(page)
    // The new network's pair page, with two different assets (the stale pool route's
    // ALGO/ALGO resolved on testnet made tAlgo/tAlgo).
    const match = /\/liquidity\/testnet-v1\.0\/([^/?]+)\/([^/?]+)/.exec(page.url())
    expect(match, page.url()).not.toBeNull()
    expect(match![1]!.toLowerCase()).not.toBe(match![2]!.toLowerCase())
  })

  test('a network switch from a pool swap page lands on the trading screen', async ({ page }) => {
    test.setTimeout(120_000)
    await prepare(page, { bypassAuth: true, skipPriceFetch: true })
    await countNavigations(page)
    await page.goto(`/en/swap/${MAINNET}/3136517663`, { waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(3000)
    await switchNetwork(page, 'Testnet', TESTNET)
    await expectSettled(page)
    expect(page.url()).toContain(`/trade/${TESTNET}/`)
  })

  test('a switch from a pair whose codes do not exist on the target network settles', async ({
    page
  }) => {
    test.setTimeout(120_000)
    await prepare(page, { bypassAuth: true, skipPriceFetch: true })
    await countNavigations(page)
    await page.goto(`/en/liquidity/${MAINNET}/vote/ALGO`, { waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(3000)
    await switchNetwork(page, 'Testnet', TESTNET)
    await expectSettled(page)
    expect(page.url()).not.toContain('/vote/')
  })

  test('a network switch from a pair page drops the price range', async ({ page }) => {
    test.setTimeout(120_000)
    await prepare(page, { bypassAuth: true, skipPriceFetch: true })
    await countNavigations(page)
    await page.goto(`/en/liquidity/${MAINNET}/vote/ALGO?tick=wide&low=0.001&high=0.002`, {
      waitUntil: 'domcontentloaded'
    })
    await page.waitForTimeout(3000)
    await switchNetwork(page, 'Testnet', TESTNET)
    await expectSettled(page)
    const url = new URL(page.url())
    expect(url.pathname).toContain(`/liquidity/${TESTNET}/`)
    // The range is the previous pair's, of the previous chain: a later fee or shape write
    // would otherwise pin it on the new pair.
    expect(url.searchParams.get('low'), page.url()).toBeNull()
    expect(url.searchParams.get('high'), page.url()).toBeNull()
  })
})
