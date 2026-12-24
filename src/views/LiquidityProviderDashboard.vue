<script setup lang="ts">
import { formatSmartUsd } from '@/scripts/common/formatSmartNumber'
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import Layout from '@/layouts/PublicLayout.vue'
import Card from 'primevue/card'
import DataTable from 'primevue/datatable'
import Column from 'primevue/column'
import Button from 'primevue/button'
import DashboardEmptyState from '@/components/DashboardEmptyState.vue'
import Select from 'primevue/select'
import { useBreakpoint } from '@/composables/useBreakpoint'
import {
  useConfigurableColumns,
  type ConfigurableColumnDef
} from '@/composables/useConfigurableColumns'
import Message from 'primevue/message'
import { useAppStore } from '@/stores/app'
import AssetLogo from '@/components/AssetLogo.vue'
import { useI18n } from 'vue-i18n'
import { useAVMAuthentication } from 'algorand-authentication-component-vue'
import { useNetwork } from '@txnlab/use-wallet-vue'
import getAlgodClient from '@/scripts/algo/getAlgodClient'
import { getAVMTradeReporterAPI } from '@/api'
import {
  fetchBiatecPools,
  fetchAssetStats,
  fetchAssetStatsCached,
  isTradeApiConfigured,
  mapBiatecPoolToFullConfig,
  getScanExplorerBaseUrl
} from '@/service/tradeApi'
import { AssetsService, type CustomAssetInput } from '@/service/AssetsService'
import { useLiveAssetCatalog } from '@/composables/useLiveAssetCatalog'
import { usePoolPairs } from '@/composables/usePoolPairs'
import { useCreatePool } from '@/composables/useCreatePool'
import CreatePoolDialog from '@/components/LiquidityComponents/CreatePoolDialog.vue'
import FolksLendConvertDialog from '@/components/LiquidityComponents/FolksLendConvertDialog.vue'
import { isFolksLendNetwork } from '@/scripts/folksLend/transactions'
import { mergeHeldAndPooledOptions } from '@/scripts/asset/mergeHeldAndPooledOptions'
import {
  buildPoolAssetRows,
  periodStatsFromStat,
  type PoolAssetRow
} from '@/scripts/asset/buildPoolAssetRows'
import Skeleton from 'primevue/skeleton'
import type { LiquidityPosition } from '@/composables/useLiquidityProviderDashboard'
import type { BiatecAsset, AssetStat } from '@/api/models'
import type { IAsset } from '@/interface/IAsset'
import type { RawAssetHolding } from '@/types/algorand'
import { useRouter } from 'vue-router'
import { BiatecClammPoolClient, getPools, type FullConfig } from 'biatec-concentrated-liquidity-amm'
import { Transaction } from 'algosdk'

interface AssetOption {
  label: string
  value: string
  assetId: number
}

// Identical shape to buildPoolAssetRows.ts's PoolAssetRow (imported below) - both the
// authenticated (on-chain positions) and unauthenticated (pool listing) paths populate
// the same state.assetRows, so they share one type instead of two hand-kept-in-sync ones.
type AssetRow = PoolAssetRow

const store = useAppStore()
const { t, locale } = useI18n()
const { authStore } = useAVMAuthentication()
const { activeNetworkConfig } = useNetwork()
const router = useRouter()
const api = getAVMTradeReporterAPI()

const state = reactive({
  isLoading: false,
  error: '',
  positions: [] as LiquidityPosition[],
  assetRows: [] as AssetRow[],
  allPoolAssets: new Set<number>()
})

const selectedAssetCode = ref<string | null>(null)
// Named so the template's several auth-gated summary tiles/empty-state branches
// read the same derived flag instead of repeating `authStore.isAuthenticated`.
const isAuthenticated = computed(() => authStore.isAuthenticated)

// USDC <-> fUSDC conversion (Folks Finance lending): signed-in accounts on Algorand mainnet.
const showFolksLendConvert = ref(false)
const canConvertFolksLend = computed(
  () => isAuthenticated.value && isFolksLendNetwork(store.state.env)
)

const formatUsd = (value?: number) => {
  if (value === undefined || value === null || Number.isNaN(value)) {
    return 'N/A'
  }
  return formatSmartUsd(value, { locale: locale.value })
}

const percentFormatter = computed(
  () =>
    new Intl.NumberFormat(locale.value, {
      style: 'percent',
      maximumFractionDigits: 2,
      minimumFractionDigits: 2
    })
)
// APR values are already percentages (12.5 => 12.5 %); Intl's percent style wants a fraction.
const formatPercent = (value: number | null): string =>
  value === null || !Number.isFinite(value)
    ? t('views.liquidityProviderDashboard.table.notAvailable')
    : percentFormatter.value.format(value / 100)
// Null (no stat) and non-finite numbers both render as the localized N/A.
const isMissingNumber = (value: number | null): boolean => value === null || !Number.isFinite(value)
const formatOptionalUsd = (value: number | null): string =>
  value === null || !Number.isFinite(value)
    ? t('views.liquidityProviderDashboard.table.notAvailable')
    : formatUsd(value)

// Configurable columns (same pattern as Explore Assets): breakpoint defaults until the user
// picks columns in the cog menu, then the choice is persisted.
const ALL_BREAKPOINTS: ConfigurableColumnDef['defaultBreakpoints'] = ['sm', 'md', 'lg', 'xl', '2xl']
const COLUMN_DEFS: ConfigurableColumnDef[] = [
  {
    id: 'asset',
    labelKey: 'views.liquidityProviderDashboard.table.assetName',
    defaultBreakpoints: ALL_BREAKPOINTS
  },
  {
    id: 'amountInPools',
    labelKey: 'views.liquidityProviderDashboard.table.value',
    defaultBreakpoints: ['md', 'lg', 'xl', '2xl']
  },
  {
    id: 'poolValue',
    labelKey: 'views.liquidityProviderDashboard.table.poolValue',
    defaultBreakpoints: ALL_BREAKPOINTS
  },
  { id: 'volume1d', labelKey: 'views.allAssets.table.volume1d', defaultBreakpoints: ['xl', '2xl'] },
  { id: 'fees1d', labelKey: 'views.allAssets.table.fees1d', defaultBreakpoints: ['xl', '2xl'] },
  { id: 'volume7d', labelKey: 'views.allAssets.table.volume7d', defaultBreakpoints: ['2xl'] },
  { id: 'fees7d', labelKey: 'views.allAssets.table.fees7d', defaultBreakpoints: ['2xl'] },
  {
    id: 'apr24h',
    labelKey: 'views.allAssets.table.apr24h',
    defaultBreakpoints: ['lg', 'xl', '2xl']
  },
  { id: 'apr7d', labelKey: 'views.allAssets.table.apr7d', defaultBreakpoints: ALL_BREAKPOINTS },
  {
    id: 'holding',
    labelKey: 'views.liquidityProviderDashboard.table.holding',
    defaultBreakpoints: ['md', 'lg', 'xl', '2xl']
  },
  {
    id: 'actions',
    labelKey: 'views.liquidityProviderDashboard.table.actions',
    defaultBreakpoints: ALL_BREAKPOINTS
  }
]
const { breakpoint } = useBreakpoint()
const { visibleColumnIds, setVisibleColumns, isColumnVisible } = useConfigurableColumns(
  COLUMN_DEFS,
  'biatecdex.liquidityProviderTable.columns',
  breakpoint,
  { required: ['asset'] }
)
const columnPickerOptions = computed(() =>
  COLUMN_DEFS.map((c) => ({ id: c.id, label: t(c.labelKey) }))
)

