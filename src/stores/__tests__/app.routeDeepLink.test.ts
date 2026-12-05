import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const routeParams: Record<string, string> = {}
vi.mock('primevue/config', () => ({ usePrimeVue: vi.fn() }))
vi.mock('vue-router', () => ({ useRoute: () => ({ params: routeParams }) }))
vi.mock('algorand-authentication-component-vue', () => ({
  useAVMAuthentication: () => ({ authStore: {} })
}))
vi.mock('@/service/signalrService', () => ({
  signalrService: { setNetwork: vi.fn() }
}))

describe('setChain applies the route of the chain it sets (#110)', () => {
  beforeEach(() => {
    const data = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
      clear: () => data.clear()
    })
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  })
  afterEach(() => {
    for (const key of Object.keys(routeParams)) delete routeParams[key]
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  // A deep link to an asa<id> pair of another network: setChain(route network) must take
  // the route's codes, not write an unrelated default pair first.
  it('keeps an asa<id> route code when the route belongs to the new chain', async () => {
    const { AssetsService } = await import('@/service/AssetsService')
    AssetsService.ensureCustomAsset({ assetId: 123, network: 'testnet-v1.0', decimals: 6 })
    const { useAppStore } = await import('@/stores/app')
    setActivePinia(createPinia())
    const store = useAppStore()
    Object.assign(routeParams, {
      network: 'testnet-v1.0',
      assetCode: 'asa123',
      currencyCode: 'USDC'
    })
    store.setChain('testnet-v1.0')
    expect(store.state.assetCode).toBe('asa123')
    expect(store.state.currencyCode).toBe('USDC')
    expect(Number(store.state.pair.asset.assetId)).toBe(123)
    expect(store.state.pair.currency.code).toBe('USDC')
  })

  // An alias and the code it names (mainnet USDC -> USD): no pair, never codes USD/USD.
  it('a route naming one asset twice leaves two different assets', async () => {
    const { useAppStore } = await import('@/stores/app')
    setActivePinia(createPinia())
    const store = useAppStore()
    Object.assign(routeParams, { network: 'mainnet-v1.0', assetCode: 'USDC', currencyCode: 'USD' })
    store.setChain('testnet-v1.0')
    store.setChain('mainnet-v1.0')
    expect(store.state.assetCode).not.toBe(store.state.currencyCode)
    expect(store.state.pair.asset.assetId).not.toBe(store.state.pair.currency.assetId)
    expect(store.state.pair.asset.code).toBe(store.state.assetCode)
    expect(store.state.pair.currency.code).toBe(store.state.currencyCode)
  })

  // A kept code equal to the side the route resolved (kept ALGO, route currency ALGO with
  // an unregistered asset) must not make ALGO/ALGO.
  it('a kept code never duplicates the side the route resolved', async () => {
    const { useAppStore } = await import('@/stores/app')
    setActivePinia(createPinia())
    const store = useAppStore()
    for (const key of Object.keys(routeParams)) delete routeParams[key]
    store.state.assetCode = 'ALGO'
    store.state.currencyCode = 'USD'
    Object.assign(routeParams, {
      network: 'mainnet-v1.0',
      assetCode: 'asa999999999',
      currencyCode: 'ALGO'
    })
    store.setChain('mainnet-v1.0')
    // Never ALGO/ALGO; ALGO stays one side, and the codes describe the pair in the store
    // (canonical order - the unresolved route side is left to useRouteParams).
    expect(store.state.assetCode).not.toBe(store.state.currencyCode)
    expect([store.state.assetCode, store.state.currencyCode]).toContain('ALGO')
    expect(store.state.pair.asset.assetId).not.toBe(store.state.pair.currency.assetId)
    expect(store.state.pair.asset.code).toBe(store.state.assetCode)
    expect(store.state.pair.currency.code).toBe(store.state.currencyCode)
  })

  // A route side not registered yet (sign-in re-running setChain on the active network):
  // the pair already selected on this chain is not swapped for a kept code or a default.
  it('keeps the pair of this chain while a route side is not registered yet', async () => {
    const { useAppStore } = await import('@/stores/app')
    setActivePinia(createPinia())
    const store = useAppStore()
    const before = store.state.pair
    const codes = [store.state.assetCode, store.state.currencyCode]
    Object.assign(routeParams, {
      network: 'mainnet-v1.0',
      assetCode: 'asa999999998',
      currencyCode: 'ALGO'
    })
    store.setChain('mainnet-v1.0')
    expect(store.state.pair).toBe(before)
    expect([store.state.assetCode, store.state.currencyCode]).toEqual(codes)
  })

  // A deep link of another chain with one side not registered yet: the rebuilt pair is the
  // network's own (kept codes / defaults), never the route's one side with a default.
  it('never builds half a route pair while the other side is pending', async () => {
    const { useAppStore } = await import('@/stores/app')
    setActivePinia(createPinia())
    const store = useAppStore()
    Object.assign(routeParams, {
      network: 'testnet-v1.0',
      assetCode: 'asa999999997',
      currencyCode: 'USDC'
    })
    store.setChain('testnet-v1.0')
    expect(store.state.pair.asset.network).toBe('testnet-v1.0')
    expect(store.state.pair.currency.network).toBe('testnet-v1.0')
    const withDefaults = [store.state.pair.asset.code, store.state.pair.currency.code]
    for (const key of Object.keys(routeParams)) delete routeParams[key]
    setActivePinia(createPinia())
    const plain = useAppStore()
    plain.setChain('testnet-v1.0')
    expect(withDefaults).toEqual([plain.state.pair.asset.code, plain.state.pair.currency.code])
  })
})
