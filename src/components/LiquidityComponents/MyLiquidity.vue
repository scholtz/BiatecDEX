<script setup lang="ts">
import { poolLinkShape } from '@/scripts/clamm/poolLinkShape'
import Card from 'primevue/card'
import { useAppStore } from '@/stores/app'
import { useToast } from 'primevue/usetoast'
import { useI18n } from 'vue-i18n'

import { BiatecClammPoolClient, getPools, type FullConfig } from 'biatec-concentrated-liquidity-amm'
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useNetwork } from '@txnlab/use-wallet-vue'
import getAlgodClient from '@/scripts/algo/getAlgodClient'
import algosdk from 'algosdk'
import { AssetsService } from '@/service/AssetsService'
import { useRoute } from 'vue-router'
import { fetchAssetAmounts } from '@/scripts/algo/accountAssetHoldings'
import { buildPairKey } from '@/scripts/state/buildPairKey'
import { useAVMAuthentication } from 'algorand-authentication-component-vue'
import {
  lpOptInState,
  gridBinsForSelection,
  poolIsSelected,
  optInDisplay,
  type OptInDisplay
} from '@/scripts/clamm/poolSelection'
import {
  fetchBiatecPools,
  getScanApplicationUrl,
  isTradeApiConfigured,
  mapBiatecPoolToFullConfig
} from '@/service/tradeApi'

const route = useRoute()
const { authStore } = useAVMAuthentication()
const toast = useToast()
const store = useAppStore()
const props = defineProps<{
  class?: string
}>()
const { activeNetworkConfig } = useNetwork()
const { t } = useI18n()
const isE2EMode = typeof window !== 'undefined' && !!window.__BIATEC_E2E
type FullConfigWithAmmStatus = {
  appId: bigint
  assetA: bigint
  assetB: bigint
  assetAUnit: string
  assetBUnit: string
  assetADecimals: number
  assetBDecimals: number
  min: bigint
  max: bigint
  mid: bigint
  fee: bigint
  lpTokenId: bigint
  verificationClass: bigint
  scale: bigint
  assetABalance: bigint
  assetBBalance: bigint
  realABalance: bigint
  realBBalance: bigint
  priceMinSqrt: bigint
  priceMaxSqrt: bigint
  currentLiquidity: bigint
  releasedLiquidity: bigint
  liquidityUsersFromFees: bigint
  liquidityBiatecFromFees: bigint
  poolToken: bigint
  price: bigint
  biatecFee: bigint
}
const state = reactive({
  pools: [] as FullConfig[],
  fullInfo: [] as FullConfigWithAmmStatus[]
})

// Guards against a slower, superseded load (pair switched, Refresh clicked meanwhile)
// overwriting the newest result.
let loadToken = 0
const isStale = (token: number) => token !== loadToken

// The pair (and network) the rows in the table belong to. When the pair changes, the previous
// pair's pools must disappear at once - while the new ones load (or if that load fails) the
// table must never keep listing pools of unrelated tokens.
let loadedPairKey = ''
const pairKeyNow = (): string =>
  `${store.state.env}:${store.state.pair?.asset?.assetId}:${store.state.pair?.currency?.assetId}`

// Pools sharing the fee tier selected in Add Liquidity / the ?lpFee= route param are
// highlighted so the panels visibly agree.
const isSelectedFee = (pool: FullConfigWithAmmStatus): boolean =>
  store.state.liquidityLpFee !== null && pool.fee === store.state.liquidityLpFee

