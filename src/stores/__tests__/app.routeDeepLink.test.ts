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
})
