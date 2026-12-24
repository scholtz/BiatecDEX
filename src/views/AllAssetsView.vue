<script setup lang="ts">
import { formatSmartUsd } from '@/scripts/common/formatSmartNumber'
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import Layout from '@/layouts/PublicLayout.vue'
import Card from 'primevue/card'
import DataTable from 'primevue/datatable'
import Column from 'primevue/column'
import Button from 'primevue/button'
import Message from 'primevue/message'
import { useAppStore } from '@/stores/app'
import AssetLogo from '@/components/AssetLogo.vue'
import { useI18n } from 'vue-i18n'
import { useNetwork } from '@txnlab/use-wallet-vue'
import {
  fetchTradeAssets,
  fetchAssetStats,
  isTradeApiConfigured,
  getScanExplorerBaseUrl
} from '@/service/tradeApi'
import { AssetsService, hasKnownDecimals, type CustomAssetInput } from '@/service/AssetsService'
import { usePoolPairs } from '@/composables/usePoolPairs'
import { useCreatePool } from '@/composables/useCreatePool'
import Skeleton from 'primevue/skeleton'
import ProgressSpinner from 'primevue/progressspinner'
import MultiSelect from 'primevue/multiselect'
import type { BiatecAsset } from '@/api/models'
import type { IAsset } from '@/interface/IAsset'
import type { AssetStat } from '@/api/models'
import { useRouter } from 'vue-router'
import {
  BiatecClammPoolClient,
  getPools,
  type AppPoolInfo
} from 'biatec-concentrated-liquidity-amm'
import { getDummySigner } from '@/scripts/algo/getDummySigner'
import { isTradeApiOutage, TradeApiUnavailableError } from '@/service/tradeApiHealth'
import { algodForEnv } from '@/scripts/algo/algodForEnv'
import { fetchAlgodAssetParamsCached, type AlgodAssetParams } from '@/scripts/algo/algodAssetParams'
import { mapWithConcurrency } from '@/scripts/common/mapWithConcurrency'
import { isExploreAssetVisible } from '@/scripts/asset/minTvl'
import { computeWeightedPeriods } from '@/components/LiquidityComponents/weightedPeriods'
import CreatePoolDialog from '@/components/LiquidityComponents/CreatePoolDialog.vue'
import type { DataTableSortMeta } from 'primevue/datatable'
import { signalrService } from '@/service/signalrService'
import type { SubscriptionFilter } from '@/types/SubscriptionFilter'
import { useBreakpoint, type Breakpoint } from '@/composables/useBreakpoint'

interface AssetRow {
  assetId: number
  assetName: string
  assetCode: string
  assetSymbol: string
  decimals: number
  poolCount: number
  assetTvl: number // TVL when this asset is Asset A (primary)
  otherAssetTvl: number // TVL when this asset is Asset B (paired)
  totalTvlUsd: number
  /** false when no USD price was available to compute the TVL (on-chain fallback, #108) */
  tvlUsdKnown?: boolean
  /** whether the asset's pools hold any balance (decides visibility when tvlUsdKnown is false) */
  hasLiquidity?: boolean
  usdPrice?: number
  currentPriceUsd?: number | null // Current price in USD
  vwap1dUsd?: number | null // VWAP 1D in USD
  vwap7dUsd?: number | null // VWAP 7D in USD
  volume1dUsd?: number | null // Aggregated volume 1D in USD from all pools
  volume7dUsd?: number | null // Aggregated volume 7D in USD from all pools
  fee1dUsd?: number | null // Aggregated fees 1D in USD from all pools
  fee7dUsd?: number | null // Aggregated fees 7D in USD from all pools
  apr24h?: number | null // Annualized fee return over 24h, percentage (server-computed)
  apr7d?: number | null // Annualized fee return over 7d, percentage (server-computed)
  priceLoading: boolean
}

const store = useAppStore()
const { t, locale } = useI18n()
const { activeNetworkConfig } = useNetwork()
const router = useRouter()
// Existing-pair asset selection (see CLAUDE.md "Pair-driven asset selection"):
// the "add liquidity" row action goes straight to the pair's most liquid
// existing pool instead of a static default quote.
const poolPairs = usePoolPairs()

const state = reactive({
  isLoading: false,
  error: '',
  assetRows: [] as AssetRow[],
  poolsByAsset: new Map<number, { assetA: number; assetB: number; appId: bigint }[]>(),
  hasLoaded: false,
  // true when the server-computed asset-stat REST/SignalR path failed and we
  // fell back to the (slower) on-chain aggregation in loadAllAssets()
  liveDataDegraded: false
})

// After the first successful asset+price load we consider background updates flicker-free
const isInitialLoading = computed(() => !state.hasLoaded)

// ---------------------------------------------------------------------------
// Configurable columns: which columns exist, their default visibility per
// breakpoint, and localStorage persistence once the user makes an explicit
// choice (column picker or sort). Until then, visible columns auto-adjust to
// the current breakpoint so moving the browser between e.g. a 4K screen and a
// laptop screen shows different defaults without touching saved preferences.
// ---------------------------------------------------------------------------
interface ColumnDef {
  id: string
  labelKey: string
  defaultBreakpoints: Breakpoint[]
}

const COLUMN_DEFS: ColumnDef[] = [
  {
    id: 'asset',
    labelKey: 'views.allAssets.table.asset',
    defaultBreakpoints: ['sm', 'md', 'lg', 'xl', '2xl']
  },
  { id: 'assetTvl', labelKey: 'views.allAssets.table.assetTvl', defaultBreakpoints: ['xl', '2xl'] },
  {
    id: 'otherAssetTvl',
    labelKey: 'views.allAssets.table.otherAssetTvl',
    defaultBreakpoints: ['xl', '2xl']
  },
  {
    id: 'totalTvl',
    labelKey: 'views.allAssets.table.totalTvl',
    defaultBreakpoints: ['sm', 'md', 'lg', 'xl', '2xl']
  },
  {
    id: 'currentPrice',
    labelKey: 'views.allAssets.table.currentPrice',
    defaultBreakpoints: ['md', 'lg', 'xl', '2xl']
  },
  {
    id: 'volume1d',
    labelKey: 'views.allAssets.table.volume1d',
    defaultBreakpoints: ['lg', 'xl', '2xl']
  },
  { id: 'fees1d', labelKey: 'views.allAssets.table.fees1d', defaultBreakpoints: ['xl', '2xl'] },
  {
    id: 'volume7d',
    labelKey: 'views.allAssets.table.volume7d',
    defaultBreakpoints: ['xl', '2xl']
  },
  { id: 'fees7d', labelKey: 'views.allAssets.table.fees7d', defaultBreakpoints: ['2xl'] },
  {
    id: 'apr24h',
    labelKey: 'views.allAssets.table.apr24h',
    defaultBreakpoints: ['sm', 'md', 'lg', 'xl', '2xl']
  },
  {
    id: 'apr7d',
    labelKey: 'views.allAssets.table.apr7d',
    defaultBreakpoints: ['sm', 'md', 'lg', 'xl', '2xl']
  },
  {
    id: 'actions',
    labelKey: 'views.allAssets.table.actions',
    defaultBreakpoints: ['sm', 'md', 'lg', 'xl', '2xl']
  }
]

const ASSETS_TABLE_PREFS_KEY = 'biatecdex.assetsTable.prefs'

interface AssetsTablePrefs {
  columns: string[]
  sortField?: string | null
  sortOrder?: number | null
}

const readStoredTablePrefs = (): AssetsTablePrefs | null => {
  try {
    const raw = localStorage.getItem(ASSETS_TABLE_PREFS_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed || !Array.isArray(parsed.columns)) return null
    return parsed as AssetsTablePrefs
  } catch {
    return null
  }
}

const { breakpoint } = useBreakpoint()

const defaultColumnsForBreakpoint = (bp: Breakpoint): string[] =>
  COLUMN_DEFS.filter((c) => c.defaultBreakpoints.includes(bp)).map((c) => c.id)

// Once true, resizing the window no longer auto-switches visible columns —
// the user's explicit choice (column picker or sort) takes over and gets persisted.
const hasExplicitTablePrefs = ref(false)
const visibleColumnIds = ref<string[]>([])
const multiSortMeta = ref<DataTableSortMeta[]>([])

const toSortOrder = (order: number | null | undefined): 1 | -1 | 0 =>
  order === -1 ? -1 : order === 0 ? 0 : 1

// Landing page default: best 7 day APR first (only while no table prefs are stored). The apr7d
// column is visible at every breakpoint so the sort indicator is always shown.
const DEFAULT_SORT: DataTableSortMeta[] = [{ field: 'apr7d', order: -1 }]

const initStoredPrefs = readStoredTablePrefs()
if (initStoredPrefs) {
  visibleColumnIds.value = initStoredPrefs.columns
  if (initStoredPrefs.sortField) {
    multiSortMeta.value = [
      { field: initStoredPrefs.sortField, order: toSortOrder(initStoredPrefs.sortOrder) }
    ]
  }
  hasExplicitTablePrefs.value = true
} else {
  multiSortMeta.value = DEFAULT_SORT
  visibleColumnIds.value = defaultColumnsForBreakpoint(breakpoint.value)
}

