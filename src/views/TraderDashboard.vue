<script setup lang="ts">
import { formatSmartUsd } from '@/scripts/common/formatSmartNumber'
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch, toRef } from 'vue'
import Layout from '@/layouts/PublicLayout.vue'
import Card from 'primevue/card'
import DataTable from 'primevue/datatable'
import Column from 'primevue/column'
import Button from 'primevue/button'
import DashboardEmptyState from '@/components/DashboardEmptyState.vue'
import Select from 'primevue/select'
import Message from 'primevue/message'
import { useAppStore } from '@/stores/app'
import AssetLogo from '@/components/AssetLogo.vue'
import { useI18n } from 'vue-i18n'
import { useAVMAuthentication } from 'algorand-authentication-component-vue'
import { useNetwork } from '@txnlab/use-wallet-vue'
import { fetchTradeAssets, isTradeApiConfigured, getScanExplorerBaseUrl } from '@/service/tradeApi'
import { AssetsService, hasKnownDecimals } from '@/service/AssetsService'
import { algodForEnv } from '@/scripts/algo/algodForEnv'
import { fetchAlgodAssetParamsCached } from '@/scripts/algo/algodAssetParams'
import { withTimeout } from '@/scripts/common/withTimeout'
import { isTradeApiOutage, TradeApiUnavailableError } from '@/service/tradeApiHealth'
import { useLiveAssetCatalog } from '@/composables/useLiveAssetCatalog'
import { usePoolPairs } from '@/composables/usePoolPairs'
import { mergeHeldAndPooledOptions } from '@/scripts/asset/mergeHeldAndPooledOptions'
import Skeleton from 'primevue/skeleton'
import {
  useTraderDashboardComputed,
  type DashboardAsset as DashboardAssetModel
} from '@/composables/useTraderDashboard'
import type { BiatecAsset } from '@/api/models'
import type { IAsset } from '@/interface/IAsset'
import { useRouter } from 'vue-router'

// Local alias to avoid confusion with composable export
type DashboardAsset = DashboardAssetModel

interface AssetOption {
  label: string
  value: string
  assetId: number
}

const store = useAppStore()
const { t, locale } = useI18n()
const { authStore } = useAVMAuthentication()
const { activeNetworkConfig } = useNetwork()
const router = useRouter()

const state = reactive({
  isLoading: false,
  error: '',
  // Trade reporter down (#108): balances are shown without USD values - say why.
  valuationsUnavailable: false,
  assets: [] as DashboardAsset[]
})

// Selection refs (declared early for downstream computed usage)
const selectedFromAssetCode = ref<string | null>(null)
// Quote asset removed

// Named so the template's several auth-gated summary tiles/empty-state branches
// read the same derived flag instead of repeating `authStore.isAuthenticated`.
const isAuthenticated = computed(() => authStore.isAuthenticated)

// --- Summary KPI Computations via composable ---
const formatUsd = (value?: number) => {
  if (value === undefined || value === null || Number.isNaN(value)) {
    return 'N/A'
  }
  return formatSmartUsd(value, { locale: locale.value })
}
// Use toRef so mutations to state.assets propagate into composable
const assetsRef = toRef(state, 'assets')
const loadToken = ref(0)
let loadInFlight = false
const ACCOUNT_LOAD_TIMEOUT_MS = 15_000
// Per valuation chunk: the poll is skipped while a load runs, so a chunk waiting on a
// hanging dependency (e.g. the ARC-14 token's algod call) must still end; chunks that
// finished are kept.
const VALUATION_CHUNK_TIMEOUT_MS = 20_000
const VALUATION_CHUNK_TIMEOUT_MESSAGE = 'valuation chunk timed out'

let intervalId: ReturnType<typeof setInterval> | undefined

// Keeps AssetsService populated with every asset that has live pools on the
// active network, so a wallet-held asset that isn't in the hand-curated catalog
// still gets a proper name/decimals here instead of being silently dropped from
// the swap-from selector below (assetCatalogById lookups skip unrecognized ids).
useLiveAssetCatalog()

// Existing-pair asset selection (see CLAUDE.md "Pair-driven asset selection"):
// only assets that have at least one Biatec pool on the active network are
// selectable, and the table only shows assets paired with the selection.
const poolPairs = usePoolPairs()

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