const loadToken = ref(0)
let intervalId: ReturnType<typeof setInterval> | undefined
// Holds the stop-function AND resolve-function of every in-flight
// watch(poolPairs.loaded, ...) created by loadAllPoolAssets() below while it waits for
// the pool pair graph's first load (its on-chain-fallback path). A Set, not a single
// variable: two overlapping calls (e.g. a Refresh click while the graph is still loading)
// must each get their own watcher stopped independently - sharing one variable let a
// later call's watcher silently overwrite and orphan an earlier call's, leaving that
// earlier call's promise (and state.isLoading) hanging forever. Both stop() AND resolve()
// are called in onUnmounted (not just stop()): stopping the watcher alone still leaves
// the suspended `await new Promise(...)` in loadAllPoolAssets - and everything its async
// closure holds onto - parked forever, since nothing else would ever settle it once the
// underlying watcher that was going to call resolve() is gone.
const pendingPoolGraphWaits = new Set<{ stop: () => void; resolve: () => void }>()

// Keeps AssetsService populated with every asset that has live pools on the
// active network, so an LP position in an asset outside the hand-curated catalog
// still gets a proper name/decimals instead of falling back to a synthetic label.
useLiveAssetCatalog()

// Existing-pair asset selection (see CLAUDE.md "Pair-driven asset selection"):
// only assets that have at least one Biatec pool on the active network are
// selectable, and the asset list only shows assets paired with the selection.
const poolPairs = usePoolPairs()
const { showCreatePool, createPoolInitialBase, openCreatePool, onCreatePool } = useCreatePool()

const assetCatalog = computed(() => {
  void AssetsService.customAssetsVersion.value
  return AssetsService.getAssets().filter((asset) => asset.network === store.state.env)
})

const assetCatalogById = computed(() => {
  const map = new Map<number, IAsset>()
  assetCatalog.value.forEach((asset) => {
    map.set(asset.assetId, asset)
  })
  return map
})

const assetCatalogByCode = computed(() => {
  const map = new Map<string, IAsset>()
  assetCatalog.value.forEach((asset) => {
    map.set(asset.code, asset)
  })
  return map
})

// The selected asset's id, resolved via held assetRows first (has the
// authoritative row for a held asset) and falling back to the catalog (for a
// pooled-but-unheld asset chosen from the selector, which has no assetRows entry).
const selectedAssetId = computed<number | null>(() => {
  if (!selectedAssetCode.value) return null
  const heldRow = state.assetRows.find((row) => row.assetCode === selectedAssetCode.value)
  if (heldRow) return heldRow.assetId
  return assetCatalogByCode.value.get(selectedAssetCode.value)?.assetId ?? null
})

// Null (no filter) until an asset is selected and the pair graph has loaded,
// so the table is never hidden by a slow or failed pool fetch. Excludes the
// selected asset's own id: a pool never has the same asset on both sides, so
// its own row has nothing to pair with.
const pairedAssetIds = computed<Set<number> | null>(() => {
  const assetId = selectedAssetId.value
  // Until the pair graph answered, an empty pairing would hide every row.
  if (assetId === null || !poolPairs.loaded.value) return null
  return new Set(poolPairs.pairedAssets(assetId))
})

// Held (opted-in) assets with an existing pool, then every OTHER pooled asset
// the wallet hasn't opted into (see CLAUDE.md "Pair-driven asset selection")
// so a user can start a new position in an asset they don't hold yet. Held
// assets list first, each group sorted alphabetically.
const fromAssetOptions = computed<AssetOption[]>(() => {
  const poolsLoaded = poolPairs.loaded.value
  const heldOptions: AssetOption[] = []
  const seen = new Set<number>()
  for (const row of state.assetRows) {
    if (poolsLoaded && !poolPairs.assetsWithPools.value.has(row.assetId)) continue
    if (!seen.has(row.assetId)) {
      seen.add(row.assetId)
      heldOptions.push({
        label: `${row.assetName} (${row.assetCode})`,
        value: row.assetCode,
        assetId: row.assetId
      })
    }
  }

  if (!poolsLoaded) return [...heldOptions].sort((a, b) => a.label.localeCompare(b.label))

  return mergeHeldAndPooledOptions(heldOptions, poolPairs.assetsWithPools.value, (assetId) => {
    const managed = assetCatalogById.value.get(assetId)
    if (!managed || managed.network !== store.state.env) return null
    return { label: `${managed.name} (${managed.code})`, value: managed.code, assetId }
  })
})

const aggregatedAssetRows = computed(() => {
  return state.assetRows
    .filter((row) => pairedAssetIds.value === null || pairedAssetIds.value.has(row.assetId))
    .map((row) => {
      const isSelected = selectedAssetCode.value === row.assetCode
      const rawHoldingAmount = Number(row.currentHoldingAmount)
      const holdingBalance = Number.isFinite(rawHoldingAmount)
        ? rawHoldingAmount / 10 ** row.decimals
        : 0
      const amountFormatter = new Intl.NumberFormat(locale.value, {
        maximumFractionDigits: Math.min(row.decimals, 6)
      })
      const symbolSuffix = row.assetSymbol ? ` ${row.assetSymbol}` : ''
      const formattedAggregatedAmount = Number.isFinite(row.aggregatedAmountInPools)
        ? `${amountFormatter.format(row.aggregatedAmountInPools)}${symbolSuffix}`
        : `0${symbolSuffix}`
      const formattedHoldingAmount = Number.isFinite(holdingBalance)
        ? `${amountFormatter.format(holdingBalance)}${symbolSuffix}`
        : `0${symbolSuffix}`

      return {
        ...row,
        isSelected,
        formattedAggregatedAmount,
        formattedAggregatedValue: formatUsd(row.aggregatedUsdValueInPools),
        formattedHoldingAmount,
        formattedHoldingValue: formatUsd(row.currentHoldingUsdValue)
      }
    })
    .sort((a, b) => {
      // Sort by aggregated value descending
      return b.aggregatedUsdValueInPools - a.aggregatedUsdValueInPools
    })
})

const totalAggregatedValue = computed(() => {
  return state.assetRows.reduce((sum, row) => sum + row.aggregatedUsdValueInPools, 0)
})

const totalHoldingValue = computed(() => {
  return state.assetRows.reduce((sum, row) => sum + row.currentHoldingUsdValue, 0)
})

const fetchValuations = async (ids: number[]): Promise<BiatecAsset[]> => {
  const chunkSize = 20
  const aggregated: BiatecAsset[] = []
  for (let i = 0; i < ids.length; i += chunkSize) {
    const chunk = ids.slice(i, i + chunkSize)
    const response = await api.getApiAsset({ ids: chunk.join(',') })
    const data = response?.data ?? []
    aggregated.push(...data)
  }
  return aggregated
}

const ensureSelections = () => {
  const fromCodes = fromAssetOptions.value.map((option) => option.value)
  if (!fromCodes.includes(selectedAssetCode.value ?? '')) {
    selectedAssetCode.value = null
  }
  if (!selectedAssetCode.value && fromCodes.length > 0) {
    if (store.state.assetCode && fromCodes.includes(store.state.assetCode)) {
      selectedAssetCode.value = store.state.assetCode
    } else {
      selectedAssetCode.value = fromCodes[0]
    }
  }
}