watch(breakpoint, (bp) => {
  if (!hasExplicitTablePrefs.value) {
    visibleColumnIds.value = defaultColumnsForBreakpoint(bp)
  }
})

const saveTablePrefs = () => {
  try {
    const meta = multiSortMeta.value[0]
    const fieldName = typeof meta?.field === 'string' ? meta.field : null
    const prefs: AssetsTablePrefs = {
      columns: visibleColumnIds.value,
      sortField: fieldName,
      sortOrder: meta?.order ?? null
    }
    localStorage.setItem(ASSETS_TABLE_PREFS_KEY, JSON.stringify(prefs))
  } catch {
    // ignore storage errors (e.g. private browsing)
  }
}

const onColumnSelectionChange = (columns: string[]) => {
  visibleColumnIds.value = columns
  hasExplicitTablePrefs.value = true
  saveTablePrefs()
}

watch(multiSortMeta, () => {
  hasExplicitTablePrefs.value = true
  saveTablePrefs()
})

// --- Auto-fit pagination: as many rows per page as fit below the table's top edge, so the
// page never needs vertical scrolling. Row height is measured from the DOM once rows exist.
const MIN_ROWS_PER_PAGE = 5
const MAX_ROWS_PER_PAGE = 50
const FALLBACK_ROW_HEIGHT = 57
const TABLE_HEADER_HEIGHT = 46
const PAGINATOR_HEIGHT = 64
const BOTTOM_GUTTER = 24
const tableWrapper = ref<HTMLElement | null>(null)
const rowsPerPage = ref(20)
const firstRow = ref(0)
let fitTimer: ReturnType<typeof setTimeout> | undefined

const computeRowsPerPage = (): number => {
  const wrapper = tableWrapper.value
  if (!wrapper || typeof window === 'undefined') return rowsPerPage.value
  const top = wrapper.getBoundingClientRect().top + window.scrollY
  const measuredRow = wrapper.querySelector<HTMLElement>(
    'tbody tr:not(.p-datatable-empty-message)'
  )?.offsetHeight
  const rowHeight = measuredRow && measuredRow > 20 ? measuredRow : FALLBACK_ROW_HEIGHT
  const available =
    window.innerHeight - top - TABLE_HEADER_HEIGHT - PAGINATOR_HEIGHT - BOTTOM_GUTTER
  const fit = Math.floor(available / rowHeight)
  if (!Number.isFinite(fit)) return rowsPerPage.value
  return Math.min(MAX_ROWS_PER_PAGE, Math.max(MIN_ROWS_PER_PAGE, fit))
}

const fitRowsToViewport = () => {
  const next = computeRowsPerPage()
  if (next === rowsPerPage.value) return
  // Keep the page that contains the first visible row instead of jumping back to page 1.
  firstRow.value = Math.floor(firstRow.value / next) * next
  rowsPerPage.value = next
}

// Phones fire resize when the URL bar collapses or the keyboard opens; a height-only change
// that small must not reshuffle pages under the user's finger.
const MIN_HEIGHT_CHANGE_TO_REFIT = 150
let lastFitWidth = 0
let lastFitHeight = 0

const scheduleFitRows = () => {
  const widthChanged = window.innerWidth !== lastFitWidth
  const heightDelta = Math.abs(window.innerHeight - lastFitHeight)
  if (!widthChanged && heightDelta < MIN_HEIGHT_CHANGE_TO_REFIT) return
  lastFitWidth = window.innerWidth
  lastFitHeight = window.innerHeight
  if (fitTimer) clearTimeout(fitTimer)
  fitTimer = setTimeout(fitRowsToViewport, 150)
}

// PrimeVue fills {first}/{last}/{totalRecords} itself, so hand them through vue-i18n unchanged.
const pageReportTemplate = computed(() =>
  t('views.allAssets.pagination.report', {
    first: '{first}',
    last: '{last}',
    totalRecords: '{totalRecords}'
  })
)

const isColumnVisible = (id: string) => visibleColumnIds.value.includes(id)

const columnPickerOptions = computed(() =>
  COLUMN_DEFS.map((c) => ({ id: c.id, label: t(c.labelKey) }))
)

const getE2EData = () => (typeof window !== 'undefined' ? window.__BIATEC_E2E : undefined)

const loadToken = ref(0)
// Parallel pool status() simulations in the on-chain fallback (bounded: public algod
// rate-limits bursts; failed calls get one sequential retry).
const POOL_STATUS_CONCURRENCY = 4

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

const formatPercent = (value?: number | null) => {
  if (value === undefined || value === null || Number.isNaN(value)) {
    return 'N/A'
  }
  // Apr24h/Apr7d are already expressed as a percentage (e.g. 12.5 => 12.5%),
  // Intl's percent style expects a fraction, so divide by 100.
  return percentFormatter.value.format(value / 100)
}

const toNumber = (value: bigint | number | undefined | null) => {
  if (typeof value === 'bigint') {
    return Number(value)
  }
  if (typeof value === 'number') {
    return value
  }
  return 0
}

const aggregatedAssetRows = computed(() => {
  return state.assetRows
    .filter((row) => isExploreAssetVisible(row))
    .map((row) => {
      return {
        ...row,
        // No USD price (trade reporter down, #108): '—', not a misleading $0.
        formattedTotalTvl: row.tvlUsdKnown === false ? '—' : formatUsd(row.totalTvlUsd),
        formattedAssetTvl: row.tvlUsdKnown === false ? '—' : formatUsd(row.assetTvl),
        formattedOtherAssetTvl: row.tvlUsdKnown === false ? '—' : formatUsd(row.otherAssetTvl)
      }
    })
    .sort((a, b) => {
      // Sort by total TVL descending
      return b.totalTvlUsd - a.totalTvlUsd
    })
})

// Pools exist (non-zero TVL) but every asset is below the minimum, so the empty
// state must not tell the user to create a duplicate pool.
const hasHiddenPooledAssets = computed(() => state.assetRows.some((row) => row.totalTvlUsd > 0))

const totalTvl = computed(() => {
  // Platform-wide figure: intentionally includes assets hidden by the Explore Assets
  // minimum-TVL filter (it is not the sum of the visible rows).
  // Only sum assetTvl to avoid double-counting (each pool appears in both asset rows)
  return state.assetRows.reduce((sum, row) => sum + row.assetTvl, 0)
})

// Until the first load settles the sum is unknown, so show a skeleton rather than "$0"; after a
// failed load show a dash instead of a misleading zero.
const totalTvlPending = computed(() => !state.hasLoaded && !state.error)
const totalTvlText = computed(() => {
  // No USD prices (trade reporter down, #108): the sum is unknown, not $0.
  if (state.assetRows.some((row) => row.tvlUsdKnown === false)) return '—'
  return state.hasLoaded || !state.error ? formatUsd(totalTvl.value) : '—'
})

const fetchValuations = async (ids: number[]): Promise<BiatecAsset[]> => {
  // USD valuations come from the trade API; skip when not configured for the
  // active network so we never mix in another network's asset metadata.
  if (!isTradeApiConfigured(store.state.env)) return []
  const chunkSize = 20
  const aggregated: BiatecAsset[] = []
  // Each chunk settles on its own (#110): one failing chunk keeps the prices already
  // fetched; the reporter known unreachable stops the rest. Only "every chunk failed" throws.
  // Partial valuations need no flag of their own: this runs only in the on-chain fallback
  // (loadAllAssets), which refreshAssetData enters with the liveDataDegraded banner shown.
  // `unknown`: a rejected request carries an untyped reason; it is rethrown unchanged.
  let lastError: unknown = null
  for (let i = 0; i < ids.length; i += chunkSize) {
    const chunk = ids.slice(i, i + chunkSize)
    try {
      aggregated.push(...(await fetchTradeAssets(store.state.env, { ids: chunk.join(',') })))
    } catch (e) {
      lastError = e
      if (e instanceof TradeApiUnavailableError || isTradeApiOutage(e)) break
    }
  }
  if (lastError !== null && aggregated.length === 0) throw lastError
  return aggregated
}

// ---------------------------------------------------------------------------
// New primary data path: server-computed per-asset stats (TVL/volume/fees/APR)
// from AVMTradeReporter's `api/asset-stat` endpoint + live SignalR pushes.
// Falls back to the on-chain aggregation below (loadAllAssets) if this path
// throws or the trade API isn't configured for the active network.
// ---------------------------------------------------------------------------
const ASSET_STAT_SUBSCRIPTION_KEY = 'all-assets-view-asset-stats'
const ASSET_STAT_PROTOCOL = 'Biatec' as const