// Pools that the position being set up in Add Liquidity joins: exactly the grid bins of the range
// picked in the depth chart, at the selected tick width, on the selected fee tier (when chosen).
// The bins are computed once per selection (not per row). Same default width the depth chart
// shows while nothing was chosen (normal).
// The width is pair-scoped (liquidityTickPrecisionPairKey): a range/width left over from another
// pair (the add-liquidity panel is unmounted on the remove/swap tabs) selects nothing here.
const selectionBelongsToPair = (): boolean => {
  const key = store.state.liquidityTickPrecisionPairKey
  return (
    key === null ||
    key === buildPairKey(store.state.env, store.state.assetCode, store.state.currencyCode)
  )
}
const hasRangeSelection = computed(
  () => store.state.liquidityPriceRange !== null && selectionBelongsToPair()
)
const selectedBins = computed(() =>
  hasRangeSelection.value
    ? gridBinsForSelection(
        store.state.liquidityPriceRange,
        store.state.liquidityTickPrecision ?? 1,
        store.state.liquiditySingleRange
      )
    : []
)
const isSelectedPool = (pool: FullConfigWithAmmStatus): boolean =>
  poolIsSelected(pool, selectedBins.value, store.state.liquidityLpFee)

// `!`: PrimeVue's own row background is unlayered CSS and beats plain utilities.
const rowClass = (pool: FullConfigWithAmmStatus): string => {
  if (isSelectedPool(pool)) {
    return 'bg-primary-100! dark:bg-primary-700/45! shadow-[inset_4px_0_0_0_var(--p-primary-500)]'
  }
  // Without a range selected the fee tier alone is highlighted; with one, only the pools Add
  // Liquidity really funds are (a fee-only match would suggest they are affected too).
  return !hasRangeSelection.value && isSelectedFee(pool)
    ? 'bg-primary-100! dark:bg-primary-700/20!'
    : ''
}

// Which of the listed pools' LP tokens the signed-in account holds (null until the first answer).
// One small accountAssetInformation lookup per LP token - never the whole account, which algod
// refuses for accounts with very many assets. `queriedLpIds` are the tokens that answer covers.
const heldLpIds = ref<ReadonlySet<bigint> | null>(null)
const queriedLpIds = ref<ReadonlySet<bigint>>(new Set())
const holdingsFailed = ref(false)
let holdingsToken = 0
const loadedHoldingsKey = ref('')
const holdingsKeyNow = (): string => `${store.state.env}:${authStore.account}`
// A full re-check (refresh trigger) that was superseded before it answered must not be downgraded
// to an incremental lookup by the call that superseded it.
let fullRefreshPending = false
const loadHoldings = async (onlyMissing = false) => {
  const token = ++holdingsToken
  if (!onlyMissing) fullRefreshPending = true
  // Never judge another account/network's pools by the previous one's holdings; a plain
  // refresh of the same account keeps the icons until the new answer arrives.
  const holdingsKey = holdingsKeyNow()
  if (holdingsKey !== loadedHoldingsKey.value) {
    loadedHoldingsKey.value = holdingsKey
    heldLpIds.value = null
    queriedLpIds.value = new Set()
  }
  holdingsFailed.value = false
  const algod = store.state.clientConfig?.algorand.client.algod
  if (!authStore.isAuthenticated || !authStore.account || !algod) {
    heldLpIds.value = null
    queriedLpIds.value = new Set()
    return
  }
  const lpIds = [...new Set(state.fullInfo.map((pool) => pool.lpTokenId).filter((id) => id > 0n))]
  // A changed pool list only needs the new tokens looked up; a refresh trigger re-checks all.
  const keep = onlyMissing && !fullRefreshPending && heldLpIds.value !== null
  const toQuery = keep ? lpIds.filter((id) => !queriedLpIds.value.has(id)) : lpIds
  try {
    const amounts = await fetchAssetAmounts(algod, authStore.account, toQuery)
    if (token !== holdingsToken) return
    const previouslyHeld = keep && heldLpIds.value ? [...heldLpIds.value] : []
    const previouslyQueried = keep ? [...queriedLpIds.value] : []
    heldLpIds.value = new Set([...previouslyHeld, ...amounts.keys()])
    queriedLpIds.value = new Set([...previouslyQueried, ...toQuery])
    if (!keep) fullRefreshPending = false
    // Pools listed while this lookup was in flight: look those up too.
    if (
      state.fullInfo.some((pool) => pool.lpTokenId > 0n && !queriedLpIds.value.has(pool.lpTokenId))
    ) {
      requestHoldings(true)
    }
  } catch (error) {
    console.error('Could not load account holdings for the opt-in column:', error)
    if (token === holdingsToken) {
      // A failed lookup must not wipe what is already known about other pools (an account
      // change already reset it); only the rows without an answer become 'unavailable'.
      holdingsFailed.value = true
    }
  }
}
// Several triggers can fire in one tick (a withdrawal raises two refresh flags): one fetch is enough.
let holdingsRequested = false
let holdingsRequestedFull = false
const requestHoldings = (onlyMissing = false) => {
  // Any full request in the same tick wins over incremental ones.
  if (!onlyMissing) holdingsRequestedFull = true
  if (holdingsRequested) return
  holdingsRequested = true
  queueMicrotask(() => {
    const full = holdingsRequestedFull
    holdingsRequested = false
    holdingsRequestedFull = false
    void loadHoldings(!full)
  })
}
const isSignedIn = computed(() => authStore.isAuthenticated)
// The one derivation behind the opt-in icon, tooltip, aria-label and data attribute.
const optIn = (pool: FullConfigWithAmmStatus): OptInDisplay => {
  // Answers of another account/network are never applied while the new one is on its way.
  const covered =
    loadedHoldingsKey.value === holdingsKeyNow() && queriedLpIds.value.has(pool.lpTokenId)
  const accountState = lpOptInState(pool.lpTokenId, covered ? heldLpIds.value : null)
  return optInDisplay(accountState, {
    signedIn: isSignedIn.value,
    holdingsLoaded: heldLpIds.value !== null && (covered || pool.lpTokenId <= 0n),
    holdingsFailed: holdingsFailed.value
  })
}
const OPT_IN_VISUALS: Record<OptInDisplay, { icon: string; color: string }> = {
  optedIn: { icon: 'pi pi-check-circle', color: 'text-emerald-700 dark:text-emerald-400' },
  notOptedIn: { icon: 'pi pi-exclamation-circle', color: 'text-amber-700 dark:text-amber-400' },
  signedOut: { icon: 'pi pi-minus-circle', color: 'text-surface-500 dark:text-surface-400' },
  checking: { icon: 'pi pi-spin pi-spinner', color: 'text-surface-500 dark:text-surface-400' },
  unavailable: { icon: 'pi pi-question-circle', color: 'text-surface-500 dark:text-surface-400' }
}