// Unauthenticated visitors have no wallet/positions to show, but the table must still
// list every asset that has an existing Biatec pool so they can reach Add Liquidity
// without connecting first (see CLAUDE.md "Rule: trade reporter API first"). Primary
// source is the trade API's per-asset stats (also gives real pool USD values in one
// call); when that endpoint isn't configured for the network, falls back to the pool
// pair graph (usePoolPairs.ts - itself trade-reporter-first/on-chain-fallback), with
// USD values left at 0 since that path has no cheap per-asset TVL.
const loadAllPoolAssets = async (showLoading = true) => {
  const requestId = ++loadToken.value
  if (showLoading) {
    state.isLoading = true
  }
  state.error = ''
  state.positions = []
  // Cleared synchronously, not just left to be overwritten once the fetch below
  // resolves: otherwise a logout on a slow connection keeps showing the previous
  // wallet's real holdings/rows on screen until this async call finishes.
  state.assetRows = []
  state.allPoolAssets.clear()
  const network = store.state.env

  try {
    if (isTradeApiConfigured(network)) {
      try {
        // Unfiltered (no { protocol: 'Biatec' } server-side param), matching
        // useLiveAssetCatalog.ts's own call exactly: fetchAssetStats dedupes concurrent
        // unfiltered calls per network, so this and useLiveAssetCatalog's fetch (which
        // this view already runs unconditionally) share one request instead of firing two
        // near-identical GETs on the same mount/network-switch. Filtered client-side below.
        const stats = await fetchAssetStats(network)
        if (requestId !== loadToken.value) return
        const statsByAssetId = new Map<number, AssetStat>()
        const catalogInputs: CustomAssetInput[] = []
        for (const stat of stats) {
          if (stat.protocol !== 'Biatec') continue
          if (stat.assetId === undefined) continue
          statsByAssetId.set(stat.assetId, stat)
          catalogInputs.push({
            assetId: stat.assetId,
            network,
            name: stat.assetName ?? undefined,
            unitName: stat.unitName ?? undefined,
            decimals: stat.decimals ?? undefined
          })
        }
        // A response with no usable (assetId-bearing) entries - whether because the array
        // itself was empty or every entry was malformed - must also fall through to the
        // on-chain fallback below (same rule as fetchBiatecPools's own reporter-fast-path
        // a few lines below in loadLiquidityPositions), not just a thrown error:
        // AssetStatsBackgroundService recomputes stats on its own ~120s cycle, so a real
        // network can transiently report nothing despite having pools on-chain.
        if (statsByAssetId.size === 0) throw new Error('Trade API returned no usable asset stats')
        // Registers every returned asset into AssetsService before assetCatalogById is
        // read below, so this dashboard's own asset selector/row routing works
        // immediately instead of depending on useLiveAssetCatalog's separate fetch.
        AssetsService.ensureCustomAssets(catalogInputs)
        state.assetRows = buildPoolAssetRows(
          Array.from(statsByAssetId.keys()),
          assetCatalogById.value,
          statsByAssetId
        )
        state.allPoolAssets = new Set(statsByAssetId.keys())
        return
      } catch (error) {
        console.error(
          'Failed to load asset stats for the unauthenticated pool listing, falling back to the pool graph:',
          error
        )
      }
    }

    // usePoolPairs's cache marks `loaded` true even after a failed load (both its reporter
    // and on-chain fallback threw/found nothing) and never retries on its own - without
    // this, once that happens for a network, every later Refresh click here would just
    // re-read the same permanently-failed cache forever instead of actually retrying.
    if (poolPairs.error.value) {
      poolPairs.invalidate()
    }
    // `loading`, not `loaded`: `loaded` only flips false->true once and then never again,
    // so it can't be used to await a just-triggered invalidate()'s reload - `loading`
    // correctly reflects both the very first load and any later forced one.
    if (poolPairs.loading.value || !poolPairs.loaded.value) {
      await new Promise<void>((resolve) => {
        const entry = { stop: () => {}, resolve }
        entry.stop = watch(
          () => poolPairs.loading.value,
          (loading) => {
            if (!loading) {
              entry.stop()
              pendingPoolGraphWaits.delete(entry)
              resolve()
            }
          }
        )
        pendingPoolGraphWaits.add(entry)
      })
    }
    if (requestId !== loadToken.value) return
    const assetIds = Array.from(poolPairs.assetsWithPools.value)
    // Both the trade API AND the on-chain fallback failed (usePoolPairs sets this without
    // ever throwing) - an empty listing here means "couldn't find out", not "genuinely no
    // pools", and must say so instead of silently rendering as if there were simply zero
    // pools (or, worse, being mistaken by DashboardEmptyState for "please sign in").
    if (poolPairs.error.value) {
      // A short, translated FRAGMENT, not a full sentence: the template always wraps
      // state.error inside errors.loadFailed's own "{message}" placeholder (see every
      // other state.error assignment in this file), so a full sentence here would render
      // doubled-up/garbled instead of the intended single message.
      state.error = t('views.liquidityProviderDashboard.errors.poolGraphUnavailableFragment')
    }
    // Registers every id even without a name/decimals (synthetic asa<id>/ALGO code) so
    // AssetsService.getAsset(assetCode, network) later resolves consistently to the same
    // entry buildPoolAssetRows already predicted - without this, an asset only known via
    // the on-chain graph (never registered anywhere) fails that lookup and "add liquidity"
    // falls back to the generic pair picker instead of routing straight to its pool.
    AssetsService.ensureCustomAssets(assetIds.map((assetId) => ({ assetId, network })))
    state.assetRows = buildPoolAssetRows(assetIds, assetCatalogById.value, new Map())
    state.allPoolAssets = new Set(assetIds)
  } catch (error) {
    if (requestId !== loadToken.value) return
    console.error('Failed to load pool assets for the unauthenticated dashboard:', error)
    state.error = error instanceof Error ? error.message : String(error)
    state.assetRows = []
  } finally {
    if (requestId === loadToken.value && showLoading) {
      state.isLoading = false
    }
  }
}