// Orval generates every AssetStat field as optional; a row without an assetId is
// unusable, so mapping returns null for it and callers drop those rows.
// Bulk callers (loadAssetStatsFromApi) must batch-register every unknown asset
// via AssetsService.ensureCustomAssets() BEFORE calling this in a `.map()` -
// see that function. assetCatalogById is a computed keyed off
// AssetsService.customAssetsVersion, and Vue recomputes a dirty computed
// synchronously on next access, so by the time this runs, assetCatalogById.value
// already reflects everything the batch call just registered; this function
// doesn't need its own reference to the batch result. The singular
// ensureCustomAsset() fallback below only fires for the single-row SignalR
// update path (upsertAssetStatRow), where one call is fine.
const mapAssetStatToRow = (stat: AssetStat): AssetRow | null => {
  if (stat.assetId === undefined) return null
  const assetId = stat.assetId
  // Register with AssetsService so the asset/currency selectors on the trade and
  // liquidity screens (AssetInfo.vue) list every asset that actually has live
  // pools here, not just the hand-curated catalog. A no-op when already known.
  // A decimals placeholder is corrected with the reporter's decimals here.
  const catalogAsset = assetCatalogById.value.get(assetId)
  // No call when nothing could change (known decimals, or a placeholder this stat cannot
  // correct either): ensureCustomAsset is O(catalog) per call.
  const asset =
    hasKnownDecimals(catalogAsset) || (catalogAsset && stat.decimals == null)
      ? catalogAsset
      : AssetsService.ensureCustomAsset({
          assetId,
          network: store.state.env,
          name: stat.assetName ?? undefined,
          unitName: stat.unitName ?? undefined,
          decimals: stat.decimals ?? undefined
        })
  const decimals = stat.decimals ?? asset?.decimals ?? 0
  // Prefer the curated catalog name over the server-reported one: the native
  // asset (id 0) has no real on-chain params, so the backend reports the same
  // "Algorand"/"ALGO" for every network, while the catalog distinguishes
  // mainnet ALGO from testnet tAlgo (see testnetALGO in AssetsService).
  const name = asset?.name ?? stat.assetName ?? `Asset #${assetId}`
  const code = asset?.code ?? stat.unitName?.toLowerCase() ?? `asa-${assetId}`
  const symbol = asset?.symbol ?? asset?.code ?? stat.unitName ?? code
  return {
    assetId,
    assetName: name,
    assetCode: code,
    assetSymbol: symbol,
    decimals,
    poolCount: stat.poolCount ?? 0,
    // tvlusd is this asset's own side of its pools; tvlOtherUSD is the paired
    // side (missing from backends older than the field, so fall back to 0).
    assetTvl: stat.tvlusd ?? 0,
    otherAssetTvl: stat.tvlOtherUSD ?? 0,
    totalTvlUsd: (stat.tvlusd ?? 0) + (stat.tvlOtherUSD ?? 0),
    usdPrice: stat.priceUSD ?? undefined,
    currentPriceUsd: stat.priceUSD ?? null,
    vwap1dUsd: null,
    vwap7dUsd: null,
    volume1dUsd: stat.volume24hUSD ?? null,
    volume7dUsd: stat.volume7dUSD ?? null,
    fee1dUsd: stat.fees24hUSD ?? null,
    fee7dUsd: stat.fees7dUSD ?? null,
    apr24h: stat.apr24h ?? null,
    apr7d: stat.apr7d ?? null,
    priceLoading: false
  }
}

/** Returns true on success (rows populated), false so callers can fall back. */
const loadAssetStatsFromApi = async (): Promise<boolean> => {
  if (!isTradeApiConfigured(store.state.env)) return false
  try {
    const stats = await fetchAssetStats(store.state.env, {
      protocol: ASSET_STAT_PROTOCOL,
      sortBy: 'TVLUSD',
      direction: 'Desc'
    })
    if (!stats || stats.length === 0) return false

    const missingAssetInputs: CustomAssetInput[] = []
    for (const stat of stats) {
      if (stat.assetId === undefined) continue
      if (hasKnownDecimals(assetCatalogById.value.get(stat.assetId))) continue
      missingAssetInputs.push({
        assetId: stat.assetId,
        network: store.state.env,
        name: stat.assetName ?? undefined,
        unitName: stat.unitName ?? undefined,
        decimals: stat.decimals ?? undefined
      })
    }
    AssetsService.ensureCustomAssets(missingAssetInputs)

    state.assetRows = stats.map(mapAssetStatToRow).filter((row): row is AssetRow => row !== null)
    state.hasLoaded = true
    state.error = ''
    return true
  } catch (error) {
    console.error('Error loading asset stats from API:', error)
    return false
  }
}

const upsertAssetStatRow = (stat: AssetStat) => {
  // Only track the Biatec-protocol figures this view subscribes to; ignore
  // per-protocol pushes for other protocols and the null (combined) variant.
  if (stat.protocol !== ASSET_STAT_PROTOCOL) return
  const row = mapAssetStatToRow(stat)
  if (!row) return
  const idx = state.assetRows.findIndex((r) => r.assetId === stat.assetId)
  if (idx === -1) {
    state.assetRows.push(row)
  } else {
    state.assetRows[idx] = row
  }
}

const buildAssetStatSubscriptionFilter = (): SubscriptionFilter => ({
  RecentBlocks: false,
  RecentTrades: false,
  RecentLiquidity: false,
  RecentPool: false,
  RecentAggregatedPool: false,
  // Also subscribe to brand-new-asset discovery (see handleAssetReceived below) -
  // this fires as soon as AVMTradeReporter first sees the asset (e.g. right after
  // a new pool is created for it), well before its first AssetStat has been
  // computed (that's on AssetStatsBackgroundService's periodic cycle).
  RecentAssets: true,
  RecentAssetStats: true,
  MainAggregatedPools: false,
  PoolsAddresses: [],
  AggregatedPoolsIds: [],
  AssetIds: []
})

const handleAssetStatReceived = (stat: AssetStat) => {
  upsertAssetStatRow(stat)
}

// A brand-new asset (e.g. just paired into a freshly-created pool) reported over
// SignalR before it has any computed stats yet: register it with AssetsService
// (so the trade/liquidity screens' selectors can offer it immediately) and add a
// zero-stat placeholder row so it appears in the table right away instead of only
// once the next AssetStat cycle reaches it.
const handleAssetReceived = (asset: BiatecAsset) => {
  const registered = AssetsService.ensureCustomAsset({
    assetId: asset.index,
    network: store.state.env,
    name: asset.params?.name ?? undefined,
    unitName: asset.params?.unitName ?? undefined,
    decimals: asset.params?.decimals ?? undefined
  })
  if (state.assetRows.some((r) => r.assetId === asset.index)) return
  state.assetRows.push({
    assetId: asset.index,
    assetName: registered.name,
    assetCode: registered.code,
    assetSymbol: registered.symbol,
    decimals: registered.decimals,
    poolCount: 0,
    assetTvl: 0,
    otherAssetTvl: 0,
    totalTvlUsd: 0,
    usdPrice: undefined,
    currentPriceUsd: null,
    vwap1dUsd: null,
    vwap7dUsd: null,
    volume1dUsd: null,
    volume7dUsd: null,
    fee1dUsd: null,
    fee7dUsd: null,
    priceLoading: false
  })
}

const registerAssetStatSubscription = async () => {
  signalrService.onAssetStatReceived(handleAssetStatReceived)
  signalrService.onAssetReceived(handleAssetReceived)
  try {
    await signalrService.registerFilter(
      ASSET_STAT_SUBSCRIPTION_KEY,
      buildAssetStatSubscriptionFilter()
    )
  } catch (error) {
    console.error('AllAssetsView: failed to subscribe to asset-stat updates', error)
  }
}

const unregisterAssetStatSubscription = async () => {
  signalrService.unsubscribeFromAssetStatUpdates(handleAssetStatReceived)
  signalrService.unsubscribeFromAssetUpdates(handleAssetReceived)
  try {
    await signalrService.unregisterFilter(ASSET_STAT_SUBSCRIPTION_KEY)
  } catch (error) {
    console.error('AllAssetsView: failed to unsubscribe from asset-stat updates', error)
  }
}

/** Primary entry point: try the live asset-stat REST path, fall back on-chain. */
const refreshAssetData = async (showLoading = true) => {
  const shouldShowLoader = showLoading && !state.hasLoaded
  if (shouldShowLoader) {
    state.isLoading = true
  }
  try {
    const liveOk = await loadAssetStatsFromApi()
    state.liveDataDegraded = !liveOk
    if (!liveOk) {
      await loadAllAssets(showLoading)
    }
  } finally {
    if (shouldShowLoader) {
      state.isLoading = false
    }
  }
}