const formatScaledDecimal = (value: bigint): string => {
  const scale = 1_000_000_000n
  const negative = value < 0n
  const absValue = negative ? -value : value
  const whole = absValue / scale
  const fraction = absValue % scale
  if (fraction === 0n) {
    return `${negative ? '-' : ''}${whole.toString()}`
  }
  const fractionStr = fraction.toString().padStart(9, '0').replace(/0+$/, '')
  return `${negative ? '-' : ''}${whole.toString()}.${fractionStr}`
}

const buildAddLiquidityLink = (pool: FullConfigWithAmmStatus): string => {
  const network = store.state.env || 'algorand'
  const assetFromStore = store.state.pair?.asset?.code ?? store.state.assetCode
  const currencyFromStore = store.state.pair?.currency?.code ?? store.state.currencyCode
  const assetFromPool = AssetsService.getAssetById(pool.assetA, store.state.env)?.code
  const currencyFromPool = AssetsService.getAssetById(pool.assetB, store.state.env)?.code
  const assetCode = assetFromStore ?? assetFromPool ?? pool.assetA.toString()
  const currencyCode = currencyFromStore ?? currencyFromPool ?? pool.assetB.toString()
  // Open a single-price position as a wall; open a real range as a movable, multi-bin
  // "focused" position when the pool is a bin of a width's grid (so the bin shapes fund
  // exactly it), else as a single bin that joins exactly this pool (#110: a legacy off-grid
  // pool opened 'focused' was placed on grid bins and funded other pools).
  const low = Number(pool.min) / 1e9
  const high = Number(pool.max) / 1e9
  const decision = pool.min === pool.max ? ({ shape: 'wall' } as const) : poolLinkShape(low, high)
  const params = new URLSearchParams({
    lpFee: pool.fee.toString(),
    shape: decision.shape,
    // The width the decision was made for travels with the link, so Add Liquidity decides
    // from the same input (a page width differing from it must not turn the link into bins
    // of another grid).
    ...(decision.shape === 'focused' ? { tick: decision.tickType } : {}),
    low: formatScaledDecimal(pool.min),
    high: formatScaledDecimal(pool.max)
  })
  return `/liquidity/${network}/${assetCode}/${currencyCode}/${pool.appId.toString()}/add?${params.toString()}`
}
/**
 * Fast path: read pre-indexed pool state for the current pair from the trade
 * reporter API (single request) instead of iterating pool-provider boxes and
 * calling status() per pool. Returns true on success (rows populated) so the
 * caller can fall back to the on-chain path when it fails or returns nothing.
 */