const loadLiquidityPositions = async (showLoading = true) => {
  if (!authStore.isAuthenticated || !authStore.account) {
    await loadAllPoolAssets(showLoading)
    return
  }
  if (!activeNetworkConfig.value) {
    // Wallet is connected but the network client hasn't initialized yet (transient) -
    // a cheap clear, not a full unauthenticated-listing fetch; the next tick's retry
    // (interval/watcher) picks this back up once activeNetworkConfig is ready.
    state.positions = []
    state.assetRows = []
    state.allPoolAssets.clear()
    state.error = ''
    return
  }

  const requestId = ++loadToken.value
  if (showLoading) {
    state.isLoading = true
  }
  state.error = ''

  try {
    if (!store?.state?.clientPP?.appId) {
      throw new Error('Pool Provider App ID is not set in the store.')
    }

    const algod = getAlgodClient(activeNetworkConfig.value)
    const account = await algod.accountInformation(authStore.account).do()

    if (requestId !== loadToken.value) {
      return
    }

    console.log(
      `Account assets:`,
      account.assets?.map((a: RawAssetHolding) => ({
        id: a['asset-id'] ?? a.assetId,
        amount: a.amount
      }))
    )

    // Fast path: one trade-reporter request returns every Biatec pool config,
    // replacing the on-chain pool-provider box iteration done once per wallet
    // asset below. On failure (or empty result) reporterPoolConfigs stays null
    // and the original on-chain getPools() path is used unchanged.
    const poolProviderAppId = store.state.clientPP.appId
    let reporterPoolConfigs: FullConfig[] | null = null
    if (isTradeApiConfigured(store.state.env)) {
      try {
        const reporterPools = await fetchBiatecPools(store.state.env)
        const mapped = reporterPools
          .map(mapBiatecPoolToFullConfig)
          .filter((p): p is FullConfig => p !== null)
        if (mapped.length) reporterPoolConfigs = mapped
      } catch (error) {
        console.error(
          'Trade reporter pool fast path failed, falling back to on-chain box iteration:',
          error
        )
      }
    }
    const getPoolsContainingAsset = async (assetId: bigint): Promise<FullConfig[]> =>
      reporterPoolConfigs
        ? reporterPoolConfigs.filter(
            (p) => p.assetA === assetId || p.assetB === assetId || p.lpTokenId === assetId
          )
        : await getPools({
            algod: algod,
            assetId: assetId,
            poolProviderAppId: poolProviderAppId
          })

    const nextPositions: LiquidityPosition[] = []
    const processedPools = new Set<bigint>() // Track processed pool app IDs to avoid duplicates
    const accountAssets = Array.isArray(account?.assets) ? account.assets : []
    const assetIds = new Set<bigint>()

    // Add native ALGO (asset ID 0)
    assetIds.add(0n)

    // Get all pools for each asset to discover all pool assets
    const poolsByAsset = new Map<number, FullConfig[]>()
    const allPoolAssets = new Set<number>()
    const allLpTokenIds = new Set<number>()
    for (const asset of accountAssets) {
      const assetId = (asset as RawAssetHolding)['asset-id'] ?? asset.assetId
      if (assetId === undefined || assetId === null) continue

      assetIds.add(BigInt(assetId))

      try {
        const pools = await getPoolsContainingAsset(BigInt(assetId))
        console.log('pools', pools)
        poolsByAsset.set(Number(assetId), pools)

        // Collect all assets from all pools
        for (const pool of pools) {
          allPoolAssets.add(Number(pool.assetA))
          allPoolAssets.add(Number(pool.assetB))
          allLpTokenIds.add(Number(pool.lpTokenId))
        }
      } catch (error) {
        console.error(`Error fetching pools for asset ${assetId}:`, error)
      }
    }

    state.allPoolAssets = allPoolAssets

    console.log('allPoolAssets', allPoolAssets)
    // Process pools and check if user has LP tokens
    const dummyAddress = 'TESTNTTTJDHIF5PJZUBTTDYYSKLCLM6KXCTWIOOTZJX5HO7263DPPMM2SU'
    const dummyTransactionSigner = async (
      _txnGroup: Transaction[],
      _indexesToSign: number[]
    ): Promise<Uint8Array[]> => {
      return [] as Uint8Array[]
    }

    for (const pools of poolsByAsset.values()) {
      for (const pool of pools) {
        // Skip if this pool was already processed
        if (processedPools.has(BigInt(pool.appId))) {
          continue
        }

        try {
          // Check if user has LP tokens for this pool
          const lpAsset = accountAssets.find(
            (a) => ((a as RawAssetHolding)['asset-id'] ?? a.assetId) === Number(pool.lpTokenId)
          )
          if (!lpAsset || !lpAsset.amount || Number(lpAsset.amount) === 0) {
            continue
          }

          const biatecClammPoolClient = new BiatecClammPoolClient({
            algorand: store.state.clientPP.algorand,
            appId: pool.appId,
            defaultSender: dummyAddress,
            defaultSigner: dummyTransactionSigner
          })

          try {
            const appInfo = await algod.getApplicationByID(pool.appId).do()
            console.log(
              `Pool ${pool.appId} global state keys:`,
              appInfo.params?.globalState?.map((entry) => ({
                key: entry.key,
                type: entry.value.type,
                value: entry.value.uint || entry.value.bytes
              }))
            )
          } catch (e) {
            console.error(`Error getting app info for ${pool.appId}:`, e)
          }

          if (!store.state.clientConfig?.appId) {
            throw new Error('Biatec Config Provider App ID is not set in the store.')
          }

          const status = await biatecClammPoolClient.status({
            args: {
              appBiatecConfigProvider: store.state.clientConfig.appId,
              assetA: pool.assetA,
              assetB: pool.assetB,
              assetLp: pool.lpTokenId
            },
            assetReferences: [pool.assetA, pool.assetB]
          })

          const managedA = assetCatalogById.value.get(Number(pool.assetA))
          const managedB = assetCatalogById.value.get(Number(pool.assetB))

          const lpTokenAmount = BigInt(lpAsset.amount)
          const totalLPSupply = status.poolToken || 1n
          const userShareRatio = Number(lpTokenAmount) / Number(totalLPSupply)

          const userAmountA = BigInt(Math.floor(Number(status.realABalance || 0n) * userShareRatio))
          const userAmountB = BigInt(Math.floor(Number(status.realBBalance || 0n) * userShareRatio))

          nextPositions.push({
            poolAppId: Number(pool.appId),
            assetIdA: Number(pool.assetA),
            assetIdB: Number(pool.assetB),
            amountA: userAmountA,
            amountB: userAmountB,
            decimalsA: managedA?.decimals ?? 0,
            decimalsB: managedB?.decimals ?? 0,
            nameA: managedA?.name ?? `#${pool.assetA}`,
            nameB: managedB?.name ?? `#${pool.assetB}`,
            symbolA: managedA?.symbol ?? managedA?.code ?? '',
            symbolB: managedB?.symbol ?? managedB?.code ?? '',
            codeA: managedA?.code,
            codeB: managedB?.code,
            network: managedA?.network ?? store.state.env,
            lpTokenAmount,
            lpTokenDecimals: 6
          })

          // Mark this pool as processed
          processedPools.add(BigInt(pool.appId))
        } catch (error) {
          console.error(`Error processing pool ${pool.appId}:`, error)
        }
      }
    }

    console.log(`Found ${nextPositions.length} positions from main pool processing`)

    // Check for LP tokens that may not have their underlying assets opted-in
    if (requestId !== loadToken.value) return
    for (const asset of accountAssets) {
      const assetId = BigInt((asset as RawAssetHolding)['asset-id'] ?? asset.assetId)
      if (assetId === 0n || assetCatalogById.value.has(Number(assetId))) continue
      const amount = BigInt((asset as RawAssetHolding)['amount'] ?? asset.amount ?? 0)
      if (amount === 0n) continue

      console.log(`Checking potential LP token asset ${assetId} with amount ${amount}`)
      try {
        const pools = await getPoolsContainingAsset(assetId)

        const setLPToken2AppId = new Map<bigint, bigint>()
        pools.forEach((p) => {
          setLPToken2AppId.set(BigInt(p.lpTokenId), BigInt(p.appId))
          allLpTokenIds.add(Number(p.lpTokenId)) // Also collect here
        })

        const appId = setLPToken2AppId.get(BigInt(assetId))
        if (appId) {
          // Skip if this pool was already processed
          if (processedPools.has(BigInt(appId))) {
            console.log(`Skipping already processed pool ${appId} for LP token ${assetId}`)
            continue
          }

          console.log(`Found pool ${appId} for LP token ${assetId}`)
          const biatecClammPoolClient = new BiatecClammPoolClient({
            algorand: store.state.clientPP.algorand,
            appId: appId,
            defaultSender: dummyAddress,
            defaultSigner: dummyTransactionSigner
          })

          if (!store.state.clientConfig?.appId) {
            console.log(`No client config appId for LP token ${assetId}`)
            continue
          }

          // Find the pool object for this appId to get assetA, assetB
          const pool = pools.find((p) => BigInt(p.appId) === appId)
          if (!pool) {
            console.log(`Pool not found for appId ${appId}`)
            continue
          }

          const status = await biatecClammPoolClient.status({
            args: {
              appBiatecConfigProvider: store.state.clientConfig.appId,
              assetA: pool.assetA,
              assetB: pool.assetB,
              assetLp: pool.lpTokenId
            },
            assetReferences: [pool.assetA, pool.assetB]
          })

          const managedA = assetCatalogById.value.get(Number(pool.assetA))
          const managedB = assetCatalogById.value.get(Number(pool.assetB))

          const lpTokenAmount = amount
          const totalLPSupply = status.poolToken || 1n
          const userShareRatio = Number(lpTokenAmount) / Number(totalLPSupply)

          const userAmountA = BigInt(Math.floor(Number(status.realABalance || 0n) * userShareRatio))
          const userAmountB = BigInt(Math.floor(Number(status.realBBalance || 0n) * userShareRatio))

          console.log(
            `Calculated position for LP token ${assetId}: amountA=${userAmountA}, amountB=${userAmountB}, totalValue=${(status.realABalance || 0n) + (status.realBBalance || 0n)}`
          )

          nextPositions.push({
            poolAppId: Number(appId),
            assetIdA: Number(pool.assetA),
            assetIdB: Number(pool.assetB),
            amountA: userAmountA,
            amountB: userAmountB,
            decimalsA: managedA?.decimals ?? 0,
            decimalsB: managedB?.decimals ?? 0,
            nameA: managedA?.name ?? `#${pool.assetA}`,
            nameB: managedB?.name ?? `#${pool.assetB}`,
            symbolA: managedA?.symbol ?? managedA?.code ?? '',
            symbolB: managedB?.symbol ?? managedB?.code ?? '',
            codeA: managedA?.code,
            codeB: managedB?.code,
            network: managedA?.network ?? store.state.env,
            lpTokenAmount,
            lpTokenDecimals: 6
          })

          // Mark this pool as processed
          processedPools.add(BigInt(appId))
        } else {
          console.log(`No pool found for LP token ${assetId}`)
        }
      } catch (e) {
        console.log(`Error checking asset ${assetId} as LP token:`, e)
      }
    }

    console.log(`Total positions after LP token check: ${nextPositions.length}`)

    // Fetch USD valuations for all opted-in assets
    const uniqueAssetIds = new Set<number>()
    assetIds.forEach((id) => uniqueAssetIds.add(Number(id)))
    nextPositions.forEach((pos) => {
      uniqueAssetIds.add(pos.assetIdA)
      uniqueAssetIds.add(pos.assetIdB)
    })

    const valuationMap = new Map<number, BiatecAsset>()
    if (uniqueAssetIds.size > 0) {
      try {
        const valuations = await fetchValuations(Array.from(uniqueAssetIds))
        valuations.forEach((asset) => {
          valuationMap.set(Number(asset.index), asset)
        })

        nextPositions.forEach((position) => {
          const valuationA = valuationMap.get(position.assetIdA)
          const valuationB = valuationMap.get(position.assetIdB)

          if (valuationA && typeof valuationA.priceUSD === 'number') {
            position.usdPriceA = valuationA.priceUSD
            const balanceA = Number(position.amountA) / 10 ** 9 // Smart contract uses 9 decimals
            if (Number.isFinite(balanceA)) {
              position.usdValueA = balanceA * valuationA.priceUSD
            }
          }

          if (valuationB && typeof valuationB.priceUSD === 'number') {
            position.usdPriceB = valuationB.priceUSD
            const balanceB = Number(position.amountB) / 10 ** 9 // Smart contract uses 9 decimals
            if (Number.isFinite(balanceB)) {
              position.usdValueB = balanceB * valuationB.priceUSD
            }
          }
        })
      } catch (valuationError) {
        state.error =
          valuationError instanceof Error ? valuationError.message : String(valuationError)
      }
    }

    // Sort positions by total USD value
    nextPositions.sort((a, b) => {
      const aValue = (a.usdValueA ?? 0) + (a.usdValueB ?? 0)
      const bValue = (b.usdValueA ?? 0) + (b.usdValueB ?? 0)
      const diff = bValue - aValue
      if (Math.abs(diff) > 1e-8) {
        return diff
      }
      return a.nameA.localeCompare(b.nameA)
    })

    state.positions = nextPositions

    // Build asset rows: aggregate by asset
    const assetDataMap = new Map<
      bigint,
      {
        aggregatedAmountInPools: bigint
        currentHoldingAmount: bigint
      }
    >()

    // Add native ALGO token
    const algoAmount = account?.amount !== undefined ? BigInt(account.amount) : 0n
    assetDataMap.set(0n, {
      aggregatedAmountInPools: 0n,
      currentHoldingAmount: algoAmount
    })

    // Initialize with all opted-in assets
    for (const asset of accountAssets) {
      const assetId = BigInt((asset as RawAssetHolding)['asset-id'] ?? asset.assetId)
      const amount = BigInt((asset as RawAssetHolding)['amount'] ?? asset.amount ?? 0)
      if (assetId === undefined || assetId === null) continue

      assetDataMap.set(assetId, {
        aggregatedAmountInPools: 0n,
        currentHoldingAmount: amount
      })
    }

    // Aggregate pool values by asset
    for (const position of nextPositions) {
      // Asset A
      const dataA = assetDataMap.get(BigInt(position.assetIdA)) || {
        aggregatedAmountInPools: 0n,
        currentHoldingAmount: 0n
      }
      dataA.aggregatedAmountInPools += position.amountA
      assetDataMap.set(BigInt(position.assetIdA), dataA)

      // Asset B
      const dataB = assetDataMap.get(BigInt(position.assetIdB)) || {
        aggregatedAmountInPools: 0n,
        currentHoldingAmount: 0n
      }
      dataB.aggregatedAmountInPools += position.amountB
      assetDataMap.set(BigInt(position.assetIdB), dataB)
    }

    // Build asset rows for all opted-in assets, with pricing data from API when available
    // Exclude LP tokens as they should not be shown as separate assets in the liquidity dashboard
    // Fees / APR are best-effort enrichment: a failed stats call leaves those cells at N/A.
    const statsForRows = new Map<number, AssetStat>()
    if (isTradeApiConfigured(store.state.env)) {
      try {
        for (const stat of await fetchAssetStatsCached(store.state.env)) {
          if (stat.protocol === 'Biatec' && stat.assetId !== undefined) {
            statsForRows.set(stat.assetId, stat)
          }
        }
      } catch (error) {
        console.error('Could not load asset stats for the fees / APR columns:', error)
      }
      if (requestId !== loadToken.value) return
    }
    const nextAssetRows: AssetRow[] = []
    for (const [assetId, data] of assetDataMap.entries()) {
      // Skip LP tokens - they represent liquidity positions, not assets to display
      if (allLpTokenIds.has(Number(assetId))) {
        continue
      }

      const valuation = valuationMap.get(Number(assetId))
      const asset = assetCatalogById.value.get(Number(assetId))

      // Get asset information from catalog or valuation or fallback
      const decimals = asset?.decimals ?? 0
      const name = asset?.name ?? valuation?.params?.name ?? `Asset #${assetId}`
      const code = asset?.code ?? valuation?.params?.unitName?.toLowerCase() ?? `asa-${assetId}`
      const symbol = asset?.symbol ?? asset?.code ?? valuation?.params?.unitName ?? code

      const usdPrice = valuation?.priceUSD
      const holdingAmountRaw = Number(data.currentHoldingAmount)
      const holdingBalance = Number.isFinite(holdingAmountRaw)
        ? holdingAmountRaw / 10 ** decimals
        : 0
      const aggregatedAmountRaw = Number(data.aggregatedAmountInPools)
      const aggregatedAmountInPools = Number.isFinite(aggregatedAmountRaw)
        ? aggregatedAmountRaw / 10 ** 9 // Smart contract uses 9 decimals
        : 0
      const currentHoldingUsdValue = usdPrice ? holdingBalance * usdPrice : 0
      const aggregatedUsdValueInPools = usdPrice ? aggregatedAmountInPools * usdPrice : 0

      nextAssetRows.push({
        assetId: Number(assetId),
        assetName: name,
        assetCode: code,
        assetSymbol: symbol,
        decimals,
        aggregatedAmountInPools,
        aggregatedUsdValueInPools,
        currentHoldingAmount: data.currentHoldingAmount,
        currentHoldingUsdValue,
        usdPrice,
        ...periodStatsFromStat(statsForRows.get(Number(assetId))),
        isSelected: false
      })
    }
    console.log('nextAssetRows', nextAssetRows)
    state.assetRows = nextAssetRows
    await nextTick()
    ensureSelections()
  } catch (error) {
    if (requestId !== loadToken.value) {
      return
    }
    state.error = error instanceof Error ? error.message : String(error)
    state.positions = []
    state.assetRows = []
  } finally {
    if (requestId === loadToken.value && showLoading) {
      state.isLoading = false
    }
  }
}