const loadAllAssets = async (showLoading = true) => {
  const e2eData = getE2EData()
  if (e2eData?.assetRows?.length) {
    state.assetRows = e2eData.assetRows.map((row) => ({
      ...row,
      priceLoading: row.priceLoading ?? false
    }))
    console.log('E2E asset rows loaded', state.assetRows)
    const poolsByAsset = new Map<number, { assetA: number; assetB: number; appId: bigint }[]>()
    for (const pool of e2eData.pools ?? []) {
      const poolInfo = {
        assetA: pool.assetA,
        assetB: pool.assetB,
        appId: BigInt(pool.appId)
      }
      if (!poolsByAsset.has(pool.assetA)) {
        poolsByAsset.set(pool.assetA, [])
      }
      poolsByAsset.get(pool.assetA)!.push(poolInfo)
      if (!poolsByAsset.has(pool.assetB)) {
        poolsByAsset.set(pool.assetB, [])
      }
      poolsByAsset.get(pool.assetB)!.push(poolInfo)
    }
    state.poolsByAsset = poolsByAsset
    state.isLoading = false
    state.error = ''
    state.hasLoaded = true
    return
  }

  if (!activeNetworkConfig.value) {
    state.assetRows = []
    state.error = ''
    return
  }

  const requestId = ++loadToken.value
  const shouldShowLoader = showLoading && !state.hasLoaded
  if (shouldShowLoader) {
    state.isLoading = true
  }
  state.error = ''

  try {
    if (!store?.state?.clientPP?.appId) {
      throw new Error('Pool Provider App ID is not set in the store.')
    }

    // Captured together (setChain sets both at once): a network switch during this load
    // must not file one chain's asset params (cache, registry) under the other chain.
    const network = store.state.env
    const metaAlgod = algodForEnv(store.state)

    // Get all pools with empty assetId (0) to get all pools
    const allPools = await getPools({
      // the env's algod, like the asset params below: one chain per load
      algod: metaAlgod,
      assetId: 0n,
      poolProviderAppId: store.state.clientPP.appId
    })

    if (requestId !== loadToken.value) {
      if (shouldShowLoader) {
        state.isLoading = false
      }
      return
    }

    // Create dummy signer for status calls
    const dummySigner = getDummySigner()

    // Store pool information for volume aggregation later
    interface PoolInfo {
      assetA: number
      assetB: number
      appId: bigint
    }
    const poolsByAsset = new Map<number, PoolInfo[]>()

    // Aggregate data by asset
    // Store contributions from other assets separately to calculate USD correctly
    const assetDataMap = new Map<
      number,
      {
        poolCount: number
        assetTvl: number // TVL when this asset is the primary asset (Asset A) in base units
        otherAssetTvlContributions: Map<number, number> // assetId -> balance in base units
      }
    >()

    const assetIds = new Set<number>()

    // Only needed for status() calls: a network without pools still loads (empty table).
    if (allPools.length > 0 && !store.state.clientConfig?.appId) {
      throw new Error('Biatec Config Provider App ID is not set in the store.')
    }
    const configAppId = store.state.clientConfig?.appId ?? 0n
    const clientPP = store.state.clientPP

    // One status() call per pool, a few in parallel: one by one this fallback (used while
    // the trade reporter is down) took minutes before the first row appeared (#108).
    const poolStatus = (pool: (typeof allPools)[number]) =>
      new BiatecClammPoolClient({
        algorand: clientPP.algorand,
        appId: pool.appId,
        defaultSender: dummySigner.address,
        defaultSigner: dummySigner.transactionSigner
      }).status({
        args: {
          appBiatecConfigProvider: configAppId,
          assetA: pool.assetA,
          assetB: pool.assetB,
          assetLp: pool.lpTokenId
        },
        assetReferences: [pool.assetA, pool.assetB]
      })
    const statuses = await mapWithConcurrency(allPools, POOL_STATUS_CONCURRENCY, poolStatus)
    // A rate-limited burst must not silently drop pools: retry the failed ones one by one.
    const failedIndexes = statuses.flatMap((result, index) => (result.ok ? [] : [index]))
    if (failedIndexes.length > 0 && requestId === loadToken.value) {
      const retried = await mapWithConcurrency(failedIndexes, 1, (index) =>
        poolStatus(allPools[index]!)
      )
      retried.forEach((result, i) => {
        if (result.ok) statuses[failedIndexes[i]!] = result
      })
    }

    if (requestId !== loadToken.value) {
      if (shouldShowLoader) state.isLoading = false
      return
    }

    // Process each pool to get TVL data
    for (const [poolIndex, pool] of allPools.entries()) {
      try {
        const statusResult = statuses[poolIndex]!
        if (!statusResult.ok) throw statusResult.error
        const status = statusResult.value

        const assetAId = Number(pool.assetA)
        const assetBId = Number(pool.assetB)

        assetIds.add(assetAId)
        assetIds.add(assetBId)

        // Store pool information for both assets for volume aggregation
        const poolInfo: PoolInfo = {
          assetA: assetAId,
          assetB: assetBId,
          appId: pool.appId
        }

        if (!poolsByAsset.has(assetAId)) {
          poolsByAsset.set(assetAId, [])
        }
        poolsByAsset.get(assetAId)!.push(poolInfo)

        if (!poolsByAsset.has(assetBId)) {
          poolsByAsset.set(assetBId, [])
        }
        poolsByAsset.get(assetBId)!.push(poolInfo)

        // Get or initialize asset A data
        // For Asset A: it's the primary asset in this pool
        const dataA = assetDataMap.get(assetAId) || {
          poolCount: 0,
          assetTvl: 0,
          otherAssetTvlContributions: new Map<number, number>()
        }
        dataA.poolCount += 1
        dataA.assetTvl += Number(status.realABalance || 0n)
        // Asset A sees Asset B's balance as other asset TVL
        const currentBContribution = dataA.otherAssetTvlContributions.get(assetBId) || 0
        dataA.otherAssetTvlContributions.set(
          assetBId,
          currentBContribution + Number(status.realBBalance || 0n)
        )
        assetDataMap.set(assetAId, dataA)

        // Get or initialize asset B data
        // For Asset B: it's the primary asset in this pool
        const dataB = assetDataMap.get(assetBId) || {
          poolCount: 0,
          assetTvl: 0,
          otherAssetTvlContributions: new Map<number, number>()
        }
        dataB.poolCount += 1
        dataB.assetTvl += Number(status.realBBalance || 0n)
        // Asset B sees Asset A's balance as other asset TVL
        const currentAContribution = dataB.otherAssetTvlContributions.get(assetAId) || 0
        dataB.otherAssetTvlContributions.set(
          assetAId,
          currentAContribution + Number(status.realABalance || 0n)
        )
        assetDataMap.set(assetBId, dataB)
      } catch (error) {
        console.error(`Error processing pool ${pool.appId}:`, error)
      }
    }

    // Fetch USD valuations for all assets
    const valuationMap = new Map<number, BiatecAsset>()
    if (assetIds.size > 0) {
      try {
        const valuations = await fetchValuations(Array.from(assetIds))
        valuations.forEach((asset) => {
          valuationMap.set(Number(asset.index), asset)
        })
      } catch (valuationError) {
        console.error('Error fetching valuations:', valuationError)
      }
    }
    // Superseded, or the network changed meanwhile (the valuations may be the new
    // network's): register nothing from this load.
    if (requestId !== loadToken.value || network !== store.state.env) {
      if (shouldShowLoader) state.isLoading = false
      return
    }

    // Assets neither the catalog nor the reporter knows (reporter down): read their
    // params from algod - a guessed 0 decimals would mis-scale every amount (#108).
    const algodParams = new Map<number, AlgodAssetParams>()
    const needAlgod = Array.from(assetDataMap.keys()).filter(
      (id) =>
        !hasKnownDecimals(assetCatalogById.value.get(id)) &&
        valuationMap.get(id)?.params?.decimals === undefined
    )
    if (needAlgod.length > 0) {
      try {
        const found = await fetchAlgodAssetParamsCached(network, metaAlgod, needAlgod)
        found.forEach((params, id) => algodParams.set(id, params))
      } catch (paramsError) {
        console.error('Error fetching asset params from algod:', paramsError)
      }
      if (requestId !== loadToken.value) {
        if (shouldShowLoader) state.isLoading = false
        return
      }
    }
    const metaOf = (assetId: number) => {
      const valuation = valuationMap.get(assetId)?.params
      const fromAlgod = algodParams.get(assetId)
      return {
        name: valuation?.name ?? fromAlgod?.name,
        unitName: valuation?.unitName ?? fromAlgod?.unitName,
        decimals: valuation?.decimals ?? fromAlgod?.decimals
      }
    }

    // Build asset rows
    const nextAssetRows: AssetRow[] = []
    // Build a quick lookup of existing dynamic metrics to preserve them across background refreshes
    const existingMetrics = new Map<
      number,
      Pick<
        AssetRow,
        | 'currentPriceUsd'
        | 'vwap1dUsd'
        | 'vwap7dUsd'
        | 'volume1dUsd'
        | 'volume7dUsd'
        | 'fee1dUsd'
        | 'fee7dUsd'
      >
    >()
    for (const r of state.assetRows) {
      existingMetrics.set(r.assetId, {
        currentPriceUsd: r.currentPriceUsd,
        vwap1dUsd: r.vwap1dUsd,
        vwap7dUsd: r.vwap7dUsd,
        volume1dUsd: r.volume1dUsd,
        volume7dUsd: r.volume7dUsd,
        fee1dUsd: r.fee1dUsd,
        fee7dUsd: r.fee7dUsd
      })
    }
    // Register every not-yet-known asset with a live pool in one batch call
    // (see AssetsService.ensureCustomAssets) instead of one ensureCustomAsset()
    // call per asset in the loop below - the per-item form is O(n^2) and was
    // measured to freeze the tab on a cold customAssets cache.
    const missingAssetInputs: CustomAssetInput[] = []
    for (const assetId of assetDataMap.keys()) {
      if (hasKnownDecimals(assetCatalogById.value.get(assetId))) continue
      const meta = metaOf(assetId)
      // Unknown decimals are registered as a flagged placeholder (decimalsUnknown), so the
      // row's code resolves for its actions and the next source that knows them corrects it.
      missingAssetInputs.push({
        assetId,
        network: network,
        name: meta.name ?? undefined,
        unitName: meta.unitName ?? undefined,
        decimals: meta.decimals
      })
    }
    // The batch's own results are used per row below (they also cover an id-0 native
    // asset registered for a network without a curated ALGO entry, which the
    // env-filtered assetCatalogById would miss), so the loop never calls
    // ensureCustomAsset (O(catalog) each) once per asset.
    const registeredById = new Map(
      AssetsService.ensureCustomAssets(missingAssetInputs).map((a) => [Number(a.assetId), a])
    )

    for (const [assetId, data] of assetDataMap.entries()) {
      const valuation = valuationMap.get(assetId)
      // Every asset with a live pool is registered (batch above) so the selectors on the
      // trade and liquidity screens list it; a decimals placeholder was corrected there
      // when the reporter or algod knew the decimals.
      const meta = metaOf(assetId)
      const catalogAsset = assetCatalogById.value.get(assetId)
      const asset = hasKnownDecimals(catalogAsset)
        ? catalogAsset
        : (registeredById.get(assetId) ?? catalogAsset)

      // Get asset information from catalog or valuation/algod or fallback
      const decimals = asset?.decimals ?? meta.decimals ?? 0
      const name = asset?.name ?? meta.name ?? `Asset #${assetId}`
      const code = asset?.code ?? meta.unitName?.toLowerCase() ?? `asa-${assetId}`
      const symbol = asset?.symbol ?? asset?.code ?? meta.unitName ?? code

      const usdPrice = valuation?.priceUSD

      // Calculate TVL in USD for this asset (when it's primary)
      const assetTvl = data.assetTvl / 10 ** decimals
      const assetTvlUsd = usdPrice ? assetTvl * usdPrice : 0

      // Calculate Other Asset TVL in USD by summing contributions from each other asset
      // Each contribution is in that asset's base units, so we need to use that asset's decimals and price
      let otherAssetTvlUsd = 0
      for (const [otherAssetId, otherAssetBalance] of data.otherAssetTvlContributions.entries()) {
        const otherValuation = valuationMap.get(otherAssetId)
        const otherAsset = assetCatalogById.value.get(otherAssetId)
        const otherDecimals = otherAsset?.decimals ?? otherValuation?.params?.decimals ?? 0
        const otherUsdPrice = otherValuation?.priceUSD || 0

        const otherAssetAmount = otherAssetBalance / 10 ** otherDecimals
        otherAssetTvlUsd += otherAssetAmount * otherUsdPrice
      }

      const totalTvlUsd = assetTvlUsd + otherAssetTvlUsd

      const preserved = existingMetrics.get(assetId)
      nextAssetRows.push({
        assetId,
        assetName: name,
        assetCode: code,
        assetSymbol: symbol,
        decimals,
        poolCount: data.poolCount,
        assetTvl: assetTvlUsd,
        otherAssetTvl: otherAssetTvlUsd,
        totalTvlUsd,
        // Unknown only when no USD prices could be loaded at all; with valuations, a
        // missing price is a $0 side and the $100 minimum applies as usual.
        tvlUsdKnown: valuationMap.size > 0 || usdPrice !== undefined,
        hasLiquidity:
          data.assetTvl > 0 ||
          Array.from(data.otherAssetTvlContributions.values()).some((balance) => balance > 0),
        usdPrice,
        // Preserve previously computed dynamic metrics when present; only set currentPriceUsd initially if absent
        currentPriceUsd: preserved?.currentPriceUsd ?? (usdPrice || null),
        vwap1dUsd: preserved?.vwap1dUsd ?? null,
        vwap7dUsd: preserved?.vwap7dUsd ?? null,
        volume1dUsd: preserved?.volume1dUsd ?? null,
        volume7dUsd: preserved?.volume7dUsd ?? null,
        fee1dUsd: preserved?.fee1dUsd ?? null,
        fee7dUsd: preserved?.fee7dUsd ?? null,
        priceLoading: false
      })
    }

    state.assetRows = nextAssetRows
    state.poolsByAsset = poolsByAsset
    state.hasLoaded = true

    // Load price data asynchronously without blocking the UI
    void loadAllPriceData()
  } catch (error) {
    if (requestId !== loadToken.value) {
      if (shouldShowLoader) {
        state.isLoading = false
      }
      return
    }
    state.error = error instanceof Error ? error.message : String(error)
    if (!state.hasLoaded) {
      state.assetRows = []
    }
  } finally {
    if (requestId === loadToken.value && shouldShowLoader) {
      state.isLoading = false
    }
  }
}

