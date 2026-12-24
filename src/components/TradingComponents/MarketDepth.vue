<script setup lang="ts">
import { formatSmartNumber } from '@/scripts/common/formatSmartNumber'
import Card from 'primevue/card'
import Button from 'primevue/button'
import { computed, onBeforeUnmount, onMounted, reactive, watch } from 'vue'
import { useAppStore } from '@/stores/app'
import { useToast } from 'primevue/usetoast'
import ProgressSpinner from 'primevue/progressspinner'
import formatNumber from '@/scripts/asset/formatNumber'
import { useI18n } from 'vue-i18n'

import fetchBids from '@/scripts/asset/fetchBids'
import fetchOffers from '@/scripts/asset/fetchOffers'
import calculateMidAndRange from '@/scripts/asset/calculateMidAndRange'
import type { IQuoteWithAmount } from '@/interface/IQuoteWithAmount'
import errorMessage from '@/scripts/common/errorMessage'
import { quotePrice, type OrderSide } from '@/scripts/swap/swapQuote'
import { createNetworkDepthQuoter } from '@/scripts/swap/depthQuotes'

const store = useAppStore()
const toast = useToast()
const { t, locale } = useI18n()

const props = defineProps<{
  class?: string
}>()

const state = reactive({
  price: 0,
  quantity: 0,
  midPrice: 0,
  midRange: 0,
  fetchingQuotes: false,
  intervalRefreshQuotes: null as NodeJS.Timeout | null
})

const sorterOffers = (a: IQuoteWithAmount, b: IQuoteWithAmount) => {
  return a.baseAmount - b.baseAmount
}
const sorterBids = (a: IQuoteWithAmount, b: IQuoteWithAmount) => {
  return a.baseAmount - b.baseAmount
}
// Only the latest refresh may write: a pair correction (decimals learned from algod) starts a
// second one while the first is in flight, and an older answer scaled with the old decimals
// must never land after a newer one.
let fetchRun = 0
/** Resolves true when this refresh's mid price is scaled right (decimals known throughout). */
const fetchData = async (): Promise<boolean> => {
  const run = ++fetchRun
  try {
    state.fetchingQuotes = true
    // Read before the awaits: the quotes below are scaled by THESE decimals, and a correction
    // landing mid-fetch must not make a mis-scaled mid price look right.
    const decimalsKnownAtStart = pairDecimalsKnown.value
    // One quoter per refresh: both sides share its router-outage memo (createDepthQuoter).
    const quote = createNetworkDepthQuoter(store.state.env)
    await Promise.allSettled([fetchBids(store.state, quote), fetchOffers(store.state, quote)])
    if (run !== fetchRun) return false
    state.fetchingQuotes = false

    const midAndRange = calculateMidAndRange(store.state)
    // With a side's decimals unknown (#108 placeholder) the mid price is mis-scaled: it is
    // kept for the depth only (shown as '—'), never copied into the order form or the title.
    if (midAndRange && !(decimalsKnownAtStart && pairDecimalsKnown.value)) {
      state.midPrice = midAndRange.midPrice
      state.midRange = midAndRange.midRange
    } else if (midAndRange) {
      state.midPrice = midAndRange.midPrice
      state.midRange = midAndRange.midRange

      document.title =
        formatSmartNumber(state.midPrice, { locale: locale.value }) +
        ' ' +
        store.state.pair.asset.symbol +
        '/' +
        store.state.pair.currency.symbol +
        ' | Biatec DEX'

      if (store.state.price == 0) {
        store.state.price = state.midPrice
      }
      return decimalsKnownAtStart
    }
  } catch (exc) {
    if (run !== fetchRun) return false
    console.error(exc)
    toast.add({
      severity: 'error',
      detail: errorMessage(exc),
      life: 5000
    })
  }
  return false
}

onMounted(async () => {
  store.state.bids = {}
  store.state.offers = {}
  const trusted = await fetchData()
  // A mid price scaled with known decimals goes to the order form; an empty book resets the
  // price (the previous pair's must not stay); a mis-scaled one (placeholder decimals) is
  // left out.
  if (trusted) store.state.price = state.midPrice
  else if (state.midPrice === 0) store.state.price = 0
})
watch(
  () => store.state.pair,
  async () => {
    store.state.price = 0
    state.midPrice = 0
    state.midRange = 0
    store.state.bids = {}
    store.state.offers = {}

    await fetchData()
  },
  { deep: true }
)

// Bids are sells (asset in, currency out), offers are buys (currency in, asset out).
const rowPrice = (row: IQuoteWithAmount, side: OrderSide): number =>
  quotePrice(
    row.quote,
    side,
    store.state.pair.asset.decimals,
    store.state.pair.currency.decimals
  ) ?? 0