const loadPoolsFromTradeApi = async (token: number): Promise<boolean> => {
  if (!isTradeApiConfigured(store.state.env)) return false
  try {
    const assetId = store.state.pair?.asset?.assetId
    const currencyId = store.state.pair?.currency?.assetId
    if (typeof assetId !== 'number' || typeof currencyId !== 'number') return false
    const reporterPools = await fetchBiatecPools(store.state.env, {
      assetIdA: assetId,
      assetIdB: currencyId
    })
    const configs: FullConfig[] = []
    const rows: FullConfigWithAmmStatus[] = []
    for (const rp of reporterPools) {
      const cfg = mapBiatecPoolToFullConfig(rp)
      if (!cfg) continue
      configs.push(cfg)
      if (cfg.assetA !== BigInt(assetId) || cfg.assetB !== BigInt(currencyId)) continue
      const A = await AssetsService.getAssetById(cfg.assetA, store.state.env)
      const B = await AssetsService.getAssetById(cfg.assetB, store.state.env)
      const mid = (cfg.min + cfg.max) / 2n
      const vA = rp.virtualAmountAForPrice ?? 0
      const vB = rp.virtualAmountBForPrice ?? 0
      const price = vA > 0 && vB > 0 ? BigInt(Math.round((vB / vA) * 1e9)) : mid
      const { verificationClass, ...cfgWithoutVerificationClass } = cfg
      rows.push({
        ...cfgWithoutVerificationClass,
        assetAUnit: A?.symbol || 'unknown',
        assetBUnit: B?.symbol || 'unknown',
        assetADecimals: A?.decimals || 0,
        assetBDecimals: B?.decimals || 0,
        mid,
        price,
        scale: 1_000_000_000n,
        assetABalance: BigInt(rp.a ?? 0),
        assetBBalance: BigInt(rp.b ?? 0),
        realABalance: BigInt(rp.a ?? 0),
        realBBalance: BigInt(rp.b ?? 0),
        priceMinSqrt: 0n,
        priceMaxSqrt: 0n,
        currentLiquidity: BigInt(rp.l ?? 0),
        releasedLiquidity: 0n,
        liquidityUsersFromFees: 0n,
        liquidityBiatecFromFees: 0n,
        poolToken: 0n,
        verificationClass: BigInt(verificationClass),
        biatecFee: 0n
      })
    }
    if (isStale(token)) return true
    if (!rows.length) return false
    state.pools = configs
    state.fullInfo = rows
    return true
  } catch (error) {
    console.error('Trade reporter pool fast path failed, falling back to on-chain:', error)
    return false
  }
}