// Both sides of the pair are already explicitly chosen here (the selector +
// the clicked row), so this routes straight to that specific pair's most
// liquid pool (see CLAUDE.md "Pair-driven asset selection") when one exists,
// falling back to the pair-picker screen otherwise (e.g. pool graph still
// loading, or — defensively — a race where the row's pair no longer exists).
const onAddLiquidityForAsset = (assetCode: string) => {
  if (!selectedAssetCode.value) {
    // Set the asset as selected
    selectedAssetCode.value = assetCode
    return
  }
  if (selectedAssetCode.value === assetCode) {
    // Can't add liquidity for the same asset pair
    return
  }
  const network = store.state.env || 'algorand'
  const targetAsset = AssetsService.getAsset(assetCode, network)
  const bestPool =
    selectedAssetId.value !== null && targetAsset
      ? poolPairs.mostLiquidPoolForPair(selectedAssetId.value, targetAsset.assetId)
      : null
  if (bestPool) {
    router.push({
      name: 'add-liquidity',
      params: {
        network,
        assetCode: assetCode,
        currencyCode: selectedAssetCode.value,
        ammAppId: bestPool.appId.toString()
      }
    })
    return
  }
  router.push({
    name: 'liquidity-with-assets',
    params: {
      network,
      assetCode: assetCode,
      currencyCode: selectedAssetCode.value
    }
  })
}