// The row amount is a currency amount (base units of the currency).
const rowQuantity = (row: IQuoteWithAmount): number =>
  Number(row.amount) / 10 ** store.state.pair.currency.decimals

// A pair side registered as a decimals placeholder (#108, reporter down) stores decimals 0:
// amounts and prices scaled with it are off by orders of magnitude, so the depth shows '—'
// and a row click does not copy them into the order form until the decimals are known (#110).
// Tracks the top-level pair object (rule 8): a corrected side is always written as a NEW
// pair through setPairIfChanged, and the depth scales with this very pair's decimals, so the
// mask follows exactly what the numbers are computed with.
const pairDecimalsKnown = computed(() => {
  const pair = store.state.pair
  return !pair.asset.decimalsUnknown && !pair.currency.decimalsUnknown
})
const UNKNOWN = '—'

const setBid = (bid: IQuoteWithAmount) => {
  if (!pairDecimalsKnown.value) return
  store.state.price = rowPrice(bid, 'sell')
  store.state.quantity = rowQuantity(bid)
  store.state.side = 1
}
const setOffer = (offer: IQuoteWithAmount) => {
  if (!pairDecimalsKnown.value) return
  store.state.price = rowPrice(offer, 'buy')
  store.state.quantity = rowQuantity(offer)
  store.state.side = 0
}
onMounted(() => {
  state.intervalRefreshQuotes = setInterval(fetchData, 30000)
})
onBeforeUnmount(() => {
  if (state.intervalRefreshQuotes) {
    clearInterval(state.intervalRefreshQuotes)
  }
})
</script>
<template>
  <Card :class="props.class" class="p-2">
    <template #content>
      <div class="flex gap-2">
        <div class="text-right overflow-hidden flex-1">
          <div class="eyebrow depth-bids mb-1">{{ t('components.marketDepth.bids') }}</div>

          <div
            v-for="(bid, index) in Object.values(store.state.bids).sort(sorterBids)"
            :key="index"
          >
            <Button
              size="small"
              variant="outlined"
              severity="success"
              class="my-1 p-1 w-full text-right"
              style="justify-content: right"
              data-cy="depth-bid"
              @click="setBid(bid)"
            >
              <template v-if="pairDecimalsKnown">
                {{ formatNumber(bid.amount, store.state.pair.currency.decimals, 2, true) }} @
                {{ formatNumber(rowPrice(bid, 'sell')) }}
              </template>
              <template v-else>{{ UNKNOWN }}</template>
            </Button>
          </div>
        </div>
        <div class="w-3/12 overflow-hidden">
          <div class="eyebrow text-center mb-1">{{ t('components.marketDepth.mid') }}</div>
          <div class="text-center" v-if="state.midPrice && pairDecimalsKnown">
            {{ formatSmartNumber(state.midPrice, { locale }) }}
          </div>
          <div class="text-center" v-if="state.midRange && pairDecimalsKnown">
            {{ formatSmartNumber(state.midRange, { locale }) }}
          </div>
          <div class="text-center" v-if="state.midPrice && state.midRange">
            {{ formatNumber((100 * state.midRange) / state.midPrice) }}%
          </div>
          <div class="text-center">
            {{ store.state.pair.asset.symbol }}/{{ store.state.pair.currency.symbol }}
          </div>
          <div class="text-center" v-if="!state.fetchingQuotes">
            <Button @click="fetchData" class="my-2 p-1 self-align-center">
              <i class="pi pi-refresh"></i>
            </Button>
          </div>
          <div class="text-center my-2 p-1" v-else>
            <ProgressSpinner
              style="width: 1em; height: 1em"
              :stroke-width="8"
              animationDuration=".5s"
            />
          </div>
        </div>
        <div class="overflow-hidden flex-1">
          <div class="eyebrow depth-offers mb-1">{{ t('components.marketDepth.offers') }}</div>
          <div
            v-for="(offer, index) in Object.values(store.state.offers).sort(sorterOffers)"
            :key="index"
          >
            <Button
              size="small"
              variant="outlined"
              severity="danger"
              class="my-1 p-1"
              data-cy="depth-offer"
              @click="setOffer(offer)"
            >
              <template v-if="pairDecimalsKnown">
                {{ formatNumber(offer.amount, store.state.pair.currency.decimals, 2, true) }} @
                {{ formatNumber(rowPrice(offer, 'buy')) }}
              </template>
              <template v-else>{{ UNKNOWN }}</template>
            </Button>
          </div>
        </div>
      </div>
      <div></div>
    </template>
  </Card>
</template>
<style scoped>
.depth-bids {
  color: var(--pos);
}
.depth-offers {
  color: var(--neg);
}
</style>