const loadPools = async () => {
  const token = ++loadToken
  const pairKey = pairKeyNow()
  if (pairKey !== loadedPairKey) {
    loadedPairKey = pairKey
    state.pools = []
    state.fullInfo = []
  }
  const e2eData = typeof window !== 'undefined' ? window.__BIATEC_E2E : undefined
  if (e2eData?.pools?.length) {
    const mappedPools = e2eData.pools.map((pool) => {
      const minScaled = BigInt(Math.round(pool.min * 1e9))
      const maxScaled = BigInt(Math.round(pool.max * 1e9))
      const midScaled = BigInt(Math.round(pool.mid * 1e9))
      const priceScaled = BigInt(Math.round(pool.price * 1e9))
      return {
        appId: BigInt(pool.appId),
        assetA: BigInt(pool.assetA),
        assetB: BigInt(pool.assetB),
        assetAUnit: pool.assetAUnit ?? 'AssetA',
        assetBUnit: pool.assetBUnit ?? 'AssetB',
        assetADecimals: pool.assetADecimals ?? 6,
        assetBDecimals: pool.assetBDecimals ?? 6,
        min: minScaled,
        max: maxScaled,
        mid: midScaled,
        price: priceScaled,
        fee: BigInt(pool.fee ?? 3_000_000),
        lpTokenId: 0n,
        verificationClass: 0n,
        scale: 0n,
        assetABalance: BigInt(pool.assetABalance ?? 0),
        assetBBalance: BigInt(pool.assetBBalance ?? 0),
        realABalance: BigInt(pool.assetABalance ?? 0),
        realBBalance: BigInt(pool.assetBBalance ?? 0),
        priceMinSqrt: 0n,
        priceMaxSqrt: 0n,
        currentLiquidity: 0n,
        releasedLiquidity: 0n,
        liquidityUsersFromFees: 0n,
        liquidityBiatecFromFees: 0n,
        poolToken: 0n,
        biatecFee: 0n
      }
    })
    state.pools = []
    const targetAssetId = store.state.pair?.asset?.assetId
    const targetCurrencyId = store.state.pair?.currency?.assetId
    if (typeof targetAssetId === 'number' && typeof targetCurrencyId === 'number') {
      const filtered = mappedPools.filter(
        (pool) => pool.assetA === BigInt(targetAssetId) && pool.assetB === BigInt(targetCurrencyId)
      )
      // If filtering yields no pools (e.g., E2E asset codes not in catalog), fall back to all mapped pools
      state.fullInfo = filtered.length ? filtered : mappedPools
    } else {
      state.fullInfo = mappedPools
    }
    if (typeof window !== 'undefined') {
      window.__MY_LIQUIDITY_E2E_DEBUG = {
        targetAssetId,
        targetCurrencyId,
        fullInfoLength: state.fullInfo.length,
        poolAppIds: mappedPools.map((pool) => pool.appId.toString())
      }
    }
    store.state.pools[store.state.env] = []
    return
  }

  try {
    // if (store.state.pools[store.state.env]) {
    //   state.pools = store.state.pools[store.state.env]
    //   console.log('Using cached pools:', state.pools)
    //   return
    // }
    // if (store.state.env !== 'dockernet-v1' || !store.state.clientPP?.appId) {
    //   store.setChain('dockernet-v1')
    // }
    // Prefer the trade reporter API; fall back to on-chain box iteration below.
    if (await loadPoolsFromTradeApi(token)) {
      return
    }
    // Superseded while the trade API call was in flight: don't start on-chain reads (RPC
    // calls, error toasts) for a pair the user has already left.
    if (isStale(token)) return

    console.log('store?.state?.clientPP?.appId', store?.state, store?.state?.clientPP?.appId)
    if (!store?.state?.clientPP?.appId)
      throw new Error('Pool Provider App ID is not set in the store.')
    if (!store.state.clientConfig?.appId)
      throw new Error('Biatec Config Provider App ID is not set in the store.')

    const algod = getAlgodClient(activeNetworkConfig.value)
    const pools = await getPools({
      algod: algod,
      assetId: BigInt(store.state.pair.asset.assetId),
      poolProviderAppId: store.state.clientPP.appId
    })
    const fullINfoList: FullConfigWithAmmStatus[] = []
    const dummyAddress = 'TESTNTTTJDHIF5PJZUBTTDYYSKLCLM6KXCTWIOOTZJX5HO7263DPPMM2SU'
    const dummyTransactionSigner = async (
      txnGroup: algosdk.Transaction[],
      indexesToSign: number[]
    ): Promise<Uint8Array[]> => {
      console.log('transactionSigner', txnGroup, indexesToSign)
      return [] as Uint8Array[]
    }
    for (const pool of pools) {
      try {
        const biatecClammPoolClient = new BiatecClammPoolClient({
          algorand: store.state.clientPP.algorand,
          appId: pool.appId,
          defaultSender: dummyAddress,
          defaultSigner: dummyTransactionSigner
        })
        const status = await biatecClammPoolClient.status({
          args: {
            appBiatecConfigProvider: store.state.clientConfig.appId,
            assetA: pool.assetA,
            assetB: pool.assetB,
            assetLp: pool.lpTokenId
          },
          assetReferences: [pool.assetA, pool.assetB]
        })
        console.log('status', status)
        const { verificationClass, ...poolWithoutVerificationClass } = pool

        const A = await AssetsService.getAssetById(pool.assetA, store.state.env)
        const B = await AssetsService.getAssetById(pool.assetB, store.state.env)

        fullINfoList.push({
          ...poolWithoutVerificationClass,
          ...status,
          assetAUnit: A?.symbol || 'unknown',
          assetBUnit: B?.symbol || 'unknown',
          assetADecimals: A?.decimals || 0,
          assetBDecimals: B?.decimals || 0,
          mid: (pool.min + pool.max) / 2n
        })
      } catch (error) {
        console.error('Error processing pool:', pool, error)
        toast.add({
          severity: 'error',
          summary: t('components.myLiquidity.errorProcessingPool', { appId: pool.appId }),
          detail: t('components.myLiquidity.errorProcessingPoolDetail', {
            appId: pool.appId,
            error: (error as Error).message
          }),
          life: 5000
        })
      }
    }
    if (isStale(token)) return

    console.log('state.fullInfo', state.fullInfo)

    console.log('Liquidity Pools:', state.pools)
    state.pools = pools
    state.fullInfo = fullINfoList.filter(
      (pool) =>
        pool.assetA === BigInt(store.state.pair.asset.assetId) &&
        pool.assetB === BigInt(store.state.pair.currency.assetId)
    )
    store.state.pools[store.state.env] = state.pools
  } catch (error) {
    console.error('Error fetching liquidity pools:', error, store.state)
    toast.add({
      severity: 'error',
      summary: t('components.myLiquidity.errorFetchingPools'),
      detail: (error as Error).message,
      life: 5000
    })
  }
}
// The pool list is public data (trade reporter API / on-chain reads, no wallet needed), so
// it loads for anonymous visitors too. It reloads whenever the pair or network changes;
// ManageLiquidity mounts this panel only once the routed pair is in the store.
onMounted(async () => {
  requestHoldings()
  await loadPools()
  // PoolSwap/RemoveLiquidity raise this flag on pages where this panel isn't mounted; a flag
  // that is already true here would otherwise stay true and make later `= true` writes
  // no-ops (the watcher below only fires on change).
  if (store.state.refreshMyLiquidity) store.state.refreshMyLiquidity = false
})