// Null (no filter) until a from-asset is selected and the pair graph has
// loaded, so rows/options are never hidden by a slow or failed pool fetch.
const pairedAssetIds = computed<Set<number> | null>(() => {
  if (!selectedFromAssetCode.value) return null
  const fromAsset = assetCatalogByCode.value.get(selectedFromAssetCode.value)
  if (!fromAsset) return null
  // Includes the from-asset's own id so its row stays visible in the table
  // (highlighted, swap disabled) rather than disappearing once selected.
  return new Set([fromAsset.assetId, ...poolPairs.pairedAssets(fromAsset.assetId)])
})

const { assetRows, totalUsdValue, assetCount, largestHolding } = useTraderDashboardComputed(
  assetsRef,
  selectedFromAssetCode,
  locale,
  formatUsd,
  pairedAssetIds
)

// Held (wallet) assets with an existing pool, then every OTHER pooled asset
// the wallet doesn't hold (see CLAUDE.md "Pair-driven asset selection") so a
// user can start trading an asset they haven't opted into yet. Held assets
// list first, each group sorted alphabetically — see mergeHeldAndPooledOptions.
const fromAssetOptions = computed<AssetOption[]>(() => {
  const poolsLoaded = poolPairs.loaded.value
  const heldOptions: AssetOption[] = []
  const seen = new Set<string>()
  for (const row of state.assets) {
    const managed = assetCatalogById.value.get(row.assetId)
    if (!managed) continue
    if (managed.network !== store.state.env) continue
    if (poolsLoaded && !poolPairs.assetsWithPools.value.has(row.assetId)) continue
    if (seen.has(managed.code)) continue
    seen.add(managed.code)
    heldOptions.push({
      label: `${managed.name} (${managed.code})`,
      value: managed.code,
      assetId: row.assetId
    })
  }

  // Don't add unheld options until the pair graph has actually loaded — an
  // empty poolPairs.assetsWithPools before that point would add nothing
  // anyway, but this makes the "not yet known" state explicit.
  if (!poolsLoaded) return [...heldOptions].sort((a, b) => a.label.localeCompare(b.label))

  return mergeHeldAndPooledOptions(heldOptions, poolPairs.assetsWithPools.value, (assetId) => {
    const managed = assetCatalogById.value.get(assetId)
    if (!managed || managed.network !== store.state.env) return null
    return { label: `${managed.name} (${managed.code})`, value: managed.code, assetId }
  })
})

// Removed quote asset options

// assetRows comes from composable

// Selection refs (must exist before computed below)

// Tolerant of algosdk's camelCase AssetHolding as well as raw indexer/asset-info JSON
// shapes (kebab-case, nested params) that have historically been passed here.
interface RawAssetLike {
  'asset-id'?: number | bigint
  assetId?: number | bigint
  id?: number | bigint
  amount?: number | bigint
  balance?: number | bigint
  decimals?: number
  unitName?: string
  params?: { decimals?: number; unitName?: string }
  assetInfo?: { params?: { decimals?: number; unitName?: string } }
  'asset-info'?: { params?: { decimals?: number; unitName?: string } }
}

const extractAssetId = (raw: RawAssetLike): number | null => {
  const candidate = raw?.['asset-id'] ?? raw?.assetId ?? raw?.id
  if (candidate === undefined || candidate === null) {
    return null
  }
  const parsed = Number(candidate)
  return Number.isFinite(parsed) ? parsed : null
}

const extractAmount = (raw: RawAssetLike): bigint => {
  const value = raw?.amount ?? raw?.balance ?? 0
  try {
    return BigInt(value)
  } catch {
    const numeric = Number(value)
    if (Number.isFinite(numeric)) {
      return BigInt(Math.trunc(numeric))
    }
    return 0n
  }
}

const extractDecimals = (raw: RawAssetLike): number | undefined => {
  const candidates = [
    raw?.decimals,
    raw?.params?.decimals,
    raw?.assetInfo?.params?.decimals,
    raw?.['asset-info']?.params?.decimals
  ]
  for (const candidate of candidates) {
    if (typeof candidate === 'number') {
      return candidate
    }
  }
  return undefined
}