const onWithdrawLiquidityForAsset = (assetCode: string) => {
  if (!selectedAssetCode.value) {
    // Set the asset as selected
    selectedAssetCode.value = assetCode
    return
  }
  if (selectedAssetCode.value === assetCode) {
    // Can't withdraw from same asset pair
    return
  }

  // Find a pool with this asset pair
  const assetId = fromAssetOptions.value.find((opt) => opt.value === assetCode)?.assetId
  const selectedAssetId = fromAssetOptions.value.find(
    (opt) => opt.value === selectedAssetCode.value
  )?.assetId

  if (!assetId || !selectedAssetId) return

  const position = state.positions.find(
    (p) =>
      (p.assetIdA === assetId && p.assetIdB === selectedAssetId) ||
      (p.assetIdA === selectedAssetId && p.assetIdB === assetId)
  )

  if (position) {
    onRemoveLiquidity(position.poolAppId)
  }
}

const onRemoveLiquidity = (poolAppId: number) => {
  const network = store.state.env || 'algorand'
  router.push({
    name: 'remove-liquidity',
    params: {
      network,
      ammAppId: poolAppId.toString()
    }
  })
}

const onRefresh = () => {
  void loadLiquidityPositions()
}

const onNavigateToOptIn = () => {
  router.push({
    name: 'asset-opt-in'
  })
}

watch(
  () => authStore.account,
  (account) => {
    if (!account) {
      // Only reset on logout, not on every account change - switching between two
      // authenticated accounts without logging out must not clear an otherwise still
      // valid selection.
      selectedAssetCode.value = null
      void loadAllPoolAssets()
    } else {
      void loadLiquidityPositions()
    }
  }
)

watch(fromAssetOptions, ensureSelections)

// Scoped to the unauthenticated listing only: neither the trade-API stats nor the pool
// graph backing it are scoped by anything but the active network, and nothing else here
// re-triggers on a network switch this route doesn't remount for (no :network param) -
// without this an unauthenticated visitor switching networks keeps seeing the previous
// network's rows. Deliberately NOT calling the full loadLiquidityPositions() here for an
// authenticated user: App.vue's own network switch (setActiveNetwork) resolves
// activeNetworkConfig asynchronously, and firing an authenticated position reload
// immediately would race it, building an Algod client for the OLD network while
// store.state.clientPP already points at the new one.
watch(
  () => store.state.env,
  () => {
    if (!authStore.isAuthenticated || !authStore.account) {
      void loadAllPoolAssets()
    }
  }
)

watch(
  () => store.state.assetCode,
  (code) => {
    if (code && fromAssetOptions.value.some((option) => option.value === code)) {
      selectedAssetCode.value = code
    }
  }
)

watch(
  () => store.state.refreshAccountBalance,
  (shouldRefresh) => {
    if (shouldRefresh) {
      void loadLiquidityPositions(false)
      store.state.refreshAccountBalance = false
    }
  }
)

onMounted(() => {
  ensureSelections()
  void loadLiquidityPositions()
  intervalId = setInterval(() => {
    // Skip the periodic poll for an unauthenticated visitor: there is no wallet position
    // to go stale, and re-polling the trade API's full asset-stat payload every 10s for
    // every anonymous tab open is exactly the continuous-polling pattern this codebase
    // otherwise replaces with SignalR push updates (see CLAUDE.md's "Asset stats"
    // section). The pool listing itself is refreshed on mount, on network switch (via
    // usePoolPairs's own env watcher) and whenever the wallet connects/disconnects.
    if (authStore.isAuthenticated) {
      void loadLiquidityPositions(false)
    }
  }, 10000)
})

onUnmounted(() => {
  // Invalidates any load still resuming after being force-settled below (or any other
  // in-flight call): the requestId !== loadToken.value checks throughout loadAllPoolAssets/
  // loadLiquidityPositions then make it bail out immediately instead of writing into this
  // now-orphaned component's state.
  ++loadToken.value
  pendingPoolGraphWaits.forEach((entry) => {
    entry.stop()
    entry.resolve()
  })
  pendingPoolGraphWaits.clear()
  if (intervalId) {
    clearInterval(intervalId)
  }
})
</script>