watch(
  () => store.state.refreshMyLiquidity,
  async (shouldRefresh) => {
    if (!shouldRefresh) return
    requestHoldings()
    await loadPools()
    store.state.refreshMyLiquidity = false
  }
)

// The pools listed decide which LP tokens are looked up.
watch(
  () => state.fullInfo.map((pool) => pool.lpTokenId).join(','),
  () => requestHoldings(true)
)
watch(
  () => [authStore.isAuthenticated, authStore.account, store.state.env, store.state.clientConfig],
  () => requestHoldings()
)
// Balance changes elsewhere (opting in through Add Liquidity, a withdrawal) raise this flag.
watch(
  () => store.state.refreshAccountBalance,
  (refresh) => {
    if (refresh) requestHoldings()
  }
)

// Watches the top-level fields that change with every pair switch. `store.state` is shallow
// reactive and several places swap `store.state.pair.asset` / `.currency` IN PLACE, which a
// watcher on `pair.asset.assetId` never sees - that is why this table kept the old pair's pools.
watch(
  () => [store.state.env, store.state.assetCode, store.state.currencyCode, store.state.pair],
  async () => {
    const { asset, currency } = store.state.pair ?? {}
    if (typeof asset?.assetId !== 'number' || typeof currency?.assetId !== 'number') {
      // The new pair is not resolved yet: drop the previous pair's rows (and any load still in
      // flight for it) instead of leaving them on screen.
      ++loadToken
      loadedPairKey = ''
      state.pools = []
      state.fullInfo = []
      return
    }
    // Re-assigning an identical pair object (or any other no-op change) must not refetch.
    if (pairKeyNow() === loadedPairKey) return
    await loadPools()
  }
)