const extractUnitName = (raw: RawAssetLike): string | undefined => {
  const candidates = [
    raw?.unitName,
    raw?.params?.unitName,
    raw?.assetInfo?.params?.unitName,
    raw?.['asset-info']?.params?.unitName
  ]
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.length > 0) {
      return candidate
    }
  }
  return undefined
}

// `partial`: some (not all) chunks failed - the caller still shows the USD notice.
const fetchValuations = async (
  ids: number[]
): Promise<{ valuations: BiatecAsset[]; partial: boolean }> => {
  // Only the trade API has USD valuations; skip entirely when it is not
  // configured for the active network (avoids mainnet metadata leaking in).
  if (!isTradeApiConfigured(store.state.env)) return { valuations: [], partial: false }
  const chunkSize = 20
  const aggregated: BiatecAsset[] = []
  // Each chunk settles on its own: one failing chunk (or the breaker opening midway)
  // keeps the valuations already fetched. Only "every chunk failed" is a failure.
  let lastError: Error | null = null
  for (let i = 0; i < ids.length; i += chunkSize) {
    const chunk = ids.slice(i, i + chunkSize)
    try {
      aggregated.push(
        ...(await withTimeout(
          fetchTradeAssets(store.state.env, { ids: chunk.join(',') }),
          VALUATION_CHUNK_TIMEOUT_MS,
          VALUATION_CHUNK_TIMEOUT_MESSAGE
        ))
      )
    } catch (e) {
      lastError = e instanceof Error ? e : new Error(String(e))
      // The reporter is unreachable: the remaining chunks would each wait for a timeout.
      // (a chunk that hit its own deadline counts too: the next would wait just as long)
      if (
        e instanceof TradeApiUnavailableError ||
        isTradeApiOutage(e) ||
        (e instanceof Error && e.message === VALUATION_CHUNK_TIMEOUT_MESSAGE)
      ) {
        break
      }
    }
  }
  if (lastError && aggregated.length === 0) throw lastError
  return { valuations: aggregated, partial: lastError !== null }
}

const ensureSelections = () => {
  const fromCodes = fromAssetOptions.value.map((option) => option.value)
  if (!fromCodes.includes(selectedFromAssetCode.value ?? '')) {
    selectedFromAssetCode.value = null
  }
  if (!selectedFromAssetCode.value && fromCodes.length > 0) {
    if (store.state.assetCode && fromCodes.includes(store.state.assetCode)) {
      selectedFromAssetCode.value = store.state.assetCode
    } else {
      selectedFromAssetCode.value = fromCodes[0]
    }
  }

  // Quote asset selection removed
}

