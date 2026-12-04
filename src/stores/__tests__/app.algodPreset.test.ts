import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('primevue/config', () => ({ usePrimeVue: vi.fn() }))
vi.mock('vue-router', () => ({ useRoute: vi.fn() }))
vi.mock('algorand-authentication-component-vue', () => ({
  useAVMAuthentication: () => ({ authStore: {} })
}))
vi.mock('@/service/signalrService', () => ({
  signalrService: { setNetwork: vi.fn() }
}))

const loadStore = async () => {
  const mod = await import('@/stores/app')
  setActivePinia(createPinia())
  return mod
}

describe('algod presets and Localnet (#110)', () => {
  beforeEach(() => {
    const data = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
      clear: () => data.clear()
    })
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  // setChain left the previous network's algod in place for Localnet, so every on-chain
  // call (and the asset params filed under dockernet) went to another chain.
  it('setChain configures the Localnet algod', { timeout: 30_000 }, async () => {
    const { useAppStore } = await loadStore()
    const store = useAppStore()
    store.setChain('dockernet-v1')
    expect(store.state.env).toBe('dockernet-v1')
    expect(store.state.algodHost).toBe('http://localhost')
    expect(store.state.algodPort).toBe(4001)
  })

  // The Settings presets used to point algod at another chain without changing the network.
  it('the mainnet preset switches the network together with the node', async () => {
    const { useAppStore, applyAlgodPreset } = await loadStore()
    const store = useAppStore()
    store.setChain('testnet-v1.0')
    applyAlgodPreset('mainnet')
    expect(store.state.env).toBe('mainnet-v1.0')
    expect(store.state.algodHost).toBe('https://mainnet-api.algonode.cloud')
  })

  // Review: the localnet preset did nothing when already on Localnet.
  it('the localnet preset restores the localhost node also when already on Localnet', async () => {
    const { useAppStore, applyAlgodPreset } = await loadStore()
    const store = useAppStore()
    store.setChain('dockernet-v1')
    store.state.algodHost = 'http://10.0.0.5'
    applyAlgodPreset('localnet')
    expect(store.state.algodHost).toBe('http://localhost')
    expect(store.state.algodPort).toBe(4001)
  })

  // Review: App.vue calls setChain(env) on every sign-in / sign-out - a custom node of the
  // current network must survive that.
  it('setChain for the current network keeps a custom node', async () => {
    const { useAppStore } = await loadStore()
    const store = useAppStore()
    store.setChain('dockernet-v1')
    store.state.algodHost = 'http://10.0.0.5'
    store.setChain('dockernet-v1')
    expect(store.state.algodHost).toBe('http://10.0.0.5')
    store.setChain('mainnet-v1.0')
    expect(store.state.algodHost).toBe('https://algorand-algod-public.de-4.biatec.io')
  })

  // Review: the preset changed only the host fields; the Biatec clients built from
  // state.algorand stayed on the network's default node.
  it('a preset rebuilds the clients on the preset node', async () => {
    const { useAppStore, applyAlgodPreset } = await loadStore()
    const { AlgorandClient } = await import('@algorandfoundation/algokit-utils')
    const store = useAppStore()
    store.setChain('testnet-v1.0')
    const fromConfig = vi.spyOn(AlgorandClient, 'fromConfig')
    applyAlgodPreset('mainnet')
    const last = fromConfig.mock.calls.at(-1)?.[0]
    expect(last?.algodConfig?.server).toBe('https://mainnet-api.algonode.cloud')
  })

  // Review (pre-existing): every setChain registered one more lastRoundOffset watcher.
  it('setChain does not add a watcher per call', async () => {
    const { useAppStore } = await loadStore()
    const store = useAppStore()
    store.setChain('testnet-v1.0')
    const setWindow = vi.fn()
    for (let i = 0; i < 5; i++) store.setChain('testnet-v1.0')
    if (store.state.algorand) store.state.algorand.setDefaultValidityWindow = setWindow
    store.state.lastRoundOffset = (store.state.lastRoundOffset ?? 100) + 1
    await new Promise((r) => setTimeout(r, 0))
    expect(setWindow.mock.calls.length).toBeLessThanOrEqual(1)
  })

  // Review: presets (and every sign-in, through App.vue) reset the selected pair codes.
  it('setChain keeps pair codes that exist on the network', async () => {
    const { useAppStore, applyAlgodPreset } = await loadStore()
    const store = useAppStore()
    store.setChain('mainnet-v1.0')
    store.state.assetCode = 'GLD'
    store.state.currencyCode = 'USD'
    store.setChain('mainnet-v1.0')
    applyAlgodPreset('mainnet')
    expect([store.state.assetCode, store.state.currencyCode]).toEqual(['GLD', 'USD'])
  })

  // Review: Localnet kept the previous network's contract clients (and app ids).
  it('Localnet clears the previous network contract clients', async () => {
    const { useAppStore } = await loadStore()
    const store = useAppStore()
    store.setChain('mainnet-v1.0')
    expect(store.state.clientPP).toBeDefined()
    store.setChain('dockernet-v1')
    expect(store.state.clientPP).toBeUndefined()
    expect(store.state.clientConfig).toBeUndefined()
    expect(store.state.clientIdentity).toBeUndefined()
  })

  it('the default codes match the default pair', async () => {
    const { useAppStore } = await loadStore()
    const store = useAppStore()
    expect(store.state.assetCode).toBe(store.state.pair.asset.code)
    expect(store.state.currencyCode).toBe(store.state.pair.currency.code)
  })

  it('a code of another network is not kept on a network switch', async () => {
    const { useAppStore } = await loadStore()
    const { AssetsService } = await import('@/service/AssetsService')
    AssetsService.ensureCustomAssets([{ assetId: 930001, network: 'mainnet-v1.0', decimals: 6 }])
    const store = useAppStore()
    store.setChain('mainnet-v1.0')
    store.state.assetCode = 'asa930001'
    store.setChain('testnet-v1.0')
    expect(store.state.assetCode).not.toBe('asa930001')
  })

  it('reset restores the defaults without sharing them with the live state', async () => {
    const { useAppStore, resetConfiguration } = await loadStore()
    const store = useAppStore()
    resetConfiguration()
    const defaultAssetCode = store.state.pair.asset.code
    store.state.pair.asset = { ...store.state.pair.asset, code: 'mutated' }
    resetConfiguration()
    expect(store.state.pair.asset.code).toBe(defaultAssetCode)
  })

  // Review: a kept currency could also be picked as the default asset (tAlgo/tAlgo).
  it('a network switch never puts the same asset on both sides', async () => {
    const { useAppStore } = await loadStore()
    const store = useAppStore()
    store.setChain('mainnet-v1.0')
    store.state.assetCode = 'vote'
    store.state.currencyCode = 'ALGO'
    store.setChain('testnet-v1.0')
    expect(store.state.assetCode).not.toBe(store.state.currencyCode)
  })

  // Review: after a preset switched the network the pair still held the old network's assets.
  it('the pair follows a preset network switch', async () => {
    const { useAppStore, applyAlgodPreset } = await loadStore()
    const store = useAppStore()
    store.setChain('mainnet-v1.0')
    applyAlgodPreset('localnet')
    expect(store.state.pair.asset.network).toBe('dockernet-v1')
    expect(store.state.pair.currency.network).toBe('dockernet-v1')
  })

  // Review: the rebuilt pair could be inverted relative to the codes.
  it('the codes follow a rebuilt pair', async () => {
    const { useAppStore } = await loadStore()
    const store = useAppStore()
    store.setChain('mainnet-v1.0')
    store.setChain('voimain-v1.0')
    expect(store.state.assetCode).toBe(store.state.pair.asset.code)
    expect(store.state.currencyCode).toBe(store.state.pair.currency.code)
  })

  it('the localnet preset switches to Localnet', async () => {
    const { useAppStore, applyAlgodPreset } = await loadStore()
    const store = useAppStore()
    store.setChain('mainnet-v1.0')
    applyAlgodPreset('localnet')
    expect(store.state.env).toBe('dockernet-v1')
    expect(store.state.algodHost).toBe('http://localhost')
  })
})