// Cypress fixtures don't resolve a pair through the store; they follow the route instead.
if (isE2EMode) {
  watch(
    () => [route?.params?.assetCode, route?.params?.currencyCode],
    async () => {
      await loadPools()
    }
  )
}
const getStakingLink = (appId: bigint): string => {
  return `https://algonoderewards.com/${algosdk.getApplicationAddress(appId)}?hideBalance=false&theme=system&statsPanelTheme=indigo`
}
</script>
<template>
  <Card :class="props.class" data-cy="my-liquidity">
    <template #content>
      <div class="flex items-center justify-between mb-4">
        <h2 class="text-lg font-semibold">{{ t('components.myLiquidity.title') }}</h2>
        <Button @click="loadPools" size="small" variant="link" class="" style="min-width: 100px">
          {{ t('components.myLiquidity.refresh') }}
        </Button>
      </div>

      <!-- {{
        JSON.stringify(state.pools, (_, value) =>
          typeof value === 'bigint' ? `${value.toString()}n` : value
        )
      }} -->
      <DataTable
        :value="state.fullInfo"
        :paginator="true"
        :rows="10"
        class="mt-2"
        sortField="mid"
        :sortOrder="1"
        :rowClass="rowClass"
      >
        <template #empty>
          <div class="py-6 text-center text-sm text-gray-500 dark:text-gray-300">
            {{ t('components.myLiquidity.empty') }}
          </div>
        </template>
        <Column>
          <template #body="slotProps">
            <div class="flex flex-row gap-1">
              <RouterLink :to="buildAddLiquidityLink(slotProps.data)">
                <span
                  :data-cy="`my-liquidity-add-${slotProps.data.appId.toString()}`"
                  class="inline-flex"
                >
                  <Button
                    size="small"
                    icon="pi pi-arrow-right"
                    :title="t('components.myLiquidity.addLiquidity')"
                  />
                </span>
              </RouterLink>
              <RouterLink
                :to="`/liquidity/${store.state.env}/${slotProps.data.appId}/remove`"
                :data-cy="`my-liquidity-remove-${slotProps.data.appId.toString()}`"
              >
                <Button
                  size="small"
                  icon="pi pi-arrow-left"
                  :title="t('components.myLiquidity.removeLiquidity')"
                />
              </RouterLink>
              <RouterLink
                :to="`/swap/${store.state.env}/${slotProps.data.appId}`"
                :data-cy="`my-liquidity-swap-${slotProps.data.appId.toString()}`"
              >
                <Button
                  size="small"
                  icon="pi pi-dollar"
                  :title="t('components.myLiquidity.swapAtPool')"
                />
              </RouterLink>
            </div>
          </template>
        </Column>
        <Column field="lpTokenId" class="text-center" headerClass="text-center">
          <template #header>
            <span
              v-tooltip.top="t('tooltips.tables.myLiquidity.optedIn')"
              class="w-full text-center font-semibold"
              >{{ t('components.myLiquidity.columns.optedIn') }}</span
            >
          </template>
          <template #body="slotProps">
            <span
              v-tooltip.top="t(`components.myLiquidity.optIn.${optIn(slotProps.data)}`)"
              class="inline-flex items-center justify-center"
              :data-cy="`my-liquidity-optin-${slotProps.data.appId.toString()}`"
              :data-opt-in="optIn(slotProps.data)"
              role="img"
              :aria-label="t(`components.myLiquidity.optIn.${optIn(slotProps.data)}`)"
            >
              <i
                :class="[
                  OPT_IN_VISUALS[optIn(slotProps.data)].icon,
                  OPT_IN_VISUALS[optIn(slotProps.data)].color,
                  'text-xl'
                ]"
              ></i>
            </span>
          </template>
        </Column>
        <Column field="price" :header="t('components.myLiquidity.columns.price')" sortable>
          <template #body="slotProps">
            {{
              (Number(slotProps.data.price) / 1e9).toLocaleString(undefined, {
                maximumFractionDigits: 9
              })
            }}
          </template>
        </Column>
        <Column field="min" :header="t('components.myLiquidity.columns.min')" sortable>
          <template #body="slotProps">
            <span :data-cy="`my-liquidity-min-${slotProps.data.appId.toString()}`">
              {{
                (Number(slotProps.data.min) / 1e9).toLocaleString(undefined, {
                  maximumFractionDigits: 9
                })
              }}
            </span>
          </template>
        </Column>
        <Column field="mid" :header="t('components.myLiquidity.columns.avg')" sortable>
          <template #body="slotProps">
            {{
              (Number(slotProps.data.mid) / 1e9).toLocaleString(undefined, {
                maximumFractionDigits: 9
              })
            }}
          </template>
        </Column>
        <Column field="max" :header="t('components.myLiquidity.columns.max')" sortable>
          <template #body="slotProps">
            <span :data-cy="`my-liquidity-max-${slotProps.data.appId.toString()}`">
              {{
                (Number(slotProps.data.max) / 1e9).toLocaleString(undefined, {
                  maximumFractionDigits: 9
                })
              }}
            </span>
          </template>
        </Column>
        <Column field="assetABalance" :header="t('components.myLiquidity.columns.assetABalance')">
          <template #body="slotProps">
            {{
              (
                Number((slotProps.data as FullConfigWithAmmStatus).assetABalance) / 1e9
              ).toLocaleString(undefined, {
                maximumFractionDigits: (slotProps.data as FullConfigWithAmmStatus).assetADecimals
              })
            }}
            {{ slotProps.data.assetAUnit }}
          </template>
        </Column>

        <Column field="assetBBalance" :header="t('components.myLiquidity.columns.assetBBalance')">
          <template #body="slotProps">
            {{
              (
                Number((slotProps.data as FullConfigWithAmmStatus).assetBBalance) / 1e9
              ).toLocaleString(undefined, {
                maximumFractionDigits: (slotProps.data as FullConfigWithAmmStatus).assetBDecimals
              })
            }}
            {{ slotProps.data.assetBUnit }}
          </template>
        </Column>
        <Column field="fee" :header="t('components.myLiquidity.columns.baseLpFee')">
          <template #body="slotProps">
            <span
              data-cy="my-liquidity-fee"
              :data-fee="slotProps.data.fee.toString()"
              :data-fee-selected="isSelectedFee(slotProps.data)"
            >
              {{
                (Number(slotProps.data.fee) / 1e7).toLocaleString(undefined, {
                  maximumFractionDigits: 7
                })
              }}%
            </span>
          </template>
        </Column>
        <Column
          field="verificationClass"
          :header="t('components.myLiquidity.columns.verificationClass')"
        ></Column>
        <Column field="appId" :header="t('components.myLiquidity.columns.appId')" sortable>
          <template #body="slotProps">
            <a
              v-if="getScanApplicationUrl(store.state.env, slotProps.data.appId)"
              :href="getScanApplicationUrl(store.state.env, slotProps.data.appId)"
              target="_blank"
              rel="noopener noreferrer"
              :title="t('components.myLiquidity.columns.openInScan')"
              class="text-primary hover:text-primary-emphasis underline"
              :data-cy="`my-liquidity-app-link-${slotProps.data.appId.toString()}`"
            >
              {{ slotProps.data.appId.toString() }}
            </a>
            <span v-else>{{ slotProps.data.appId.toString() }}</span>
          </template>
        </Column>
        <Column :header="t('components.myLiquidity.columns.stakingYield')">
          <template #body="slotProps">
            <a
              :href="getStakingLink(slotProps.data.appId)"
              target="_blank"
              class="text-primary hover:text-primary-emphasis underline"
            >
              {{ t('components.myLiquidity.columns.stakingYield') }}
            </a>
          </template>
        </Column>
      </DataTable>
    </template>
  </Card>
</template>
<style></style>