const loadAccountAssets = async (showLoading = true, explicitRefresh = false) => {
  if (!authStore.isAuthenticated || !authStore.account || !activeNetworkConfig.value) {
    state.assets = []
    state.error = ''
    state.valuationsUnavailable = false
    return
  }

  // Two rules: the interval poll never starts while a load runs (with a slow or hanging
  // trade reporter a load can outlast the 10 s poll; replacing it each time meant it never
  // finished). An explicit refresh (button, after a swap) supersedes the running load.
  if (!showLoading && !explicitRefresh && loadInFlight) return
  const requestId = ++loadToken.value
  if (showLoading) {
    state.isLoading = true
  }
  state.error = ''
  loadInFlight = true

  try {
    // One algod for holdings and asset params - that of store.state.env, captured with
    // it: a network switch during this load must not file one chain's data under another.
    const algod = algodForEnv(store.state)
    const network = store.state.env
    // Bounded: a load that never finishes would block every later poll and refresh.
    const account = await withTimeout(
      algod.accountInformation(authStore.account).do(),
      ACCOUNT_LOAD_TIMEOUT_MS,
      t('common.accountLoadTimeout')
    )
    if (requestId !== loadToken.value) {
      return
    }

    const nextAssets: DashboardAsset[] = []

    const managedAlgo = assetCatalogById.value.get(0)
    const algoAmount = account?.amount !== undefined ? BigInt(account.amount) : 0n
    nextAssets.push({
      assetId: 0,
      amount: algoAmount,
      decimals: managedAlgo?.decimals ?? 6,
      name: managedAlgo?.name ?? 'Algorand',
      symbol: managedAlgo?.symbol ?? managedAlgo?.code ?? 'ALGO',
      code: managedAlgo?.code,
      network: managedAlgo?.network ?? network
    })

    const accountAssets = Array.isArray(account?.assets) ? account.assets : []
    for (const raw of accountAssets) {
      const assetId = extractAssetId(raw)
      if (assetId === null) continue
      const amount = extractAmount(raw)
      const managed = assetCatalogById.value.get(assetId)
      const decimals = managed?.decimals ?? extractDecimals(raw) ?? 0
      const unitName = extractUnitName(raw)
      nextAssets.push({
        assetId,
        amount,
        decimals,
        name: managed?.name ?? `#${assetId}`,
        symbol: managed?.symbol ?? managed?.code ?? unitName ?? '',
        code: managed?.code,
        network: managed?.network ?? network
      })
    }

    // Include ALGO (0) as well for valuation so portfolio total reflects it
    const idsForValuation = Array.from(new Set(nextAssets.map((asset) => asset.assetId)))

    const describedByValuation = new Set<number>()
    const sourcedUnitName = new Set<number>()
    let valuationsFailed = false
    if (idsForValuation.length > 0) {
      try {
        const { valuations, partial: valuationsPartial } = await fetchValuations(idsForValuation)
        // Partly missing, or an empty answer (reporter warming up) for ids we asked about.
        // (A network without a reporter has no USD prices at all - nothing "temporary".)
        valuationsFailed =
          valuationsPartial || (valuations.length === 0 && isTradeApiConfigured(network))
        if (requestId !== loadToken.value) return
        const valuationMap = new Map<number, BiatecAsset>()
        valuations.forEach((asset) => {
          valuationMap.set(Number(asset.index), asset)
        })

        nextAssets.forEach((row) => {
          const valuation = valuationMap.get(row.assetId)
          if (!valuation) return
          if (valuation.params?.name) {
            row.name = valuation.params.name
          }
          if (valuation.params?.unitName) {
            row.symbol = valuation.params.unitName
            sourcedUnitName.add(row.assetId)
          }
          // ALGO is always 6 decimals — never let valuation metadata change it.
          if (row.assetId !== 0 && typeof valuation.params?.decimals === 'number') {
            row.decimals = valuation.params.decimals
            describedByValuation.add(row.assetId)
          }
          if (typeof valuation.priceUSD === 'number') {
            row.usdPrice = valuation.priceUSD
          }
        })
      } catch (valuationError) {
        // Trade reporter down (#108): balances stay correct (algod below), only the USD
        // values are missing - not an error that should replace the portfolio.
        console.warn('Trader dashboard: USD valuations unavailable', valuationError)
        valuationsFailed = true
      }
    }

    // Decimals/name/unit of assets neither the catalog nor the reporter described
    // (reporter not configured, or down) come from algod; account holdings carry no
    // decimals, and a 0 default shows a 6-decimal balance 10^6 times too large.
    // ALGO (0) is always 6 decimals and needs no lookup.
    const needParams = nextAssets.filter(
      (row) =>
        row.assetId !== 0 &&
        !hasKnownDecimals(assetCatalogById.value.get(row.assetId)) &&
        !describedByValuation.has(row.assetId)
    )
    if (needParams.length > 0) {
      // Blocking on purpose: rendering first would show 0-decimal balances for a moment.
      // Cached per network for the session, so the 10 s poll does not re-query algod.
      const params = await fetchAlgodAssetParamsCached(
        network,
        algod,
        needParams.map((row) => row.assetId)
      )
      if (requestId !== loadToken.value) return
      for (const row of needParams) {
        const p = params.get(row.assetId)
        if (!p) {
          // Neither the reporter nor algod: show no balance rather than a guessed scale.
          row.decimalsUnknown = true
          continue
        }
        row.decimals = p.decimals
        if (p.name) row.name = p.name
        if (p.unitName) {
          row.symbol = p.unitName
          sourcedUnitName.add(row.assetId)
        }
      }
    }

    // Nothing is registered from a superseded load or after a network switch.
    if (requestId !== loadToken.value || network !== store.state.env) return

    // Correct placeholders stored without decimals (from algod or the reporter's
    // valuation, whichever described the asset), so every screen gets them right.
    const corrections = nextAssets.flatMap((row) => {
      const placeholder = assetCatalogById.value.get(row.assetId)
      if (!placeholder || hasKnownDecimals(placeholder) || row.decimalsUnknown) return []
      if (!describedByValuation.has(row.assetId) && !needParams.includes(row)) return []
      return [
        {
          assetId: row.assetId,
          network: network,
          name: row.name,
          // Only a unit name a source gave - never the placeholder's own symbol.
          unitName: sourcedUnitName.has(row.assetId) ? row.symbol : undefined,
          decimals: row.decimals
        }
      ]
    })
    if (corrections.length > 0) AssetsService.ensureCustomAssets(corrections)

    nextAssets.forEach((row) => {
      const managed = assetCatalogById.value.get(row.assetId)
      if (managed) row.code = managed.code
      // A placeholder registered without decimals must not override algod/reporter data.
      if (managed && hasKnownDecimals(managed)) {
        row.name = managed.name ?? row.name
        row.symbol = managed.symbol ?? row.symbol
        row.code = managed.code
        row.decimals = managed.decimals ?? row.decimals
      }
      if (row.usdPrice !== undefined && !row.decimalsUnknown) {
        const balance = Number(row.amount) / 10 ** (row.decimals ?? 0)
        if (Number.isFinite(balance)) {
          row.usdValue = balance * row.usdPrice
        }
      }
    })

    nextAssets.sort((a, b) => {
      const diff = (b.usdValue ?? 0) - (a.usdValue ?? 0)
      if (Math.abs(diff) > 1e-8) {
        return diff
      }
      return a.name.localeCompare(b.name)
    })

    // A newer load (or a sign-out, or a network switch) took over meanwhile: do not
    // write this account's rows.
    if (requestId !== loadToken.value || network !== store.state.env) return
    state.valuationsUnavailable = valuationsFailed
    state.assets = nextAssets
    await nextTick()
    ensureSelections()
  } catch (error) {
    if (requestId !== loadToken.value) {
      return
    }
    state.error = error instanceof Error ? error.message : String(error)
    // A failed background load keeps the rows already shown.
    if (showLoading) state.assets = []
  } finally {
    if (requestId === loadToken.value) {
      // The latest load clears the skeleton, whichever load showed it.
      state.isLoading = false
      loadInFlight = false
    }
  }
}