const loadPriceDataForAsset = async (
  assetRow: AssetRow,
  priceCache: Map<string, Promise<AppPoolInfo | undefined>>
) => {
  // Only skip if service unavailable or no USD price basis
  if (!store.state.clientPP || !assetRow.usdPrice) {
    return
  }

  const rowIndex = state.assetRows.findIndex((r) => r.assetId === assetRow.assetId)
  if (rowIndex === -1) return

  try {
    const signer = getDummySigner()
    const pools = state.poolsByAsset.get(assetRow.assetId) || []

    let totalVolume1dUsd = 0
    let totalVolume7dUsd = 0
    let weightedPrice1d = 0
    let weightedPrice7d = 0
    let totalWeight1d = 0
    let totalWeight7d = 0
    let totalFee1dUsd = 0
    let totalFee7dUsd = 0
    const assetUsdPrice = assetRow.usdPrice ?? 0

    for (const pool of pools) {
      const poolKey = `${pool.assetA}-${pool.assetB}-${pool.appId.toString()}`
      let pricePromise = priceCache.get(poolKey)
      if (!pricePromise) {
        pricePromise = store.state.clientPP
          .getPrice({
            args: {
              appPoolId: 0,
              assetA: BigInt(pool.assetA),
              assetB: BigInt(pool.assetB)
            },
            sender: signer.address,
            signer: signer.transactionSigner
          })
          .catch((error) => {
            console.error(`Error loading price data for pool ${pool.appId}:`, error)
            return undefined
          })
        priceCache.set(poolKey, pricePromise)
      }

      const price = await pricePromise
      if (!price) {
        continue
      }

      const weightedPeriods = computeWeightedPeriods(price)

      const assetBId = pool.assetB
      const assetBData = state.assetRows.find((r) => r.assetId === assetBId)
      const assetBUsdPrice = assetBData?.usdPrice || 0

      const pairedAssetId = pool.assetA === assetRow.assetId ? pool.assetB : pool.assetA
      const pairedAsset = state.assetRows.find((r) => r.assetId === pairedAssetId)
      const pairedUsdPrice = pairedAsset?.usdPrice || 0

      if (weightedPeriods.period2?.volume && assetBUsdPrice > 0) {
        const volume1d = weightedPeriods.period2.volume / 1e9
        const volume1dUsd = volume1d * assetBUsdPrice
        totalVolume1dUsd += volume1dUsd

        const vwap1d = weightedPeriods.period2.price / 1e9
        const thisAssetVwap1dUsd =
          pool.assetA === assetRow.assetId
            ? vwap1d * pairedUsdPrice
            : pairedUsdPrice / (vwap1d || 1)
        weightedPrice1d += thisAssetVwap1dUsd * volume1dUsd
        totalWeight1d += volume1dUsd
      }

      if (weightedPeriods.period3?.volume && assetBUsdPrice > 0) {
        const volume7d = weightedPeriods.period3.volume / 1e9
        const volume7dUsd = volume7d * assetBUsdPrice
        totalVolume7dUsd += volume7dUsd

        const vwap7d = weightedPeriods.period3.price / 1e9
        const thisAssetVwap7dUsd =
          pool.assetA === assetRow.assetId
            ? vwap7d * pairedUsdPrice
            : pairedUsdPrice / (vwap7d || 1)
        weightedPrice7d += thisAssetVwap7dUsd * volume7dUsd
        totalWeight7d += volume7dUsd
      }

      const feeSuffix = pool.assetA === assetRow.assetId ? 'A' : 'B'
      const priceRecord = price as Record<string, bigint | number | undefined>
      const fee1dRaw = toNumber(priceRecord[`period2NowFee${feeSuffix}`])
      const fee7dRaw = toNumber(priceRecord[`period3NowFee${feeSuffix}`])

      if (fee1dRaw > 0 && assetUsdPrice > 0) {
        totalFee1dUsd += (fee1dRaw / 1e9) * assetUsdPrice
      }

      if (fee7dRaw > 0 && assetUsdPrice > 0) {
        totalFee7dUsd += (fee7dRaw / 1e9) * assetUsdPrice
      }
    }

    const vwap1dUsd = totalWeight1d > 0 ? weightedPrice1d / totalWeight1d : null
    const vwap7dUsd = totalWeight7d > 0 ? weightedPrice7d / totalWeight7d : null

    const updatedRowIndex = state.assetRows.findIndex((r) => r.assetId === assetRow.assetId)
    if (updatedRowIndex !== -1) {
      state.assetRows[updatedRowIndex].vwap1dUsd = vwap1dUsd
      state.assetRows[updatedRowIndex].vwap7dUsd = vwap7dUsd
      state.assetRows[updatedRowIndex].volume1dUsd = totalVolume1dUsd > 0 ? totalVolume1dUsd : null
      state.assetRows[updatedRowIndex].volume7dUsd = totalVolume7dUsd > 0 ? totalVolume7dUsd : null
      state.assetRows[updatedRowIndex].fee1dUsd = totalFee1dUsd > 0 ? totalFee1dUsd : null
      state.assetRows[updatedRowIndex].fee7dUsd = totalFee7dUsd > 0 ? totalFee7dUsd : null
    }
  } catch (error) {
    console.error(`Error loading price data for asset ${assetRow.assetId}:`, error)
  }
}