<template>
  <Layout :authRequired="false">
    <div class="flex w-full flex-col gap-4 py-2">
      <div class="relative px-2">
        <div
          class="absolute inset-0 rounded-xl bg-white/70 backdrop-blur-sm dark:bg-surface-800/70 shadow-sm"
        ></div>
        <div class="relative flex flex-col gap-6 p-4 rounded-xl">
          <!-- Phones: the actions go below the title instead of squeezing it. -->
          <div class="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div class="flex flex-col gap-2">
              <h1 class="text-2xl font-semibold tracking-tight text-gray-900 dark:text-gray-100">
                {{ t('views.liquidityProviderDashboard.title') }}
              </h1>
              <p class="mt-1 text-sm text-gray-600 dark:text-gray-300">
                {{ t('views.liquidityProviderDashboard.subtitle') }}
              </p>
            </div>
            <div class="flex shrink-0 flex-wrap gap-2 sm:justify-end">
              <Button
                v-if="canConvertFolksLend"
                icon="pi pi-arrow-right-arrow-left"
                :label="t('components.folksLend.open')"
                severity="secondary"
                class="shrink-0"
                data-cy="lp-folks-lend-convert"
                v-tooltip.top="t('components.folksLend.openHint')"
                @click="showFolksLendConvert = true"
              />
              <!-- Same "Create pool" form as Explore Assets (useCreatePool). -->
              <Button
                icon="pi pi-plus"
                :label="t('views.allAssets.createPool')"
                class="shrink-0"
                data-cy="lp-create-pool"
                v-tooltip.top="t('views.allAssets.createPoolHint')"
                @click="openCreatePool()"
              />
            </div>
          </div>
          <div
            class="grid gap-4 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 auto-rows-fr"
          >
            <!-- Portfolio Value -->
            <div
              class="rounded-lg border border-surface-200 dark:border-surface-700 bg-white/65 dark:bg-surface-800/60 backdrop-blur p-4 flex flex-col"
              v-tooltip.top="t('tooltips.dashboard.portfolioValue')"
            >
              <span
                class="text-[10px] font-semibold tracking-wide uppercase text-gray-500 dark:text-gray-400"
                >{{ t('views.liquidityProviderDashboard.totalPoolValue') }}</span
              >
              <span
                class="mt-1 text-xl sm:text-2xl font-bold truncate"
                :title="isAuthenticated ? totalAggregatedValue.toLocaleString(locale) : ''"
                >{{ isAuthenticated ? formatUsd(totalAggregatedValue) : '—' }}</span
              >
            </div>
            <!-- Total Holding Value -->
            <div
              class="rounded-lg border border-surface-200 dark:border-surface-700 bg-white/65 dark:bg-surface-800/60 backdrop-blur p-4 flex flex-col"
              v-tooltip.top="t('tooltips.dashboard.portfolioValue')"
            >
              <span
                class="text-[10px] font-semibold tracking-wide uppercase text-gray-500 dark:text-gray-400"
                >{{ t('views.liquidityProviderDashboard.totalHoldingValue') }}</span
              >
              <span
                class="mt-1 text-xl sm:text-2xl font-bold truncate"
                :title="isAuthenticated ? totalHoldingValue.toLocaleString(locale) : ''"
                >{{ isAuthenticated ? formatUsd(totalHoldingValue) : '—' }}</span
              >
            </div>
            <!-- Asset Count -->
            <div
              v-if="!isAuthenticated || state.isLoading || state.assetRows.length > 0"
              class="rounded-lg border border-surface-200 dark:border-surface-700 bg-white/65 dark:bg-surface-800/60 backdrop-blur p-4 flex flex-col"
              v-tooltip.top="t('tooltips.dashboard.assetsCount')"
            >
              <span
                class="text-[10px] font-semibold tracking-wide uppercase text-gray-500 dark:text-gray-400"
                >{{ t('views.liquidityProviderDashboard.assetCount') }}</span
              >
              <span class="mt-1 text-xl sm:text-2xl font-bold">{{
                isAuthenticated ? state.assetRows.length : '—'
              }}</span>
            </div>
            <!-- Asset Selection -->
            <div
              class="rounded-lg border border-surface-200 dark:border-surface-700 bg-white/65 dark:bg-surface-800/60 backdrop-blur p-4 flex flex-col"
              v-tooltip.top="t('tooltips.dashboard.assetSelection')"
            >
              <span
                class="text-[10px] font-semibold tracking-wide uppercase text-gray-500 dark:text-gray-400"
                >{{ t('views.liquidityProviderDashboard.selection.selectAsset') }}</span
              >
              <div class="mt-2 flex items-center gap-2">
                <Button
                  icon="pi pi-refresh"
                  size="small"
                  class="shrink-0"
                  v-tooltip.top="t('tooltips.dashboard.refresh')"
                  @click="onRefresh"
                />
                <Select
                  v-model="selectedAssetCode"
                  :options="fromAssetOptions"
                  optionLabel="label"
                  optionValue="value"
                  class="w-full"
                  :placeholder="t('views.liquidityProviderDashboard.selection.assetLabel')"
                  filter
                  :filterFields="['label', 'value']"
                  :filterPlaceholder="t('components.assetInfo.searchPlaceholder')"
                />
              </div>
            </div>
          </div>
        </div>
      </div>
      <Card class="mx-0">
        <template #content>
          <Message v-if="state.error" severity="error" class="mb-3">
            {{ t('views.liquidityProviderDashboard.errors.loadFailed', { message: state.error }) }}
          </Message>
          <div v-if="state.isLoading" class="flex flex-col gap-2">
            <div v-for="n in 4" :key="n" class="flex items-center gap-6">
              <Skeleton width="14rem" height="1rem" />
              <Skeleton width="10rem" height="1rem" />
              <Skeleton width="8rem" height="1rem" />
              <Skeleton width="6rem" height="1rem" />
              <Skeleton width="6rem" height="1rem" />
            </div>
          </div>
          <template v-else>
            <div class="flex justify-end mb-2">
              <MultiSelect
                :modelValue="visibleColumnIds"
                @update:modelValue="setVisibleColumns"
                :options="columnPickerOptions"
                optionLabel="label"
                optionValue="id"
                :aria-label="t('views.allAssets.columnPicker.placeholder')"
                class="column-picker-cog"
                :pt="{ overlay: { class: 'min-w-56' } }"
                v-tooltip.top="t('views.allAssets.columnPicker.hint')"
              >
                <template #value><i class="pi pi-cog" /></template>
                <template #dropdownicon><span class="hidden" /></template>
              </MultiSelect>
            </div>
            <DataTable
              :value="aggregatedAssetRows"
              dataKey="assetId"
              stripedRows
              responsiveLayout="scroll"
              class="border border-surface-200 dark:border-surface-700 rounded-lg overflow-hidden"
              :rowClass="
                (row) =>
                  row.isSelected
                    ? 'bg-primary-100! dark:bg-primary-700/45! shadow-[inset_4px_0_0_0_var(--p-primary-500)]'
                    : ''
              "
              sortMode="multiple"
            >
              <template #empty>
                <DashboardEmptyState
                  :error="state.error"
                  :is-authenticated="isAuthenticated"
                  :sign-in-prompt="t('views.liquidityProviderDashboard.signInPrompt')"
                  :authenticate-label="t('views.liquidityProviderDashboard.authenticate')"
                  :empty-message="t('views.liquidityProviderDashboard.emptyAssets')"
                  authenticate-data-cy="liquidity-provider-authenticate"
                />
              </template>
              <Column v-if="isColumnVisible('asset')" sortable>
                <template #header>
                  <span v-tooltip.top="t('tooltips.tables.assetId')">{{
                    t('views.liquidityProviderDashboard.table.assetName')
                  }}</span>
                </template>
                <template #body="{ data }">
                  <div class="flex items-center gap-3">
                    <AssetLogo :asset-id="data.assetId" :name="data.assetName" />
                    <div class="flex flex-col flex-1">
                      <span class="font-medium">{{ data.assetName }}</span>
                      <span class="text-xs text-gray-500 dark:text-gray-300">
                        {{ data.assetCode }}
                        <a
                          :href="`${getScanExplorerBaseUrl(store.state.env)}/asset/${data.assetId}`"
                          target="_blank"
                          rel="noopener noreferrer"
                          class="text-primary hover:text-primary-emphasis underline"
                          v-tooltip.top="t('tooltips.tables.assetId')"
                          @click.stop
                        >
                          ({{ data.assetId }})
                        </a>
                      </span>
                    </div>
                  </div>
                </template>
              </Column>
              <Column
                v-if="isColumnVisible('amountInPools')"
                field="aggregatedAmountInPools"
                sortable
                headerClass="text-right"
                bodyClass="text-right"
              >
                <template #header>
                  <span
                    class="block w-full text-right"
                    v-tooltip.top="t('tooltips.tables.balance')"
                    >{{ t('views.liquidityProviderDashboard.table.value') }}</span
                  >
                </template>
                <template #body="{ data }">
                  <span class="text-right block">{{ data.formattedAggregatedAmount }}</span>
                </template>
              </Column>
              <Column
                v-if="isColumnVisible('poolValue')"
                field="aggregatedUsdValueInPools"
                sortable
                headerClass="text-right"
                bodyClass="text-right"
              >
                <template #header>
                  <span
                    class="block w-full text-right"
                    v-tooltip.top="t('tooltips.tables.poolValue')"
                    >{{ t('views.liquidityProviderDashboard.table.poolValue') }}</span
                  >
                </template>
                <template #body="{ data }">
                  <span class="text-right block">{{ data.formattedAggregatedValue }}</span>
                </template>
              </Column>
              <Column
                v-if="isColumnVisible('volume1d')"
                field="volume1dUsd"
                sortable
                headerClass="text-right"
                bodyClass="text-right"
              >
                <template #header>
                  <span
                    class="block w-full text-right"
                    v-tooltip.top="t('tooltips.tables.volume1d')"
                    >{{ t('views.allAssets.table.volume1d') }}</span
                  >
                </template>
                <template #body="{ data }">
                  <span
                    class="text-right block"
                    :class="{
                      'text-gray-500 dark:text-gray-400': isMissingNumber(data.volume1dUsd)
                    }"
                    >{{ formatOptionalUsd(data.volume1dUsd) }}</span
                  >
                </template>
              </Column>
              <Column
                v-if="isColumnVisible('fees1d')"
                field="fee1dUsd"
                sortable
                headerClass="text-right"
                bodyClass="text-right"
              >
                <template #header>
                  <span
                    class="block w-full text-right"
                    v-tooltip.top="t('tooltips.tables.fees1d')"
                    >{{ t('views.allAssets.table.fees1d') }}</span
                  >
                </template>
                <template #body="{ data }">
                  <span
                    class="text-right block"
                    :class="{ 'text-gray-500 dark:text-gray-400': isMissingNumber(data.fee1dUsd) }"
                    >{{ formatOptionalUsd(data.fee1dUsd) }}</span
                  >
                </template>
              </Column>
              <Column
                v-if="isColumnVisible('volume7d')"
                field="volume7dUsd"
                sortable
                headerClass="text-right"
                bodyClass="text-right"
              >
                <template #header>
                  <span
                    class="block w-full text-right"
                    v-tooltip.top="t('tooltips.tables.volume7d')"
                    >{{ t('views.allAssets.table.volume7d') }}</span
                  >
                </template>
                <template #body="{ data }">
                  <span
                    class="text-right block"
                    :class="{
                      'text-gray-500 dark:text-gray-400': isMissingNumber(data.volume7dUsd)
                    }"
                    >{{ formatOptionalUsd(data.volume7dUsd) }}</span
                  >
                </template>
              </Column>
              <Column
                v-if="isColumnVisible('fees7d')"
                field="fee7dUsd"
                sortable
                headerClass="text-right"
                bodyClass="text-right"
              >
                <template #header>
                  <span
                    class="block w-full text-right"
                    v-tooltip.top="t('tooltips.tables.fees7d')"
                    >{{ t('views.allAssets.table.fees7d') }}</span
                  >
                </template>
                <template #body="{ data }">
                  <span
                    class="text-right block"
                    :class="{ 'text-gray-500 dark:text-gray-400': isMissingNumber(data.fee7dUsd) }"
                    >{{ formatOptionalUsd(data.fee7dUsd) }}</span
                  >
                </template>
              </Column>
              <Column
                v-if="isColumnVisible('apr24h')"
                field="apr24h"
                sortable
                headerClass="text-right"
                bodyClass="text-right"
              >
                <template #header>
                  <span
                    class="block w-full text-right"
                    v-tooltip.top="t('tooltips.tables.apr24h')"
                    >{{ t('views.allAssets.table.apr24h') }}</span
                  >
                </template>
                <template #body="{ data }">
                  <span
                    class="text-right block"
                    :class="{ 'text-gray-500 dark:text-gray-400': isMissingNumber(data.apr24h) }"
                    >{{ formatPercent(data.apr24h) }}</span
                  >
                </template>
              </Column>
              <Column
                v-if="isColumnVisible('apr7d')"
                field="apr7d"
                sortable
                headerClass="text-right"
                bodyClass="text-right"
              >
                <template #header>
                  <span
                    class="block w-full text-right"
                    v-tooltip.top="t('tooltips.tables.apr7d')"
                    >{{ t('views.allAssets.table.apr7d') }}</span
                  >
                </template>
                <template #body="{ data }">
                  <span
                    class="text-right block"
                    :class="{ 'text-gray-500 dark:text-gray-400': isMissingNumber(data.apr7d) }"
                    >{{ formatPercent(data.apr7d) }}</span
                  >
                </template>
              </Column>
              <Column
                v-if="isColumnVisible('holding')"
                field="currentHoldingAmount"
                sortable
                headerClass="text-right"
                bodyClass="text-right"
              >
                <template #header>
                  <span
                    class="block w-full text-right"
                    v-tooltip.top="t('tooltips.tables.balance')"
                    >{{ t('views.liquidityProviderDashboard.table.holding') }}</span
                  >
                </template>
                <template #body="{ data }">
                  <div class="flex flex-col text-right">
                    <span class="text-right block">{{ data.formattedHoldingAmount }}</span>
                    <span class="text-xs text-gray-500 dark:text-gray-300 text-right block">{{
                      data.formattedHoldingValue
                    }}</span>
                  </div>
                </template>
              </Column>
              <Column
                v-if="isColumnVisible('actions')"
                headerClass="text-right"
                bodyClass="text-right"
              >
                <template #header>
                  <span
                    class="block w-full text-right"
                    v-tooltip.top="t('tooltips.tables.actions')"
                    >{{ t('views.liquidityProviderDashboard.table.actions') }}</span
                  >
                </template>
                <template #body="{ data }">
                  <div class="flex gap-2 justify-end">
                    <Button
                      icon="pi pi-plus-circle"
                      size="small"
                      :title="t('views.liquidityProviderDashboard.actions.depositLiquidity')"
                      @click="onAddLiquidityForAsset(data.assetCode)"
                      :disabled="!selectedAssetCode || selectedAssetCode === data.assetCode"
                    />
                    <Button
                      icon="pi pi-minus-circle"
                      size="small"
                      severity="danger"
                      :title="t('views.liquidityProviderDashboard.actions.withdrawLiquidity')"
                      @click="onWithdrawLiquidityForAsset(data.assetCode)"
                      :disabled="
                        !isAuthenticated ||
                        !selectedAssetCode ||
                        selectedAssetCode === data.assetCode ||
                        data.aggregatedUsdValueInPools === 0
                      "
                    />
                  </div>
                </template>
              </Column>
            </DataTable>
            <div
              class="mt-4 m-2 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"
            >
              <span class="text-sm text-gray-600 dark:text-gray-300">
                {{ t('views.liquidityProviderDashboard.optIn.hint') }}
              </span>
              <Button
                icon="pi pi-plus"
                size="small"
                :label="t('views.liquidityProviderDashboard.optIn.cta')"
                @click="onNavigateToOptIn"
              />
            </div>
          </template>
        </template>
      </Card>
    </div>
    <CreatePoolDialog
      v-model="showCreatePool"
      :initial-base-asset-id="createPoolInitialBase?.assetId"
      :initial-base-name="createPoolInitialBase?.name"
      :initial-base-unit-name="createPoolInitialBase?.unitName"
      :initial-base-decimals="createPoolInitialBase?.decimals"
      @create="onCreatePool"
    />
    <!-- A conversion reloads the holdings through store.state.refreshAccountBalance. -->
    <FolksLendConvertDialog v-model="showFolksLendConvert" />
  </Layout>
</template>

<style scoped>
/* Column picker: a compact cog button that matches the neighbouring outlined buttons. */
.column-picker-cog.p-multiselect {
  width: 2.5rem;
  min-width: 2.5rem;
  min-height: 2.4375rem;
  justify-content: center;
  background: transparent;
  border: 1px solid var(--p-button-outlined-secondary-border-color);
  color: var(--p-button-outlined-secondary-color);
  box-shadow: none;
}
.column-picker-cog.p-multiselect:not(.p-disabled):hover,
.column-picker-cog.p-multiselect.p-multiselect-open {
  background: var(--p-button-outlined-secondary-hover-background);
  border-color: var(--p-button-outlined-secondary-border-color);
}
.column-picker-cog :deep(.p-multiselect-label-container) {
  display: flex;
  justify-content: center;
}
.column-picker-cog :deep(.p-multiselect-label) {
  padding: 0.5rem;
}
.column-picker-cog :deep(.p-multiselect-dropdown) {
  display: none;
}
</style>