const onSwapRow = (rowCode: string | undefined) => {
  if (!selectedFromAssetCode.value || !rowCode || selectedFromAssetCode.value === rowCode) return
  const network = store.state.env || 'algorand'
  // Requirement: algo/gd should interpret gd as asset (row) and algo as currency (selected)
  router.push({
    name: 'tradeWithAssets',
    params: {
      network,
      assetCode: rowCode,
      currencyCode: selectedFromAssetCode.value
    }
  })
}

const onRefresh = () => {
  void loadAccountAssets()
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
      // Cancel a load still in flight, or it would write the old account's holdings back.
      loadToken.value++
      loadInFlight = false
      // the cancelled load can no longer clear these
      state.isLoading = false
      state.valuationsUnavailable = false
      state.assets = []
      state.error = ''
      selectedFromAssetCode.value = null
      // quote asset removed
    } else {
      void loadAccountAssets()
    }
  }
)

watch(fromAssetOptions, ensureSelections)
// removed quote asset watcher

watch(
  () => store.state.assetCode,
  (code) => {
    if (code && fromAssetOptions.value.some((option) => option.value === code)) {
      selectedFromAssetCode.value = code
    }
  }
)

watch(
  () => store.state.refreshAccountBalance,
  (shouldRefresh) => {
    if (shouldRefresh) {
      void loadAccountAssets(false, true)
      store.state.refreshAccountBalance = false
    }
  }
)

// removed currency code watcher

onMounted(() => {
  ensureSelections()
  void loadAccountAssets()
  intervalId = setInterval(() => {
    void loadAccountAssets(false)
  }, 10000)
})