const loadAllPriceData = async () => {
  // Load price data for each asset asynchronously
  const priceCache = new Map<string, Promise<AppPoolInfo | undefined>>()
  const promises = state.assetRows.map((row) => loadPriceDataForAsset(row, priceCache))
  await Promise.allSettled(promises)
}

const onRefresh = () => {
  void refreshAssetData(!state.hasLoaded)
}

// --- Create a pool for any Algorand asset pair (shared with the LP dashboard) ---
const {
  showCreatePool,
  createPoolInitialBase,
  openCreatePool,
  openCreatePoolForAsset,
  onCreatePool
} = useCreatePool()

const resolveRouteCurrency = (assetCode: string) => {
  const selectedCurrency = store.state.currencyCode || 'algo'
  if (!assetCode) {
    return selectedCurrency
  }
  return assetCode.toLowerCase() === selectedCurrency.toLowerCase() ? 'algo' : selectedCurrency
}

// Routes to the most liquid EXISTING pair for this asset (see CLAUDE.md
// "Pair-driven asset selection") rather than a static default quote, so the
// counterparty is always one this asset actually has a pool with. Falls
// back to the previous static-quote behaviour when the asset has no pool
// (e.g. while the pair graph is still loading).
const onSwap = (assetCode: string) => {
  const network = store.state.env || 'algorand'
  const asset = AssetsService.getAsset(assetCode, network)
  const best = asset ? poolPairs.mostLiquidPool(asset.assetId) : null
  const otherAsset = best ? AssetsService.getAssetById(best.otherAssetId, network) : null
  router.push({
    name: 'tradeWithAssets',
    params: {
      network,
      assetCode: assetCode,
      currencyCode: otherAsset ? otherAsset.code : resolveRouteCurrency(assetCode)
    }
  })
}

// Plus button: go straight to the most liquid EXISTING pool of this asset
// (see CLAUDE.md "Pair-driven asset selection") rather than a static default
// quote. Falls back to opening the create-pool dialog pre-filled with this
// asset as the base when it has no pool yet.
const onAddLiquidity = (assetCode: string) => {
  const network = store.state.env || 'algorand'
  const asset = AssetsService.getAsset(assetCode, network)
  const best = asset ? poolPairs.mostLiquidPool(asset.assetId) : null
  if (!asset || !best) {
    openCreatePoolForAsset(assetCode)
    return
  }
  const otherAsset = AssetsService.getAssetById(best.otherAssetId, network)
  if (!otherAsset) {
    openCreatePoolForAsset(assetCode)
    return
  }
  router.push({
    name: 'add-liquidity',
    params: {
      network,
      assetCode: asset.code,
      currencyCode: otherAsset.code,
      ammAppId: best.pool.appId.toString()
    }
  })
}

// When the selected network changes, drop the previous network's assets
// immediately (don't show stale rows) and reload for the new chain.
watch(
  () => store.state.env,
  () => {
    loadToken.value++ // invalidate any in-flight load for the old network
    state.assetRows = []
    state.poolsByAsset = new Map()
    state.error = ''
    state.hasLoaded = false
    void refreshAssetData()
  }
)

onMounted(() => {
  void refreshAssetData()
  // Live updates now arrive over SignalR (AssetStat channel) instead of a
  // 20s polling interval.
  void registerAssetStatSubscription()
})

onMounted(() => {
  lastFitWidth = window.innerWidth
  lastFitHeight = window.innerHeight
  window.addEventListener('resize', scheduleFitRows)
  void nextTick(fitRowsToViewport)
})

onUnmounted(() => {
  window.removeEventListener('resize', scheduleFitRows)
  if (fitTimer) clearTimeout(fitTimer)
  void unregisterAssetStatSubscription()
})

// The first rows render with the fallback height; re-measure once data / loading settles.
watch(
  () =>
    `${state.isLoading}|${aggregatedAssetRows.value.length}|${state.error}|${state.liveDataDegraded}`,
  () => void nextTick(fitRowsToViewport)
)
</script>

