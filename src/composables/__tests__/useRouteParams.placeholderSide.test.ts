import { describe, it, expect, vi, beforeEach } from 'vitest'
import { nextTick } from 'vue'
import type { IAsset } from '@/interface/IAsset'

const { customAssetsVersion, registry, store } = vi.hoisted(() => {
  // vi.hoisted runs before the imports: vue is required inline for the shared ref.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { ref } = require('vue') as typeof import('vue')
  return {
    customAssetsVersion: ref(0),
    registry: [] as import('@/interface/IAsset').IAsset[],
    store: {
      state: {
        env: 'mainnet-v1.0',
        assetCode: 'asa111',
        currencyCode: 'asa222',
        pair: null as null | {
          invert: boolean
          asset: import('@/interface/IAsset').IAsset
          currency: import('@/interface/IAsset').IAsset
        }
      }
    }
  }
})

vi.mock('@/service/AssetsService', () => ({
  AssetsService: {
    customAssetsVersion,
    getAsset: vi.fn(() => undefined),
    getAssets: vi.fn(() => []),
    getAssetById: vi.fn((id: number | bigint, network?: string) =>
      registry.find((a) => Number(a.assetId) === Number(id) && (!network || a.network === network))
    ),
    // Both codes cannot be resolved to a corrected pair yet (the currency is a placeholder).
    selectPrimaryAsset: vi.fn(() => undefined)
  },
  hasKnownDecimals: (a?: IAsset) => !!a && a.decimalsUnknown !== true
}))
vi.mock('@/service/tradeApi', () => ({
  fetchTradeAssets: vi.fn(async () => []),
  isTradeApiConfigured: () => false
}))
vi.mock('@/scripts/algo/algodAssetParams', () => ({
  fetchAlgodAssetParams: vi.fn(() => new Promise(() => undefined))
}))
vi.mock('@/scripts/algo/algodForEnv', () => ({ algodForEnv: vi.fn(() => undefined) }))
vi.mock('vue-router', () => ({
  // No router: the self-pair URL correction is not exercised here.
  useRouter: () => undefined,
  // No params: setRoutesVars has nothing to resolve; only the registry watcher is exercised.
  useRoute: () => ({ params: {} })
}))

const asset = (assetId: number, decimals: number, decimalsUnknown?: boolean): IAsset => ({
  assetId,
  name: `Asset #${assetId}`,
  code: `asa${assetId}`,
  symbol: `asa${assetId}`,
  decimals,
  ...(decimalsUnknown ? { decimalsUnknown } : {}),
  isCurrency: false,
  isAsa: true,
  isArc200: false,
  quotes: [1],
  network: 'mainnet-v1.0',
  precision: 1
})

vi.mock('@/stores/app', () => ({ useAppStore: () => store }))

import { useRouteParams } from '@/composables/useRouteParams'

beforeEach(() => {
  registry.length = 0
  store.state.pair = { invert: false, asset: asset(111, 0, true), currency: asset(222, 0, true) }
})

describe('useRouteParams registry watcher (#110)', () => {
  it('writes a corrected side at once while the other side is still a placeholder', async () => {
    useRouteParams()
    const correctedAsset = asset(111, 6)
    registry.push(correctedAsset, asset(222, 0, true))
    customAssetsVersion.value++
    await nextTick()
    expect(store.state.pair?.asset).toEqual(correctedAsset)
    expect(store.state.pair?.currency.decimalsUnknown).toBe(true)
  })
})
