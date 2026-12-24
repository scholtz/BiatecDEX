<script setup lang="ts">
import { isSelfPair, setPairIfChanged } from '@/scripts/state/setPairIfChanged'
import Button from 'primevue/button'
import Card from 'primevue/card'
import Select from 'primevue/select'
import { getDummySigner } from '../../scripts/algo/getDummySigner'
import { useAppStore } from '../../stores/app'
import { type AppPoolInfo } from 'biatec-concentrated-liquidity-amm'
import FormattedNumber from '../FormattedNumber.vue'
import { computed, onMounted, reactive, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { computeWeightedPeriods } from './weightedPeriods'
import { useI18n } from 'vue-i18n'
import { AssetsService } from '../../service/AssetsService'
import { useLiveAssetCatalog } from '@/composables/useLiveAssetCatalog'
import { usePoolPairs } from '@/composables/usePoolPairs'
import type { IAsset } from '@/interface/IAsset'
import { groupPairOptions, type PairGroupKey } from '@/scripts/clamm/groupPairOptions'
defineProps<{
  class?: string
}>()

const store = useAppStore()
const route = useRoute()
const router = useRouter()
const { t, locale } = useI18n()
const state = reactive({
  mounted: false,
  loading: false,
  price: null as AppPoolInfo | null
})

// Keeps AssetsService populated with every asset that has live pools on the
// active network (REST bulk load + SignalR 'Asset' push for brand-new ones) - see
// the composable for details. Both dropdowns below list whatever it registers.
useLiveAssetCatalog()

// Existing-pair asset selection (see CLAUDE.md "Pair-driven asset selection"):
// a single combobox lists actual existing pairs instead of two independent
// asset/currency dropdowns (which used to let the user combine two assets
// that have no pool together).
const poolPairs = usePoolPairs()

interface PairOption {
  /** `${assetCode}|${currencyCode}` — unique per pair, used as the Select value. */
  value: string
  label: string
  assetCode: string
  currencyCode: string
  assetName: string
  currencyName: string
  assetSymbol: string
  currencySymbol: string
}

const toPairOption = (asset: IAsset, currency: IAsset): PairOption => ({
  value: `${asset.code}|${currency.code}`,
  label: `${asset.name} (${asset.code}) / ${currency.name} (${currency.code})`,
  assetCode: asset.code,
  currencyCode: currency.code,
  assetName: asset.name,
  currencyName: currency.name,
  assetSymbol: asset.symbol,
  currencySymbol: currency.symbol
})

// Every existing pair on the active network, most liquid first (allPairs is
// already sorted that way — see pairGraph.ts). Canonical asset/currency
// ordering reuses AssetsService.selectPrimaryAsset so this always agrees
// with the router's own pair ordering.
const pairOptions = computed<PairOption[]>(() => {
  // Reactive dependency on live-discovered assets (see AssetsService.customAssetsVersion) -
  // AssetsService's registry is plain module state, not Vue-reactive on its own.
  void AssetsService.customAssetsVersion.value
  const network = store.state.env
  const options: PairOption[] = []
  for (const pair of poolPairs.allPairs.value) {
    const a = AssetsService.getAssetById(pair.assetIdA, network)
    const b = AssetsService.getAssetById(pair.assetIdB, network)
    if (!a || !b) continue
    const order = AssetsService.selectPrimaryAsset(a.code, b.code, network)
    if (!order.asset || !order.currency) continue
    options.push(toPairOption(order.asset, order.currency))
  }
  return options
})

// The dropdown shows the pairs of the selected asset first, then the pairs of the selected
// currency, then everything else; the group headings act as the separators.
const pairGroups = computed(() => {
  // Heading symbols come from AssetsService's plain registry; track live-discovered assets.
  void AssetsService.customAssetsVersion.value
  // Labels and grouping both come from the store codes so they can never disagree.
  const network = store.state.env
  const assetCode = store.state.assetCode
  const currencyCode = store.state.currencyCode
  const groups = groupPairOptions(pairOptions.value, assetCode, currencyCode)
  // Nothing matches the selection (e.g. still loading): one plain list, not "Other pairs".
  const onlyOther = groups.length === 1 && groups[0].key === 'other'
  const labelFor = (key: PairGroupKey): string => {
    if (onlyOther) return t('components.assetInfo.pairGroupAll')
    if (key === 'asset') {
      const asset = AssetsService.getAsset(assetCode, network)?.symbol || assetCode
      return t('components.assetInfo.pairGroupAsset', { asset })
    }
    if (key === 'currency') {
      const currency = AssetsService.getAsset(currencyCode, network)?.symbol || currencyCode
      return t('components.assetInfo.pairGroupCurrency', { currency })
    }
    return t('components.assetInfo.pairGroupOther')
  }
  return groups.map((group) => ({ key: group.key, label: labelFor(group.key), items: group.items }))
})

const selectedPair = computed<PairOption | null>({
  get: () => {
    const match = pairOptions.value.find(
      (option) =>
        option.assetCode === store.state.assetCode &&
        option.currencyCode === store.state.currencyCode
    )
    if (match) return match
    // Fall back to the current store pair even when it isn't (yet) in
    // pairOptions — e.g. a brand-new pool whose pair hasn't been indexed by
    // the pool fetch yet, or the pair graph is still loading. The Select
    // still displays this via its #value slot even though it isn't clickable
    // in the dropdown list.
    // Resolved from the top-level route codes, not store.state.pair.asset/.currency:
    // those are swapped in place, which this computed never sees (CLAUDE.md rule 8) -
    // while the pair list was still loading (trade reporter hanging, #108) the header
    // kept showing the store's initial EUR/USD pair.
    // Only on a route that names the pair: elsewhere (plain /trade) the store codes are
    // setChain defaults that need not match the pair the order form trades.
    void AssetsService.customAssetsVersion.value
    const network = store.state.env
    const routeNamesPair = !!route.params.assetCode && !!route.params.currencyCode
    const routeAsset = routeNamesPair
      ? AssetsService.getAsset(store.state.assetCode, network)
      : undefined
    const routeCurrency = routeNamesPair
      ? AssetsService.getAsset(store.state.currencyCode, network)
      : undefined
    // Both sides from the route, or both from the store pair - never a mix of the two.
    const [asset, currency] =
      routeAsset && routeCurrency
        ? [routeAsset, routeCurrency]
        : [store.state.pair.asset, store.state.pair.currency]
    return asset && currency ? toPairOption(asset, currency) : null
  },
  set: (option: PairOption | null) => {
    if (!option) return
    if (
      option.assetCode === store.state.assetCode &&
      option.currencyCode === store.state.currencyCode
    ) {
      return
    }
    navigateToAssetPair(option.assetCode, option.currencyCode)
  }
})

const updateStoreAssetPair = (assetCode: string, currencyCode: string) => {
  const asset = AssetsService.getAsset(assetCode, store.state.env)
  const currency = AssetsService.getAsset(currencyCode, store.state.env)
  // Both sides or nothing (codes and pair always describe the same pair): a side not
  // registered yet would leave a mixed new/old pair. Through setPairIfChanged (anti-freeze
  // rules 2 and 8), not an in-place swap watchers miss.
  // ...and never one asset twice (setPairIfChanged refuses it, the codes would then disagree).
  if (!asset || !currency || isSelfPair(asset, currency)) return
  store.state.assetCode = asset.code
  store.state.assetName = asset.name
  store.state.currencyCode = currency.code
  store.state.currencyName = currency.name
  store.state.currencySymbol = currency.symbol
  setPairIfChanged(store.state, { ...store.state.pair, asset, currency })
}

const navigateToAssetPair = (assetCode: string, currencyCode: string) => {
  const network = store.state.env || 'algorand'

  // Determine which route to use based on current route
  if (route.name === 'home' || route.name === 'explore-assets') {
    // Stay on current page - just update the asset/currency in store
    updateStoreAssetPair(assetCode, currencyCode)
  } else if (route.name === 'trade' || route.name === 'tradeWithAssets') {
    // Navigate to trade with assets
    router.push({
      name: 'tradeWithAssets',
      params: {
        network,
        assetCode,
        currencyCode
      }
    })
  } else if (route.name && route.params && (route.name as string).includes('liquidity')) {
    // Navigate to liquidity with assets
    router.push({
      name: 'liquidity-with-assets',
      params: {
        network,
        assetCode,
        currencyCode
      }
    })
  } else {
    // Default fallback - navigate to trade
    router.push({
      name: 'tradeWithAssets',
      params: {
        network,
        assetCode,
        currencyCode
      }
    })
  }
}
const goManageLiquidity = () => {
  if (route.name === 'home' || route.name === 'trade' || route.name === 'tradeWithAssets') {
    router.push({
      name: 'liquidity-with-assets',
      params: {
        network: store.state.env,
        assetCode: store.state.assetCode,
        currencyCode: store.state.currencyCode
      }
    })
  } else {
    router.push(
      `/liquidity/${store.state.env}/${store.state.assetCode}/${store.state.currencyCode}`
    )
  }
}
// The liquidity pages of one pair get a quick link to the same pair's trading screen.
const showTradeLink = computed(
  () =>
    (route.name === 'liquidity-with-assets' || route.name === 'add-liquidity') &&
    !!(route.params.assetCode || store.state.assetCode) &&
    !!(route.params.currencyCode || store.state.currencyCode)
)
// Quick way back to the trading screen of the pair the liquidity page is showing.
const goTrade = () => {
  router.push({
    name: 'tradeWithAssets',
    params: {
      network: String(route.params.network || store.state.env),
      // The URL's pair wins over the store while a pair switch is still settling.
      assetCode: String(route.params.assetCode || store.state.assetCode).toLowerCase(),
      currencyCode: String(route.params.currencyCode || store.state.currencyCode).toLowerCase()
    }
  })
}
const weightedPeriods = computed(() => (state.price ? computeWeightedPeriods(state.price) : null))

const dateFormatter = computed(
  () =>
    new Intl.DateTimeFormat(locale.value, {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      day: '2-digit',
      month: 'short'
    })
)

const getTooltip = (p: PeriodTile) => {
  const currentTime = p.nowTime ? dateFormatter.value.format(new Date(p.nowTime)) : 'N/A'
  const previousTime = p.prevTime ? dateFormatter.value.format(new Date(p.prevTime)) : 'N/A'
  return (
    t('components.assetInfo.currentTime') +
    currentTime +
    ' | ' +
    t('components.assetInfo.previousTime') +
    previousTime
  )
}

interface PeriodTile {
  key: string
  label: string
  price: number
  prevPrice: number
  volume: number
  prevVolume: number
  nowTime?: number
  prevTime?: number
}

const periodData = computed<PeriodTile[]>(() => {
  const price = state.price
  const wp = weightedPeriods.value
  if (!price || !wp) return []
  const arr: PeriodTile[] = []
  const push = (
    key: 'period1' | 'period2' | 'period3' | 'period4',
    label: string,
    nowTimeProp: keyof AppPoolInfo,
    prevTimeProp: keyof AppPoolInfo
  ) => {
    const entry = wp[key]
    if (!entry) return
    const volume: number = entry.volume ?? 0
    if (volume <= 0) return
    arr.push({
      key,
      label,
      price: entry.price ?? 0,
      prevPrice: entry.previousPrice ?? 0,
      volume,
      prevVolume: entry.previousVolume ?? 0,
      nowTime: Number(price[nowTimeProp]) * 1000,
      prevTime: Number(price[prevTimeProp]) * 1000
    })
  }
  push('period1', t('components.assetInfo.minutePrice'), 'period1NowTime', 'period1PrevTime')
  push('period2', t('components.assetInfo.dayPrice'), 'period2NowTime', 'period2PrevTime')
  push('period3', t('components.assetInfo.monthPrice'), 'period3NowTime', 'period3PrevTime')
  push('period4', t('components.assetInfo.yearPrice'), 'period4NowTime', 'period4PrevTime')
  return arr
})

onMounted(async () => {
  await load()
  state.mounted = true
})
watch(
  () => store.state.clientPP,
  async () => {
    if (!state.mounted) return
    await load()
  }
)

watch(
  () => route?.params?.assetCode,
  async () => {
    console.log('AssetInfo: assetId changed', route.params.assetCode)
    if (!state.mounted) return
    await load()
  }
)
watch(
  () => route?.params?.currencyCode,
  async () => {
    console.log('AssetInfo: currency.assetId changed', route.params.currencyCode)
    if (!state.mounted) return
    await load()
  }
)

const load = async () => {
  if (!store.state.clientPP) {
    console.log('AssetInfo: clientPP not initialized')

    return
  }
  state.price = null
  state.loading = true
  try {
    console.log('AssetInfo: loading..')
    const signer = getDummySigner()
    const price = await store.state.clientPP.getPrice({
      args: {
        appPoolId: 0,
        assetA: store.state.pair.asset.assetId,
        assetB: store.state.pair.currency.assetId
      },
      sender: signer.address,
      signer: signer.transactionSigner
    })
    if (price) {
      state.price = price
      console.log('AssetInfo: loaded price', price)
    }
    state.loading = false
  } catch (e) {
    state.loading = false
    console.error('AssetInfo: Error loading price', e)
  } finally {
    state.loading = false
  }
}
</script>
<template>
  <div class="asset-info-wrapper flex">
    <div class="asset-info flex gap-2 w-full flex-wrap">
      <!-- Asset and Currency Selection tile -->
      <Card class="latest-tile px-3 py-2 flex flex-col justify-between flex-1 min-w-[200px]">
        <template #content>
          <div class="w-full h-full flex items-center justify-between gap-3">
            <div class="flex flex-col gap-1 flex-1">
              <span
                class="text-[10px] font-semibold tracking-wide uppercase text-gray-500 dark:text-gray-400"
                >{{ t('components.assetInfo.tradingPair') }}</span
              >
              <div class="flex items-center gap-2 w-full">
                <Select
                  v-model="selectedPair"
                  data-cy="pair-select"
                  :options="pairGroups"
                  optionLabel="label"
                  optionGroupLabel="label"
                  optionGroupChildren="items"
                  :placeholder="t('components.assetInfo.selectPair')"
                  class="flex-1 text-xs"
                  v-tooltip.top="t('tooltips.trading.pairSelector')"
                  filter
                  :filterFields="[
                    'label',
                    'assetCode',
                    'currencyCode',
                    'assetSymbol',
                    'currencySymbol'
                  ]"
                  :filterPlaceholder="t('components.assetInfo.searchPlaceholder')"
                  :pt="{
                    root: { class: 'h-8' },
                    label: { class: 'text-xs py-1' },
                    trigger: { class: 'w-8' },
                    option: { class: 'text-xs py-1' },
                    optionGroup: { class: 'text-[10px] tracking-wide py-1 truncate' }
                  }"
                >
                  <template #value="slotProps">
                    <div v-if="slotProps.value" class="flex items-center">
                      <span class="font-medium text-xs truncate"
                        >{{ slotProps.value.assetName }}/{{ slotProps.value.currencyName }}</span
                      >
                    </div>
                    <span v-else class="text-xs">{{ slotProps.placeholder }}</span>
                  </template>
                  <template #option="slotProps">
                    <div class="flex flex-col py-0.5">
                      <span class="font-medium text-xs"
                        >{{ slotProps.option.assetName }}/{{ slotProps.option.currencyName }}</span
                      >
                      <span class="text-[10px] text-gray-500 dark:text-gray-400"
                        >{{ slotProps.option.assetCode }}/{{ slotProps.option.currencyCode }}</span
                      >
                    </div>
                  </template>
                </Select>
              </div>
              <span
                v-if="poolPairs.error.value && pairOptions.length === 0"
                class="text-[10px] text-amber-600 dark:text-amber-400"
              >
                {{ t('components.assetInfo.pairsUnavailable') }}
              </span>
            </div>
            <Button
              :disabled="state.loading"
              size="small"
              text
              aria-label="refresh"
              @click="load"
              class="!p-1 refresh-btn"
            >
              <span class="pi pi-refresh text-xs" :class="{ 'animate-spin-slow': state.loading }" />
            </Button>
          </div>
        </template>
      </Card>
      <!-- Latest price -->
      <Card class="px-2 py-2 flex flex-col justify-between flex-1">
        <template #content>
          <div class="flex items-center justify-between text-xs mb-1 flex-col">
            <span class="font-medium" v-tooltip.top="t('tooltips.trading.latestPrice')">{{
              t('components.assetInfo.latestPrice')
            }}</span>

            <div v-if="state.loading" class="text-xs opacity-70 flex items-center gap-2">
              <span class="pi pi-spinner animate-spin" /> {{ t('components.assetInfo.loading') }}
            </div>
            <div v-else-if="!state.price?.latestPrice" class="text-xs opacity-70">
              {{ t('components.assetInfo.noData') }}
            </div>
            <div v-else class="flex flex-col items-center gap-1">
              <div class="flex items-center gap-2">
                <div class="text-2xl font-bold leading-none">
                  <FormattedNumber :value="Number(state.price.latestPrice) / 1e9" />
                </div>
                <div class="flex flex-col leading-tight text-xs">
                  <span
                    :class="[
                      state.price.latestPrice > (state.price.period1NowVwap ?? 0)
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-rose-700 dark:text-rose-400',
                      'flex items-center gap-1'
                    ]"
                  >
                    <span>{{
                      state.price.latestPrice > (state.price.period1NowVwap ?? 0) ? '▲' : '▼'
                    }}</span>
                  </span>
                </div>
              </div>
              <div class="m-0 p-0 text-xs opacity-70">
                {{ store.state.pair.asset.symbol }} / {{ store.state.pair.currency.symbol }}
              </div>
            </div>
          </div>
        </template>
      </Card>
      <!-- Period tiles -->
      <Card
        v-for="p in periodData"
        :key="p.key"
        class="px-4 py-2 flex flex-col justify-between flex-1"
      >
        <template #content>
          <div class="flex items-center justify-between text-xs mb-1">
            <span class="font-medium" v-tooltip="getTooltip(p)">{{ p.label }}</span>
            <span
              v-if="p.prevPrice > 0"
              :class="[
                'font-semibold',
                p.price - p.prevPrice > 0
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : p.price - p.prevPrice < 0
                    ? 'text-rose-700 dark:text-rose-400'
                    : 'text-neutral-400'
              ]"
            >
              {{ (((p.price - p.prevPrice) / p.prevPrice) * 100).toFixed(2) }}%
            </span>
          </div>
          <div class="flex w-full items-center justify-center gap-2">
            <div class="text-lg font-semibold leading-none">
              <FormattedNumber :value="p.price / 1e9" />
            </div>
            <span
              v-if="p.prevPrice > 0"
              :class="[
                p.price - p.prevPrice > 0
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : p.price - p.prevPrice < 0
                    ? 'text-rose-700 dark:text-rose-400'
                    : 'text-neutral-400',
                'text-sm'
              ]"
            >
              {{ p.price - p.prevPrice > 0 ? '▲' : p.price - p.prevPrice < 0 ? '▼' : '■' }}
            </span>
          </div>
          <div class="flex items-center justify-between mt-2 text-[11px]">
            <span class="opacity-70">{{ t('components.assetInfo.volume') }}</span>
            <span class="font-medium">
              <FormattedNumber :value="p.volume / 1e9" :suffix="store.state.pair.currency.symbol" />
            </span>
          </div>
        </template>
      </Card>
      <!-- Manage Liquidity link (only on trade routes with assets selected) -->
      <Card
        v-if="
          (route.name === 'tradeWithAssets' || route.name === 'trade') &&
          store.state.assetCode &&
          store.state.currencyCode
        "
        class="px-2 py-2 flex flex-col justify-center flex-1 min-w-[160px]"
      >
        <template #content>
          <div class="flex items-center justify-center">
            <Button
              size="small"
              icon="pi pi-flag"
              :label="t('layout.header.menu.manageLiquidity')"
              @click="goManageLiquidity"
              class="w-full"
              v-tooltip.top="t('tooltips.trading.manageLiquidity')"
            />
          </div>
        </template>
      </Card>
      <!-- Trading screen link (liquidity pages of a pair) -->
      <Card
        v-if="showTradeLink"
        class="px-2 py-2 flex flex-col justify-center flex-1 min-w-[160px]"
      >
        <template #content>
          <div class="flex items-center justify-center">
            <Button
              size="small"
              icon="pi pi-chart-line"
              :label="t('layout.header.menu.trading')"
              data-cy="go-trade"
              @click="goTrade"
              class="w-full"
              v-tooltip.top="t('tooltips.trading.goTrade')"
            />
          </div>
        </template>
      </Card>
    </div>
  </div>
</template>

<style scoped>
.asset-info-wrapper {
  width: 100%;
}
.asset-info {
  width: 100%;
}
/* Responsive: handled by flex-wrap */
.refresh-btn :deep(.pi) {
  font-size: 0.85rem;
}
.animate-spin-slow {
  animation: spin 2.2s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