<template>
  <Layout :authRequired="false">
    <div class="flex w-full flex-col gap-4 py-2">
      <!-- Hero: a photo per theme (public/images/landing-hero*.jpg, Unsplash licence) under a gradient
           that keeps the text readable: bright daylight London + dark text in the light theme,
           Manhattan at sunset + white text in the dark theme. -->
      <div class="relative px-2">
        <div class="landing-hero absolute inset-0 rounded-xl shadow-sm" aria-hidden="true"></div>
        <div class="relative flex min-h-44 flex-col justify-center gap-6 p-4 sm:p-6 rounded-xl">
          <div class="flex flex-col gap-2 animate-fade-in">
            <div class="flex flex-col lg:flex-row lg:justify-between gap-2">
              <!-- Title and subtitle container -->
              <div class="flex flex-col gap-1">
                <h1
                  class="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 dark:text-white animate-slide-in-left"
                >
                  {{ t('views.allAssets.title') }}
                </h1>
                <p class="text-sm text-slate-700 dark:text-white/85 animate-fade-in-delayed">
                  {{ t('views.allAssets.subtitle') }}
                </p>
              </div>
              <!-- Total TVL Box + Create pool on wide screens -->
              <div class="hidden lg:flex items-center gap-3 animate-slide-in-right lg:self-center">
                <div
                  class="rounded-lg border border-slate-300/70 bg-white/75 dark:border-white/20 dark:bg-slate-900/55 backdrop-blur-sm p-3 shadow-sm hover:shadow-md transition-shadow duration-200"
                >
                  <div class="flex flex-col items-center text-center">
                    <span
                      class="text-xs font-medium text-slate-600 dark:text-white/70 uppercase tracking-wide"
                    >
                      {{ t('views.allAssets.totalTvl') }}
                    </span>
                    <ProgressSpinner
                      v-if="totalTvlPending"
                      class="!h-7 !w-7 mt-1"
                      :stroke-width="5"
                      :aria-label="t('views.allAssets.totalTvl')"
                    />
                    <span v-else class="text-lg font-bold text-slate-900 dark:text-white mt-1">
                      {{ totalTvlText }}
                    </span>
                  </div>
                </div>
                <Button
                  icon="pi pi-plus"
                  :label="t('views.allAssets.createPool')"
                  @click="openCreatePool()"
                  v-tooltip.top="t('views.allAssets.createPoolHint')"
                />
              </div>
            </div>
            <!-- Create pool button on mobile -->
            <div class="flex lg:hidden">
              <Button
                icon="pi pi-plus"
                :label="t('views.allAssets.createPool')"
                class="w-full"
                @click="openCreatePool()"
              />
            </div>
            <!-- Total TVL Box on mobile/small screens -->
            <div class="flex lg:hidden justify-center animate-fade-in-delayed">
              <div
                class="rounded-lg border border-slate-300/70 bg-white/75 dark:border-white/20 dark:bg-slate-900/55 backdrop-blur-sm p-4 shadow-sm hover:shadow-md transition-shadow duration-200"
              >
                <div class="flex flex-col items-center text-center">
                  <span
                    class="text-xs font-medium text-slate-600 dark:text-white/70 uppercase tracking-wide"
                  >
                    {{ t('views.allAssets.totalTvl') }}
                  </span>
                  <ProgressSpinner
                    v-if="totalTvlPending"
                    class="!h-7 !w-7 mt-1"
                    :stroke-width="5"
                    :aria-label="t('views.allAssets.totalTvl')"
                  />
                  <span v-else class="text-xl font-bold text-slate-900 dark:text-white mt-1">
                    {{ totalTvlText }}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
      <Card class="mx-0 assets-panel">
        <template #content>
          <Message v-if="state.error" severity="error" class="mb-3">
            {{ t('views.allAssets.errors.loadFailed', { message: state.error }) }}
          </Message>
          <Message
            v-else-if="state.liveDataDegraded"
            severity="warn"
            class="mb-3"
            :closable="false"
          >
            {{ t('views.allAssets.liveDataDegraded') }}
          </Message>
          <div class="flex flex-wrap items-stretch justify-end gap-2 mb-3">
            <MultiSelect
              :modelValue="visibleColumnIds"
              @update:modelValue="onColumnSelectionChange"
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
            <Button
              icon="pi pi-refresh"
              severity="secondary"
              outlined
              :label="t('views.allAssets.actions.refresh')"
              :loading="state.isLoading"
              @click="onRefresh"
            />
          </div>
          <!-- Standalone v-if (not chained off the Message pair above — the column
               picker toolbar sits between them, and v-else-if requires an adjacent
               v-if sibling). Same conditions the old chain expressed. -->
          <div
            v-if="
              !state.error &&
              !state.liveDataDegraded &&
              !state.isLoading &&
              aggregatedAssetRows.length === 0
            "
            class="flex flex-col items-center text-center gap-3 py-10"
          >
            <div
              class="w-14 h-14 rounded-2xl flex items-center justify-center"
              style="background: var(--brand-soft)"
            >
              <i class="pi pi-folder-plus text-2xl" style="color: var(--brand)"></i>
            </div>
            <div class="flex flex-col gap-1 max-w-md">
              <span class="text-lg font-semibold text-strong">{{
                t('views.allAssets.emptyAssets')
              }}</span>
              <span class="text-sm text-muted">{{
                t(
                  hasHiddenPooledAssets
                    ? 'views.allAssets.emptyBelowMinTvl'
                    : 'views.allAssets.emptyCta'
                )
              }}</span>
            </div>
            <Button
              icon="pi pi-plus"
              :label="t('views.allAssets.createPool')"
              @click="openCreatePool()"
            />
          </div>
          <div v-if="state.isLoading" class="flex flex-col gap-2">
            <div v-for="n in 8" :key="n" class="flex items-center gap-6">
              <Skeleton width="14rem" height="1rem" />
              <Skeleton width="8rem" height="1rem" />
              <Skeleton width="6rem" height="1rem" />
              <Skeleton width="6rem" height="1rem" />
            </div>
          </div>
          <div v-else ref="tableWrapper">
            <DataTable
              :value="aggregatedAssetRows"
              dataKey="assetId"
              responsiveLayout="scroll"
              class="assets-table rounded-lg overflow-hidden animate-fade-in"
              sortMode="multiple"
              v-model:multiSortMeta="multiSortMeta"
              paginator
              v-model:first="firstRow"
              :rows="rowsPerPage"
              paginatorTemplate="FirstPageLink PrevPageLink PageLinks NextPageLink LastPageLink CurrentPageReport"
              :currentPageReportTemplate="pageReportTemplate"
            >
              <Column v-if="isColumnVisible('asset')" sortable field="assetName">
                <template #header>
                  <span v-tooltip.top="t('tooltips.tables.assetId')">{{
                    t('views.allAssets.table.asset')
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
                v-if="isColumnVisible('assetTvl')"
                field="assetTvl"
                sortable
                headerClass="text-right"
              >
                <template #header>
                  <span
                    class="block w-full text-right"
                    v-tooltip.top="t('tooltips.tables.assetTvl')"
                    >{{ t('views.allAssets.table.assetTvl') }}</span
                  >
                </template>
                <template #body="{ data }">
                  <span class="text-right block">{{ data.formattedAssetTvl }}</span>
                </template>
              </Column>
              <Column
                v-if="isColumnVisible('otherAssetTvl')"
                field="otherAssetTvl"
                sortable
                headerClass="text-right"
              >
                <template #header>
                  <span
                    class="block w-full text-right"
                    v-tooltip.top="t('tooltips.tables.otherAssetTvl')"
                    >{{ t('views.allAssets.table.otherAssetTvl') }}</span
                  >
                </template>
                <template #body="{ data }">
                  <span class="text-right block">{{ data.formattedOtherAssetTvl }}</span>
                </template>
              </Column>
              <Column
                v-if="isColumnVisible('totalTvl')"
                field="totalTvlUsd"
                sortable
                headerClass="text-right"
              >
                <template #header>
                  <span
                    class="block w-full text-right"
                    v-tooltip.top="t('tooltips.tables.totalTvl')"
                    >{{ t('views.allAssets.table.totalTvl') }}</span
                  >
                </template>
                <template #body="{ data }">
                  <span class="font-semibold text-right block">{{ data.formattedTotalTvl }}</span>
                </template>
              </Column>
              <Column
                v-if="isColumnVisible('currentPrice')"
                field="currentPriceUsd"
                sortable
                headerClass="text-right"
              >
                <template #header>
                  <span
                    class="block w-full text-right"
                    v-tooltip.top="t('tooltips.tables.currentPrice')"
                    >{{ t('views.allAssets.table.currentPrice') }}</span
                  >
                </template>
                <template #body="{ data }">
                  <div
                    v-if="isInitialLoading && data.currentPriceUsd === null"
                    class="flex items-center justify-end gap-1"
                  >
                    <i class="pi pi-spinner animate-spin text-xs"></i>
                  </div>
                  <span v-else-if="data.currentPriceUsd !== null" class="text-right block">{{
                    formatUsd(data.currentPriceUsd)
                  }}</span>
                  <span v-else class="text-gray-500 dark:text-gray-400 text-right block">N/A</span>
                </template>
              </Column>
              <!-- <Column field="vwap1dUsd" :header="t('views.allAssets.table.vwap1d')" sortable>
                <template #body="{ data }">
                  <div v-if="data.priceLoading" class="flex items-center justify-end gap-1">
                    <i class="pi pi-spinner animate-spin text-xs"></i>
                  </div>
                  <span v-else-if="data.vwap1dUsd !== null" class="text-right block">{{
                    formatUsd(data.vwap1dUsd)
                  }}</span>
                  <span v-else class="text-gray-500 dark:text-gray-400 text-right block">N/A</span>
                </template>
              </Column>
              <Column field="vwap7dUsd" :header="t('views.allAssets.table.vwap7d')" sortable>
                <template #body="{ data }">
                  <div v-if="data.priceLoading" class="flex items-center justify-end gap-1">
                    <i class="pi pi-spinner animate-spin text-xs"></i>
                  </div>
                  <span v-else-if="data.vwap7dUsd !== null" class="text-right block">{{
                    formatUsd(data.vwap7dUsd)
                  }}</span>
                  <span v-else class="text-gray-500 dark:text-gray-400 text-right block">N/A</span>
                </template>
              </Column> -->
              <Column
                v-if="isColumnVisible('volume1d')"
                field="volume1dUsd"
                sortable
                headerClass="text-right"
              >
                <template #header>
                  <span
                    class="block w-full text-right"
                    v-tooltip.top="t('tooltips.tables.volume1d')"
                    >{{ t('views.allAssets.table.volume1d') }}</span
                  >
                </template>
                <template #body="{ data }">
                  <div
                    v-if="isInitialLoading && data.volume1dUsd === null"
                    class="flex items-center justify-end gap-1"
                  >
                    <i class="pi pi-spinner animate-spin text-xs"></i>
                  </div>
                  <span v-else-if="data.volume1dUsd !== null" class="text-right block">{{
                    formatUsd(data.volume1dUsd)
                  }}</span>
                  <span v-else class="text-gray-500 dark:text-gray-400 text-right block">N/A</span>
                </template>
              </Column>
              <Column
                v-if="isColumnVisible('fees1d')"
                field="fee1dUsd"
                sortable
                headerClass="text-right"
              >
                <template #header>
                  <span
                    class="block w-full text-right"
                    v-tooltip.top="t('tooltips.tables.fees1d')"
                    >{{ t('views.allAssets.table.fees1d') }}</span
                  >
                </template>
                <template #body="{ data }">
                  <div
                    v-if="isInitialLoading && data.fee1dUsd === null"
                    class="flex items-center justify-end gap-1"
                  >
                    <i class="pi pi-spinner animate-spin text-xs"></i>
                  </div>
                  <span v-else-if="data.fee1dUsd !== null" class="text-right block">{{
                    formatUsd(data.fee1dUsd)
                  }}</span>
                  <span v-else class="text-gray-500 dark:text-gray-400 text-right block">N/A</span>
                </template>
              </Column>
              <Column
                v-if="isColumnVisible('volume7d')"
                field="volume7dUsd"
                sortable
                headerClass="text-right"
              >
                <template #header>
                  <span
                    class="block w-full text-right"
                    v-tooltip.top="t('tooltips.tables.volume7d')"
                    >{{ t('views.allAssets.table.volume7d') }}</span
                  >
                </template>
                <template #body="{ data }">
                  <div
                    v-if="isInitialLoading && data.volume7dUsd === null"
                    class="flex items-center justify-end gap-1"
                  >
                    <i class="pi pi-spinner animate-spin text-xs"></i>
                  </div>
                  <span v-else-if="data.volume7dUsd !== null" class="text-right block">{{
                    formatUsd(data.volume7dUsd)
                  }}</span>
                  <span v-else class="text-gray-500 dark:text-gray-400 text-right block">N/A</span>
                </template>
              </Column>
              <Column
                v-if="isColumnVisible('fees7d')"
                field="fee7dUsd"
                sortable
                headerClass="text-right"
              >
                <template #header>
                  <span
                    class="block w-full text-right"
                    v-tooltip.top="t('tooltips.tables.fees7d')"
                    >{{ t('views.allAssets.table.fees7d') }}</span
                  >
                </template>
                <template #body="{ data }">
                  <div
                    v-if="isInitialLoading && data.fee7dUsd === null"
                    class="flex items-center justify-end gap-1"
                  >
                    <i class="pi pi-spinner animate-spin text-xs"></i>
                  </div>
                  <span v-else-if="data.fee7dUsd !== null" class="text-right block">{{
                    formatUsd(data.fee7dUsd)
                  }}</span>
                  <span v-else class="text-gray-500 dark:text-gray-400 text-right block">N/A</span>
                </template>
              </Column>
              <Column
                v-if="isColumnVisible('apr24h')"
                field="apr24h"
                sortable
                headerClass="text-right"
              >
                <template #header>
                  <span
                    class="block w-full text-right"
                    v-tooltip.top="t('tooltips.tables.apr24h')"
                    >{{ t('views.allAssets.table.apr24h') }}</span
                  >
                </template>
                <template #body="{ data }">
                  <div
                    v-if="isInitialLoading && (data.apr24h === null || data.apr24h === undefined)"
                    class="flex items-center justify-end gap-1"
                  >
                    <i class="pi pi-spinner animate-spin text-xs"></i>
                  </div>
                  <span
                    v-else-if="data.apr24h !== null && data.apr24h !== undefined"
                    class="text-right block"
                    >{{ formatPercent(data.apr24h) }}</span
                  >
                  <span v-else class="text-gray-500 dark:text-gray-400 text-right block">N/A</span>
                </template>
              </Column>
              <Column
                v-if="isColumnVisible('apr7d')"
                field="apr7d"
                sortable
                headerClass="text-right"
              >
                <template #header>
                  <span
                    class="block w-full text-right"
                    v-tooltip.top="t('tooltips.tables.apr7d')"
                    >{{ t('views.allAssets.table.apr7d') }}</span
                  >
                </template>
                <template #body="{ data }">
                  <div
                    v-if="isInitialLoading && (data.apr7d === null || data.apr7d === undefined)"
                    class="flex items-center justify-end gap-1"
                  >
                    <i class="pi pi-spinner animate-spin text-xs"></i>
                  </div>
                  <span
                    v-else-if="data.apr7d !== null && data.apr7d !== undefined"
                    class="text-right block"
                    >{{ formatPercent(data.apr7d) }}</span
                  >
                  <span v-else class="text-gray-500 dark:text-gray-400 text-right block">N/A</span>
                </template>
              </Column>
              <Column v-if="isColumnVisible('actions')" headerClass="text-right">
                <template #header>
                  <span
                    class="block w-full text-right"
                    v-tooltip.top="t('tooltips.tables.actions')"
                    >{{ t('views.allAssets.table.actions') }}</span
                  >
                </template>
                <template #body="{ data }">
                  <div class="flex gap-3 justify-end">
                    <span v-tooltip.top="t('tooltips.tables.swapAction')">
                      <Button
                        icon="pi pi-arrow-right-arrow-left"
                        size="large"
                        variant="outlined"
                        @click="onSwap(data.assetCode)"
                      />
                    </span>
                    <span :data-cy="`asset-add-${data.assetCode}`" class="inline-flex">
                      <span v-tooltip.top="t('tooltips.tables.addLiquidityAction')">
                        <Button
                          icon="pi pi-plus-circle"
                          size="large"
                          @click="onAddLiquidity(data.assetCode)"
                        />
                      </span>
                    </span>
                  </div>
                </template>
              </Column>
            </DataTable>
          </div>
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
  </Layout>
</template>

<style scoped>
/* Transparent panel: the page background shows through; the table rows keep their own
   semi-transparent surface. */
.assets-panel.p-card {
  background: transparent !important;
  border: none;
  box-shadow: none !important;
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
}

/* Hero photo + gradient. Light theme: bright London skyline, a white fade on the text side. */
.landing-hero {
  /* Shown (with the text on it readable) until the photo has loaded or if it is missing. */
  background-color: #e2ddee;
  background-image:
    linear-gradient(
      90deg,
      rgba(255, 255, 255, 0.92) 0%,
      rgba(255, 255, 255, 0.7) 45%,
      rgba(255, 255, 255, 0.15)
    ),
    url('/images/landing-hero-light.jpg');
  background-size: cover;
  background-position: center 22%;
}
/* Column picker collapses to a compact cog button that looks exactly like the neighbouring
   outlined secondary Refresh button: same tokens (border, colour, transparent background and
   hover) and - because the toolbar row stretches its children - exactly the same height. */
.column-picker-cog.p-multiselect {
  width: 2.5rem;
  min-width: 2.5rem;
  height: auto;
  /* The Refresh button's height, also when the toolbar wraps and the cog sits on its own line. */
  min-height: 2.4375rem;
  justify-content: center;
  background: transparent;
  border: 1px solid var(--p-button-outlined-secondary-border-color);
  color: var(--p-button-outlined-secondary-color);
  box-shadow: none;
  transition:
    background-color 0.2s ease,
    border-color 0.2s ease;
}
.column-picker-cog.p-multiselect:not(.p-disabled):hover {
  background: var(--p-button-outlined-secondary-hover-background);
  border-color: var(--p-button-outlined-secondary-border-color);
}
.column-picker-cog.p-multiselect.p-multiselect-open {
  border-color: var(--p-button-outlined-secondary-border-color);
  background: var(--p-button-outlined-secondary-hover-background);
}
/* Keyboard focus keeps a visible ring (like the Refresh button's); a mouse click does not. */
.column-picker-cog.p-multiselect:has(:focus-visible) {
  outline: var(--p-focus-ring-width, 1px) var(--p-focus-ring-style, solid)
    var(--p-button-outlined-secondary-color);
  outline-offset: var(--p-focus-ring-offset, 2px);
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

/* Table surfaces. Every layer is semi-transparent so the ambient background shows through, and
   the three row states (base, alternate, hover) are always distinct from one another in both
   themes: hover is a brand tint over the card surface, so it differs from the light AND the dark
   stripe (a plain surface hover collapsed into one of them). */
.assets-table :deep(.p-datatable-table-container) {
  background: transparent;
}
.assets-table :deep(.p-datatable-thead > tr > th) {
  background: var(--surface-card);
  backdrop-filter: blur(var(--blur));
  -webkit-backdrop-filter: blur(var(--blur));
  color: var(--text-muted);
  font-weight: 600;
  border-bottom: 1px solid var(--surface-border-strong);
}
.assets-table :deep(.p-datatable-tbody > tr) {
  background: var(--surface-inset);
  color: var(--text);
  transition: background-color 0.15s ease;
}
.assets-table :deep(.p-datatable-tbody > tr:nth-child(even)) {
  background: var(--surface-panel);
}
.assets-table :deep(.p-datatable-tbody > tr:hover) {
  background: color-mix(in srgb, var(--brand) 14%, var(--surface-card));
}
.assets-table :deep(.p-datatable-tbody > tr > td) {
  border-bottom: 1px solid var(--surface-border);
}
.assets-table :deep(.p-datatable-tbody > tr:last-child > td) {
  border-bottom: none;
}
/* The footer (paginator) is the same surface as the header, not transparent. */
.assets-table :deep(.p-paginator) {
  background: var(--surface-card);
  backdrop-filter: blur(var(--blur));
  -webkit-backdrop-filter: blur(var(--blur));
  border-top: 1px solid var(--surface-border-strong);
  border-radius: 0 0 var(--radius) var(--radius);
}
</style>

<style>
/* Dark theme: Manhattan at sunset under a dark fade (white text). */
.p-dark .landing-hero {
  background-color: #1a142a;
  background-image:
    linear-gradient(
      90deg,
      rgba(31, 10, 77, 0.78) 0%,
      rgba(31, 10, 77, 0.38) 50%,
      rgba(31, 10, 77, 0.1)
    ),
    url('/images/landing-hero.jpg');
  background-position: center 66%;
}
</style>