onUnmounted(() => {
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
          <div class="flex flex-col gap-2">
            <h1 class="text-2xl font-semibold tracking-tight text-gray-900 dark:text-gray-100">
              {{ t('views.traderDashboard.title') }}
            </h1>
            <p class="mt-1 text-sm text-gray-600 dark:text-gray-300">
              {{ t('views.traderDashboard.subtitle') }}
            </p>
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
                >{{ t('views.traderDashboard.portfolioValue') }}</span
              >
              <span
                class="mt-1 text-xl sm:text-2xl font-bold truncate"
                :title="isAuthenticated ? totalUsdValue.toLocaleString(locale) : ''"
                >{{ isAuthenticated ? formatUsd(totalUsdValue) : '—' }}</span
              >
            </div>
            <!-- Assets Count -->
            <div
              v-if="!isAuthenticated || state.isLoading || assetCount > 0"
              class="rounded-lg border border-surface-200 dark:border-surface-700 bg-white/65 dark:bg-surface-800/60 backdrop-blur p-4 flex flex-col"
              v-tooltip.top="t('tooltips.dashboard.assetsCount')"
            >
              <span
                class="text-[10px] font-semibold tracking-wide uppercase text-gray-500 dark:text-gray-400"
                >{{ t('views.traderDashboard.assetsCount') }}</span
              >
              <span class="mt-1 text-xl sm:text-2xl font-bold">{{
                isAuthenticated ? assetCount : '—'
              }}</span>
            </div>
            <!-- Largest Holding -->
            <div
              v-if="!isAuthenticated || state.isLoading || largestHolding"
              class="rounded-lg border border-surface-200 dark:border-surface-700 bg-white/65 dark:bg-surface-800/60 backdrop-blur p-4 flex flex-col"
              v-tooltip.top="t('tooltips.dashboard.largestHolding')"
            >
              <span
                class="text-[10px] font-semibold tracking-wide uppercase text-gray-500 dark:text-gray-400"
                >{{ t('views.traderDashboard.largestHolding') }}</span
              >
              <template v-if="isAuthenticated && largestHolding">
                <span class="mt-1 font-medium truncate"
                  >{{ largestHolding.name
                  }}<span v-if="largestHolding.code"> ({{ largestHolding.code }})</span></span
                >
                <span class="text-xs text-gray-600 dark:text-gray-300">{{
                  formatUsd(largestHolding.usdValue)
                }}</span>
              </template>
              <span v-else class="mt-1 font-medium">—</span>
            </div>
            <!-- Swap Controls -->
            <div
              class="rounded-lg border border-surface-200 dark:border-surface-700 bg-white/65 dark:bg-surface-800/60 backdrop-blur p-4 flex flex-col"
              v-tooltip.top="t('tooltips.dashboard.assetSelection')"
            >
              <span
                class="text-[10px] font-semibold tracking-wide uppercase text-gray-500 dark:text-gray-400"
                >{{ t('views.traderDashboard.selection.swapFromAsset') }}</span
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
                  v-model="selectedFromAssetCode"
                  :options="fromAssetOptions"
                  optionLabel="label"
                  optionValue="value"
                  class="w-full"
                  :placeholder="t('views.traderDashboard.selection.assetLabel')"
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
          <Message
            v-if="state.valuationsUnavailable && !state.error"
            severity="warn"
            class="mb-3"
            data-cy="trader-valuations-unavailable"
          >
            {{ t('views.traderDashboard.valuationsUnavailable') }}
          </Message>
          <Message v-if="state.error" severity="error" class="mb-3">
            {{ t('views.traderDashboard.errors.loadFailed', { message: state.error }) }}
          </Message>
          <div v-if="state.isLoading" class="flex flex-col gap-2">
            <div v-for="n in 4" :key="n" class="flex items-center gap-6">
              <Skeleton width="14rem" height="1rem" />
              <Skeleton width="8rem" height="1rem" />
              <Skeleton width="6rem" height="1rem" />
              <Skeleton width="6rem" height="1rem" />
            </div>
          </div>
          <template v-else>
            <DataTable
              :value="assetRows"
              dataKey="assetId"
              stripedRows
              responsiveLayout="scroll"
              class="border border-surface-200 dark:border-surface-700 rounded-lg overflow-hidden"
              :rowClass="
                (row) =>
                  row.isFrom
                    ? 'bg-primary-100! dark:bg-primary-700/45! shadow-[inset_4px_0_0_0_var(--p-primary-500)]'
                    : row.isTo
                      ? 'bg-primary-100! dark:bg-primary-700/20!'
                      : ''
              "
              sortMode="multiple"
            >
              <template #empty>
                <DashboardEmptyState
                  :error="state.error"
                  :is-authenticated="isAuthenticated"
                  :sign-in-prompt="t('views.traderDashboard.signInPrompt')"
                  :authenticate-label="t('views.traderDashboard.authenticate')"
                  :empty-message="t('views.traderDashboard.empty')"
                  authenticate-data-cy="trader-dashboard-authenticate"
                />
              </template>
              <Column sortable>
                <template #header>
                  <span v-tooltip.top="t('tooltips.tables.assetId')">{{
                    t('views.traderDashboard.table.asset')
                  }}</span>
                </template>
                <template #body="{ data }">
                  <div class="flex items-center gap-3">
                    <AssetLogo :asset-id="data.assetId" :name="data.assetName" />
                    <div class="flex flex-col flex-1">
                      <span
                        class="font-medium"
                        :class="{
                          'text-primary': data.isFrom
                        }"
                        >{{ data.assetName }}</span
                      >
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
              <Column field="amountLabel" sortable headerClass="text-right" bodyClass="text-right">
                <template #header>
                  <span
                    class="block w-full text-right"
                    v-tooltip.top="t('tooltips.tables.balance')"
                    >{{ t('views.traderDashboard.table.balance') }}</span
                  >
                </template>
                <template #body="{ data }">
                  <span class="text-right block" :title="data.baseAmountRaw?.toLocaleString()">{{
                    data.amountLabel
                  }}</span>
                </template>
              </Column>
              <Column
                field="usdPriceLabel"
                sortable
                headerClass="text-right"
                bodyClass="text-right"
              >
                <template #header>
                  <span
                    class="block w-full text-right"
                    v-tooltip.top="t('tooltips.tables.usdPrice')"
                    >{{ t('views.traderDashboard.table.usdPrice') }}</span
                  >
                </template>
                <template #body="{ data }">
                  <span class="text-right block">{{ data.usdPriceLabel }}</span>
                </template>
              </Column>
              <Column field="usdValueRaw" sortable headerClass="text-right" bodyClass="text-right">
                <template #header>
                  <span
                    class="block w-full text-right"
                    v-tooltip.top="t('tooltips.tables.usdValue')"
                    >{{ t('views.traderDashboard.table.usdValue') }}</span
                  >
                </template>
                <template #body="{ data }">
                  <span class="text-right block" :class="{ 'font-semibold': data.isFrom }">{{
                    data.usdValueLabel
                  }}</span>
                </template>
              </Column>
              <Column headerClass="text-right" bodyClass="text-right">
                <template #header>
                  <span class="block w-full text-right" v-tooltip.top="t('tooltips.tables.actions')"
                    >Actions</span
                  >
                </template>
                <template #body="{ data }">
                  <div class="flex justify-end">
                    <Button
                      icon="pi pi-arrow-right"
                      size="small"
                      severity="secondary"
                      :disabled="!selectedFromAssetCode || selectedFromAssetCode === data.assetCode"
                      :title="
                        'Swap ' + (selectedFromAssetCode || '?') + ' → ' + (data.assetCode || '?')
                      "
                      @click="onSwapRow(data.assetCode)"
                    />
                  </div>
                </template>
              </Column>
            </DataTable>
            <div
              class="mt-4 m-2 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"
            >
              <span class="text-sm text-gray-600 dark:text-gray-300">
                {{ t('views.traderDashboard.optIn.hint') }}
              </span>
              <Button
                icon="pi pi-plus"
                size="small"
                :label="t('views.traderDashboard.optIn.cta')"
                @click="onNavigateToOptIn"
              />
            </div>
          </template>
        </template>
      </Card>
    </div>
  </Layout>
</template>
