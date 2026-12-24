<script setup lang="ts">
import Card from 'primevue/card'
import { useAppStore } from '@/stores/app'
import { useToast } from 'primevue/usetoast'
import Button from 'primevue/button'
import AuthenticateButton from '@/components/AuthenticateButton.vue'
import InputGroup from 'primevue/inputgroup'
import InputGroupAddon from 'primevue/inputgroupaddon'
import InputNumber from 'primevue/inputnumber'
import SymbolAddon from '@/components/SymbolAddon.vue'
import { pairLabel } from '@/scripts/common/pairLabel'
import Slider from 'primevue/slider'
import Checkbox from 'primevue/checkbox'
import { computed, nextTick, onMounted, onUnmounted, reactive, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import fetchBids from '@/scripts/asset/fetchBids'
import fetchOffers from '@/scripts/asset/fetchOffers'
import { createNetworkDepthQuoter } from '@/scripts/swap/depthQuotes'
import calculateMidAndRange from '@/scripts/asset/calculateMidAndRange'
import calculateDistribution from '@/scripts/asset/calculateDistribution'
import { classifyDepositRatioMode, tickRatioFor } from '@/scripts/asset/depositRatioMode'
import visibleRangeFactorShared from '@/scripts/clamm/visibleRangeFactor'
import BigNumber from 'bignumber.js'

import formatNumber from '@/scripts/asset/formatNumber'
import errorMessage from '@/scripts/common/errorMessage'
import Message from 'primevue/message'
import { fetchAggregatedPairPrice, fetchBiatecPools } from '@/service/tradeApi'
import {
  buildTickTypeStats,
  emptyTickTypeStats,
  mostLiquidTickType,
  type TickTypeStats
} from '@/scripts/clamm/tickTypeStats'
import {
  checkDepositAllocation,
  type DepositAllocationCheck,
  type DepositAllocationInput,
  type DepositAllocationProblem
} from '@/scripts/asset/depositAllocationCheck'
import Chart from 'primevue/chart'

import {
  BiatecClammPoolClient,
  clammAddLiquiditySender,
  clammCreateSender,
  getPools,
  // Shared logarithmic tick system — same ticks used by any integrator of the package.
  cleanLogTick,
  tickDecimals,
  TICK_TYPES,
  precisionForTickType,
  tickTypeForPrecision,
  suggestTickTypeForRange,
  tickGridBoundaries,
  type TickType,
  type FullConfig
} from 'biatec-concentrated-liquidity-amm'
import { poolLinkShape } from '@/scripts/clamm/poolLinkShape'
import { MAX_DISTRIBUTION_BOUNDARIES } from '@/scripts/asset/calculateDistribution'
import getAlgodClient from '@/scripts/algo/getAlgodClient'
import { resolveAssetDecimals } from '@/scripts/asset/resolveAssetDecimals'
import { algodForEnv } from '@/scripts/algo/algodForEnv'
import algosdk from 'algosdk'
import { AssetsService, hasKnownDecimals } from '@/service/AssetsService'
import { useAnimationFrameCoalescedRef } from '@/composables/useAnimationFrameCoalescedRef'
import { dexPrimary } from '@/presets/biatecDex'
import { usePoolPairs } from '@/composables/usePoolPairs'
import { useAVMAuthentication } from 'algorand-authentication-component-vue'
import { useTransactionSigner } from '@/composables/useTransactionSigner'
import { useNetwork } from '@txnlab/use-wallet-vue'
import type { TransactionSignerAccount } from '@algorandfoundation/algokit-utils/types/account'
import { useRoute, useRouter } from 'vue-router'
import { outputCalculateDistributionToString } from '@/scripts/clamm/outputCalculateDistributionToString'
import { PRECISION_DERIVATION_TIMEOUT_MS } from '@/scripts/clamm/chartReadiness'
import { classifyWallPrice } from '@/scripts/clamm/wallTickType'
import { clampDepositToBalance } from '@/scripts/asset/clampDeposit'
import { mostUsedLpFee, type FeeSample } from '@/scripts/clamm/feeTierStats'
import {
  LP_FEE_TIERS,
  parseLpFeeParam,
  parseTickParam
} from '@/scripts/state/liquiditySettingsRoute'
import { updateRouteQuery as writeRouteQuery } from '@/scripts/state/routeQueryWriter'
import type { IAsset } from '@/interface/IAsset'
import type { RawAssetHolding } from '@/types/algorand'
import { isSelfPair, setPairIfChanged, type StorePair } from '@/scripts/state/setPairIfChanged'
import { resolvePrecisionChoice } from '@/scripts/state/resolvePrecisionChoice'
import { buildPairKey } from '@/scripts/state/buildPairKey'
import AddLiquidityConfirm, {
  type AddLiquidityReviewModel
} from '@/components/LiquidityComponents/AddLiquidityConfirm.vue'
interface IOutputCalculateDistribution {
  labels: string[]
  asset1: BigNumber[]
  asset2: BigNumber[]
  min: BigNumber[]
  max: BigNumber[]
}
// Pool-provider FullConfig plus the AMM-status balance fields the trade API / getPools()
// actually attach at runtime (mirrors MyLiquidity.vue's FullConfigWithAmmStatus).
type FullConfigWithBalances = FullConfig & {
  assetABalance?: bigint
  assetBBalance?: bigint
  realABalance?: bigint
  realBBalance?: bigint
}
const { authStore } = useAVMAuthentication()
const signer = useTransactionSigner()
const { activeNetworkConfig } = useNetwork()
const toast = useToast()
const route = useRoute()
const router = useRouter()
const store = useAppStore()
const { t } = useI18n()
// See CLAUDE.md "Pair-driven asset selection" — invalidated below whenever a
// new pool is created, so the new pair shows up in every selector without a
// page reload.
const poolPairs = usePoolPairs()
const props = defineProps<{
  class?: string
}>()

interface IChartData {
  labels: string[]
  datasets: {
    label: string
    data: number[]
    backgroundColor: string
    borderColor: string
    borderWidth: number
    yAxisID: string
  }[]
}
interface IChartOptions {
  scales: {
    x: {
      ticks: {
        color: string
      }
      grid: {
        color: string
      }
    }
    y: {
      type: string
      display: boolean
      position: string
      ticks: {
        color: string
      }
      grid: {
        color: string
      }
    }
    y1?: {
      type?: string
      display?: boolean
      position?: string
      ticks?: {
        color?: string
      }
      grid?: {
        drawOnChartArea?: boolean
        color?: string
      }
    }
  }
}
// Where the mid price (the price that splits deposits between the two sides of the
// range) came from, in priority order: trade-reporter cross-DEX aggregate, on-chain
// Biatec pool provider, order book, existing pools' TVL-weighted reference, manual.
type MidPriceSource = 'none' | 'aggregated' | 'onchain' | 'orderbook' | 'reference' | 'manual'

const state = reactive({
  shape: 'focused' as 'single' | 'spread' | 'focused' | 'equal' | 'wall',
  fee: 0.3,
  // The route's ?lpFee= is applied to the store before this panel mounts (see
  // useLiquiditySettingsRoute), so it starts on the linked tier instead of flashing 0.1 %.
  lpFee: useAppStore().state.liquidityLpFee ?? 1_000_000n,
  // True once the signed-in account's balances have been read (until then balanceAsset/balanceCurrency
  // are placeholders and must not act as a maximum).
  balancesLoaded: false,
  // Per side: a side with unknown decimals (#108 placeholder) has no known balance (#110).
  balanceAssetKnown: false,
  balanceCurrencyKnown: false,
  prices: [0, 1],
  tickLow: 1,
  priceDecimalsLow: 3,
  tickHigh: 1,
  priceDecimalsHigh: 3,
  sliderMin: 0,
  sliderMax: 10,
  minPrice: 0,
  maxPrice: 10,
  minPriceTrade: 0,
  maxPriceTrade: 10,
  chartData: null as IChartData | null,
  chartOptions: null as IChartOptions | null,
  depositAssetAmount: 0,
  depositCurrencyAmount: 0,
  balanceAsset: 0,
  balanceCurrency: 0,
  fetchingQuotes: false,
  midPrice: 0,
  midPriceSource: 'none' as MidPriceSource,
  // Draft edited in the price form; copied into midPrice only on Apply so typing
  // (or cancelling) never moves the live grid/chart window.
  midPriceDraft: 0,
  midRange: 0,
  precision: 1,
  showPriceForm: true,
  pricesApplied: false,
  pools: [] as FullConfig[],
  fullInfo: [] as FullConfig[],
  // Per-tick-width (wide/normal/narrow) pool count + TVL for the current pair
  // — see loadTickTypeStats(). Seeded at zero so the selector never shows
  // stale counts from a previous pair while a fresh fetch is in flight.
  tickTypeStats: emptyTickTypeStats(TICK_TYPES) as TickTypeStats<TickType>,
  distribution: null as null | IOutputCalculateDistribution,
  ticksCalculated: false,
  e2eLocked: false,
  e2eOriginalMin: undefined as number | undefined,
  e2eOriginalMax: undefined as number | undefined,
  singleSliderEnabled: false,
  singleDepositPercent: 0,
  singleMaxDepositAsset: 0,
  singleMaxDepositCurrency: 0,
  singleMaxAssetBase: 0n,
  singleMaxCurrencyBase: 0n,
  singleRatioAssetBase: 0n,
  singleRatioCurrencyBase: 0n,
  // "Lock ratio to current price": keeps depositAssetAmount/depositCurrencyAmount in sync
  // via state.midPrice whenever the user moves either slider or types into either field.
  // Default on — see CLAUDE.md anti-freeze rule 3: this is a two-way sync, so it is wired
  // via explicit handlers below (not a watch() pair) plus a reentrancy guard.
  lockDepositRatio: true,
  isSyncingDepositRatio: false,
  // Set by loadBalances() when both deposit amounts were freshly initialized from zero,
  // to the pairKey the split is intended for; cleared by tryApplyPendingRatioSplit() once
  // applied (or once it detects the pair has since changed). See tryApplyPendingRatioSplit.
  pendingRatioSplitPairKey: null as string | null,
  // The pairKey that state.midPrice's CURRENT value was actually resolved for. midPrice
  // itself is never reset on a pair switch (it keeps the previous pair's value until the
  // new pair's price cascade in fetchData() resolves), so pairKey-matching alone cannot
  // tell tryApplyPendingRatioSplit whether midPrice is usable yet for the new pair — this
  // field is the thing that actually tracks that. Set alongside every state.midPrice
  // assignment in the file.
  midPriceResolvedPairKey: null as string | null
})

// Pre-sign review gate: show a human-readable summary of what the wallet will
// be asked to approve before any signing prompt appears.
const review = reactive({
  visible: false,
  submitting: false,
  summary: null as AddLiquidityReviewModel | null
})

const isSingleShape = computed(() => state.shape === 'single')

// Epsilon-safe "already at max" checks driving the Max buttons' :disabled state
// (deposit amounts round through BigNumber/decimals conversions, so exact === would
// occasionally leave a technically-at-max button enabled).
const DEPOSIT_AMOUNT_EPSILON = 1e-9
// A loaded side with unknown decimals (#108 placeholder) has no real balance - its 0 is no
// maximum, so Max stays off there instead of wiping a typed amount (#110).
const isAssetAtMax = computed(
  () =>
    (state.balancesLoaded && !state.balanceAssetKnown) ||
    Math.abs(state.depositAssetAmount - state.balanceAsset) < DEPOSIT_AMOUNT_EPSILON
)
const isCurrencyAtMax = computed(
  () =>
    (state.balancesLoaded && !state.balanceCurrencyKnown) ||
    Math.abs(state.depositCurrencyAmount - state.balanceCurrency) < DEPOSIT_AMOUNT_EPSILON
)

const allowedLpFeeTiers = LP_FEE_TIERS

const allowedShapeValues = new Set(['single', 'spread', 'focused', 'equal', 'wall'])

const SCALE_1E9 = new BigNumber(10).pow(9)

type SingleBinAdjustmentResult = {
  assetBase: bigint
  currencyBase: bigint
  assetAmount: number
  currencyAmount: number
  changed: boolean
}

const toScaledPrice = (value: number) =>
  BigInt(BigNumber(value).multipliedBy(SCALE_1E9).toFixed(0, BigNumber.ROUND_DOWN))

let isApplyingSingleSlider = false
let isSyncingSingleSlider = false
let pendingRouteRange: { low?: number; high?: number } | null = null
let isApplyingRouteRange = false
let activeRouteRange: { low?: number; high?: number } | null = null
// The pin's EXACT bounds as requested (route query / depth chart). In the bin shapes the
// working pin (activeRouteRange) moves onto the grid bins it funds; 'single' re-applies these
// exact bounds (e.g. joining the linked pool) - see snapMinPriceToGrid (#110).
let exactRouteRange: { low?: number; high?: number } | null = null
const ROUTE_ENFORCE_TOLERANCE = 1e-6

const disableSingleSlider = () => {
  state.singleSliderEnabled = false
  state.singleDepositPercent = 0
  state.singleMaxDepositAsset = 0
  state.singleMaxDepositCurrency = 0
  state.singleMaxAssetBase = 0n
  state.singleMaxCurrencyBase = 0n
  state.singleRatioAssetBase = 0n
  state.singleRatioCurrencyBase = 0n
}

const resolveReadonlyAlgodClient = () => {
  const networkConfig = activeNetworkConfig.value
  if (networkConfig?.algod?.baseServer) {
    try {
      return getAlgodClient(networkConfig)
    } catch (error) {
      console.warn(
        '[AddLiquidity] Failed to use wallet network config, falling back to store config',
        error
      )
    }
  }

  return new algosdk.Algodv2(
    store.state.algodToken ?? '',
    store.state.algodHost,
    store.state.algodPort
  )
}

const assignPools = (pools: FullConfig[] | null | undefined) => {
  const normalized: FullConfig[] = Array.isArray(pools) ? (pools as FullConfig[]) : []
  state.pools = normalized
  state.fullInfo = normalized
}

const resolveAssetFromRouteCode = (code?: string): IAsset | undefined => {
  if (!code) return undefined
  // Network-aware: codes/ids can collide across chains, and asa-<id> slugs resolve
  // through the custom-asset registry (populated by useRouteParams for direct URLs).
  const direct = AssetsService.getAsset(code, store.state.env)
  if (direct) return direct
  const lower = code.toLowerCase()
  if (lower !== code) {
    const lowerMatch = AssetsService.getAsset(lower, store.state.env)
    if (lowerMatch) return lowerMatch
  }
  const upper = code.toUpperCase()
  if (upper !== code) {
    const upperMatch = AssetsService.getAsset(upper, store.state.env)
    if (upperMatch) return upperMatch
  }
  return undefined
}

const syncStorePairWithRoute = () => {
  if (!route?.params) return
  // A route of another network is stale (a network switch whose navigation has not landed):
  // its codes resolved on the new network make another pair (ALGO/ALGO -> tAlgo/tAlgo).
  if (route.params.network && store.state.env !== route.params.network) return

  const routeAsset = resolveAssetFromRouteCode(route.params.assetCode as string | undefined)
  const routeCurrency = resolveAssetFromRouteCode(route.params.currencyCode as string | undefined)
  // An alias and the code it names (USDC/USD) are one asset: no pair, no codes (#110).
  if (isSelfPair(routeAsset, routeCurrency)) return
  // A route side not registered yet (useRouteParams resolves it via algod): both sides or
  // nothing - half the route with the previous pair's other side is a pair nobody picked,
  // and the pool / depth / balance loaders would run for it (#110).
  const named = (code: string | string[] | undefined) => typeof code === 'string' && code !== ''
  if (
    (named(route.params.assetCode) && !routeAsset) ||
    (named(route.params.currencyCode) && !routeCurrency)
  ) {
    return
  }

  if (routeAsset && store.state.assetCode !== routeAsset.code) {
    store.state.assetCode = routeAsset.code
    store.state.assetName = routeAsset.name
  }

  if (routeCurrency && store.state.currencyCode !== routeCurrency.code) {
    store.state.currencyCode = routeCurrency.code
    store.state.currencyName = routeCurrency.name
    store.state.currencySymbol = routeCurrency.symbol
  }

  const currentAsset: IAsset | undefined = routeAsset ?? store.state.pair?.asset
  const currentCurrency: IAsset | undefined = routeCurrency ?? store.state.pair?.currency

  if (currentAsset && currentCurrency) {
    const normalizedPair = AssetsService.selectPrimaryAsset(
      currentAsset.code,
      currentCurrency.code,
      store.state.env
    )

    // Anti-freeze rule: never assign store.state.pair directly — a fresh but
    // identical object re-fires every pair watcher and can feed an endless
    // reactive cascade across components (see setPairIfChanged).
    if (normalizedPair?.asset && normalizedPair?.currency) {
      setPairIfChanged(store.state, normalizedPair as StorePair)
    } else {
      setPairIfChanged(store.state, {
        invert: false,
        asset: currentAsset,
        currency: currentCurrency
      })
    }
  }
}

const alignSingleBinDeposits = (
  pool: FullConfig,
  assetDecimals: number,
  currencyDecimals: number,
  assetAmountInput: number,
  currencyAmountInput: number
): SingleBinAdjustmentResult | null => {
  const rawAssetBalance = (pool as FullConfigWithBalances)?.assetABalance
  const rawCurrencyBalance = (pool as FullConfigWithBalances)?.assetBBalance
  if (rawAssetBalance === undefined || rawCurrencyBalance === undefined) {
    return null
  }

  const assetBalance = new BigNumber(rawAssetBalance.toString())
  const currencyBalance = new BigNumber(rawCurrencyBalance.toString())
  if (!assetBalance.isFinite() || !currencyBalance.isFinite()) {
    return null
  }
  if (assetBalance.lte(0) || currencyBalance.lte(0)) {
    return null
  }

  const assetScale = new BigNumber(10).pow(assetDecimals)
  const currencyScale = new BigNumber(10).pow(currencyDecimals)
  const poolAssetBase = assetBalance.multipliedBy(assetScale).dividedBy(SCALE_1E9)
  const poolCurrencyBase = currencyBalance.multipliedBy(currencyScale).dividedBy(SCALE_1E9)
  if (!poolAssetBase.isFinite() || !poolCurrencyBase.isFinite()) {
    return null
  }
  if (poolAssetBase.lte(0) || poolCurrencyBase.lte(0)) {
    return null
  }

  const safeAssetAmount = Number.isFinite(assetAmountInput) ? assetAmountInput : 0
  const safeCurrencyAmount = Number.isFinite(currencyAmountInput) ? currencyAmountInput : 0
  const originalAssetAmount = new BigNumber(safeAssetAmount)
  const originalCurrencyAmount = new BigNumber(safeCurrencyAmount)
  let desiredAssetBase = originalAssetAmount.multipliedBy(assetScale)
  let desiredCurrencyBase = originalCurrencyAmount.multipliedBy(currencyScale)

  const inputsProvided = desiredAssetBase.gt(0) || desiredCurrencyBase.gt(0)
  if (!inputsProvided) {
    return null
  }

  if (desiredAssetBase.lte(0)) {
    desiredAssetBase = desiredCurrencyBase.multipliedBy(poolAssetBase).dividedBy(poolCurrencyBase)
  }
  if (desiredCurrencyBase.lte(0)) {
    desiredCurrencyBase = desiredAssetBase.multipliedBy(poolCurrencyBase).dividedBy(poolAssetBase)
  }

  const ratio = poolAssetBase.dividedBy(poolCurrencyBase)
  const assetFromCurrency = desiredCurrencyBase.multipliedBy(ratio)
  let adjustedAssetBase: BigNumber
  let adjustedCurrencyBase: BigNumber

  if (assetFromCurrency.lte(desiredAssetBase)) {
    adjustedAssetBase = assetFromCurrency
    adjustedCurrencyBase = desiredCurrencyBase
  } else {
    adjustedAssetBase = desiredAssetBase
    adjustedCurrencyBase = desiredAssetBase.dividedBy(ratio)
  }

  adjustedAssetBase = adjustedAssetBase.integerValue(BigNumber.ROUND_FLOOR)
  adjustedCurrencyBase = adjustedCurrencyBase.integerValue(BigNumber.ROUND_FLOOR)

  if (adjustedAssetBase.lte(0) || adjustedCurrencyBase.lte(0)) {
    throw new Error('single-ratio-too-small')
  }

  const adjustedAssetAmount = adjustedAssetBase.dividedBy(assetScale)
  const adjustedCurrencyAmount = adjustedCurrencyBase.dividedBy(currencyScale)
  const assetTolerance = new BigNumber(1).dividedBy(assetScale)
  const currencyTolerance = new BigNumber(1).dividedBy(currencyScale)

  const assetChanged = adjustedAssetAmount
    .minus(originalAssetAmount)
    .abs()
    .isGreaterThan(assetTolerance)
  const currencyChanged = adjustedCurrencyAmount
    .minus(originalCurrencyAmount)
    .abs()
    .isGreaterThan(currencyTolerance)

  return {
    assetBase: BigInt(adjustedAssetBase.toFixed(0, BigNumber.ROUND_FLOOR)),
    currencyBase: BigInt(adjustedCurrencyBase.toFixed(0, BigNumber.ROUND_FLOOR)),
    assetAmount: adjustedAssetAmount.toNumber(),
    currencyAmount: adjustedCurrencyAmount.toNumber(),
    changed: assetChanged || currencyChanged
  }
}

const SINGLE_POOL_TOLERANCE = 5n
const bigIntAbs = (value: bigint): bigint => (value < 0n ? -value : value)

const getSingleTargetPool = (
  assetAOrdered: bigint,
  assetBOrdered: bigint,
  normalizedTickLow: bigint,
  normalizedTickHigh: bigint
): { pool: FullConfig; matchedLow: bigint; matchedHigh: bigint; reversed: boolean } | null => {
  // First try exact fee match
  let candidatePools = state.pools.filter(
    (p) =>
      ((p.assetA === assetAOrdered && p.assetB === assetBOrdered) ||
        (p.assetA === assetBOrdered && p.assetB === assetAOrdered)) &&
      p.fee === state.lpFee
  )

  // If no exact fee match, try any fee
  if (candidatePools.length === 0) {
    candidatePools = state.pools.filter(
      (p) =>
        (p.assetA === assetAOrdered && p.assetB === assetBOrdered) ||
        (p.assetA === assetBOrdered && p.assetB === assetAOrdered)
    )
  }

  if (candidatePools.length === 0) {
    return null
  }

  const exactMatch = candidatePools.find(
    (p) => p.min === normalizedTickLow && p.max === normalizedTickHigh
  )
  if (exactMatch) {
    const reversed = exactMatch.assetA === assetBOrdered && exactMatch.assetB === assetAOrdered
    return {
      pool: exactMatch,
      matchedLow: normalizedTickLow,
      matchedHigh: normalizedTickHigh,
      reversed
    }
  }

  const toleranceMatch = candidatePools.find((p) => {
    const minDiff = bigIntAbs(p.min - normalizedTickLow)
    const maxDiff = bigIntAbs(p.max - normalizedTickHigh)
    return minDiff <= SINGLE_POOL_TOLERANCE && maxDiff <= SINGLE_POOL_TOLERANCE
  })

  if (toleranceMatch) {
    const reversed =
      toleranceMatch.assetA === assetBOrdered && toleranceMatch.assetB === assetAOrdered
    return {
      pool: toleranceMatch,
      matchedLow: toleranceMatch.min,
      matchedHigh: toleranceMatch.max,
      reversed
    }
  }

  let closest: { pool: FullConfig; diff: bigint; reversed: boolean } | null = null
  for (const candidate of candidatePools) {
    const diff =
      bigIntAbs(candidate.min - normalizedTickLow) + bigIntAbs(candidate.max - normalizedTickHigh)
    const reversed = candidate.assetA === assetBOrdered && candidate.assetB === assetAOrdered
    if (!closest || diff < closest.diff) {
      closest = { pool: candidate, diff, reversed }
    }
  }

  return closest
    ? {
        pool: closest.pool,
        matchedLow: closest.pool.min,
        matchedHigh: closest.pool.max,
        reversed: closest.reversed
      }
    : null
}

// An existing pool's actual on-chain reserves at `bin`, converted to the same base
// units for both sides so their ratio is meaningful (mirrors recalculateSingleDepositBounds's
// own reserve-reading below, but only extracts the ratio — no user-balance bounds). Returns
// null when no pool sits at this exact bin or its reserves are unusable, so callers fall
// back to the theoretical tickRatioFor formula.
const getRealPoolTickRatio = (bin: {
  from: number
  to: number
}): { asset: number; currency: number } | null => {
  const assetAsset = AssetsService.getAsset(store.state.assetCode, store.state.env)
  const assetCurrency = AssetsService.getAsset(store.state.currencyCode, store.state.env)
  if (!assetAsset || !assetCurrency) return null
  const normalizedLow = toScaledPrice(bin.from)
  const normalizedHigh = toScaledPrice(bin.to)
  const target = getSingleTargetPool(
    BigInt(assetAsset.assetId),
    BigInt(assetCurrency.assetId),
    normalizedLow,
    normalizedHigh
  )
  if (!target) return null
  // getSingleTargetPool's last-resort fallback returns the CLOSEST pool even when it's
  // nowhere near this bin (there's no exact or tolerance match) — fine for the 'single'
  // shape, where the selected range already tracks a real pool by construction, but this
  // helper is also called for an arbitrary straddling bin under any shape, where no such
  // guarantee holds. Reject a mismatched result here instead of reporting a wildly
  // different pool's reserves as if they belonged to this exact bin. Also reject a pool
  // at a different fee tier than the one being deposited into — getSingleTargetPool only
  // filters by state.lpFee in its FIRST candidate pass and silently widens to any fee
  // tier once that pass is empty, so a same-bin pool at another tier (independent
  // reserves, unrelated ratio) can otherwise pass the bounds check above.
  if (
    target.pool.fee !== state.lpFee ||
    bigIntAbs(target.matchedLow - normalizedLow) > SINGLE_POOL_TOLERANCE ||
    bigIntAbs(target.matchedHigh - normalizedHigh) > SINGLE_POOL_TOLERANCE
  ) {
    return null
  }
  const poolWithBalances = target.pool as FullConfigWithBalances
  const rawAssetBalance = target.reversed
    ? poolWithBalances?.assetBBalance
    : poolWithBalances?.assetABalance
  const rawCurrencyBalance = target.reversed
    ? poolWithBalances?.assetABalance
    : poolWithBalances?.assetBBalance
  if (rawAssetBalance === undefined || rawCurrencyBalance === undefined) return null

  const assetBalance = new BigNumber(rawAssetBalance.toString())
  const currencyBalance = new BigNumber(rawCurrencyBalance.toString())
  if (assetBalance.lte(0) || currencyBalance.lte(0)) return null

  const assetScale = new BigNumber(10).pow(assetAsset.decimals)
  const currencyScale = new BigNumber(10).pow(assetCurrency.decimals)
  const poolAssetBase = assetBalance.multipliedBy(assetScale).dividedBy(SCALE_1E9)
  const poolCurrencyBase = currencyBalance.multipliedBy(currencyScale).dividedBy(SCALE_1E9)
  if (
    !poolAssetBase.isFinite() ||
    !poolCurrencyBase.isFinite() ||
    poolAssetBase.lte(0) ||
    poolCurrencyBase.lte(0)
  ) {
    return null
  }
  return { asset: poolAssetBase.toNumber(), currency: poolCurrencyBase.toNumber() }
}

// The asset:currency ratio required for the single bin `bin` at the current mid price —
// an existing pool's actual reserves when one sits exactly there, else the theoretical
// Uniswap-v3-style formula (see depositRatioMode.ts's tickRatioFor doc comment for why
// this — not the market price — is what avoids creating an arbitrage opportunity).
const getTickRatioForBin = (bin: {
  from: number
  to: number
}): { asset: number; currency: number } =>
  getRealPoolTickRatio(bin) ?? tickRatioFor(bin, state.midPrice)

// How the two deposit fields' "lock ratio" checkbox should relate depositAssetAmount
// and depositCurrencyAmount for the CURRENT price-range selection — see
// depositRatioMode.ts's own doc comment for the four cases. Returns null while the
// distribution/selection isn't ready yet, or for the 'single' shape (which owns its
// ratio entirely through its own percent-slider mechanism above — singleRatioAssetBase/
// CurrencyBase, sourced the same way via an existing pool's reserves).
const depositRatioMode = computed(() => {
  // 'single' shape owns its ratio via its own percent-slider mechanism above (real
  // pool reserves at its exact bin). 'wall' isn't a bin range at all — a single exact
  // price point picked by its own one-value slider, not the two-value [low, high] bin
  // selection this classification is built on — so it keeps its existing price-based
  // sync untouched too.
  if (isSingleShape.value || state.shape === 'wall') return null
  const dist = state.distribution
  if (!dist?.min?.length || !dist?.max?.length || state.prices.length !== 2) return null
  const binsMin = dist.min.map((v) => v.toNumber())
  const binsMax = dist.max.map((v) => v.toNumber())
  return classifyDepositRatioMode(
    binsMin,
    binsMax,
    state.prices[0],
    state.prices[1],
    state.midPrice
  )
})

// i18n key suffix for the "lock ratio" checkbox label/tooltip pair. The 'single' shape's
// own mechanism is already a tick-ratio lock (real pool reserves at its exact bin — see
// recalculateSingleDepositBounds above), so it gets the same wording as depositRatioMode's
// 'tick' case even though depositRatioMode itself returns null for it.
const lockDepositRatioLabelSuffix = computed(() =>
  isSingleShape.value || depositRatioMode.value?.kind === 'tick' ? 'Tick' : ''
)
const lockDepositRatioLabelKey = computed(
  () => `components.addLiquidity.lockDepositRatio${lockDepositRatioLabelSuffix.value}`
)
const lockDepositRatioTooltipKey = computed(
  () => `tooltips.liquidity.lockDepositRatio${lockDepositRatioLabelSuffix.value}`
)
// Nothing to lock in a one-sided selection (the other field is forced to 0 by the
// watcher below regardless of this checkbox's state) — disable it so its "price"/"tick"
// wording is never shown as if it were actually in effect.
const isDepositRatioLockDisabled = computed(() => {
  const kind = depositRatioMode.value?.kind
  return kind === 'asset-only' || kind === 'currency-only'
})

const recalculateSingleDepositBounds = () => {
  if (state.e2eLocked) {
    console.log('[recalculateSingleDepositBounds] Skipping: e2eLocked')
    return
  }
  if (state.shape !== 'single') {
    console.log('[recalculateSingleDepositBounds] Skipping: shape is not single', state.shape)
    disableSingleSlider()
    return
  }

  const assetAsset = AssetsService.getAsset(store.state.assetCode, store.state.env)
  const assetCurrency = AssetsService.getAsset(store.state.currencyCode, store.state.env)
  if (!assetAsset || !assetCurrency) {
    console.log('[recalculateSingleDepositBounds] Skipping: assets not found')
    disableSingleSlider()
    return
  }

  const normalizedTickLow = toScaledPrice(state.minPriceTrade)
  const normalizedTickHigh = toScaledPrice(state.maxPriceTrade)
  const assetAOrdered = BigInt(assetAsset.assetId)
  const assetBOrdered = BigInt(assetCurrency.assetId)
  const pool = getSingleTargetPool(
    assetAOrdered,
    assetBOrdered,
    normalizedTickLow,
    normalizedTickHigh
  )
  console.log('[recalculateSingleDepositBounds] Single target pool for bounds recalculation:', {
    pool: pool
      ? {
          appId: pool.pool.appId,
          min: pool.pool.min.toString(),
          max: pool.pool.max.toString(),
          reversed: pool.reversed
        }
      : null,
    normalizedTickLow: normalizedTickLow.toString(),
    normalizedTickHigh: normalizedTickHigh.toString(),
    minPriceTrade: state.minPriceTrade,
    maxPriceTrade: state.maxPriceTrade,
    poolsCount: state.pools.length
  })
  let rawAssetBalance: bigint | undefined
  let rawCurrencyBalance: bigint | undefined
  if (pool) {
    const poolWithBalances = pool.pool as FullConfigWithBalances
    if (pool.reversed) {
      rawAssetBalance = poolWithBalances?.assetBBalance
      rawCurrencyBalance = poolWithBalances?.assetABalance
    } else {
      rawAssetBalance = poolWithBalances?.assetABalance
      rawCurrencyBalance = poolWithBalances?.assetBBalance
    }
  }
  if (!pool || rawAssetBalance === undefined || rawCurrencyBalance === undefined) {
    console.log('[recalculateSingleDepositBounds] Pool or balances not found:', {
      hasPool: !!pool,
      rawAssetBalance,
      rawCurrencyBalance
    })
    disableSingleSlider()
    return
  }

  const assetBalance = new BigNumber(rawAssetBalance.toString())
  const currencyBalance = new BigNumber(rawCurrencyBalance.toString())
  if (assetBalance.lte(0) || currencyBalance.lte(0)) {
    console.log('[recalculateSingleDepositBounds] Pool balances are zero:', {
      assetBalance: assetBalance.toString(),
      currencyBalance: currencyBalance.toString()
    })
    disableSingleSlider()
    return
  }

  const assetScale = new BigNumber(10).pow(assetAsset.decimals)
  const currencyScale = new BigNumber(10).pow(assetCurrency.decimals)

  const poolAssetBase = assetBalance.multipliedBy(assetScale).dividedBy(SCALE_1E9)
  const poolCurrencyBase = currencyBalance.multipliedBy(currencyScale).dividedBy(SCALE_1E9)
  if (!poolAssetBase.isFinite() || !poolCurrencyBase.isFinite()) {
    disableSingleSlider()
    return
  }

  if (poolAssetBase.lte(0) || poolCurrencyBase.lte(0)) {
    disableSingleSlider()
    return
  }

  const userAssetBase = new BigNumber(state.balanceAsset).multipliedBy(assetScale)
  const userCurrencyBase = new BigNumber(state.balanceCurrency).multipliedBy(currencyScale)

  console.log('[recalculateSingleDepositBounds] User balances:', {
    balanceAsset: state.balanceAsset,
    balanceCurrency: state.balanceCurrency,
    userAssetBase: userAssetBase.toString(),
    userCurrencyBase: userCurrencyBase.toString()
  })

  if (userAssetBase.lte(0) && userCurrencyBase.lte(0)) {
    console.log('[recalculateSingleDepositBounds] User has no balances')
    disableSingleSlider()
    return
  }

  const ratio = poolAssetBase.dividedBy(poolCurrencyBase)
  if (!ratio.isFinite() || ratio.lte(0)) {
    disableSingleSlider()
    return
  }

  const assetBasedOnCurrency = userCurrencyBase.multipliedBy(ratio)
  const currencyBasedOnAsset = userAssetBase.dividedBy(ratio)

  const assetBaseMax = BigNumber.min(userAssetBase, assetBasedOnCurrency).integerValue(
    BigNumber.ROUND_FLOOR
  )
  const currencyBaseMax = BigNumber.min(userCurrencyBase, currencyBasedOnAsset).integerValue(
    BigNumber.ROUND_FLOOR
  )

  if (assetBaseMax.lte(0) || currencyBaseMax.lte(0)) {
    disableSingleSlider()
    return
  }

  state.singleMaxAssetBase = BigInt(assetBaseMax.toFixed(0))
  state.singleMaxCurrencyBase = BigInt(currencyBaseMax.toFixed(0))
  state.singleRatioAssetBase = BigInt(poolAssetBase.integerValue(BigNumber.ROUND_FLOOR).toFixed(0))
  state.singleRatioCurrencyBase = BigInt(
    poolCurrencyBase.integerValue(BigNumber.ROUND_FLOOR).toFixed(0)
  )

  state.singleMaxDepositAsset = assetBaseMax.dividedBy(assetScale).toNumber()
  state.singleMaxDepositCurrency = currencyBaseMax.dividedBy(currencyScale).toNumber()

  state.singleSliderEnabled = state.singleMaxDepositAsset > 0 && state.singleMaxDepositCurrency > 0

  if (!state.singleSliderEnabled) {
    disableSingleSlider()
    return
  }

  // Ensure slider reflects current inputs without triggering feedback
  syncSingleSliderPercent(assetAsset.decimals, assetCurrency.decimals)
}

const applySingleSliderPercent = (percent: number) => {
  if (!state.singleSliderEnabled) return
  const assetAsset = AssetsService.getAsset(store.state.assetCode, store.state.env)
  const assetCurrency = AssetsService.getAsset(store.state.currencyCode, store.state.env)
  if (!assetAsset || !assetCurrency) return

  const assetScale = new BigNumber(10).pow(assetAsset.decimals)
  const currencyScale = new BigNumber(10).pow(assetCurrency.decimals)
  const assetBaseMax = new BigNumber(state.singleMaxAssetBase.toString())
  const ratioAssetBase = new BigNumber(state.singleRatioAssetBase.toString())
  const ratioCurrencyBase = new BigNumber(state.singleRatioCurrencyBase.toString())

  if (
    assetBaseMax.lte(0) ||
    ratioAssetBase.lte(0) ||
    ratioCurrencyBase.lte(0) ||
    !assetBaseMax.isFinite()
  ) {
    return
  }

  const fraction = new BigNumber(Math.max(0, Math.min(100, percent))).dividedBy(100)
  const desiredAssetBase = assetBaseMax.multipliedBy(fraction).integerValue(BigNumber.ROUND_FLOOR)

  if (desiredAssetBase.lte(0)) {
    state.depositAssetAmount = 0
    state.depositCurrencyAmount = 0
    return
  }

  const desiredCurrencyBase = desiredAssetBase
    .multipliedBy(ratioCurrencyBase)
    .dividedBy(ratioAssetBase)
    .integerValue(BigNumber.ROUND_FLOOR)

  if (desiredCurrencyBase.lte(0)) {
    state.depositAssetAmount = 0
    state.depositCurrencyAmount = 0
    return
  }

  isApplyingSingleSlider = true
  state.depositAssetAmount = desiredAssetBase.dividedBy(assetScale).toNumber()
  state.depositCurrencyAmount = desiredCurrencyBase.dividedBy(currencyScale).toNumber()
  isApplyingSingleSlider = false
}

const syncSingleSliderPercent = (assetDecimals?: number, currencyDecimals?: number) => {
  if (!state.singleSliderEnabled || isApplyingSingleSlider) return
  const assetAsset = AssetsService.getAsset(store.state.assetCode, store.state.env)
  const assetCurrency = AssetsService.getAsset(store.state.currencyCode, store.state.env)
  const assetDec = assetDecimals ?? assetAsset?.decimals
  const currencyDec = currencyDecimals ?? assetCurrency?.decimals
  if (assetDec === undefined || currencyDec === undefined) return

  const assetScale = new BigNumber(10).pow(assetDec)
  const currentAssetBase = new BigNumber(state.depositAssetAmount)
    .multipliedBy(assetScale)
    .integerValue(BigNumber.ROUND_FLOOR)
  const assetBaseMax = new BigNumber(state.singleMaxAssetBase.toString())
  if (assetBaseMax.lte(0)) {
    state.singleDepositPercent = 0
    return
  }

  const percent = currentAssetBase.dividedBy(assetBaseMax).multipliedBy(100).toNumber()

  isSyncingSingleSlider = true
  state.singleDepositPercent = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0
  isSyncingSingleSlider = false
}

// Identifies "the pair currently being viewed" for the tick-precision-per-pair
// scoping below (resolveInitialPrecision / applyTickPrecision). Includes env
// (network) — the same numeric assetId can be a different, unrelated asset on
// another network (e.g. ALGO's own id, 0, is reused as the native asset id on
// every network), so the network must be part of the identity or a network
// switch could alias one pair's stored precision onto an unrelated pair with
// the same codes elsewhere. store.state.assetCode/currencyCode are already the
// canonical pair identity used throughout this file (see syncStorePairWithRoute),
// so every caller of this shares one definition rather than each re-deriving
// its own notion of "the current pair".
const currentPairKey = (): string =>
  buildPairKey(store.state.env, store.state.assetCode, store.state.currencyCode)

// Applies the deposit "lock ratio" initial split recorded by loadBalances() in
// state.pendingRatioSplitPairKey, but only once state.midPrice is actually usable AND
// still belongs to the pair the split was recorded for (currentPairKey() match) — see the
// comment at the loadBalances() call site above for why this can't just run synchronously
// there. Invoked once right after recording (covers the case where midPrice was already
// resolved, e.g. re-entering the same pair) and again from the watch() below whenever
// midPrice changes (covers the common case where fetchData()'s price cascade is still in
// flight when loadBalances() finishes).
// Pure split math shared by tryApplyPendingRatioSplit (initial load) and the Max buttons'
// ratio-locked path: given both balances and a target currency-per-asset ratio, gives the
// scarcer side (in currency terms) its full balance and derives the other side from the
// ratio — the single BigNumber pass that produces the correct, ratio-consistent result in
// one step (as opposed to round-tripping through syncCurrencyFromAsset/syncAssetFromCurrency
// twice, which floors twice and can undershoot the true balance by a fraction of a unit).
//
// `currencyPerAsset` is whatever depositRatioMode calls for — the mid price for a range
// spanning both sides of it, or a single bin's own tick ratio (getTickRatioForBin) when the
// range is (effectively) that one bin; see depositRatioMode.ts's doc comment.
const computeBalancedDepositSplit = (
  assetBalance: number,
  currencyBalance: number,
  currencyPerAsset: number,
  assetDecimals: number,
  currencyDecimals: number
): { assetAmount: number; currencyAmount: number } => {
  const assetBalanceBn = new BigNumber(assetBalance)
  const currencyBalanceBn = new BigNumber(currencyBalance)
  const assetValueInCurrency = assetBalanceBn.multipliedBy(currencyPerAsset)
  if (assetValueInCurrency.lte(currencyBalanceBn)) {
    return {
      assetAmount: assetBalanceBn.decimalPlaces(assetDecimals, BigNumber.ROUND_FLOOR).toNumber(),
      currencyAmount: BigNumber.min(assetValueInCurrency, currencyBalanceBn)
        .decimalPlaces(currencyDecimals, BigNumber.ROUND_FLOOR)
        .toNumber()
    }
  }
  return {
    currencyAmount: currencyBalanceBn
      .decimalPlaces(currencyDecimals, BigNumber.ROUND_FLOOR)
      .toNumber(),
    assetAmount: BigNumber.min(currencyBalanceBn.dividedBy(currencyPerAsset), assetBalanceBn)
      .decimalPlaces(assetDecimals, BigNumber.ROUND_FLOOR)
      .toNumber()
  }
}

// getTickRatioForBin scans state.pools (getSingleTargetPool's filter+reduce), so it must
// stay a computed rather than a plain function call from the sync handlers below —
// otherwise every keystroke in the deposit fields (each of which calls
// currentCurrencyPerAsset) would re-scan the pool list. Caches on depositRatioMode's bin
// and state.pools, its only real dependencies; null whenever the mode isn't 'tick'.
const currentTickRatio = computed(() => {
  const mode = depositRatioMode.value
  return mode?.kind === 'tick' ? getTickRatioForBin(mode.bin) : null
})

// The currency-per-asset ratio depositRatioMode currently calls for, or null when the
// mode is one-sided (nothing to lock — the other field is forced to 0 by the watcher
// below instead) or midPrice itself isn't usable yet.
const currentCurrencyPerAsset = (): number | null => {
  const mode = depositRatioMode.value
  if (mode?.kind === 'asset-only' || mode?.kind === 'currency-only') return null
  if (mode?.kind === 'tick') {
    const ratio = currentTickRatio.value
    return ratio && ratio.asset > 0 ? ratio.currency / ratio.asset : null
  }
  const midPrice = state.midPrice
  return Number.isFinite(midPrice) && midPrice > 0 ? midPrice : null
}

const tryApplyPendingRatioSplit = () => {
  const pairKey = state.pendingRatioSplitPairKey
  if (!pairKey) return
  // Same reason syncCurrencyFromAsset/syncAssetFromCurrency skip this shape (see their
  // comment): 'single' targets one specific bin whose ratio comes from the pool's actual
  // reserves, not midPrice.
  if (isSingleShape.value) {
    state.pendingRatioSplitPairKey = null
    return
  }
  if (pairKey !== currentPairKey()) {
    // The pair changed before a price ever arrived for it — drop the stale intent rather
    // than risk applying it (or a later price meant for yet another pair) retroactively.
    state.pendingRatioSplitPairKey = null
    return
  }
  // midPrice is never reset on a pair switch — it keeps the PREVIOUS pair's value until
  // fetchData()'s price cascade resolves a new one, so pairKey matching above only proves
  // pair *identity*, not that this midPrice value was actually computed for it. This is
  // the check that does that (see midPriceResolvedPairKey's own comment on state).
  if (state.midPriceResolvedPairKey !== pairKey) return
  const midPrice = state.midPrice
  if (!Number.isFinite(midPrice) || midPrice <= 0) return
  const currentAsset = AssetsService.getAsset(store.state.assetCode, store.state.env)
  const currentCurrency = AssetsService.getAsset(store.state.currencyCode, store.state.env)
  if (!currentAsset || !currentCurrency) return
  // Both amounts must still be exactly what loadBalances() set them to (full balance) —
  // if the user (or a Max click / ratio sync) touched either field while this was
  // pending, respect that instead of clobbering it once the price finally arrives.
  if (
    state.depositAssetAmount !== state.balanceAsset ||
    state.depositCurrencyAmount !== state.balanceCurrency
  ) {
    state.pendingRatioSplitPairKey = null
    return
  }

  const assetBalanceBn = new BigNumber(state.balanceAsset)
  const currencyBalanceBn = new BigNumber(state.balanceCurrency)
  if (assetBalanceBn.lte(0) || currencyBalanceBn.lte(0)) {
    // Wallet holds only one side (or neither) — there's no ratio to split, and the
    // scarcer-side formula below would otherwise zero out the side that DOES have a
    // balance (0 "is" the scarcer side). Leave both fields at whatever loadBalances()
    // already set them to (their raw balances, one of which may legitimately be 0).
    state.pendingRatioSplitPairKey = null
    return
  }

  const mode = depositRatioMode.value
  if (mode?.kind === 'asset-only' || mode?.kind === 'currency-only') {
    // The selected range only accepts one asset — max that side, zero the other,
    // exactly like the one-sided watcher below (which will keep enforcing this once
    // the range is latched; this just seeds the initial values consistently).
    state.depositAssetAmount = mode.kind === 'asset-only' ? state.balanceAsset : 0
    state.depositCurrencyAmount = mode.kind === 'currency-only' ? state.balanceCurrency : 0
    state.pendingRatioSplitPairKey = null
    return
  }

  const currencyPerAsset = currentCurrencyPerAsset() ?? midPrice
  const split = computeBalancedDepositSplit(
    assetBalanceBn.toNumber(),
    currencyBalanceBn.toNumber(),
    currencyPerAsset,
    currentAsset.decimals,
    currentCurrency.decimals
  )
  state.depositAssetAmount = split.assetAmount
  state.depositCurrencyAmount = split.currencyAmount
  console.log('[tryApplyPendingRatioSplit] Applied initial ratio split', {
    pairKey,
    mode: mode?.kind ?? 'price',
    currencyPerAsset,
    depositAssetAmount: state.depositAssetAmount,
    depositCurrencyAmount: state.depositCurrencyAmount
  })
  state.pendingRatioSplitPairKey = null
}

// Watches midPriceResolvedPairKey too (not just state.midPrice): if a new pair happens to
// resolve the exact same numeric midPrice as the previous pair (e.g. two pairs both
// settling at 1.0), watching midPrice alone would never fire since the primitive didn't
// change, even though tryApplyPendingRatioSplit now has something new to do (a fresh
// midPriceResolvedPairKey match). Only reads state.midPrice/midPriceResolvedPairKey and
// writes depositAssetAmount/depositCurrencyAmount/pendingRatioSplitPairKey, none of which
// this watcher itself observes, so it cannot re-trigger itself (see CLAUDE.md anti-freeze
// rule 3).
watch(() => [state.midPrice, state.midPriceResolvedPairKey], tryApplyPendingRatioSplit)

// Initial precision derived from the asset pair, unless the user already picked a
// tick width for THIS SAME pair (in this panel or in the pool liquidity depth
// chart) — that choice is held in the store and wins for the rest of this pair's
// viewing session. Writes the result back so both panels stay in sync.
//
// `pairKey` (always currentPairKey()) scopes that "stored value wins" rule to
// one pair: without it, the global store.state.liquidityTickPrecision field
// kept whatever was chosen for the FIRST pair viewed in the session and
// applied it to every pair afterward, even one with completely different (or
// zero) liquidity at that width — see resolvePrecisionChoice.ts for the full
// writeup of this bug and its fix. applyTickPrecision (a manual tick-width
// pick, below) updates the same "last pair" tracking so a manual choice for
// the pair currently on screen is never mistaken for "a different pair's"
// leftover value by a resolveInitialPrecision call that runs afterward.
//
// This tracking lives in store.state.liquidityTickPrecisionPairKey (Pinia),
// NOT a component-local variable: ManageLiquidity.vue conditionally renders
// AddLiquidity via a route-name v-if/v-else chain (remove-liquidity /
// pool-swap tabs), so this component can remount while staying on the same
// pair. store.state.liquidityTickPrecision survives that remount; a
// component-local "last pair" variable would not, and would wrongly treat
// the very next resolve as a pair change, discarding the still-valid stored
// precision. See CLAUDE.md "Cross-panel sync" — always assign a new value,
// never mutate a nested property, though these are plain string|null so that
// doesn't apply here beyond the usual pattern.
const resolveInitialPrecision = (derived: number, pairKey: string): number => {
  const { precision, resolvedForPairKey } = resolvePrecisionChoice(
    derived,
    store.state.liquidityTickPrecision,
    pairKey,
    store.state.liquidityTickPrecisionPairKey
  )
  store.state.liquidityTickPrecisionPairKey = resolvedForPairKey
  store.state.liquidityTickPrecision = precision
  return precision
}

const parseScaledNumber = (value: string | undefined) => {
  if (!value) return undefined
  const normalized = value.replace(',', '.').trim()
  if (!normalized) return undefined
  const parsed = Number(normalized)
  return Number.isFinite(parsed) ? parsed : undefined
}

// The ?shape= the pool link arrived with (applyPoolRangeShape corrects only that one).
let linkShapeAtArrival = (route.query.shape as string | undefined)?.toLowerCase()
// The ?tick= the pool link arrived with: by the time the pool's state is read, the store->route
// sync may have written the width resolved for the PAIR, which is not the link's choice.
let linkTickAtArrival = parseTickParam(route.query.tick)
// applyPoolRangeShape replaced the link's (pre-#110) shape: that query value is not re-applied.
let linkShapeCorrected = false
// Whether the current pin came from the route query (applyRouteOverrides clears only that).
let pinFromRouteQuery = false
// The pool page whose own bounds were pinned (once per pool, see checkLoad).
let poolPinnedFor: string | null = null
// The request the grid window was last widened for (see applyRouteBoundsIfReady).
let widenedForRequest: string | null = null
// 'single' / 'wall' fund exactly the requested bounds; the bin shapes fund whole grid bins.
// Declared before its first user (anti-freeze rule 7).
const pinFundsExactBounds = () => state.shape === 'single' || state.shape === 'wall'
const applyRouteBoundsIfReady = (source: string = 'route-query') => {
  if (state.e2eLocked) return
  if (!pendingRouteRange) return
  if (isApplyingRouteRange) return

  let { low, high } = pendingRouteRange
  const hasLow = typeof low === 'number'
  const hasHigh = typeof high === 'number'

  if (!hasLow && !hasHigh) {
    pendingRouteRange = null
    return
  }

  if (hasLow && hasHigh && (low as number) > (high as number)) {
    const swappedLow = high as number
    high = low
    low = swappedLow
  }

  // A single-price deep link (low === high, e.g. a wall pool opened from the pools
  // table with `shape=wall&low=1&high=1`) must NOT be pinned as a range. The pin lands
  // state.prices on two adjacent grid cells (the cell ending at the price and the cell
  // starting at it), the prices watcher then widens min/maxPriceTrade to those cells,
  // the enforce watchers pull them back to the pinned price, the grid snap pushes them
  // out again, and so on forever - that busy loop froze the tab in production (no
  // recursive-update guard there). Drive the wall shape's own controls instead, exactly
  // like a wall-tick click on the depth chart does (applyWallSelection).
  if (hasLow && hasHigh && low === high) {
    const wallPrice = low as number
    if (!(wallPrice > 0)) {
      pendingRouteRange = null
      activeRouteRange = null
      exactRouteRange = null
      return
    }
    // Keep the default-range recentering in setSliderAndTick from overriding the
    // wall price once the distribution lands.
    state.ticksCalculated = true
    const wallDist = state.distribution
    if (!wallDist || !Array.isArray(wallDist.labels) || wallDist.labels.length === 0) {
      // No grid yet - stay pending; setChartData re-enters here once it exists.
      return
    }
    pendingRouteRange = null
    applyWallSelection(wallPrice)
    recalculateSingleDepositBounds()
    return
  }

  // A request outside the current grid window would be clamped to an edge bin in the bin
  // shapes: widen the window to cover it first (like a depth-chart selection does). Once per
  // request - setChartData re-enters here with the wider grid; a grid that still cannot
  // cover it (boundary cap) is not widened again (no recursion).
  const currentDist = state.distribution
  if (
    !pinFundsExactBounds() &&
    currentDist &&
    Array.isArray(currentDist.labels) &&
    currentDist.labels.length > 0
  ) {
    const windowLow = currentDist.min[0]!.toNumber()
    const windowHigh = currentDist.max[currentDist.max.length - 1]!.toNumber()
    // Keyed on the pair and the tick width too: another grid (pair switch, width change) may
    // need widening again for the same bounds.
    const requestKey = `${low}|${high}|${state.precision}|${currentPairKey()}`
    const outside =
      (hasLow && (low as number) < windowLow) || (hasHigh && (high as number) > windowHigh)
    if (outside && widenedForRequest !== requestKey) {
      widenedForRequest = requestKey
      const nextMin = hasLow ? Math.min(state.minPrice, low as number) : state.minPrice
      const nextMax = hasHigh ? Math.max(state.maxPrice, high as number) : state.maxPrice
      // Only a real widening rebuilds the grid (and re-enters here); a window already that wide
      // (grid cut by the boundary cap) falls through and places the request on what exists.
      // ...and only if the widened grid can still hold both ends: the boundary cap cuts a too
      // wide window (narrow ticks over decades) from the top, which would leave the high bound
      // and the current price outside the grid - then the request is placed on what exists.
      const widened = tickGridBoundaries(
        nextMin,
        nextMax,
        state.precision,
        MAX_DISTRIBUTION_BOUNDARIES
      )
      const fits =
        widened.length > 1 &&
        widened[widened.length - 1]! >= nextMax &&
        (!(state.midPrice > 0) || widened[widened.length - 1]! >= state.midPrice)
      if (fits && (nextMin !== state.minPrice || nextMax !== state.maxPrice)) {
        state.minPrice = nextMin
        state.maxPrice = nextMax
        setChartData()
        // Applied by the re-entry (pending cleared) - or still pending until the grid exists.
        return
      }
    }
  }

  // The grid cells the request lands on (once the grid exists).
  const dist = state.distribution
  const gridReady = !!dist && Array.isArray(dist.labels) && dist.labels.length > 0
  let nextLow = 0
  let nextHigh = 0
  if (gridReady && dist) {
    const clampIndex = (index: number) => Math.max(0, Math.min(index, dist.labels.length - 1))
    const findClosestIndex = (
      values: Array<{ toNumber: () => number }>,
      target: number | undefined,
      fallback: number
    ) => {
      if (typeof target !== 'number') return clampIndex(fallback)
      let closestIndex = clampIndex(fallback)
      let smallestDiff = Number.POSITIVE_INFINITY
      values.forEach((value, idx) => {
        const numeric = value.toNumber()
        const diff = Math.abs(numeric - target)
        if (diff < smallestDiff) {
          smallestDiff = diff
          closestIndex = idx
        }
      })
      return clampIndex(closestIndex)
    }

    const currentLowIdx = clampIndex(state.prices[0] ?? 0)
    const currentHighIdx = clampIndex(state.prices[1] ?? currentLowIdx)

    const lowIndex = findClosestIndex(dist.min, low, currentLowIdx)
    const highIndex = findClosestIndex(dist.max, high, currentHighIdx)
    nextLow = Math.min(lowIndex, highIndex)
    nextHigh = Math.max(lowIndex, highIndex)
    // The bin shapes fund whole grid bins: the request is placed on the bins it lands on,
    // so the bounds shown, checked and pinned are the bounds funded (#110). Deterministic -
    // re-applying the same request (route re-read, shape change) gives the same result, so
    // nothing re-asserts an off-grid value against the grid snap (that froze the tab).
    // 'single' / 'wall' fund exactly the requested bounds and keep them.
    if (!pinFundsExactBounds()) {
      // The bins CONTAINING the request (low rounds down, high rounds up): rounding each bound
      // to its nearest boundary could add a bin the request never touches (1450-1460 on normal
      // ticks became 1300-1600).
      const containingLow = (value: number) => {
        let index = 0
        dist.min.forEach((boundary, i) => {
          if (boundary.toNumber() <= value * (1 + 1e-12)) index = i
        })
        return index
      }
      const containingHigh = (value: number) => {
        const i = dist.max.findIndex((boundary) => boundary.toNumber() >= value * (1 - 1e-12))
        return i === -1 ? dist.max.length - 1 : i
      }
      if (hasLow) nextLow = containingLow(low as number)
      if (hasHigh) nextHigh = containingHigh(high as number)
      if (nextHigh < nextLow) nextHigh = nextLow
      if (hasLow) low = dist.min[nextLow]!.toNumber()
      if (hasHigh) high = dist.max[nextHigh]!.toNumber()
    }
  }

  if (hasLow || hasHigh) {
    activeRouteRange = {
      low: hasLow ? (low as number) : activeRouteRange?.low,
      high: hasHigh ? (high as number) : activeRouteRange?.high
    }
  }

  isApplyingRouteRange = true
  let didMutate = false

  if (hasLow && state.minPriceTrade !== low) {
    state.minPriceTrade = low as number
    didMutate = true
  }

  if (hasHigh && state.maxPriceTrade !== high) {
    state.maxPriceTrade = high as number
    didMutate = true
  }

  state.ticksCalculated = true

  if (gridReady) {
    if (state.prices[0] !== nextLow || state.prices[1] !== nextHigh) {
      state.prices = [nextLow, nextHigh]
      didMutate = true
    }

    pendingRouteRange = null
  }

  if (didMutate || source !== 'route-query') {
    recalculateSingleDepositBounds()
  }

  isApplyingRouteRange = false
}

// All query writes of the liquidity page go through one merging writer (shape, low/high
// here; tick/lpFee in useLiquiditySettingsRoute) so same-tick writes can't drop each other.
const updateRouteQuery = (updates: Record<string, string | undefined>) => {
  writeRouteQuery(router, route, updates)
}

// Called when the user drives the price range themselves (slider drag / typing).
// The route bounds pin (activeRouteRange) exists to hold a pool's exact bounds
// against distribution rebuilds, but it also reverts user moves — so once the user
// takes over we release the pin and drop low/high from the URL (so it can't re-pin
// and the URL isn't stale). Cleared synchronously so the current move isn't reverted.
// A chart selection replaces a pin from the route: the link's low/high leave the query too,
// or the next query change (a shape or fee pick) would re-apply the old range over it.
const replaceRoutePinWithChartSelection = () => {
  if (pinFromRouteQuery && (route.query.low !== undefined || route.query.high !== undefined)) {
    updateRouteQuery({ low: undefined, high: undefined })
  }
  pinFromRouteQuery = false
}
const releaseRoutePriceRange = () => {
  if (state.e2eLocked) return
  // Typing/dragging a price is a deliberate edit: late tick stats must not re-center it.
  precisionIsProvisional = false
  const hadPin = activeRouteRange !== null || pendingRouteRange !== null
  const hadQuery = route.query.low !== undefined || route.query.high !== undefined
  activeRouteRange = null
  exactRouteRange = null
  pendingRouteRange = null
  // No pin of the route is left: the flag must not claim one.
  pinFromRouteQuery = false
  if (hadQuery) {
    updateRouteQuery({ low: undefined, high: undefined })
  }
  return hadPin || hadQuery
}

const applyRouteOverrides = () => {
  // Apply lpFee and shape even when e2eLocked (price bounds are locked, but fee tier should respect route)
  const routeLpFee = parseLpFeeParam(route.query.lpFee)
  if (routeLpFee !== null && state.lpFee !== routeLpFee) {
    state.lpFee = routeLpFee
  } else if (route.query.lpFee !== undefined && routeLpFee === null) {
    console.warn('lpFee query not in allowed tiers', route.query.lpFee)
  }

  const rawShape = (route.query.shape as string | undefined)?.toLowerCase()
  // Once the query holds another shape (the corrected one written back), a later explicit
  // ?shape= - back/forward, a pasted link - is the user's again, the link's value included.
  if (linkShapeCorrected && rawShape !== linkShapeAtArrival) linkShapeCorrected = false
  const correctedLinkShape = linkShapeCorrected && rawShape === linkShapeAtArrival
  if (
    rawShape &&
    allowedShapeValues.has(rawShape) &&
    state.shape !== rawShape &&
    !correctedLinkShape
  ) {
    state.shape = rawShape as typeof state.shape
  }

  // Skip price range overrides when e2eLocked (E2E fixtures control the bounds)
  if (state.e2eLocked) return

  const low = parseScaledNumber(route.query.low as string | undefined)
  const high = parseScaledNumber(route.query.high as string | undefined)
  const hasPriceOverride = typeof low === 'number' || typeof high === 'number'

  if (hasPriceOverride) {
    pendingRouteRange = { low, high }
    // A genuine inbound request: its bounds are the exact ones (re-assertions are not).
    exactRouteRange = { low, high }
    widenedForRequest = null
    pinFromRouteQuery = true
    applyRouteBoundsIfReady('route-query')
  } else if (pinFromRouteQuery) {
    // The route's low/high are gone: its pin goes too (a pin of another origin - the pool's
    // own bounds, a chart selection - stays).
    pinFromRouteQuery = false
    pendingRouteRange = null
    activeRouteRange = null
    exactRouteRange = null
    recalculateSingleDepositBounds()
  }
}

const getE2EPool = (appId?: number) => {
  const e2eData = typeof window !== 'undefined' ? window.__BIATEC_E2E : undefined
  if (!e2eData?.pools?.length) return null
  const targetId = typeof appId === 'number' ? appId : e2eData.pools[0]?.appId
  if (typeof targetId !== 'number') return null
  return e2eData.pools.find((pool) => pool.appId === targetId) ?? null
}

const fallbackToNumber = (value: number | undefined, defaultValue: number) =>
  typeof value === 'number' && Number.isFinite(value) ? value : defaultValue

// Cypress injects this fixture on window.__BIATEC_E2E; it carries more ad-hoc AMM-status
// fields than the officially typed BiatecE2EPool (env.d.ts), so it gets its own shape here.
interface RawE2EPoolFixture {
  appId?: number
  assetA?: number
  assetB?: number
  assetAUnit?: string
  assetBUnit?: string
  assetADecimals?: number
  assetBDecimals?: number
  min?: number
  max?: number
  mid?: number
  price?: number
  fee?: number
  verificationClass?: number
  scale?: number
  lpTokenId?: number
  assetABalance?: number
  assetBBalance?: number
  realABalance?: number
  realBBalance?: number
  priceMinSqrt?: number
  priceMaxSqrt?: number
  currentLiquidity?: number
  releasedLiquidity?: number
  liquidityUsersFromFees?: number
  liquidityBiatecFromFees?: number
  poolToken?: number
}

const mapE2EPoolsToFullConfig = (rawPools: RawE2EPoolFixture[]): FullConfig[] => {
  return rawPools.map((pool) => {
    const toScaled = (value: number | undefined, fallback: number) => {
      const numeric = typeof value === 'number' && Number.isFinite(value) ? value : fallback
      return BigInt(Math.round(numeric * 1e9))
    }

    const minValue = fallbackToNumber(pool.min, fallbackToNumber(pool.price, 0))
    const maxValue = typeof pool.max === 'number' ? pool.max : minValue
    const midValue = typeof pool.mid === 'number' ? pool.mid : (minValue + maxValue) / 2
    const priceValue = typeof pool.price === 'number' ? pool.price : midValue

    return {
      appId: BigInt(pool.appId ?? 0),
      assetA: BigInt(pool.assetA ?? 0),
      assetB: BigInt(pool.assetB ?? 0),
      assetAUnit: pool.assetAUnit ?? 'AssetA',
      assetBUnit: pool.assetBUnit ?? 'AssetB',
      assetADecimals:
        typeof pool.assetADecimals === 'number' && Number.isFinite(pool.assetADecimals)
          ? pool.assetADecimals
          : 6,
      assetBDecimals:
        typeof pool.assetBDecimals === 'number' && Number.isFinite(pool.assetBDecimals)
          ? pool.assetBDecimals
          : 6,
      min: toScaled(pool.min, minValue),
      max: toScaled(pool.max, maxValue),
      mid: toScaled(pool.mid, midValue),
      price: toScaled(pool.price, priceValue),
      fee: BigInt(pool.fee ?? 3_000_000),
      verificationClass: Number(pool.verificationClass ?? 0),
      scale: BigInt(pool.scale ?? 0),
      lpTokenId: BigInt(pool.lpTokenId ?? 0),
      assetABalance: BigInt(pool.assetABalance ?? 0),
      assetBBalance: BigInt(pool.assetBBalance ?? 0),
      realABalance: BigInt(pool.realABalance ?? pool.assetABalance ?? 0),
      realBBalance: BigInt(pool.realBBalance ?? pool.assetBBalance ?? 0),
      priceMinSqrt: BigInt(pool.priceMinSqrt ?? 0),
      priceMaxSqrt: BigInt(pool.priceMaxSqrt ?? 0),
      currentLiquidity: BigInt(pool.currentLiquidity ?? 0),
      releasedLiquidity: BigInt(pool.releasedLiquidity ?? 0),
      liquidityUsersFromFees: BigInt(pool.liquidityUsersFromFees ?? 0),
      liquidityBiatecFromFees: BigInt(pool.liquidityBiatecFromFees ?? 0),
      poolToken: BigInt(pool.poolToken ?? 0)
    }
  })
}

const sliderPrice2DistributionPrice = (sliderPricePoint: number, getMin: boolean): BigNumber => {
  if (!state.distribution || !state.distribution.min) return new BigNumber(1)
  if (state.distribution.min.length <= sliderPricePoint) return new BigNumber(1)
  let value = state.distribution.max.at(sliderPricePoint)
  if (getMin) {
    value = state.distribution.min.at(sliderPricePoint)
  }
  return value instanceof BigNumber ? value : new BigNumber(value ?? 1)
}
// `cleanLogTick` and `tickDecimals` come from the shared package so the frontend and
// any integrator snap to exactly the same ticks. `state.precision` is the numeric
// precision behind the selected tick type (see selectTickType / currentTickType).

// Decide the liquidity shape + precision when opening an existing pool's range.
// A single-price (wall) position stays 'wall'. For a real range we pick the tick
// width (precision) that represents it as a movable, multi-bin selection and open
// the 'focused' shape, so the user can slide the range and seed nearby bins too.
// Falls back to the single-bin shape when no width fits the range.
const applyPoolRangeShape = (low: number, high: number) => {
  // An explicit ?shape= in the link is the user's (or the link builder's) choice and wins.
  const rawShape = (route.query.shape as string | undefined)?.toLowerCase()
  const explicitShape = !!rawShape && allowedShapeValues.has(rawShape)
  // An explicit ?tick= in the LINK wins over the width this pool's range suggests (not one the
  // page wrote since: without one, every width is tried).
  const routeTick = linkTickAtArrival
  // 'focused' only when the pool is a bin of that width's grid; an off-grid pool can only be
  // joined exactly in 'single' (#110, see poolLinkShape).
  const decision = poolLinkShape(low, high, routeTick ?? undefined)
  const binShape = rawShape === 'focused' || rawShape === 'spread' || rawShape === 'equal'
  const linkShape = rawShape === linkShapeAtArrival
  // The width follows the pool only when a bin shape ends up applied: a link asking for
  // 'single' / 'wall' keeps the page's width (no grid rebuild for a shape that ignores it).
  if (decision.shape === 'focused' && (!explicitShape || binShape)) {
    const precision = precisionForTickType(decision.tickType)
    // The range this link opens fixes the width; late stats must not move it.
    precisionIsProvisional = false
    if (state.precision !== precision) {
      state.precision = precision
      // Re-center the range on the new precision's grid on the next rebuild.
      state.ticksCalculated = false
    }
  }
  // A pool that is not one bin of the width in effect (legacy off-grid, several bins, or a
  // link built before #110 that said 'focused' for it) cannot be joined by a bin shape - it
  // would fund other pools - so 'single' wins over a bin shape in the link. (The current link
  // builder only says 'focused' for a one-bin pool, with that width as ?tick=.)
  // Only the shape the LINK arrived with is corrected - never one the user picked meanwhile.
  // ...and so does a single-price pool (low === high): a bin shape would put a degenerate
  // range into the bin placement.
  if (
    !explicitShape ||
    (binShape && linkShape && (decision.shape === 'single' || decision.shape === 'wall'))
  ) {
    // The link's own shape was corrected: the route query still saying it (the shape
    // watcher's write is async) must not restore it (see applyRouteOverrides).
    if (explicitShape && decision.shape !== rawShape) linkShapeCorrected = true
    state.shape = decision.shape
  }
}

// visibleRangeFactorShared is the single source of truth (also used by the pool
// liquidity depth chart so both anchor their tick walk at the same visibleFrom —
// see scripts/clamm/visibleRangeFactor.ts).
const visibleRangeFactor = (): number => visibleRangeFactorShared(state.precision)
const tradeRangeFactor = (): number => {
  if (state.precision <= 0) return 0.5
  if (state.precision === 1) return 0.7
  return 0.95
}

// Index of the distribution grid boundary closest to `target`. Returns null when
// the grid is empty. Used to snap a typed price onto a valid tick.
const findNearestGridIndex = (
  arr: ReadonlyArray<{ toNumber: () => number }> | undefined,
  target: number
): number | null => {
  if (!arr || arr.length === 0) return null
  let best = 0
  let bestDiff = Number.POSITIVE_INFINITY
  for (let i = 0; i < arr.length; i++) {
    const diff = Math.abs(arr[i].toNumber() - target)
    if (diff < bestDiff) {
      bestDiff = diff
      best = i
    }
  }
  return best
}

// Snap a typed low price onto the nearest tick boundary. Values outside the grid
// clamp to the first/last tick (so the edges behave), and low is kept <= high.
// Assignments are guarded by `!==` so this converges without a feedback loop.
// A pinned bound (activeRouteRange: route query or the depth chart's range) is re-asserted on
// every change, so the snap must not move it - the two overwrote each other for ever on an
// off-grid pin and froze the tab (#110, anti-freeze rule 3). The pin is placed correctly
// where it is applied instead (applyRouteBoundsIfReady: on the funded grid bins in the bin
// shapes, exact in 'single' / 'wall'). A user edit releases the pin first.
const snapMinPriceToGrid = () => {
  if (typeof activeRouteRange?.low === 'number') return
  const dist = state.distribution
  if (!dist || !dist.min || dist.min.length === 0 || state.prices.length !== 2) return
  let idx = findNearestGridIndex(dist.min, state.minPriceTrade)
  if (idx === null) return
  if (idx > state.prices[1]) idx = state.prices[1]
  const snapped = dist.min[idx].toNumber()
  if (state.prices[0] !== idx) state.prices[0] = idx
  if (state.minPriceTrade !== snapped) state.minPriceTrade = snapped
}

// Snap a typed high price onto the nearest tick boundary, clamping at the edges
// and keeping high >= low.
const snapMaxPriceToGrid = () => {
  if (typeof activeRouteRange?.high === 'number') return
  const dist = state.distribution
  if (!dist || !dist.max || dist.max.length === 0 || state.prices.length !== 2) return
  let idx = findNearestGridIndex(dist.max, state.maxPriceTrade)
  if (idx === null) return
  if (idx < state.prices[0]) idx = state.prices[0]
  const snapped = dist.max[idx].toNumber()
  if (state.prices[1] !== idx) state.prices[1] = idx
  if (state.maxPriceTrade !== snapped) state.maxPriceTrade = snapped
}
// Stepper tick for a price input: the width of the canonical grid bin containing the
// price (`cleanLogTick`, from the shared package), falling back to the bin at the mid
// price and finally to the bin at the slider's own grid boundary while the typed price
// is still unusable (0 / NaN during load).
const stepperTickFor = (price: number, gridFallback: BigNumber): number =>
  cleanLogTick(price, state.precision) ||
  cleanLogTick(state.midPrice, state.precision) ||
  cleanLogTick(gridFallback.toNumber(), state.precision) ||
  0.001

const initPriceDecimalsState = () => {
  if (state.e2eLocked) {
    // Only derive tick/decimal info; avoid any distribution/slider recalculations
    const e2eMin = new BigNumber(state.minPriceTrade || 1)
    const e2eMax = new BigNumber(state.maxPriceTrade || state.minPriceTrade || 1)
    state.tickLow = stepperTickFor(e2eMin.toNumber(), e2eMin)
    state.priceDecimalsLow = tickDecimals(state.tickLow)
    state.tickHigh = stepperTickFor(e2eMax.toNumber(), e2eMax)
    state.priceDecimalsHigh = tickDecimals(state.tickHigh)
    return
  }
  // The stepper tick is the canonical bin width at the price itself (window
  // independent, correct at any magnitude: 1500 → 1000 at wide, 10000 → 1000 at
  // normal) and the input shows exactly enough decimals for that tick.
  state.tickLow = stepperTickFor(
    state.minPriceTrade,
    sliderPrice2DistributionPrice(state.prices[0], true)
  )
  state.priceDecimalsLow = tickDecimals(state.tickLow)
  state.tickHigh = stepperTickFor(
    state.maxPriceTrade,
    sliderPrice2DistributionPrice(state.prices[1], false)
  )
  state.priceDecimalsHigh = tickDecimals(state.tickHigh)
  // if (decLow.fitPrice && decHigh.fitPrice) {
  //   //state.prices = [decLow.fitPrice.toNumber(), decHigh.fitPrice.toNumber()]
  //   state.minPriceTrade = decLow.fitPrice.toNumber()
  //   state.maxPriceTrade = decHigh.fitPrice.toNumber()
  // }
  setChartData()
}
const checkLoad = async () => {
  // The route's network is applied by useRouteParams (ManageLiquidity). Until the route and
  // the app agree, this page's route is stale: re-applying its network here switched the app
  // BACK when the header changed the network on a pool page (setChain re-runs checkLoad
  // before the header's navigation lands).
  if (route.params.network && store.state.env !== route.params.network) return
  syncStorePairWithRoute()
  // In E2E locked mode, skip any network/state derived overrides
  if (state.e2eLocked) {
    return
  }
  const e2ePool = getE2EPool(route.params.ammAppId ? Number(route.params.ammAppId) : undefined)
  if (e2ePool) {
    state.shape = e2ePool.min === e2ePool.max ? 'wall' : 'single'
    state.minPriceTrade = e2ePool.min
    state.maxPriceTrade = e2ePool.max
    return
  }
  if (route.params.ammAppId && store.state.clientConfig) {
    const dummyAddress = 'TESTNTTTJDHIF5PJZUBTTDYYSKLCLM6KXCTWIOOTZJX5HO7263DPPMM2SU'
    const dummyTransactionSigner = async (
      txnGroup: algosdk.Transaction[],
      indexesToSign: number[]
    ): Promise<Uint8Array[]> => {
      console.log('transactionSigner', txnGroup, indexesToSign)
      return [] as Uint8Array[]
    }

    const biatecClammPoolClient = new BiatecClammPoolClient({
      algorand: store.state.clientConfig.algorand,
      appId: BigInt(route.params.ammAppId as string),
      defaultSender: dummyAddress,
      defaultSigner: dummyTransactionSigner
    })
    const poolId = String(route.params.ammAppId)
    const ammPoolState = await biatecClammPoolClient.state.global.getAll()
    // Another pool was opened meanwhile: this pool's state belongs to no page any more.
    if (String(route.params.ammAppId) !== poolId) return
    // The pool's arrival is handled ONCE per pool id (shape, width, pin): checkLoad re-runs
    // (sign-in, client config, a decimals correction) must not override what the user did
    // since - their shape, width or edited range (#110).
    const firstVisit = poolPinnedFor !== poolId
    if (firstVisit && ammPoolState && ammPoolState.priceMin && ammPoolState.priceMax) {
      poolPinnedFor = poolId
      const poolLow = Number(ammPoolState.priceMin) / 1e9
      const poolHigh = Number(ammPoolState.priceMax) / 1e9
      const precisionBefore = state.precision
      applyPoolRangeShape(poolLow, poolHigh)
      // A width change: the grid the pin is placed on must be that width's, not the old one.
      if (state.precision !== precisionBefore && state.midPrice > 0) setChartData()
      if (!activeRouteRange && !pendingRouteRange) {
        // No range in the link: the pool's own bounds are the request, pinned like one (#110) -
        // exact in 'single' / 'wall' (joins exactly this pool; the grid snap used to move an
        // off-grid pool's bounds to other boundaries), placed on its bin in the bin shapes.
        pendingRouteRange = { low: poolLow, high: poolHigh }
        exactRouteRange = { low: poolLow, high: poolHigh }
        widenedForRequest = null
        pinFromRouteQuery = false
        applyRouteBoundsIfReady('pool-load')
      }
    }
  }

  const hasPoolProvider = !!store.state.clientPP?.appId
  const hasPair = !!store.state.pair?.asset && !!store.state.pair?.currency

  if (!hasPoolProvider || !hasPair) {
    return
  }

  await loadPools()
}
// Serializes overlapping fetchData runs (pair switch while a fetch is in flight):
// only the latest run may write the fetched price / follow up with checkLoad.
let fetchDataToken = 0
// Set by the decimals-correction watcher: the next fetchData re-resolves the price even while
// the price editor is open (the shown price came from a wrong scale).
let resolvePriceDespiteEditor = false
// True only while the user has the price editor open via "Change price" (showPriceForm also
// opens when no source has a price, which is not the user editing).
let userEditingMidPrice = false
// ...and only while it is open: whatever closes the editor (apply, cancel, an adopted
// price) ends the user's edit. Writes a plain variable - no reactive loop.
watch(
  () => state.showPriceForm,
  (open) => {
    if (!open) userEditingMidPrice = false
  }
)
const fetchData = async () => {
  // Kept until the latest run completes (cleared in the finally below): a superseded forced
  // run must not lose the request.
  const forceResolve = resolvePriceDespiteEditor
  // A forced re-resolve replaces a wrong-scale price: an open editor holding a draft of that
  // price is closed (Apply would write the wrong scale back as a manual price).
  if (forceResolve && userEditingMidPrice) {
    userEditingMidPrice = false
    state.showPriceForm = false
  }
  const requestToken = ++fetchDataToken
  syncStorePairWithRoute()
  const isCypressEnv = typeof window !== 'undefined' && !!window.Cypress
  const skipExternalPrice = isCypressEnv && !!window.__BIATEC_SKIP_PRICE_FETCH
  const bypassE2ELock = isCypressEnv && !!window.__CY_IGNORE_E2E_LOCK
  const routeLowOverride = parseScaledNumber(route.query.low as string | undefined)
  const routeHighOverride = parseScaledNumber(route.query.high as string | undefined)
  const fallbackMidFromRoute =
    typeof routeLowOverride === 'number' && typeof routeHighOverride === 'number'
      ? (routeLowOverride + routeHighOverride) / 2
      : undefined
  let priceLoadedFromProvider = false
  try {
    if (route.name == 'add-liquidity') {
      document.title = 'Add Liquidity | Biatec DEX'
    } else if (route.name == 'remove-liquidity') {
      document.title = 'Remove Liquidity | Biatec DEX'
    } else if (route.name == 'pool-swap') {
      document.title = 'Pool Swap | Biatec DEX'
    } else {
      document.title = 'Liquidity | Biatec DEX'
    }
    console.log('loading price')
    const assetAsset = AssetsService.getAsset(store.state.assetCode, store.state.env)

    console.log(
      'AssetsService.getAsset(store.state.assetCode)',
      store.state.assetCode,
      store.state.currencyCode
    )
    if (!assetAsset) throw Error('Asset A not found')
    const assetCurrency = AssetsService.getAsset(store.state.currencyCode, store.state.env)
    if (!assetCurrency) throw Error('Asset currency not found')

    // Identifies this pair for resolveInitialPrecision()'s "stored value only
    // wins for the SAME pair" rule (see resolvePrecisionChoice.ts) — passed to
    // every resolveInitialPrecision() call below.
    const pairKey = currentPairKey()
    // Per pair/request: a flag left over from a previous pair must never reach this one.
    precisionIsProvisional = false
    // A different pair than this panel showed before: its own most used fee applies again.
    if (lastFetchedPairKey !== null && lastFetchedPairKey !== pairKey) lpFeeIsProvisional = true
    lastFetchedPairKey = pairKey

    // Fired now (not awaited yet) so it runs concurrently with the price-resolution
    // cascade below; each resolveInitialPrecision() call site below awaits this same
    // promise (a no-op after the first resolution) so the "default to the
    // highest-liquidity tick width" choice always has real data. Never throws.
    const tickTypeStatsPromise = loadTickTypeStats(
      assetAsset.assetId,
      assetCurrency.assetId,
      requestToken
    )
    // Returns null when a newer fetchData() call has since started (pair/route
    // changed while this await was pending) — callers must bail out on null
    // rather than write state.precision for a request that's no longer current,
    // same convention as the requestToken checks elsewhere in this function.
    const derivedPrecision = async (): Promise<number | null> => {
      // resolveInitialPrecision() prefers an already-stored precision (the
      // cross-panel sync channel with the depth chart) over whatever we compute
      // here, but ONLY for the same pair it was stored for — skip the
      // network-bound wait in that specific case instead of stalling
      // state.precision/midPrice on it for nothing. For a genuinely different
      // pair the stored value doesn't apply, so this must NOT short-circuit —
      // that was the reported bug (a stored "normal" from a previous pair kept
      // winning for every pair afterward, wide-pools-only pairs included).
      if (
        pairKey === store.state.liquidityTickPrecisionPairKey &&
        typeof store.state.liquidityTickPrecision === 'number'
      ) {
        return Math.min(assetAsset.precision, assetCurrency.precision)
      }
      // Bounded wait: on a slow trade API / RPC, don't stall first-paint price
      // resolution indefinitely for a secondary (default-tick-width) feature —
      // proceed with whatever state.tickTypeStats holds once either the fetch
      // settles or this timeout elapses, whichever comes first. A fetch that
      // finishes after the timeout still lands (via loadTickTypeStats's own
      // requestToken-guarded commit) for the badges and adoptReferenceMidPrice,
      // it just won't retroactively change this particular initial choice.
      await Promise.race([
        tickTypeStatsPromise,
        new Promise<void>((r) => setTimeout(r, PRECISION_DERIVATION_TIMEOUT_MS))
      ])
      if (requestToken !== fetchDataToken) return null
      const best = mostLiquidTickType(state.tickTypeStats, TICK_TYPES)
      // No stats yet (slow reporter): the fallback below is provisional and is replaced
      // once they arrive (adoptMostLiquidWidthIfProvisional).
      precisionIsProvisional = best === null
      return best
        ? precisionForTickType(best)
        : Math.min(assetAsset.precision, assetCurrency.precision)
    }

    const e2ePool = getE2EPool(route.params.ammAppId ? Number(route.params.ammAppId) : undefined)
    if (e2ePool) {
      state.e2eLocked = true
      // Force shape to single so both low/high price inputs are rendered for E2E assertions
      state.shape = 'single'
      state.precision = Math.min(assetAsset.precision, assetCurrency.precision)
      state.midPrice = e2ePool.price
      state.midPriceResolvedPairKey = pairKey
      state.midPriceSource = 'reference'
      state.minPriceTrade = e2ePool.min
      state.maxPriceTrade = e2ePool.max
      console.log('[E2E] Initial pool bounds assigned', {
        min: state.minPriceTrade,
        max: state.maxPriceTrade,
        appId: e2ePool.appId
      })
      // Expose immediate debug snapshot for Cypress
      if (typeof window !== 'undefined') {
        window.__E2E_DEBUG_BOUNDS = {
          phase: 'initial',
          min: state.minPriceTrade,
          max: state.maxPriceTrade,
          mid: state.midPrice,
          e2eLocked: state.e2eLocked,
          tickLow: state.tickLow,
          tickHigh: state.tickHigh,
          prices: [...state.prices]
        }
        window.__E2E_DEBUG_STATE = JSON.parse(JSON.stringify(state))
      }
      state.e2eOriginalMin = e2ePool.min
      state.e2eOriginalMax = e2ePool.max
      state.showPriceForm = false
      state.pricesApplied = true
      state.ticksCalculated = true
      // Use a distinct high index so distribution logic (if it runs) doesn't collapse max to min
      state.prices = [0, 1]
      initPriceDecimalsState()

      if (!bypassE2ELock) {
        // Ensure any subsequent reactive ticks restore original bounds
        setTimeout(() => {
          if (
            state.e2eLocked &&
            typeof state.e2eOriginalMin === 'number' &&
            typeof state.e2eOriginalMax === 'number'
          ) {
            state.minPriceTrade = state.e2eOriginalMin
            state.maxPriceTrade = state.e2eOriginalMax
            console.log('[E2E] Post-timeout restoration of original bounds', {
              min: state.minPriceTrade,
              max: state.maxPriceTrade
            })
            if (typeof window !== 'undefined') {
              window.__E2E_DEBUG_BOUNDS = {
                phase: 'restored-timeout',
                min: state.minPriceTrade,
                max: state.maxPriceTrade,
                mid: state.midPrice,
                e2eLocked: state.e2eLocked,
                tickLow: state.tickLow,
                tickHigh: state.tickHigh,
                prices: [...state.prices]
              }
              window.__E2E_DEBUG_STATE = JSON.parse(JSON.stringify(state))
            }
          }
        }, 50)
        // Skip checkLoad during E2E to avoid overriding fixture bounds
        return
      }

      state.e2eLocked = false
      pendingRouteRange = {
        low: routeLowOverride,
        high: routeHighOverride
      }
      exactRouteRange = { ...pendingRouteRange }
      widenedForRequest = null
      applyRouteBoundsIfReady('cypress-bypass')
    }
    // A re-run for the SAME pair (route pair-order redirect, settings sync, sign-in) keeps
    // what the user did: a price they set, or the price editor they just opened - it used to
    // close the editor and overwrite the manual price with a re-resolved one (#110).
    if (
      state.midPriceResolvedPairKey === pairKey &&
      state.midPrice > 0 &&
      (state.midPriceSource === 'manual' ||
        (userEditingMidPrice && state.showPriceForm && !forceResolve))
    ) {
      priceLoadedFromProvider = true
      // The kept price still needs a tick grid when a pair switch cleared it (switching back
      // to this pair): rebuild it the way an adopted price does.
      if (!state.distribution || !state.ticksCalculated || !state.pricesApplied) {
        const precision = await derivedPrecision()
        if (precision === null || requestToken !== fetchDataToken) return
        state.precision = resolveInitialPrecision(precision, pairKey)
        state.ticksCalculated = false
        setSliderAndTick()
        state.pricesApplied = true
      }
    }
    if (!priceLoadedFromProvider && skipExternalPrice && typeof fallbackMidFromRoute === 'number') {
      state.midPrice = fallbackMidFromRoute
      state.midPriceResolvedPairKey = pairKey
      state.midPriceSource = 'reference'
      state.ticksCalculated = false
      setSliderAndTick()
      state.showPriceForm = false
      state.pricesApplied = true
      priceLoadedFromProvider = true
    }

    if (!priceLoadedFromProvider && !skipExternalPrice) {
      // Cross-DEX valuation from the trade reporter (Biatec Scan) comes first: the
      // on-chain pool provider only knows Biatec's own last trades, which can sit far
      // from the market when the pair is thinly traded here (VOTE/GD reported 0.024
      // while every other venue valued it below 0.02) and then assigns the deposits
      // to the wrong side of the range. Resolves null (never throws) on any failure.
      const aggregated = await fetchAggregatedPairPrice(
        store.state.env,
        assetAsset.assetId,
        assetCurrency.assetId
      )
      if (requestToken !== fetchDataToken) return
      if (aggregated !== null) {
        const precision = await derivedPrecision()
        if (precision === null) return
        state.precision = resolveInitialPrecision(precision, pairKey)
        state.midPrice = aggregated
        state.midPriceResolvedPairKey = pairKey
        state.midPriceSource = 'aggregated'
        state.ticksCalculated = false
        setSliderAndTick()
        state.showPriceForm = false
        state.pricesApplied = true
        priceLoadedFromProvider = true
        console.log('mid price adopted from aggregated pools', state.midPrice)
      }
    }

    if (!priceLoadedFromProvider && store.state.clientPP && !skipExternalPrice) {
      try {
        const assetAId = assetAsset.assetId
        const assetBId = assetCurrency.assetId
        console.log('getPrice', {
          appPoolId: 0n,
          assetA: assetAId,
          assetB: assetBId
        })
        const dummyAddress = 'TESTNTTTJDHIF5PJZUBTTDYYSKLCLM6KXCTWIOOTZJX5HO7263DPPMM2SU'
        const dummyTransactionSigner = async (
          txnGroup: algosdk.Transaction[],
          indexesToSign: number[]
        ): Promise<Uint8Array[]> => {
          console.log('transactionSigner', txnGroup, indexesToSign)
          return [] as Uint8Array[]
        }
        const price = await store.state.clientPP.getPrice({
          args: {
            appPoolId: 0n,
            assetA: assetAId,
            assetB: assetBId
          },
          sender: dummyAddress,
          signer: dummyTransactionSigner
        })
        if (requestToken !== fetchDataToken) return
        console.log(
          'state.precision',
          state.precision,
          assetAsset.precision,
          assetCurrency.precision
        )
        if (price) {
          const precision = await derivedPrecision()
          if (precision === null) return
          state.precision = resolveInitialPrecision(precision, pairKey)
          state.midPrice = Number(price.latestPrice) / 10 ** 9
          state.midPriceResolvedPairKey = pairKey
          state.midPriceSource = 'onchain'
          state.ticksCalculated = false
          setSliderAndTick()
        }
        state.showPriceForm = false
        state.pricesApplied = true
        priceLoadedFromProvider = true
      } catch (e) {
        console.error('failed to fetch price', e)
      }
    }

    if (!priceLoadedFromProvider) {
      state.fetchingQuotes = true
      // One quoter for both sides, so they share its router-outage memo.
      const quote = createNetworkDepthQuoter(store.state.env)
      await Promise.allSettled([fetchBids(store.state, quote), fetchOffers(store.state, quote)])
      state.fetchingQuotes = false
      if (requestToken !== fetchDataToken) return

      const midAndRange = calculateMidAndRange(store.state)
      console.log('midAndRange', midAndRange)
      if (midAndRange) {
        state.midPrice = midAndRange.midPrice
        state.midPriceResolvedPairKey = pairKey
        state.midPriceSource = 'orderbook'
        state.midRange = midAndRange.midRange
        state.ticksCalculated = false
        document.title = t('components.addLiquidity.pageTitle', {
          price: formatNumber(state.midPrice),
          asset: store.state.pair.asset.symbol,
          currency: store.state.pair.currency.symbol
        })

        // The order form's price only from a pair whose decimals are known: a placeholder
        // side's orderbook price is mis-scaled by orders of magnitude (as in MarketDepth).
        if (
          store.state.price == 0 &&
          hasKnownDecimals(store.state.pair.asset) &&
          hasKnownDecimals(store.state.pair.currency)
        ) {
          store.state.price = state.midPrice
        }

        {
          const precision = await derivedPrecision()
          if (precision === null) return
          state.precision = resolveInitialPrecision(precision, pairKey)
        }
        console.log(
          'state.precision',
          state.precision,
          assetAsset.precision,
          assetCurrency.precision
        )
        setSliderAndTick()
      } else if (adoptReferenceMidPrice()) {
        // Mid price recovered from the pair's existing pools (TVL-weighted, shared by
        // the depth chart) — no need to bother the user with the manual price form.
        console.log('mid price adopted from pools reference price', state.midPrice)
      } else {
        state.showPriceForm = true
      }
    }
  } catch (exc) {
    console.error(exc)
    toast.add({
      severity: 'error',
      detail: errorMessage(exc),
      life: 5000
    })
  } finally {
    state.fetchingQuotes = false
    if (requestToken === fetchDataToken) {
      if (forceResolve) resolvePriceDespiteEditor = false
      await checkLoad()
    }
  }
}
watch(
  () => route.params.ammAppId,
  () => {
    // Another pool link: its own arrival (shape, pin). A pin that did not come from the route
    // (the previous pool's own bounds) belongs to the previous pool.
    linkShapeAtArrival = (route.query.shape as string | undefined)?.toLowerCase()
    linkTickAtArrival = parseTickParam(route.query.tick)
    linkShapeCorrected = false
    poolPinnedFor = null
    if (!pinFromRouteQuery) {
      pendingRouteRange = null
      activeRouteRange = null
      exactRouteRange = null
    }
    fetchData()
  }
)
watch(
  () => route.name,
  () => {
    fetchData()
  }
)
// Switching the traded pair in place (AssetInfo pushes new assetCode/currencyCode
// params on the same route name, so the route.name/ammAppId watchers above never
// fire) must refetch the mid price and rebuild the tick grid from scratch. The old
// pair's pin, distribution and the shared store channel are meaningless for the new
// pair — without the reset, setSliderAndTick's first pass latches onto the previous
// pair's grid and the depth chart keeps anchoring on the previous pair's window.
watch(
  () => [route.params.assetCode, route.params.currencyCode],
  ([asset, currency], [prevAsset, prevCurrency]) => {
    if (state.e2eLocked) return
    if (asset === prevAsset && currency === prevCurrency) return
    pendingRouteRange = null
    activeRouteRange = null
    exactRouteRange = null
    // The previous pair's low/high are no request for this one: a later query change (fee,
    // shape) must not re-apply them (#110). A link that brings its own range re-pins.
    pinFromRouteQuery = false
    store.state.liquidityPriceRange = null
    store.state.liquidityGridWindow = null
    state.distribution = null
    lastDistributionParams = null
    state.ticksCalculated = false
    state.pricesApplied = false
    // Another pair: nothing of the previous pair's price editing carries over.
    userEditingMidPrice = false
    fetchData()
  }
)
watch(
  () => store.state.clientConfig,
  (config) => {
    if (config && route.params.ammAppId) {
      void checkLoad()
    }
  }
)
// checkLoad (pool list, pool pin) skips a route of another network - the header's switch
// whose navigation has not landed yet. Once route and active network agree again - the
// route landing, or the network following back a refused navigation - it runs again, or the
// form would keep the previous network's pools (#110).
watch(
  () => [route.params.network, store.state.env] as const,
  ([network, env], [previousNetwork, previousEnv]) => {
    if (state.e2eLocked || network !== env) return
    if (network === previousNetwork && env === previousEnv) return
    void checkLoad()
  }
)
watch(
  () => state.prices[0],
  () => {
    if (isApplyingRouteRange) return
    if (state.e2eLocked) return
    if (state.prices[0] > state.prices[1]) {
      const tmp = state.prices[0]
      state.prices[0] = state.prices[1]
      state.prices[1] = tmp
    }
    if (state.distribution) {
      state.minPriceTrade = state.distribution.min[state.prices[0]].toNumber()
      state.maxPriceTrade = state.distribution.max[state.prices[1]].toNumber()
      setChartData()
    }
  }
)
watch(
  () => state.prices[1],
  () => {
    if (isApplyingRouteRange) return
    if (state.e2eLocked) return
    if (state.prices[0] > state.prices[1]) {
      const tmp = state.prices[0]
      state.prices[0] = state.prices[1]
      state.prices[1] = tmp
    }
    if (state.distribution) {
      state.minPriceTrade = state.distribution.min[state.prices[0]].toNumber()
      state.maxPriceTrade = state.distribution.max[state.prices[1]].toNumber()
      setChartData()
    }
  }
)
watch(
  () => state.shape,
  (newShape) => {
    if (!state.e2eLocked) {
      updateRouteQuery({ shape: newShape.toString() })
    }
    setChartData()
    // The range follows the shape (#110): a pinned request is placed again for the new shape
    // (on the grid bins in the bin shapes, exact in 'single' / 'wall' - its exact bounds are
    // kept for that); an unpinned off-grid range moves onto the bins a bin shape funds.
    if (exactRouteRange && activeRouteRange) {
      pendingRouteRange = { ...exactRouteRange }
      widenedForRequest = null
      applyRouteBoundsIfReady('shape-change')
    } else if (!pinFundsExactBounds()) {
      snapMinPriceToGrid()
      snapMaxPriceToGrid()
    }
    recalculateSingleDepositBounds()
  }
)
watch(
  () => state.lpFee,
  () => {
    // The route's ?lpFee= is written by useLiquiditySettingsRoute (via the store).
    recalculateSingleDepositBounds()
  }
)
watch(
  () => state.depositAssetAmount,
  () => {
    setChartData()
    if (state.shape === 'single' && state.singleSliderEnabled && !isApplyingSingleSlider) {
      syncSingleSliderPercent()
    }
  }
)
watch(
  () => state.depositCurrencyAmount,
  () => {
    setChartData()
    if (state.shape === 'single' && state.singleSliderEnabled && !isApplyingSingleSlider) {
      syncSingleSliderPercent()
    }
  }
)

watch(
  () => state.singleDepositPercent,
  (percent) => {
    if (!state.singleSliderEnabled || isSyncingSingleSlider) return
    applySingleSliderPercent(percent)
  }
)

watch(
  () => state.minPriceTrade,
  (newVal, oldVal) => {
    if (isApplyingRouteRange) return
    const isE2EMode = typeof window !== 'undefined' && !!window.__BIATEC_E2E
    const targetLow =
      typeof activeRouteRange?.low === 'number' ? (activeRouteRange?.low as number) : undefined
    const targetHigh =
      typeof activeRouteRange?.high === 'number' ? (activeRouteRange?.high as number) : undefined
    if (
      targetLow !== undefined &&
      Math.abs(state.minPriceTrade - targetLow) > ROUTE_ENFORCE_TOLERANCE
    ) {
      // Re-placed from the exact request (activeRouteRange may already be grid-placed).
      pendingRouteRange = exactRouteRange
        ? { ...exactRouteRange }
        : { low: targetLow, high: targetHigh }
      applyRouteBoundsIfReady('min-enforce')
      return
    }
    if (isE2EMode) {
      // In E2E mode preserve provided pool min price exactly; still refresh chart data
      setChartData()
      return
    }
    if (state.prices.length != 2) return
    console.log(
      'state.minPriceTrade changed:',
      state.minPriceTrade,
      'new:',
      newVal,
      'previous:',
      oldVal
    )
    setChartData()
    // Snap the typed value onto the nearest tick boundary (clamps at the edges).
    snapMinPriceToGrid()
    recalculateSingleDepositBounds()
  }
)
watch(
  () => state.maxPriceTrade,
  () => {
    if (isApplyingRouteRange) {
      if (typeof window !== 'undefined') {
        if (window.__E2E_DEBUG_CHANGES) {
          window.__E2E_DEBUG_CHANGES.push({
            ts: Date.now(),
            phase: 'watch-maxPriceTrade-skip-route',
            min: state.minPriceTrade,
            max: state.maxPriceTrade,
            tickLow: state.tickLow,
            tickHigh: state.tickHigh,
            prices: [...state.prices]
          })
        }
      }
      return
    }
    if (state.e2eLocked) {
      // Record debug change history for E2E diagnostics
      if (typeof window !== 'undefined') {
        if (!window.__E2E_DEBUG_CHANGES) window.__E2E_DEBUG_CHANGES = []
        window.__E2E_DEBUG_CHANGES.push({
          ts: Date.now(),
          phase: 'watch-maxPriceTrade-e2eLocked',
          min: state.minPriceTrade,
          max: state.maxPriceTrade,
          tickLow: state.tickLow,
          tickHigh: state.tickHigh,
          prices: [...state.prices]
        })
        window.__E2E_DEBUG_BOUNDS = {
          phase: 'watch-maxPriceTrade-e2eLocked',
          min: state.minPriceTrade,
          max: state.maxPriceTrade,
          mid: state.midPrice,
          e2eLocked: state.e2eLocked,
          tickLow: state.tickLow,
          tickHigh: state.tickHigh,
          prices: [...state.prices]
        }
      }
      setChartData()
      return
    }
    const targetLow =
      typeof activeRouteRange?.low === 'number' ? (activeRouteRange?.low as number) : undefined
    const targetHigh =
      typeof activeRouteRange?.high === 'number' ? (activeRouteRange?.high as number) : undefined
    if (
      targetHigh !== undefined &&
      Math.abs(state.maxPriceTrade - targetHigh) > ROUTE_ENFORCE_TOLERANCE
    ) {
      // Re-placed from the exact request (activeRouteRange may already be grid-placed).
      pendingRouteRange = exactRouteRange
        ? { ...exactRouteRange }
        : { low: targetLow, high: targetHigh }
      applyRouteBoundsIfReady('max-enforce')
      return
    }
    if (state.e2eLocked) return
    console.log('state.maxPriceTrade changed:', state.maxPriceTrade)
    setChartData()
    // Snap the typed value onto the nearest tick boundary (clamps at the edges).
    snapMaxPriceToGrid()
    recalculateSingleDepositBounds()
  }
)

interface DistributionParams {
  type: typeof state.shape
  visibleFrom: number
  visibleTo: number
  midPrice: number
  lowPrice: number
  highPrice: number
  depositAssetAmount: number
  depositCurrencyAmount: number
  precision: number
}
let lastDistributionParams: DistributionParams | null = null

// Keyed by the `background` mode so a foreground (deliberate) call never gets silently
// downgraded to a background call's reduced side effects, or vice versa - each mode dedupes
// its own concurrent calls only.
const balancesLoadingPromises: Record<'foreground' | 'background', Promise<void> | null> = {
  foreground: null,
  background: null
}
let balancesRefreshIntervalId: ReturnType<typeof setInterval> | undefined
// background=true is used by the periodic refresh and the post-success refresh: it skips
// the "initialize deposit amount from zero" auto-fill and the zero-balance opt-in toast,
// since those only make sense for a deliberate, user-triggered load (mount/login/pair
// switch) and would otherwise fight in-progress edits or spam the toast every 30s.
const loadBalances = async (background = false) => {
  if (!authStore.account) {
    state.balancesLoaded = false
    state.depositAssetAmount = 0
    state.depositCurrencyAmount = 0
    state.balanceAsset = 0
    state.balanceCurrency = 0
    disableSingleSlider()
    return
  }

  const key = background ? 'background' : 'foreground'
  if (balancesLoadingPromises[key]) {
    return balancesLoadingPromises[key]
  }

  balancesLoadingPromises[key] = doLoadBalances(background).finally(() => {
    balancesLoadingPromises[key] = null
  })
  return balancesLoadingPromises[key]
}
// A pair side registered as a decimals placeholder shows no balance (#110); once a source
// corrects it in the registry, load the balances with the real scale. Keyed per asset id,
// so it fires only when the SAME asset went from unknown to known (not on a pair switch).
// Not immediate (rule 7); it writes only form state - never the registry - so it cannot loop.
watch(
  () => {
    void AssetsService.customAssetsVersion.value
    return [store.state.assetCode, store.state.currencyCode].map((code) => {
      const asset = AssetsService.getAsset(code, store.state.env)
      return asset ? `${asset.assetId}:${asset.decimalsUnknown === true}` : ''
    })
  },
  (now, before) => {
    const corrected = now.some((side, i) => {
      const [id, unknown] = side.split(':')
      const [prevId, prevUnknown] = (before[i] ?? '').split(':')
      return id !== '' && id === prevId && prevUnknown === 'true' && unknown === 'false'
    })
    if (!corrected) return
    // Signed out there is no balance to load (and loadBalances would clear typed amounts).
    // Background mode: only the balances, maximum and clamp follow the real scale - the
    // deposit amounts are the user's (a foreground load fills every 0 with the whole balance,
    // a deliberate 0 included, and skips the ratio split); Max is enabled on that side again.
    if (authStore.account) void loadBalances(true)
    // A price derived from the placeholder's 0-decimal scale (the orderbook fallback; the
    // aggregated / on-chain prices do not depend on it) is wrong too: resolve it again,
    // even with the editor open.
    if (state.midPriceSource === 'orderbook') {
      resolvePriceDespiteEditor = true
      fetchData()
    }
  }
)
// The deposit inputs' maximum applies only with a signed-in account whose balances are known.
const balancesReady = computed(() => !!authStore.account && state.balancesLoaded)
// Per side: one side with unknown decimals must not lift the other side's maximum.
const assetBalanceReady = computed(() => balancesReady.value && state.balanceAssetKnown)
const currencyBalanceReady = computed(() => balancesReady.value && state.balanceCurrencyKnown)

// The balances belong to one account + pair + network: as soon as any of them changes, the values
// in state.balanceAsset/balanceCurrency are stale until the reload that this change triggers ends.
watch(
  () => [authStore.account, store.state.assetCode, store.state.currencyCode, store.state.env],
  () => {
    state.balancesLoaded = false
  }
)

const clampDepositsToBalances = (known: { asset: boolean; currency: boolean }) => {
  // Same condition as the inputs' `max` (balancesReady): without a signed-in account, or before its
  // balances are known, the amounts are just illustrative inputs.
  if (!balancesReady.value) return
  // A side whose asset could not be resolved has a placeholder balance of 0, not a real one.
  if (known.asset) {
    const asset = clampDepositToBalance(state.depositAssetAmount, state.balanceAsset)
    if (asset !== state.depositAssetAmount) state.depositAssetAmount = asset
  }
  if (known.currency) {
    const currency = clampDepositToBalance(state.depositCurrencyAmount, state.balanceCurrency)
    if (currency !== state.depositCurrencyAmount) state.depositCurrencyAmount = currency
  }
  recalculateSingleDepositBounds()
}

const balancesKey = () =>
  `${authStore.account}|${store.state.assetCode}|${store.state.currencyCode}|${store.state.env}`

const doLoadBalances = async (background: boolean) => {
  // What these balances are for: if the account/pair/network changed while the request was in
  // flight, they are stale and must not mark the panel as loaded or drive the clamp.
  const keyAtStart = balancesKey()
  const log = background ? (): void => {} : console.log
  try {
    const algodClient = resolveReadonlyAlgodClient()
    const accountInfo = await algodClient.accountInformation(authStore.account).do()

    log('=== loadBalances DEBUG START ===')
    log('Account:', authStore.account)
    log('Asset code from store:', store.state.assetCode)
    log('Currency code from store:', store.state.currencyCode)
    log('Account info amount:', accountInfo.amount)
    log('Account info minBalance:', accountInfo.minBalance)
    log('Account info assets COUNT:', accountInfo.assets?.length ?? 0)

    // Debug: log RAW asset objects to see what properties they actually have
    if (accountInfo.assets && accountInfo.assets.length > 0) {
      log('First asset RAW keys:', Object.keys(accountInfo.assets[0]))
      log('First asset RAW object:', accountInfo.assets[0])
    }

    // SDK v3 returns camelCase keys (assetId, isFrozen); REST API returns kebab-case ('asset-id', 'is-frozen'). Support both.
    const extractAssetId = (a: RawAssetHolding): number | undefined => {
      const id = a?.['asset-id'] ?? a?.assetId
      if (typeof id === 'bigint') return Number(id)
      if (typeof id === 'number') return id
      return undefined
    }
    const extractFrozen = (a: RawAssetHolding): boolean | undefined =>
      a?.['is-frozen'] ?? a?.isFrozen
    const extractAmount = (a: RawAssetHolding): bigint | number => {
      const amt = a?.amount
      return typeof amt === 'bigint' ? amt : typeof amt === 'number' ? amt : 0
    }

    const serializableAssets = accountInfo.assets?.map((asset: RawAssetHolding) => {
      const id = extractAssetId(asset)
      const amt = extractAmount(asset)
      log('Processing asset with keys:', Object.keys(asset), '→ id:', id, 'amount(raw):', amt)
      return {
        assetId: id,
        amount: typeof amt === 'bigint' ? amt.toString() : amt,
        isFrozen: extractFrozen(asset) ?? false
      }
    })
    log('Account info ALL assets (normalized list):', JSON.stringify(serializableAssets, null, 2))

    // Log specifically if VoteCoin is there (452399768)
    const voteCoinHolding = accountInfo.assets?.find(
      (a: RawAssetHolding) => extractAssetId(a) === 452399768
    )
    log('VoteCoin (452399768) in holdings?', voteCoinHolding ? 'YES' : 'NO')
    if (voteCoinHolding) {
      log('VoteCoin holding details:', {
        assetId: extractAssetId(voteCoinHolding),
        amount: extractAmount(voteCoinHolding)?.toString(),
        isFrozen: extractFrozen(voteCoinHolding)
      })
    }

    const getBalanceForAsset = (assetId: number, decimals: number) => {
      log(`getBalanceForAsset called with assetId=${assetId}, decimals=${decimals}`)

      if (assetId === 0) {
        const microAlgos =
          (BigInt(accountInfo.amount) ?? 0n) - (accountInfo.minBalance ?? 0n) - 1_000_000n
        const balance = new BigNumber(microAlgos)
          .dividedBy(new BigNumber(10).pow(decimals))
          .toNumber()
        log(`  → ALGO balance: ${balance} (microAlgos: ${microAlgos})`)
        return balance
      }

      const holding = accountInfo.assets?.find(
        (asset: RawAssetHolding) => extractAssetId(asset) === assetId
      )
      log(`  → Looking for asset ${assetId}, found holding:`, holding)
      if (!holding) {
        console.warn(
          `  ⚠️ Asset ${assetId} not found in account holdings - account may not be opted-in (checked both 'asset-id' and 'assetId')`
        )
      }
      const rawAmount = holding ? extractAmount(holding) : 0
      const amountNumber = typeof rawAmount === 'bigint' ? Number(rawAmount) : rawAmount
      const balance = new BigNumber(amountNumber)
        .dividedBy(new BigNumber(10).pow(decimals))
        .toNumber()
      log(
        `  → Asset ${assetId} balance: ${balance} (raw amount: ${rawAmount.toString?.() ?? rawAmount})`
      )
      return balance
    }

    // Ensure we reference current asset/currency codes (pair object might lag behind watchers)
    const currentAsset = AssetsService.getAsset(store.state.assetCode, store.state.env)
    const currentCurrency = AssetsService.getAsset(store.state.currencyCode, store.state.env)

    log('Resolved currentAsset:', currentAsset)
    log('Resolved currentCurrency:', currentCurrency)

    // Tracks whether this call is a genuine initial load (both amounts were 0), so the
    // "split by lower side" pass below runs once per load rather than fighting a user's
    // existing edits — see the "only set if currently 0" guards this extends.
    let assetInitializedFromZero = false
    let currencyInitializedFromZero = false

    if (currentAsset) {
      // Unknown decimals (#110): neither shown nor pre-filled with a guessed scale - the
      // correction reloads the balances.
      const assetBalance = currentAsset.decimalsUnknown
        ? 0
        : getBalanceForAsset(currentAsset.assetId, currentAsset.decimals)
      log(`Setting state.balanceAsset to ${assetBalance}`)
      state.balanceAsset = assetBalance
      // Only set depositAssetAmount to balance if it's currently 0 (initial load)
      if (!background && state.depositAssetAmount === 0) {
        log(`Initializing state.depositAssetAmount to ${assetBalance}`)
        state.depositAssetAmount = assetBalance
        assetInitializedFromZero = true
      } else {
        log(`Keeping existing state.depositAssetAmount: ${state.depositAssetAmount}`)
      }

      // Show warning if balance is 0 and asset is not ALGO (might need opt-in)
      if (
        !background &&
        assetBalance === 0 &&
        currentAsset.assetId !== 0 &&
        !currentAsset.decimalsUnknown
      ) {
        console.warn(
          `⚠️ Zero balance for ${currentAsset.name} (${currentAsset.code}). If you own this asset, your account may not be opted-in.`
        )
        toast.add({
          severity: 'warn',
          summary: t('components.addLiquidity.warnings.zeroBalance'),
          detail: t('components.addLiquidity.warnings.mayNeedOptIn', { asset: currentAsset.name }),
          life: 8000
        })
      }
    } else {
      console.warn('loadBalances: asset not found for code', store.state.assetCode)
      state.balanceAsset = 0
      if (!background) {
        state.depositAssetAmount = 0
      }
    }
    if (currentCurrency) {
      const currencyBalance = currentCurrency.decimalsUnknown
        ? 0
        : getBalanceForAsset(currentCurrency.assetId, currentCurrency.decimals)
      log(`Setting state.balanceCurrency to ${currencyBalance}`)
      state.balanceCurrency = currencyBalance
      // Only set depositCurrencyAmount to balance if it's currently 0 (initial load)
      if (!background && state.depositCurrencyAmount === 0) {
        log(`Initializing state.depositCurrencyAmount to ${currencyBalance}`)
        state.depositCurrencyAmount = currencyBalance
        currencyInitializedFromZero = true
      } else {
        log(`Keeping existing state.depositCurrencyAmount: ${state.depositCurrencyAmount}`)
      }
    } else {
      console.warn('loadBalances: currency not found for code', store.state.currencyCode)
      state.balanceCurrency = 0
      if (!background) {
        state.depositCurrencyAmount = 0
      }
    }

    // Sync an outdated store pair with the codes - both sides in ONE write (anti-freeze rules
    // 2 and 8): side by side, a pair sharing an asset with the old one on the other side
    // formed a self-pair in between, which setPairIfChanged refuses, leaving a mixed pair.
    // Intentionally nothing while one side is unresolved (an asa<id> still being registered):
    // a half pair is a pair nobody picked; useRouteParams writes it once both sides exist.
    if (
      currentAsset &&
      currentCurrency &&
      (store.state.pair.asset.code !== currentAsset.code ||
        store.state.pair.currency.code !== currentCurrency.code)
    ) {
      log('Syncing store.state.pair with the codes', currentAsset.code, currentCurrency.code)
      setPairIfChanged(store.state, {
        ...store.state.pair,
        asset: currentAsset,
        currency: currentCurrency
      })
    }

    // The balances just changed (a deposit, a withdrawal, a swap...): a deposit amount typed earlier
    // must never exceed what the account holds now - bring it down to the new maximum.
    if (balancesKey() === keyAtStart) {
      // A side with unknown decimals has no known balance (0 is not a confirmed zero): THAT
      // side's deposit max stays off until the correction reloads; the other side keeps its
      // max and clamp (#110).
      const known = {
        asset: !!currentAsset && !currentAsset.decimalsUnknown,
        currency: !!currentCurrency && !currentCurrency.decimalsUnknown
      }
      state.balanceAssetKnown = known.asset
      state.balanceCurrencyKnown = known.currency
      state.balancesLoaded = true
      clampDepositsToBalances(known)
    }

    // Initial-load "lock ratio" split: instead of defaulting both sides to their full
    // wallet balance (which almost never matches the pool's price ratio), give the side
    // that is scarcer *in currency terms* its full balance, and derive the other side
    // from state.midPrice. Only runs when both amounts were freshly initialized from zero
    // above (a genuine "first deposit into this session" moment) — a later pair switch
    // where the wallet already holds a leftover, non-zero amount on one or both sides
    // deliberately does NOT re-run this and keeps showing those existing values, same as
    // the "only set if currently 0" guards this extends. state.midPrice is frequently
    // still 0/stale here
    // (fetchData()'s price cascade is a separate, slower async flow than this account-info
    // fetch), so this only records intent — tryApplyPendingRatioSplit (below) performs the
    // actual write, either immediately if midPrice is already ready or later via the
    // watcher once fetchData() resolves a price for THIS pair specifically (pairKey-gated,
    // so a fast pair switch while the price is still resolving can never apply a stale
    // price to the new pair's balances).
    if (
      assetInitializedFromZero &&
      currencyInitializedFromZero &&
      currentAsset &&
      currentCurrency
    ) {
      state.pendingRatioSplitPairKey = currentPairKey()
      tryApplyPendingRatioSplit()
    }

    log('Final state:', {
      balanceAsset: state.balanceAsset,
      balanceCurrency: state.balanceCurrency,
      depositAssetAmount: state.depositAssetAmount,
      depositCurrencyAmount: state.depositCurrencyAmount
    })
    log('=== loadBalances DEBUG END ===')
    // Immediately attempt recalculation since balances updated; pools may already be loaded.
    recalculateSingleDepositBounds()
    // In case pools finish loading slightly after balances (race condition), schedule a deferred retry.
    setTimeout(() => {
      try {
        if (!state.singleSliderEnabled) {
          log('[loadBalances] Deferred slider recalculation attempt')
          recalculateSingleDepositBounds()
        }
      } catch (e) {
        console.warn('[loadBalances] Deferred recalc failed', e)
      }
    }, 100)
  } catch (error) {
    console.error('Failed to load balances', error)
  }
}

const setChartData = () => {
  if (state.e2eLocked) {
    // Preserve original bounds without generating distribution data
    return
  }
  const currentParams = {
    type: state.shape,
    visibleFrom: state.minPrice,
    visibleTo: state.maxPrice,
    midPrice: state.midPrice,
    lowPrice: state.minPriceTrade,
    highPrice: state.maxPriceTrade,
    depositAssetAmount: state.depositAssetAmount,
    depositCurrencyAmount: state.depositCurrencyAmount,
    precision: state.precision
  }

  // Prevent recursion: if params are the same as last time, exit
  if (
    lastDistributionParams &&
    JSON.stringify(lastDistributionParams) === JSON.stringify(currentParams)
  ) {
    console.log('lastDistributionParams', currentParams)
    return
  }
  lastDistributionParams = { ...currentParams }
  console.log('calculateDistribution.input', currentParams)
  state.distribution = calculateDistribution({
    type: state.shape as 'single' | 'spread' | 'focused' | 'equal' | 'wall',
    visibleFrom: new BigNumber(state.minPrice),
    visibleTo: new BigNumber(state.maxPrice),
    midPrice: new BigNumber(state.midPrice),
    lowPrice: new BigNumber(state.minPriceTrade),
    highPrice: new BigNumber(state.maxPriceTrade),
    depositAssetAmount: new BigNumber(state.depositAssetAmount),
    depositCurrencyAmount: new BigNumber(state.depositCurrencyAmount),
    precision: new BigNumber(state.precision)
  })
  applyRouteBoundsIfReady('set-chart-data')
  state.sliderMax = state.distribution.labels.length - 1
  if (state.distribution) {
    console.log(
      'distribution',
      outputCalculateDistributionToString({
        ...state.distribution,
        asset1: state.distribution.asset1.map((n) => new BigNumber(n)),
        asset2: state.distribution.asset2.map((n) => new BigNumber(n)),
        min: state.distribution.min.map((n) => new BigNumber(n)),
        max: state.distribution.max.map((n) => new BigNumber(n))
      })
    )
  }
  state.chartData = {
    labels: state.distribution.labels,
    datasets: [
      {
        label: store.state.pair.asset.name,
        data: state.distribution.asset1.map((n) => n.toNumber()),
        backgroundColor: dexPrimary[500],
        borderColor: dexPrimary[500],
        borderWidth: 1,
        yAxisID: 'y'
      },
      {
        label: store.state.pair.currency.name,
        data: state.distribution.asset2.map((n) => n.toNumber()),
        backgroundColor: dexPrimary[300],
        borderColor: dexPrimary[500],
        borderWidth: 1,
        yAxisID: 'y1'
      }
    ]
  }
  setSliderAndTick()
  if (
    state.e2eLocked &&
    typeof state.e2eOriginalMin === 'number' &&
    typeof state.e2eOriginalMax === 'number'
  ) {
    // Re-assert original bounds in case any internal calculation tried to alter them
    state.minPriceTrade = state.e2eOriginalMin
    state.maxPriceTrade = state.e2eOriginalMax
  }
}
const setChartOptions = () => {
  const documentStyle = getComputedStyle(document.documentElement)
  const textColorSecondary = documentStyle.getPropertyValue('--text-color-secondary')
  const surfaceBorder = documentStyle.getPropertyValue('--surface-border')

  return {
    scales: {
      x: {
        ticks: {
          color: textColorSecondary
        },
        grid: {
          color: surfaceBorder
        }
      },
      y: {
        type: 'linear',
        display: true,
        position: 'left',
        ticks: {
          color: textColorSecondary
        },
        grid: {
          color: surfaceBorder
        }
      },
      y1: {
        type: 'linear',
        display: true,
        position: 'right',
        ticks: {
          color: textColorSecondary
        },
        grid: {
          drawOnChartArea: false,
          color: surfaceBorder
        }
      }
    }
  }
}

// ROOT CAUSE of the depth-chart-click browser freeze (RESULT_CODE_HUNG): this
// price-distribution <Chart> used to be gated by TWO nested v-if conditions
// (`state.shape !== 'single'` and `state.chartData && state.chartOptions`), so a
// route-pinned price range (a "wall"/"focused" deep link — see the route-pin state
// machine documented in copilot-instructions.md) whose click cascade briefly drove
// either condition false and back true within under ~100ms (state.chartData is a
// plain reactive assignment reset/reassigned across several genuinely different
// intermediate passes of setChartData() before the cascade settles) UNMOUNTED and
// REMOUNTED the whole <Chart> component in that window.
//
// PrimeVue's Chart component builds its underlying Chart.js instance via an async
// `import('chart.js/auto').then(...)` inside `mounted()`/its data watcher (see
// node_modules/primevue/chart's initChart — not ours to change), with NO guard
// against the component having been unmounted by the time that promise resolves.
// Traced empirically (temporarily instrumented initChart, see PR description): a
// fresh mount's initChart() got scheduled, the component was unmounted ~85ms later
// (before the import's `.then()` ran), and when that stale callback THEN resolved,
// `_this.$refs.canvas` was null, so it called `new Chart(null, config)`. Chart.js's
// own constructor throws "Cannot read properties of null (reading 'id')" in that
// case (its "canvas already in use" error-message-building code assumes
// `existingChart.canvas` is never null: `` `...ID '${existingChart.canvas.id}'` ``,
// see node_modules/.vite/deps/auto-*.js's Chart constructor) — an UNCAUGHT
// exception on every such mount/unmount straddle. Confirmed by disabling this
// chart entirely, which made the error disappear on every wall/focused route-pin
// deep link that reproduces it deterministically (regression:
// playwright/liquidity-chart-click.spec.ts). Repeated over a session (this cascade
// can straddle the mount/unmount window on almost every click on a pinned deep
// link — measured 31/35 clicks in one sweep), each failed construction leaves an
// orphaned Chart.js registry entry and a component with no live chart, compounding
// instead of self-healing — consistent with the reported "froze... after a while".
//
// Fix: never unmount/remount this <Chart> once it exists. `chartDataStable`/
// `chartOptionsStable` hold a permanently non-null value (seeded with an empty
// dataset / the CSS-only default options, both cheap and side-effect-free to
// compute before any real distribution exists) so the component can mount once
// and stay mounted; the template below uses `v-show` instead of `v-if` for
// visibility. `useAnimationFrameCoalescedRef` (composables/) still applies each
// new value at most once per animation frame — reducing (though, per the trace
// above, not the primary fix for) how often PrimeVue's reinit() churns during a
// multi-pass cascade — reading the LATEST state.chartData/chartOptions at flush
// time, so a later pass within the same frame is never dropped in favor of an
// earlier one. This reads/writes nothing the route-pin machinery watches, so it
// cannot itself join that cycle (CLAUDE.md anti-freeze rule 3).
const EMPTY_CHART_DATA: IChartData = { labels: [], datasets: [] }
const chartDataStable = useAnimationFrameCoalescedRef(() => state.chartData, EMPTY_CHART_DATA)
const chartOptionsStable = useAnimationFrameCoalescedRef(
  () => state.chartOptions,
  setChartOptions()
)

onMounted(async () => {
  balancesRefreshIntervalId = setInterval(() => {
    if (!state.e2eLocked) {
      void loadBalances(true)
    }
  }, 30000)
  await fetchData()
  applyRouteOverrides()
  if (state.e2eLocked) {
    // Load balances even in E2E mode (needed for slider functionality)
    await loadBalances()
    console.log('[E2E] Loaded balances:', {
      balanceAsset: state.balanceAsset,
      balanceCurrency: state.balanceCurrency
    })

    // Enable slider for E2E tests with actual user balances
    // This allows testing of slider functionality even when e2eLocked prevents recalculation
    if (state.balanceAsset > 0 || state.balanceCurrency > 0) {
      // Set max deposit amounts to user's balances for E2E testing
      state.singleMaxDepositAsset = state.balanceAsset
      state.singleMaxDepositCurrency = state.balanceCurrency
      state.singleSliderEnabled = true
      console.log('[E2E] Enabled slider with user balances', {
        singleMaxDepositAsset: state.singleMaxDepositAsset,
        singleMaxDepositCurrency: state.singleMaxDepositCurrency,
        balanceAsset: state.balanceAsset,
        balanceCurrency: state.balanceCurrency
      })
    } else {
      console.log('[E2E] User has no balances - slider will remain disabled')
    }

    // Preserve original E2E fixture bounds; skip distribution/tick recalculations
    state.chartOptions = setChartOptions()
    // Periodically enforce original bounds for a short window to defeat any late overwrites
    let enforceCount = 0
    const enforceInterval = setInterval(() => {
      enforceCount++
      if (
        state.e2eLocked &&
        typeof state.e2eOriginalMin === 'number' &&
        typeof state.e2eOriginalMax === 'number'
      ) {
        if (
          state.maxPriceTrade !== state.e2eOriginalMax ||
          state.minPriceTrade !== state.e2eOriginalMin
        ) {
          console.log('[E2E] Enforcement correcting bounds', {
            currentMin: state.minPriceTrade,
            currentMax: state.maxPriceTrade,
            originalMin: state.e2eOriginalMin,
            originalMax: state.e2eOriginalMax
          })
          state.minPriceTrade = state.e2eOriginalMin
          state.maxPriceTrade = state.e2eOriginalMax
          if (typeof window !== 'undefined') {
            window.__E2E_DEBUG_BOUNDS = {
              phase: 'enforced-interval',
              min: state.minPriceTrade,
              max: state.maxPriceTrade,
              mid: state.midPrice,
              e2eLocked: state.e2eLocked,
              tickLow: state.tickLow,
              tickHigh: state.tickHigh,
              prices: [...state.prices]
            }
          }
        }
      }
      if (enforceCount >= 10) {
        clearInterval(enforceInterval)
      }
    }, 100)
    return
  }
  await loadBalances()
  initPriceDecimalsState()
  setChartData()
  state.chartOptions = setChartOptions()
  applyRouteOverrides()
})
onUnmounted(() => {
  if (balancesRefreshIntervalId !== undefined) {
    clearInterval(balancesRefreshIntervalId)
    balancesRefreshIntervalId = undefined
  }
  // The shape is gone with this panel: the pools highlight falls back to the per-bin rule.
  if (store.state.liquiditySingleRange) store.state.liquiditySingleRange = false
})
// NOT `immediate`: an immediate watcher runs its callback synchronously inside setup(), and for a
// visitor who arrives already signed in that meant fetchData() executing before the `let`/`const`
// declarations further down this script (loadPools, precisionIsProvisional, ...) were initialised
// -> "Cannot access 'x' before initialization" -> the global error handler mistook it for a stale
// chunk and reloaded the page (the flicker after "Create pool"). onMounted() already performs
// the initial fetchData()/loadBalances(); this only reacts to a sign-in/out that happens later.
watch(
  () => authStore.isAuthenticated,
  async (isAuthenticated) => {
    if (isAuthenticated) {
      await fetchData()
      await loadBalances()
    } else {
      assignPools([])
      state.depositAssetAmount = 0
      state.depositCurrencyAmount = 0
      state.balanceAsset = 0
      state.balanceCurrency = 0
    }
  }
)

watch(
  () => authStore.account,
  async (account) => {
    if (account) {
      await loadBalances()
    } else {
      state.depositAssetAmount = 0
      state.depositCurrencyAmount = 0
      state.balanceAsset = 0
      state.balanceCurrency = 0
    }
  }
)

watch(
  () => [store.state.assetCode, store.state.currencyCode, store.state.env],
  async () => {
    if (authStore.isAuthenticated) {
      // force reload balances when asset/currency code changes
      await loadBalances()
    }
  }
)

watch(
  () => store.state.refreshAccountBalance,
  async (shouldRefresh) => {
    if (shouldRefresh && authStore.isAuthenticated) {
      await loadBalances()
      store.state.refreshAccountBalance = false
    }
  }
)

watch(
  () => [route.query.lpFee, route.query.shape, route.query.low, route.query.high],
  () => {
    applyRouteOverrides()
  }
)

// Per-tick-width pool count + TVL for the given pair, feeding the tick-width
// selector's badges and the "default to the highest-liquidity width" choice
// in fetchData() (see derivedPrecision there). Trade reporter first (has real
// TVL), a dedicated on-chain fetch (NOT state.pools, which may still hold a
// previous pair's data — loadPools() populates it later in fetchData(), not
// before this runs) as a count-only fallback (CLAUDE.md "Rule: trade reporter
// API first, on-chain box iteration as fallback") — never throws.
//
// `requestToken` is the caller's fetchData() request id (see that function's
// own requestToken/fetchDataToken convention): every write to
// state.tickTypeStats is guarded by it, so a slower, now-superseded call
// (e.g. the user switched pairs again before this one's network round trip
// finished) can never clobber a newer pair's already-committed stats.
//
// The on-chain fallback below re-runs getPools() for assetIdA independently
// of loadPools()'s own on-chain call for the same asset (loadPools() may not
// have populated state.pools for THIS pair yet when this runs — see above).
// On a trade-API-configured network (mainnet/testnet) this fallback is never
// reached, so the duplicate call only happens on networks without the trade
// API (e.g. local/dockernet dev), where the extra box-iteration is an
// accepted, documented tradeoff rather than adding cross-function state
// tracking to dedupe it.
const classifyPoolRange = (low: number, high: number): TickType | null =>
  suggestTickTypeForRange(low, high) ?? null
// Wall pools (single price) usually hold the bulk of a pair's liquidity; they count toward
// the widest width whose grid contains their price.
const classifyWallPool = (price: number): TickType | null => classifyWallPrice(price, TICK_TYPES)

// True while state.precision is only the fallback default (the per-width pool stats had not
// arrived within PRECISION_DERIVATION_TIMEOUT_MS), i.e. nobody - user, link or pool range -
// has chosen it. When the stats land afterwards, the most liquid width replaces it.
let precisionIsProvisional = false
const adoptMostLiquidWidthIfProvisional = () => {
  if (!precisionIsProvisional || state.e2eLocked) return
  // A route range pin (pool bounds from the link) fixes the width: applyTickPrecision would
  // release it and re-center the range on another grid.
  if (activeRouteRange !== null || pendingRouteRange !== null) {
    precisionIsProvisional = false
    return
  }
  const best = mostLiquidTickType(state.tickTypeStats, TICK_TYPES)
  if (!best) return
  precisionIsProvisional = false
  applyTickPrecision(precisionForTickType(best))
}

// Pools of the pair reduced to what the default fee choice needs (see adoptMostUsedFee...).
let poolFeeSamples: FeeSample[] = []

// True until the fee was chosen by the link (?lpFee=), a click or another panel - then the
// pair's most used fee (mostUsedLpFee) replaces the 0.1 % starting value once known.
let lastFetchedPairKey: string | null = null
let lpFeeIsProvisional = useAppStore().state.liquidityLpFee === null
const adoptMostUsedFeeIfProvisional = () => {
  if (!lpFeeIsProvisional || state.e2eLocked || poolFeeSamples.length === 0) return
  lpFeeIsProvisional = false
  // Joining an existing pool needs its width AND fee: prefer the fees used at the most
  // liquid width (the default width), then any width.
  const bestWidth = mostLiquidTickType(state.tickTypeStats, TICK_TYPES)
  const inWidth = (sample: FeeSample) =>
    bestWidth !== null &&
    (sample.high > sample.low
      ? classifyPoolRange(sample.low, sample.high)
      : classifyWallPool(sample.low)) === bestWidth
  const best = mostUsedLpFee(poolFeeSamples, allowedLpFeeTiers, inWidth)
  if (best !== null && best !== state.lpFee) state.lpFee = best
}

const selectLpFee = (fee: bigint) => {
  lpFeeIsProvisional = false
  state.lpFee = fee
}

const loadTickTypeStats = async (
  assetIdA: number,
  assetIdB: number,
  requestToken: number
): Promise<void> => {
  const commit = (stats: TickTypeStats<TickType>, samples: FeeSample[] = []) => {
    if (requestToken !== fetchDataToken) return
    state.tickTypeStats = stats
    poolFeeSamples = samples
    adoptMostLiquidWidthIfProvisional()
    adoptMostUsedFeeIfProvisional()
  }
  const commitPools = (samples: FeeSample[]) =>
    commit(buildTickTypeStats(samples, TICK_TYPES, classifyPoolRange, classifyWallPool), samples)

  // Clear immediately (not just on the seeded-at-mount initial value) so a
  // pair switch never leaves the previous pair's counts/TVL — and the
  // default-precision choice they'd imply — visible while the new pair's
  // fetch is still in flight.
  commit(emptyTickTypeStats(TICK_TYPES))

  const e2eData = typeof window !== 'undefined' ? window.__BIATEC_E2E : undefined
  if (e2eData?.pools?.length) {
    // Mirrors loadPools()'s E2E fixture short-circuit so Cypress specs get
    // deterministic tick-type counts instead of live trade-API/on-chain data.
    commitPools(
      e2eData.pools.map((p) => ({
        low: fallbackToNumber(p.min, fallbackToNumber(p.price, 0)),
        high:
          typeof p.max === 'number' ? p.max : fallbackToNumber(p.min, fallbackToNumber(p.price, 0)),
        fee: BigInt(p.fee ?? 3_000_000),
        tvlUsd: 0
      }))
    )
    return
  }

  try {
    const pools = await fetchBiatecPools(store.state.env, { assetIdA, assetIdB })
    if (pools.length > 0) {
      commitPools(
        pools.map((p) => ({
          low: p.pMin ?? 0,
          high: p.pMax ?? 0,
          fee: BigInt(Math.round((p.lpFee ?? 0) * 1e9)),
          tvlUsd: (p.totalTVLAssetAInUSD ?? 0) + (p.totalTVLAssetBInUSD ?? 0)
        }))
      )
      return
    }
  } catch (error) {
    console.error('[AddLiquidity] tick-type pool stats (reporter) failed', error)
  }

  try {
    if (!store.state.clientPP?.appId) {
      commit(emptyTickTypeStats(TICK_TYPES))
      return
    }
    const algod = resolveReadonlyAlgodClient()
    const onChainPools = await getPools({
      algod,
      assetId: BigInt(assetIdA),
      poolProviderAppId: store.state.clientPP.appId
    })
    const idA = BigInt(assetIdA)
    const idB = BigInt(assetIdB)
    const pairPools = onChainPools.filter(
      (p) => (p.assetA === idA && p.assetB === idB) || (p.assetA === idB && p.assetB === idA)
    )
    // No TVL available on-chain, so counts still populate but tvlUsd stays 0;
    // mostLiquidTickType()/mostUsedLpFee() then rank by count instead.
    commitPools(
      pairPools.map((p) => ({
        low: Number(p.min) / 1e9,
        high: Number(p.max) / 1e9,
        fee: p.fee,
        tvlUsd: 0
      }))
    )
  } catch (error) {
    console.error('[AddLiquidity] tick-type pool stats (on-chain fallback) failed', error)
    commit(emptyTickTypeStats(TICK_TYPES))
  }
}

const loadPools = async (refresh: boolean = false) => {
  try {
    const e2eData = typeof window !== 'undefined' ? window.__BIATEC_E2E : undefined
    if (e2eData?.pools?.length) {
      console.log('[loadPools] Using E2E pools fixture', { refresh })
      const fixturePools = mapE2EPoolsToFullConfig(e2eData.pools)
      assignPools(fixturePools)
      store.state.pools[store.state.env] = fixturePools
      recalculateSingleDepositBounds()
      if (pendingRouteRange && (pendingRouteRange.low || pendingRouteRange.high)) {
        applyRouteBoundsIfReady('loadPools-e2e')
      }
      return
    }

    if (!refresh) {
      const cachedPools = store.state.pools[store.state.env]
      if (cachedPools) {
        assignPools(cachedPools)
        console.log('Using cached pools:', state.pools)
        recalculateSingleDepositBounds()
        // If we have route parameters, apply them after pools are loaded
        if (pendingRouteRange && (pendingRouteRange.low || pendingRouteRange.high)) {
          applyRouteBoundsIfReady('loadPools-cached')
        }
        return
      }
    }
    // if (store.state.env !== 'dockernet-v1' || !store.state.clientPP?.appId) {
    //   store.setChain('dockernet-v1')
    // }
    console.log('store?.state?.clientPP?.appId', store?.state, store?.state?.clientPP?.appId)
    if (!store?.state?.clientPP?.appId)
      throw new Error('Pool Provider App ID is not set in the store.')

    const algod = resolveReadonlyAlgodClient()
    const fetchedPools = await getPools({
      algod: algod,
      assetId: BigInt(store.state.pair.asset.assetId),
      poolProviderAppId: store.state.clientPP.appId
    })
    assignPools(fetchedPools)
    console.log('Liquidity Pools:', state.pools)

    store.state.pools[store.state.env] = fetchedPools
    recalculateSingleDepositBounds()
    // If we have route parameters, apply them after pools are loaded
    if (pendingRouteRange && (pendingRouteRange.low || pendingRouteRange.high)) {
      applyRouteBoundsIfReady('loadPools-fresh')
    }
  } catch (error) {
    console.error('Error fetching liquidity pools:', error, store.state)
    toast.add({
      severity: 'error',
      summary: t('components.addLiquidity.errors.fetchPools'),
      detail: (error as Error).message,
      life: 5000
    })
  }
}

const addLiquidityWallOrder = async () => {
  try {
    if (!store) return
    const algodClient = getAlgodClient(activeNetworkConfig.value)
    const signerAccount: TransactionSignerAccount = {
      addr: algosdk.decodeAddress(authStore.account),
      signer: signer
    }
    const assetAsset = AssetsService.getAsset(store.state.assetCode, store.state.env)
    if (!assetAsset) throw Error('Asset A not found')
    const assetCurrency = AssetsService.getAsset(store.state.currencyCode, store.state.env)
    if (!assetCurrency) throw Error('Asset currency not found')
    const assetAOrdered = BigInt(assetAsset.assetId)
    const assetBOrdered = BigInt(assetCurrency.assetId)
    const verificationClass = 0 // (0,001 = 0,1%)
    let enforcedSingleBinDeposits: { asset: bigint; currency: bigint } | null = null

    if (!store.state.clientConfig) {
      throw new Error('Client configuration is not set')
    }
    if (!store.state.clientPP) {
      throw new Error('PP configuration is not set')
    }
    if (!store.state.clientIdentity) {
      throw new Error('Identity configuration is not set')
    }

    await loadPools() // check for existing pools
    let createdPools = 0
    await loadPools(true)

    const normalizedTickLow = BigInt(
      BigNumber(state.minPriceTrade)
        .multipliedBy(10 ** 9)
        .toFixed(0, 1)
    )
    const normalizedTickHigh = normalizedTickLow
    const pool = state.pools.find(
      (p) =>
        ((p.assetA === assetAOrdered && p.assetB === assetBOrdered) ||
          (p.assetA === assetBOrdered && p.assetB === assetAOrdered)) &&
        p.min == normalizedTickLow &&
        p.max == normalizedTickHigh &&
        p.fee == state.lpFee &&
        p.verificationClass == verificationClass
    )
    let biatecClammPoolClient: BiatecClammPoolClient | undefined = undefined
    if (!pool) {
      console.log('create pool', {
        assetA: assetAOrdered,
        assetB: assetBOrdered,
        appBiatecConfigProvider: store.state.clientConfig.appId,
        clientBiatecPoolProvider: store.state.clientPP,
        currentPrice: BigInt(Math.floor(state.midPrice * 10 ** 9)),
        priceMax: normalizedTickHigh,
        priceMin: normalizedTickLow,
        transactionSigner: signerAccount,
        fee: state.lpFee,
        verificationClass: verificationClass
      })
      biatecClammPoolClient = await clammCreateSender({
        assetA: assetAOrdered,
        assetB: assetBOrdered,
        appBiatecConfigProvider: store.state.clientConfig.appId,
        clientBiatecPoolProvider: store.state.clientPP,
        currentPrice: BigInt(Math.floor(state.midPrice * 10 ** 9)),
        priceMax: normalizedTickHigh,
        priceMin: normalizedTickLow,
        transactionSigner: signerAccount,
        fee: state.lpFee,
        verificationClass: verificationClass
      })

      console.log('biatecClammPoolClient', biatecClammPoolClient)

      createdPools++
      //console.log('bootstrapPoolTx', bootstrapPoolTx)
    } else {
      biatecClammPoolClient = new BiatecClammPoolClient({
        algorand: store.state.clientPP.algorand,
        appId: pool.appId,
        defaultSender: signerAccount.addr,
        defaultSigner: signerAccount.signer
      })
    }
    if (createdPools > 0) {
      toast.add({
        severity: 'info',
        detail: t('components.addLiquidity.success.poolCreated', { count: createdPools }),
        life: 5000
      })
      poolPairs.invalidate()
      await loadPools(true) // check for existing pools
    }
    // now add the liquidity

    const addLiquidityPool = state.pools.find(
      (p) =>
        p.assetA === assetAOrdered &&
        p.assetB === assetBOrdered &&
        p.min == normalizedTickLow &&
        p.max == normalizedTickHigh &&
        p.fee == state.lpFee &&
        p.verificationClass == verificationClass
    )
    if (!addLiquidityPool) {
      throw new Error('Pool not found after creation')
    }

    try {
      const adjustment = alignSingleBinDeposits(
        addLiquidityPool,
        assetAsset.decimals,
        assetCurrency.decimals,
        state.depositAssetAmount,
        state.depositCurrencyAmount
      )
      if (adjustment) {
        if (adjustment.changed) {
          state.depositAssetAmount = adjustment.assetAmount
          state.depositCurrencyAmount = adjustment.currencyAmount
          toast.add({
            severity: 'info',
            summary: t('components.addLiquidity.title'),
            detail: t('components.addLiquidity.info.singleRatioAdjusted'),
            life: 4000
          })
        }
        enforcedSingleBinDeposits = {
          asset: adjustment.assetBase,
          currency: adjustment.currencyBase
        }
      }
    } catch (alignmentError) {
      if ((alignmentError as Error).message === 'single-ratio-too-small') {
        toast.add({
          severity: 'error',
          summary: t('components.addLiquidity.title'),
          detail: t('components.addLiquidity.errors.singleRatioTooSmall'),
          life: 5000
        })
        return
      }
      console.error('Failed to align single bin deposits', alignmentError)
    }
    const addLiquidityPoolClient = new BiatecClammPoolClient({
      algorand: store.state.clientPP.algorand,
      appId: addLiquidityPool.appId,
      defaultSender: signerAccount.addr,
      defaultSigner: signerAccount.signer
    })

    const addLiquidityVars = {
      account: signerAccount,
      assetA: assetAOrdered,
      assetB: assetBOrdered,
      appBiatecConfigProvider: store.state.clientConfig.appId,
      algod: algodClient,
      clientBiatecClammPool: addLiquidityPoolClient,
      appBiatecIdentityProvider: store.state.clientIdentity.appId,
      assetADeposit:
        enforcedSingleBinDeposits?.asset ??
        BigInt(
          BigNumber(state.depositAssetAmount)
            .multipliedBy(10 ** assetAsset.decimals)
            .toFixed(0, 1)
        ),
      assetBDeposit:
        enforcedSingleBinDeposits?.currency ??
        BigInt(
          BigNumber(state.depositCurrencyAmount)
            .multipliedBy(10 ** assetCurrency.decimals)
            .toFixed(0, 1)
        ),
      assetLp: addLiquidityPool.lpTokenId,
      clientBiatecPoolProvider: store.state.clientPP
    }
    console.log('add liquidity', addLiquidityVars)
    const liquidity = await clammAddLiquiditySender(addLiquidityVars)
    console.log('liquidity', liquidity)
    if (!liquidity) {
      throw new Error(t('components.addLiquidity.errors.noLiquiditySubmitted'))
    }

    store.state.refreshMyLiquidity = true
    store.state.refreshPoolsLiquidity = true
    void loadBalances(true)
    toast.add({
      severity: 'info',
      detail: t('components.addLiquidity.success.liquidityAdded'),
      life: 5000
    })
  } catch (err) {
    console.error('Error adding liquidity:', err)
    toast.add({
      severity: 'error',
      detail: err instanceof Error ? err.message : String(err),
      life: 5000
    })
    await loadPools() // check for existing pools
  }
}

const addLiquiditySingleOrder = async () => {
  try {
    if (!store) return
    const algodClient = getAlgodClient(activeNetworkConfig.value)
    const signerAccount: TransactionSignerAccount = {
      addr: algosdk.decodeAddress(authStore.account),
      signer: signer
    }
    const assetAsset = AssetsService.getAsset(store.state.assetCode, store.state.env)
    if (!assetAsset) throw Error('Asset A not found')
    const assetCurrency = AssetsService.getAsset(store.state.currencyCode, store.state.env)
    if (!assetCurrency) throw Error('Asset currency not found')
    const assetAOrdered = BigInt(assetAsset.assetId)
    const assetBOrdered = BigInt(assetCurrency.assetId)
    const verificationClass = 0 // (0,001 = 0,1%)

    if (!store.state.clientConfig) {
      throw new Error('Client configuration is not set')
    }
    if (!store.state.clientPP) {
      throw new Error('PP configuration is not set')
    }
    if (!store.state.clientIdentity) {
      throw new Error('Identity configuration is not set')
    }

    await loadPools() // check for existing pools
    let createdPools = 0
    await loadPools(true)

    const normalizedTickLow = BigInt(
      BigNumber(state.minPriceTrade)
        .multipliedBy(10 ** 9)
        .toFixed(0, 1)
    )
    const normalizedTickHigh = BigInt(
      BigNumber(state.maxPriceTrade)
        .multipliedBy(10 ** 9)
        .toFixed(0, 1)
    )
    const pool = state.pools.find(
      (p) =>
        ((p.assetA === assetAOrdered && p.assetB === assetBOrdered) ||
          (p.assetA === assetBOrdered && p.assetB === assetAOrdered)) &&
        p.min == normalizedTickLow &&
        p.max == normalizedTickHigh &&
        p.fee == state.lpFee &&
        p.verificationClass == verificationClass
    )
    let biatecClammPoolClient: BiatecClammPoolClient | undefined = undefined
    if (!pool) {
      console.log('create pool', {
        assetA: assetAOrdered,
        assetB: assetBOrdered,
        appBiatecConfigProvider: store.state.clientConfig.appId,
        clientBiatecPoolProvider: store.state.clientPP,
        currentPrice: BigInt(Math.floor(state.midPrice * 10 ** 9)),
        priceMax: normalizedTickHigh,
        priceMin: normalizedTickLow,
        transactionSigner: signerAccount,
        fee: state.lpFee,
        verificationClass: verificationClass
      })
      biatecClammPoolClient = await clammCreateSender({
        assetA: assetAOrdered,
        assetB: assetBOrdered,
        appBiatecConfigProvider: store.state.clientConfig.appId,
        clientBiatecPoolProvider: store.state.clientPP,
        currentPrice: BigInt(Math.floor(state.midPrice * 10 ** 9)),
        priceMax: normalizedTickHigh,
        priceMin: normalizedTickLow,
        transactionSigner: signerAccount,
        fee: state.lpFee,
        verificationClass: verificationClass
      })

      console.log('biatecClammPoolClient', biatecClammPoolClient)

      createdPools++
      //console.log('bootstrapPoolTx', bootstrapPoolTx)
    } else {
      biatecClammPoolClient = new BiatecClammPoolClient({
        algorand: store.state.clientPP.algorand,
        appId: pool.appId,
        defaultSender: signerAccount.addr,
        defaultSigner: signerAccount.signer
      })
    }
    if (createdPools > 0) {
      toast.add({
        severity: 'info',
        detail: t('components.addLiquidity.success.poolCreated', { count: createdPools }),
        life: 5000
      })
      poolPairs.invalidate()
      await loadPools(true) // check for existing pools
    }
    // now add the liquidity

    const addLiquidityPool = state.pools.find(
      (p) =>
        ((p.assetA === assetAOrdered && p.assetB === assetBOrdered) ||
          (p.assetA === assetBOrdered && p.assetB === assetAOrdered)) &&
        p.min == normalizedTickLow &&
        p.max == normalizedTickHigh &&
        p.fee == state.lpFee &&
        p.verificationClass == verificationClass
    )
    if (!addLiquidityPool) {
      throw new Error('Pool not found after creation')
    }
    const poolReversed =
      addLiquidityPool.assetA === assetBOrdered && addLiquidityPool.assetB === assetAOrdered
    const addLiquidityPoolClient = new BiatecClammPoolClient({
      algorand: store.state.clientPP.algorand,
      appId: addLiquidityPool.appId,
      defaultSender: signerAccount.addr,
      defaultSigner: signerAccount.signer
    })

    const addLiquidityVars = {
      account: signerAccount,
      assetA: poolReversed ? assetBOrdered : assetAOrdered,
      assetB: poolReversed ? assetAOrdered : assetBOrdered,
      appBiatecConfigProvider: store.state.clientConfig.appId,
      algod: algodClient,
      clientBiatecClammPool: addLiquidityPoolClient,
      appBiatecIdentityProvider: store.state.clientIdentity.appId,
      assetADeposit: poolReversed
        ? BigInt(
            BigNumber(state.depositCurrencyAmount)
              .multipliedBy(10 ** assetCurrency.decimals)
              .toFixed(0, 1)
          )
        : BigInt(
            BigNumber(state.depositAssetAmount)
              .multipliedBy(10 ** assetAsset.decimals)
              .toFixed(0, 1)
          ),
      assetBDeposit: poolReversed
        ? BigInt(
            BigNumber(state.depositAssetAmount)
              .multipliedBy(10 ** assetAsset.decimals)
              .toFixed(0, 1)
          )
        : BigInt(
            BigNumber(state.depositCurrencyAmount)
              .multipliedBy(10 ** assetCurrency.decimals)
              .toFixed(0, 1)
          ),
      assetLp: addLiquidityPool.lpTokenId,
      clientBiatecPoolProvider: store.state.clientPP
    }
    console.log('add liquidity', addLiquidityVars)
    const liquidity = await clammAddLiquiditySender(addLiquidityVars)
    console.log('liquidity', liquidity)
    if (!liquidity) {
      throw new Error(t('components.addLiquidity.errors.noLiquiditySubmitted'))
    }

    store.state.refreshMyLiquidity = true
    store.state.refreshPoolsLiquidity = true
    void loadBalances(true)
    toast.add({
      severity: 'info',
      detail: t('components.addLiquidity.success.liquidityAdded'),
      life: 5000
    })
  } catch (err) {
    console.error('Error adding liquidity:', err)
    toast.add({
      severity: 'error',
      detail: err instanceof Error ? err.message : String(err),
      life: 5000
    })
    await loadPools() // check for existing pools
  }
}

// Exact per-contract / per-bin costs derived from the SDK senders. These are
// fixed protocol values (the 5 ALGO deploy seed, Algorand's 0.001 ALGO min fee,
// and the SDK's static fees), so the totals shown to the user are exact, not
// estimates.
//
// Each NEW price bin ("tick") is a separately deployed pool smart contract.
// Deploying one pool (clammCreateSender) signs 2 groups:
//   group 1 = noop + noop + deployPool(txSeed payment + app call)  -> 4 txns
//             fees: 0.01 (deployPool staticFee) + 3 × 0.001 = 0.013 ALGO
//   group 2 = bootstrapStep2                                       -> 1 txn
//             fee: 0.002 ALGO (staticFee)
//   plus a 5 ALGO seed payment that funds the new pool contract's MBR.
// Adding liquidity to a bin (clammAddLiquiditySender) signs 1 group:
//   LP opt-in + noop + deposit A + deposit B + addLiquidity app call -> 5 txns
//             fees: 0.008 (addLiquidity staticFee) + 4 × 0.001 = 0.012 ALGO
//   plus a 0.1 ALGO LP-token reserve the first time you opt in to that pool.
const POOL_SEED_MBR_ALGO = 5
const LP_RESERVE_MBR_ALGO = 0.1
const POOL_CREATE_FEE_ALGO = 0.015 // 0.013 (deploy group) + 0.002 (bootstrap)
const ADD_LIQUIDITY_FEE_ALGO = 0.012
const POOL_CREATE_TX_COUNT = 5
const ADD_LIQUIDITY_TX_COUNT = 5
const POOL_CREATE_GROUPS = 2
const ADD_LIQUIDITY_GROUPS = 1

const formatAlgo = (n: number): string => String(Math.round(n * 1000) / 1000)

interface PlannedTick {
  min: bigint
  max: bigint
}

// The exact set of price bins ("ticks") this add-liquidity action will touch,
// mirroring executeAddLiquidity. spread/focused/equal shapes distribute across
// many bins — each new bin is a separate deployed pool contract.
// The per-bucket deposit plan that the range submit path executes (one pool per
// non-empty bucket). Shared by the review summary, the pre-submit check and the
// submit itself so all three agree on what will be signed.
const buildSubmitDistribution = (): IOutputCalculateDistribution =>
  calculateDistribution({
    type: state.shape as 'single' | 'spread' | 'focused' | 'equal' | 'wall',
    visibleFrom: new BigNumber(state.minPrice),
    visibleTo: new BigNumber(state.maxPrice),
    midPrice: new BigNumber(state.midPrice),
    lowPrice: sliderPrice2DistributionPrice(state.prices[0], true),
    highPrice: sliderPrice2DistributionPrice(state.prices[1], false),
    depositAssetAmount: new BigNumber(state.depositAssetAmount),
    depositCurrencyAmount: new BigNumber(state.depositCurrencyAmount),
    precision: new BigNumber(state.precision)
  })

const checkSubmitAllocation = (
  distribution: DepositAllocationInput['distribution']
): DepositAllocationCheck =>
  checkDepositAllocation({
    distribution,
    depositAssetAmount: state.depositAssetAmount,
    depositCurrencyAmount: state.depositCurrencyAmount,
    midPrice: state.midPrice,
    lowPrice: state.minPriceTrade,
    highPrice: state.maxPriceTrade
  })

// Human-readable reason a deposit plan cannot be executed as entered.
const depositAllocationMessage = (check: DepositAllocationProblem): string => {
  const params = {
    asset: store.state.pair.asset.symbol,
    currency: store.state.pair.currency.symbol,
    price: formatNumber(state.midPrice)
  }
  if (check.reason === 'no-deposit') return t('components.addLiquidity.errors.noDeposit')
  if (check.side === 'below') return t('components.addLiquidity.errors.rangeBelowPrice', params)
  if (check.side === 'above') return t('components.addLiquidity.errors.rangeAbovePrice', params)
  if (check.reason === 'asset-unused') {
    return t('components.addLiquidity.errors.assetUnused', params)
  }
  if (check.reason === 'currency-unused') {
    return t('components.addLiquidity.errors.currencyUnused', params)
  }
  return t('components.addLiquidity.errors.nothingToDeposit', params)
}

// Live feedback under the deposit inputs, derived from the chart's distribution
// (already rebuilt on every deposit/range/price change). Read-only: it never
// writes state, so it cannot feed the setChartData reactive chain.
const depositAllocationWarning = computed<string>(() => {
  if (state.shape === 'wall' || state.shape === 'single' || !state.distribution) return ''
  if (!(state.midPrice > 0)) return ''
  const check = checkSubmitAllocation(state.distribution)
  if (check.ok || check.reason === 'no-deposit') return ''
  return depositAllocationMessage(check)
})

// Refuse to open the review/sign flow for a plan that cannot deposit anything, so
// the user gets the explanation instead of an empty submit.
const precheckDepositAllocation = (): string | null => {
  if (state.shape === 'wall' || state.shape === 'single') {
    if (!(state.depositAssetAmount > 0) && !(state.depositCurrencyAmount > 0)) {
      return t('components.addLiquidity.errors.noDeposit')
    }
    return null
  }
  try {
    const check = checkSubmitAllocation(buildSubmitDistribution())
    return check.ok ? null : depositAllocationMessage(check)
  } catch (e) {
    console.warn('Could not pre-check deposit allocation', e)
    return null
  }
}

const computePlannedTicks = (): PlannedTick[] => {
  const toTick = (v: BigNumber) => BigInt(v.multipliedBy(10 ** 9).toFixed(0, 1))
  const lowTrade = () => toTick(new BigNumber(state.minPriceTrade))
  const highTrade = () => toTick(new BigNumber(state.maxPriceTrade))

  if (state.shape === 'wall') {
    const low = lowTrade()
    return [{ min: low, max: low }]
  }
  if (state.shape === 'single') {
    return [{ min: lowTrade(), max: highTrade() }]
  }
  try {
    const distribution = buildSubmitDistribution()
    const ticks: PlannedTick[] = []
    distribution.labels.forEach((_, i) => {
      if (distribution.asset1[i].toNumber() !== 0 || distribution.asset2[i].toNumber() !== 0) {
        ticks.push({ min: toTick(distribution.min[i]), max: toTick(distribution.max[i]) })
      }
    })
    return ticks.length > 0 ? ticks : [{ min: lowTrade(), max: highTrade() }]
  } catch (e) {
    console.warn('Could not compute planned ticks for review', e)
    return [{ min: lowTrade(), max: highTrade() }]
  }
}

const buildReviewSummary = async (): Promise<AddLiquidityReviewModel | null> => {
  const assetAsset = AssetsService.getAsset(store.state.assetCode, store.state.env)
  const assetCurrency = AssetsService.getAsset(store.state.currencyCode, store.state.env)
  if (!assetAsset || !assetCurrency) {
    toast.add({
      severity: 'error',
      detail: t('components.addLiquidity.errors.fetchPools'),
      life: 5000
    })
    return null
  }

  // Make sure we know whether the target pool already exists.
  try {
    await loadPools()
  } catch (e) {
    console.warn('Could not refresh pools for review', e)
  }

  const assetAOrdered = BigInt(assetAsset.assetId)
  const assetBOrdered = BigInt(assetCurrency.assetId)
  const verificationClass = 0

  const findPool = (min: bigint, max: bigint) =>
    state.pools.find(
      (p) =>
        ((p.assetA === assetAOrdered && p.assetB === assetBOrdered) ||
          (p.assetA === assetBOrdered && p.assetB === assetAOrdered)) &&
        p.min == min &&
        p.max == max &&
        p.fee == state.lpFee &&
        p.verificationClass == verificationClass
    )

  // Every price bin that will receive liquidity. A bin without an existing pool
  // means a brand-new smart contract must be deployed (one MBR seed each).
  const ticks = computePlannedTicks()
  const tickPools = ticks.map((tk) => ({ tick: tk, pool: findPool(tk.min, tk.max) }))
  const tickCount = tickPools.length
  const newPoolCount = tickPools.filter((tp) => !tp.pool).length
  const willCreatePool = newPoolCount > 0
  const singlePool = tickCount === 1 ? tickPools[0].pool : undefined

  // LP-token opt-ins: one 0.1 ALGO reservation per pool the user is not yet in.
  // New pools always require an opt-in; for existing pools we check the account.
  let optInCount = newPoolCount
  try {
    const existing = tickPools.filter((tp) => tp.pool)
    if (existing.length > 0) {
      const algod = getAlgodClient(activeNetworkConfig.value)
      const acct = await algod.accountInformation(authStore.account).do()
      const held = new Set(
        (acct.assets ?? []).map((a: { assetId: bigint | number }) => BigInt(a.assetId).toString())
      )
      for (const tp of existing) {
        if (!held.has(BigInt(tp.pool!.lpTokenId).toString())) optInCount++
      }
    }
  } catch (e) {
    console.warn('Could not check LP opt-in status for review', e)
  }

  // Exact totals (fixed protocol values × counts).
  const groups = newPoolCount * POOL_CREATE_GROUPS + tickCount * ADD_LIQUIDITY_GROUPS
  const transactions = newPoolCount * POOL_CREATE_TX_COUNT + tickCount * ADD_LIQUIDITY_TX_COUNT
  const poolFundingMbr = newPoolCount * POOL_SEED_MBR_ALGO
  const lpReserveMbr = optInCount * LP_RESERVE_MBR_ALGO
  const totalMbr = poolFundingMbr + lpReserveMbr
  const networkFee = newPoolCount * POOL_CREATE_FEE_ALGO + tickCount * ADD_LIQUIDITY_FEE_ALGO
  const totalAlgo = totalMbr + networkFee

  const deposits = [
    {
      name: assetAsset.name,
      amountLabel: formatNumber(state.depositAssetAmount),
      symbol: assetAsset.symbol ?? assetAsset.code,
      assetId: assetAsset.assetId,
      isAlgo: assetAsset.assetId === 0
    },
    {
      name: assetCurrency.name,
      amountLabel: formatNumber(state.depositCurrencyAmount),
      symbol: assetCurrency.symbol ?? assetCurrency.code,
      assetId: assetCurrency.assetId,
      isAlgo: assetCurrency.assetId === 0
    }
  ]

  const lpFeePctLabel = `${(Number(state.lpFee) / 10 ** 9) * 100}%`
  const priceRangeLabel =
    state.shape === 'wall'
      ? formatNumber(state.minPriceTrade)
      : `${formatNumber(state.minPriceTrade)} – ${formatNumber(state.maxPriceTrade)}`

  return {
    pair: `${assetAsset.symbol ?? assetAsset.code} / ${assetCurrency.symbol ?? assetCurrency.code}`,
    willCreatePool,
    newPoolCount,
    tickCount,
    deposits,
    groups,
    transactions,
    poolFundingMbrLabel: poolFundingMbr > 0 ? formatAlgo(poolFundingMbr) : null,
    poolSeedPerContractLabel: formatAlgo(POOL_SEED_MBR_ALGO),
    lpReserveMbrLabel: lpReserveMbr > 0 ? formatAlgo(lpReserveMbr) : null,
    totalMbrLabel: formatAlgo(totalMbr),
    networkFeeLabel: formatAlgo(networkFee),
    totalAlgoLabel: formatAlgo(totalAlgo),
    poolAppId: singlePool ? singlePool.appId.toString() : undefined,
    lpFeePctLabel,
    priceRangeLabel
  }
}

// A placeholder asset whose decimals could not be read (#108) would scale the deposit
// wrongly. Checked on the very objects every deposit path scales with (resolved from the
// route codes, not store.state.pair): a placeholder is resolved on algod (correcting the
// registry those paths read), and the side that stays unknown is returned - the caller
// refuses. A side the lookup just corrected is reported too: balances and amounts on the
// form were computed with the wrong scale, so the user must re-check them first.
// Runs before the review and again before signing.
const unresolvedDecimalsAsset = async (): Promise<
  { asset: IAsset; corrected: boolean } | undefined
> => {
  const env = store.state.env
  const algod = algodForEnv(store.state)
  for (const code of [store.state.assetCode, store.state.currencyCode]) {
    const asset = AssetsService.getAsset(code, env)
    const resolved = await resolveAssetDecimals(asset, env, algod)
    if (resolved === null && asset) return { asset, corrected: false }
    // Only a real change of scale needs a re-check (algod may just confirm the decimals).
    if (resolved && asset && resolved.decimals !== asset.decimals) {
      return { asset: resolved, corrected: true }
    }
  }
  return undefined
}
const decimalsProblemMessage = (problem: { asset: IAsset; corrected: boolean }) =>
  t(problem.corrected ? 'common.assetDecimalsCorrected' : 'common.assetDecimalsUnknown', {
    asset: problem.asset.name
  })

// Entry point from the UI button: build the summary and open the review dialog.
// The actual signing only happens after the user confirms.
// Busy while the decimals check awaits algod: a second click must not open a second review.
let addLiquidityChecking = false
const addLiquidityClick = async () => {
  if (addLiquidityChecking) return
  addLiquidityChecking = true
  const decimalsProblem = await unresolvedDecimalsAsset().finally(() => {
    addLiquidityChecking = false
  })
  if (decimalsProblem) {
    toast.add({
      severity: decimalsProblem.corrected ? 'warn' : 'error',
      summary: t('components.addLiquidity.title'),
      detail: decimalsProblemMessage(decimalsProblem),
      life: 8000
    })
    if (decimalsProblem.corrected) void loadBalances()
    return
  }
  const problem = precheckDepositAllocation()
  if (problem) {
    toast.add({
      severity: 'error',
      summary: t('components.addLiquidity.title'),
      detail: problem,
      life: 8000
    })
    return
  }
  const summary = await buildReviewSummary()
  if (!summary) return
  review.summary = summary
  review.submitting = false
  review.visible = true
}

const onReviewCancel = () => {
  review.visible = false
}

const onReviewConfirm = async () => {
  review.submitting = true
  try {
    await executeAddLiquidity()
  } finally {
    review.submitting = false
    review.visible = false
  }
}

const executeAddLiquidity = async () => {
  try {
    // Re-checked right before signing (see unresolvedDecimalsAsset).
    const decimalsProblem = await unresolvedDecimalsAsset()
    if (decimalsProblem) {
      if (decimalsProblem.corrected) void loadBalances()
      throw new Error(decimalsProblemMessage(decimalsProblem))
    }
    console.log(
      'store.state.assetCode,store.state.currencyCode',
      store.state.assetCode,
      store.state.currencyCode
    )
    console.log('state.shape', state.shape)
    if (state.shape === 'wall') {
      await addLiquidityWallOrder()
      return
    }
    if (state.shape === 'single') {
      await addLiquiditySingleOrder()
      return
    }
    //
    if (!store) return
    // if (store.state.env !== 'dockernet-v1' || !store.state.clientPP?.appId) {
    //   store.setChain('dockernet-v1')
    // }
    const algodClient = getAlgodClient(activeNetworkConfig.value)

    console.log('signer', store.state.assetCode, store.state.currencyCode)
    const signerAccount: TransactionSignerAccount = {
      addr: algosdk.decodeAddress(authStore.account),
      signer: signer
    }
    // 1. check if the bin exists
    // type PoolConfig = {
    //   assetA: uint64;
    //   assetB: uint64;
    //   min: uint64;
    //   max: uint64;
    //   fee: uint64;
    //   verificationClass: uint64;
    // };
    const assetAsset = AssetsService.getAsset(store.state.assetCode, store.state.env)

    console.log(
      'AssetsService.getAsset(store.state.assetCode)',
      store.state.assetCode,
      store.state.currencyCode
    )
    if (!assetAsset) throw Error('Asset A not found')
    const assetCurrency = AssetsService.getAsset(store.state.currencyCode, store.state.env)
    if (!assetCurrency) throw Error('Asset currency not found')
    console.log('assetAsset,assetCurrency', assetAsset, assetCurrency)
    const assetAOrdered = BigInt(assetAsset.assetId)
    const assetBOrdered = BigInt(assetCurrency.assetId)

    console.log('assetAOrdered,assetBOrdered', assetAOrdered, assetBOrdered)
    const verificationClass = 0 // (0,001 = 0,1%)

    if (!store.state.clientConfig) {
      throw new Error('Client configuration is not set')
    }
    if (!store.state.clientPP) {
      throw new Error('PP configuration is not set')
    }
    if (!store.state.clientIdentity) {
      throw new Error('Identity configuration is not set')
    }

    await loadPools() // check for existing pools

    console.log(
      'assetAOrdered,assetBOrdered,normalizedTickLow,normalizedTickHigh',
      assetAOrdered,
      assetBOrdered,
      state.tickLow,
      state.tickHigh
    )
    const distribution = buildSubmitDistribution()

    console.log('distribution', outputCalculateDistributionToString(distribution))
    // Never run an empty submit: with a stale mid price the whole range can land on
    // the side that accepts the other asset, every bucket gets 0/0, the loop below
    // would run zero times and the old code still reported success.
    const allocation = checkSubmitAllocation(distribution)
    if (!allocation.ok) {
      throw new Error(depositAllocationMessage(allocation))
    }
    let createdPools = 0
    await loadPools(true)

    const distributionIndexesToProcess = distribution.labels
      .map((_, index) => index)
      .filter(
        (index) =>
          distribution.asset1[index].toNumber() !== 0 || distribution.asset2[index].toNumber() !== 0
      )

    console.log(
      'distributionIndexesToProcess',
      distributionIndexesToProcess,
      distribution.labels.length
    )

    for (const index of distributionIndexesToProcess) {
      console.log('distribution.labels[index]', distribution.labels[index])

      const normalizedTickLow = BigInt(distribution.min[index].multipliedBy(10 ** 9).toFixed(0, 1))
      const normalizedTickHigh = BigInt(distribution.max[index].multipliedBy(10 ** 9).toFixed(0, 1))
      const pool = state.pools.find(
        (p) =>
          p.assetA === assetAOrdered &&
          p.assetB === assetBOrdered &&
          p.min == normalizedTickLow &&
          p.max == normalizedTickHigh &&
          p.fee == state.lpFee &&
          p.verificationClass == verificationClass
      )
      let biatecClammPoolClient: BiatecClammPoolClient | undefined = undefined
      if (!pool) {
        console.log('create pool', {
          assetA: assetAOrdered,
          assetB: assetBOrdered,
          appBiatecConfigProvider: store.state.clientConfig.appId,
          clientBiatecPoolProvider: store.state.clientPP,
          currentPrice: BigInt(Math.floor(state.midPrice * 10 ** 9)),
          priceMax: normalizedTickHigh,
          priceMin: normalizedTickLow,
          transactionSigner: signerAccount,
          fee: state.lpFee,
          verificationClass: verificationClass
        })
        biatecClammPoolClient = await clammCreateSender({
          assetA: assetAOrdered,
          assetB: assetBOrdered,
          appBiatecConfigProvider: store.state.clientConfig.appId,
          clientBiatecPoolProvider: store.state.clientPP,
          currentPrice: BigInt(Math.floor(state.midPrice * 10 ** 9)),
          priceMax: normalizedTickHigh,
          priceMin: normalizedTickLow,
          transactionSigner: signerAccount,
          fee: state.lpFee,
          verificationClass: verificationClass
        })

        console.log('biatecClammPoolClient', biatecClammPoolClient)

        // const bootstrapPoolTx = await clammBootstrapSender({
        //   assetA: assetAOrdered,
        //   assetB: assetBOrdered,
        //   appBiatecConfigProvider: store.state.clientConfig.appId,
        //   fee: lpFee,
        //   verificationClass: verificationClass,
        //   appBiatecPoolProvider: store.state.clientPP.appId,
        //   clientBiatecClammPool: biatecClammPoolClient
        // })
        createdPools++
        //console.log('bootstrapPoolTx', bootstrapPoolTx)
      } else {
        biatecClammPoolClient = new BiatecClammPoolClient({
          algorand: store.state.clientPP.algorand,
          appId: pool.appId,
          defaultSender: signerAccount.addr,
          defaultSigner: signerAccount.signer
        })
      }
    }
    if (createdPools > 0) {
      toast.add({
        severity: 'info',
        detail: t('components.addLiquidity.success.poolCreated', { count: createdPools }),
        life: 5000
      })
      poolPairs.invalidate()
    }
    // now add the liquidity

    await loadPools(true) // check for existing pools

    console.log('distribution', outputCalculateDistributionToString(distribution))
    let submitted = 0
    for (const index of distributionIndexesToProcess) {
      const normalizedTickLow = BigInt(distribution.min[index].multipliedBy(10 ** 9).toFixed(0, 1))
      const normalizedTickHigh = BigInt(distribution.max[index].multipliedBy(10 ** 9).toFixed(0, 1))
      const pool = state.pools.find(
        (p) =>
          p.assetA === assetAOrdered &&
          p.assetB === assetBOrdered &&
          p.min == normalizedTickLow &&
          p.max == normalizedTickHigh &&
          p.fee == state.lpFee &&
          p.verificationClass == verificationClass
      )
      if (!pool) {
        throw new Error('Pool not found after creation')
      }
      const biatecClammPoolClient = new BiatecClammPoolClient({
        algorand: store.state.clientPP.algorand,
        appId: pool.appId,
        defaultSender: signerAccount.addr,
        defaultSigner: signerAccount.signer
      })
      // clammAddLiquiditySender({
      //   account: signerAccount,
      //   assetA: assetAOrdered,
      //   assetB: assetBOrdered,
      //   appBiatecConfigProvider: store.state.clientConfig.appId,
      //   algod: algodClient,
      //   clientBiatecClammPool: biatecClammPoolClient,
      //   appBiatecIdentityProvider: store.state.clientIdentity.appId,
      //   assetADeposit: BigInt(state.depositAssetAmount * 10 ** assetAsset.decimals),
      //   assetBDeposit: BigInt(state.depositCurrencyAmount * 10 ** assetCurrency.decimals),
      //   assetLp: pool.lpTokenId,
      //   clientBiatecPoolProvider: store.state.clientPP
      // })
      //const params = await algodClient.getTransactionParams().do()

      // const optin = makeAssetTransferTxnWithSuggestedParamsFromObject({
      //   amount: 0n,
      //   assetIndex: pool.lpTokenId,
      //   receiver: signerAccount.addr,
      //   sender: signerAccount.addr,
      //   suggestedParams: params
      // })

      // const optinSigned = await signerAccount.signer([optin], [0])
      // if (!optinSigned) {
      //   throw new Error('Opt-in transaction signing failed')
      // }

      //const optinTx = await algodClient.sendRawTransaction(optinSigned[0]).do()
      //await algosdk.waitForConfirmation(algodClient, optinTx.txid, 4)
      const addLiquidityVars = {
        account: signerAccount,
        assetA: assetAOrdered,
        assetB: assetBOrdered,
        appBiatecConfigProvider: store.state.clientConfig.appId,
        algod: algodClient,
        clientBiatecClammPool: biatecClammPoolClient,
        appBiatecIdentityProvider: store.state.clientIdentity.appId,
        assetADeposit: BigInt(
          distribution.asset1[index].multipliedBy(10 ** assetAsset.decimals).toFixed(0, 1)
        ),
        assetBDeposit: BigInt(
          distribution.asset2[index].multipliedBy(10 ** assetCurrency.decimals).toFixed(0, 1)
        ),
        assetLp: pool.lpTokenId,
        clientBiatecPoolProvider: store.state.clientPP
      }
      console.log('add liquidity', addLiquidityVars)
      const liquidity = await clammAddLiquiditySender(addLiquidityVars)
      // const liquidity = await biatecClammPoolClient.send.addLiquidity({
      //   args: {
      //     appBiatecConfigProvider: store.state.clientConfig.appId,
      //     appBiatecIdentityProvider: store.state.clientIdentity.appId,
      //     assetA: assetAOrdered,
      //     assetB: assetBOrdered,
      //     assetLp: pool.lpTokenId,
      //     txAssetADeposit: algosdk.makeAssetTransferTxnWithSuggestedParamsFromObject({
      //       amount: BigInt(state.depositAssetAmount * 10 ** assetAsset.decimals),
      //       assetIndex: assetAOrdered,
      //       receiver: biatecClammPoolClient.appAddress,
      //       sender: signerAccount.addr,
      //       suggestedParams: params
      //     }),
      //     txAssetBDeposit: algosdk.makeAssetTransferTxnWithSuggestedParamsFromObject({
      //       amount: BigInt(state.depositCurrencyAmount * 10 ** assetCurrency.decimals),
      //       assetIndex: assetBOrdered,
      //       receiver: biatecClammPoolClient.appAddress,
      //       sender: signerAccount.addr,
      //       suggestedParams: params
      //     })
      //   },
      //   extraFee: AlgoAmount.MicroAlgos(5000)
      // })
      console.log('liquidity', liquidity)
      if (!liquidity) {
        throw new Error(t('components.addLiquidity.errors.noLiquiditySubmitted'))
      }
      submitted++
    }
    if (submitted === 0) {
      throw new Error(t('components.addLiquidity.errors.noLiquiditySubmitted'))
    }

    store.state.refreshMyLiquidity = true
    store.state.refreshPoolsLiquidity = true
    void loadBalances(true)
    toast.add({
      severity: 'info',
      detail: t('components.addLiquidity.success.liquidityAdded'),
      life: 5000
    })
  } catch (err) {
    console.error('Error adding liquidity:', err)
    toast.add({
      severity: 'error',
      detail: err instanceof Error ? err.message : String(err),
      life: 5000
    })
    await loadPools() // check for existing pools
  }
}

// Let the user correct the price at any time (e.g. when every automatic source is
// stale); the form edits a draft so nothing moves until Apply.
const editMidPrice = () => {
  state.midPriceDraft = state.midPrice
  userEditingMidPrice = true
  state.showPriceForm = true
}
const cancelMidPriceEdit = () => {
  userEditingMidPrice = false
  state.showPriceForm = false
}

const applyMidPriceClick = () => {
  if (!(state.midPriceDraft > 0)) return
  state.midPrice = state.midPriceDraft
  state.midPriceResolvedPairKey = currentPairKey()
  state.midPriceSource = 'manual'
  userEditingMidPrice = false
  state.showPriceForm = false
  state.pricesApplied = true
  state.ticksCalculated = false
  state.prices = [0, 10]
  setSliderAndTick()
  console.log('state.pricesApplied', state.pricesApplied)
}

// Adopt the pools' TVL-weighted current price (published by the pool liquidity depth
// chart via store.state.liquidityReferencePrice) as this panel's mid price. Fallback
// for when neither the on-chain pool provider nor the order book produced a price —
// common on testnet — so the user isn't asked to type the price manually even though
// the existing pools clearly imply one. Returns false when no reference is known yet.
const adoptReferenceMidPrice = (): boolean => {
  const reference = store.state.liquidityReferencePrice
  if (typeof reference !== 'number' || !(reference > 0)) return false
  const assetAsset = AssetsService.getAsset(store.state.assetCode, store.state.env)
  const assetCurrency = AssetsService.getAsset(store.state.currencyCode, store.state.env)
  state.midPrice = reference
  state.midPriceResolvedPairKey = currentPairKey()
  state.midPriceSource = 'reference'
  if (assetAsset && assetCurrency) {
    // Synchronous (unlike fetchData's derivedPrecision) — best-effort read of
    // whatever loadTickTypeStats() has resolved by now rather than awaiting it,
    // since this path (adopting the chart's reference price) is itself a fallback
    // reached only after the orderbook fetch already completed.
    const best = mostLiquidTickType(state.tickTypeStats, TICK_TYPES)
    const derived = best
      ? precisionForTickType(best)
      : Math.min(assetAsset.precision, assetCurrency.precision)
    // Provisional only when nothing was chosen for this pair yet (an explicit ?tick= or a
    // panel pick is stored for it and wins inside resolveInitialPrecision).
    const hasStoredChoice =
      store.state.liquidityTickPrecisionPairKey === currentPairKey() &&
      typeof store.state.liquidityTickPrecision === 'number'
    precisionIsProvisional = best === null && !hasStoredChoice
    state.precision = resolveInitialPrecision(derived, currentPairKey())
  }
  state.ticksCalculated = false
  setSliderAndTick()
  state.showPriceForm = false
  state.pricesApplied = true
  return true
}

// The depth chart loads its pools asynchronously, so the reference price usually
// arrives AFTER fetchData already gave up and showed the manual price form — adopt
// it as soon as it lands (only while the manual form is still unanswered).
watch(
  () => store.state.liquidityReferencePrice,
  (price) => {
    if (state.e2eLocked || !state.showPriceForm || state.pricesApplied) return
    if (typeof price === 'number' && price > 0) {
      adoptReferenceMidPrice()
    }
  }
)
interface IcalculateMidTickFromDistributionRet {
  tick1Index: number
  tick2Index: number
}
const calculateMidTickFromDistribution = (): IcalculateMidTickFromDistributionRet => {
  if (!state.distribution || !state.distribution.labels || state.distribution.labels.length === 0) {
    return { tick1Index: 0, tick2Index: 0 }
  }
  let min = 0
  let max = 0
  const mid = new BigNumber(state.midPrice)
  for (const index in state.distribution.labels) {
    if (state.distribution.max[index].lt(mid)) {
      min = Number(index) + 1
    }
    if (state.distribution.max[index].lte(mid)) {
      max = Number(index) + 1
    }
  }
  return { tick1Index: min, tick2Index: max }
}
const setSliderAndTick = () => {
  if (!state.ticksCalculated) {
    const routeLow = typeof activeRouteRange?.low === 'number' ? activeRouteRange.low : undefined
    const routeHigh = typeof activeRouteRange?.high === 'number' ? activeRouteRange.high : undefined
    if (routeLow !== undefined || routeHigh !== undefined) {
      // A grid rebuild places the EXACT request again (activeRouteRange may already be placed
      // on the previous grid's bins).
      pendingRouteRange = exactRouteRange
        ? { ...exactRouteRange }
        : { low: routeLow, high: routeHigh }
      applyRouteBoundsIfReady('set-slider-active-route')
      if (state.ticksCalculated) {
        initPriceDecimalsState()
        return
      }
    }
  }
  if (state.distribution && state.distribution.labels && state.distribution.labels.length > 0) {
    if (state.ticksCalculated) {
      // dont change the default prices
    } else {
      const ticks = calculateMidTickFromDistribution()
      const tickMinIndex = ticks.tick1Index - 4 < 0 ? 0 : ticks.tick1Index - 4
      const tickMaxIndex =
        ticks.tick2Index + 4 >= state.distribution.labels.length
          ? state.distribution.labels.length - 1
          : ticks.tick2Index + 4
      state.minPriceTrade = state.distribution.min[tickMinIndex].toNumber()
      state.maxPriceTrade = state.distribution.max[tickMaxIndex].toNumber()
      // Latch so subsequent passes don't recompute the range and re-trigger the
      // distribution rebuild forever (this used to skip latching when the low bin
      // was index 0, which never converged).
      state.ticksCalculated = true
      state.prices = [tickMinIndex, tickMaxIndex]
      console.log(
        'state.prices.with distribution',
        ticks,
        state.prices,
        state.distribution,
        state.minPriceTrade,
        state.maxPriceTrade
      )
      const visible = visibleRangeFactor()
      state.minPrice = state.midPrice * visible
      state.maxPrice = state.midPrice / visible
    }
  } else {
    // No distribution yet. Anti-freeze rule 3 (#110): this branch ran in a loop with a pinned
    // range (any 'single'-shape link with low/high froze the tab): with no mid price yet it
    // wrote 0 bounds, the pin re-asserted its own, the next pass wrote 0 again, and every pass
    // assigned a fresh prices array. So: never overwrite pinned bounds, derive nothing from a
    // zero mid price, and write only values that differ.
    const trade = tradeRangeFactor()
    const visible = visibleRangeFactor()
    if (state.midPrice > 0) {
      if (typeof activeRouteRange?.low !== 'number') {
        const low = state.midPrice * trade
        if (state.minPriceTrade !== low) state.minPriceTrade = low
      }
      if (typeof activeRouteRange?.high !== 'number') {
        const high = state.midPrice / trade
        if (state.maxPriceTrade !== high) state.maxPriceTrade = high
      }
      const visibleLow = state.midPrice * visible
      const visibleHigh = state.midPrice / visible
      if (state.minPrice !== visibleLow) state.minPrice = visibleLow
      if (state.maxPrice !== visibleHigh) state.maxPrice = visibleHigh
    }
    if (state.prices.length !== 2 || state.prices[0] !== 0 || state.prices[1] !== 10) {
      state.prices = [0, 10]
    }
    console.log('state.prices.no distribution yet', state.prices)
  }
  initPriceDecimalsState()
}
// Tick width is selected as a named type (wide / normal / narrow) that maps to the
// numeric precision via the shared package. `state.precision` stays the numeric source
// of truth used by the distribution/tick math.
const tickTypes = TICK_TYPES
// Base LP fee tiers offered as buttons (value = fee scaled by 1e9).
const lpFeeOptions = [
  { value: 100_000n, label: '0.01%', tooltipKey: 'tooltips.liquidity.fee001' },
  { value: 1_000_000n, label: '0.1%', tooltipKey: 'tooltips.liquidity.fee01' },
  { value: 2_000_000n, label: '0.2%', tooltipKey: 'tooltips.liquidity.fee02' },
  { value: 3_000_000n, label: '0.3%', tooltipKey: 'tooltips.liquidity.fee03' },
  { value: 10_000_000n, label: '1%', tooltipKey: 'tooltips.liquidity.fee1' },
  { value: 20_000_000n, label: '2%', tooltipKey: 'tooltips.liquidity.fee2' },
  { value: 100_000_000n, label: '10%', tooltipKey: 'tooltips.liquidity.fee10' }
] as const
const currentTickType = computed<TickType>(() => tickTypeForPrecision(state.precision))
const tickTypeLabel = (type: TickType): string => t(`components.addLiquidity.tickTypes.${type}`)
// Existing-pool count for this tick width, shown as a badge next to its label
// (see loadTickTypeStats). Read directly off reactive state so the badges and
// the default-precision choice always agree on the same numbers.
const tickTypeCount = (type: TickType): number => state.tickTypeStats[type]?.count ?? 0
const selectTickType = (type: TickType) => {
  precisionIsProvisional = false
  applyTickPrecision(precisionForTickType(type), true)
}
// `userChoice`: a width picked by the user (this panel's buttons, the depth chart), not one
// arriving with the link itself - only such a choice also drops the link's low/high.
const applyTickPrecision = (precision: number, userChoice = false) => {
  // A call into here (this panel's buttons, or the depth chart's own control —
  // both funnel through here) is a deliberate choice FOR THE PAIR CURRENTLY ON
  // SCREEN, confirmed BEFORE the `state.precision === precision` early return
  // below: that guard only skips re-applying an unchanged numeric value, but
  // the pair-key bookkeeping must still happen even when the incoming
  // precision coincidentally matches a stale state.precision left over from
  // the previous pair (state.precision is not reset on a pair change). Without
  // this running unconditionally, a resolveInitialPrecision() call later for
  // the SAME pair (e.g. a slow reference-price fallback) would see a stale
  // liquidityTickPrecisionPairKey, treat this choice as "a different pair's
  // leftover value", and silently overwrite it with the derived default.
  store.state.liquidityTickPrecisionPairKey = currentPairKey()
  if (state.precision === precision) return
  state.precision = precision
  // Keep the pool liquidity depth chart on the same tick width.
  store.state.liquidityTickPrecision = precision
  // Choosing a tick width is a deliberate edit: release the exact pool-bounds pin.
  // A coarse grid (e.g. wide/precision 0) can't represent the pinned price, so the
  // route enforcement would fight snapMin/MaxPriceToGrid forever. Clearing it lets
  // the range settle on the new grid (and become movable).
  // A width arriving WITH the link keeps the link's range: it is placed again on the new
  // width's grid once that grid exists (below).
  const keepLinkRange =
    !userChoice && pinFromRouteQuery && exactRouteRange ? { ...exactRouteRange } : null
  activeRouteRange = null
  exactRouteRange = null
  pendingRouteRange = null
  // The user's width over a pin from the link: its low/high leave the query too, or the next
  // query change (a fee or shape pick, applyRouteOverrides) would pin the old range again
  // over the new width. A width arriving WITH the link keeps them (re-placed below).
  if (userChoice && pinFromRouteQuery) {
    if (route.query.low !== undefined || route.query.high !== undefined) {
      updateRouteQuery({ low: undefined, high: undefined })
    }
    pinFromRouteQuery = false
  }
  // Rebuild the distribution for the new precision, then let setSliderAndTick
  // (ticksCalculated=false) re-center the range on that fresh grid.
  state.ticksCalculated = false
  const visible = visibleRangeFactor()
  state.minPrice = state.midPrice * visible
  state.maxPrice = state.midPrice / visible
  state.prices = [0, 10]
  setChartData()
  if (keepLinkRange) {
    pendingRouteRange = { ...keepLinkRange }
    exactRouteRange = keepLinkRange
    widenedForRequest = null
    applyRouteBoundsIfReady('route-width')
  }
}
// Every assignment of state.precision (derived default, pool-range suggestion, a pick in
// either panel) must reach the depth chart and the route: applyPoolRangeShape used to set
// it directly, leaving the chart on a different width than this panel. Publishing from a
// watcher on the source of truth makes divergence impossible whatever path wrote it.
// Equality-guarded, and the store watcher below re-enters applyTickPrecision, which
// returns early on an unchanged value - one pass, no ping-pong.
watch(
  () => state.precision,
  (precision) => {
    if (state.e2eLocked || typeof precision !== 'number') return
    if (
      store.state.liquidityTickPrecision === precision &&
      store.state.liquidityTickPrecisionPairKey === currentPairKey()
    ) {
      return
    }
    store.state.liquidityTickPrecisionPairKey = currentPairKey()
    store.state.liquidityTickPrecision = precision
  }
)
// LP fee tier: shared with the route and the pools table through the store.
watch(
  () => state.lpFee,
  (lpFee) => {
    if (store.state.liquidityLpFee !== lpFee) store.state.liquidityLpFee = lpFee
  },
  { immediate: true }
)
watch(
  () => store.state.liquidityLpFee,
  (lpFee) => {
    if (lpFee !== null && lpFee !== state.lpFee && allowedLpFeeTiers.includes(lpFee)) {
      lpFeeIsProvisional = false
      state.lpFee = lpFee
    }
  }
)
// The pool liquidity depth chart shares the tick width through the store.
// Known narrow race (accepted, not fixed): this watcher's callback is queued
// (Vue's default flush), so if the pair changes between
// resolveInitialPrecision()'s write and this callback running, applyTickPrecision
// re-stamps liquidityTickPrecisionPairKey for the NEW (now-current) pair while
// applying the OLD pair's precision value — both would need to happen inside
// one reactivity flush window (sub-millisecond) for this to matter in practice.
// Fixing it properly would mean making liquidityTickPrecision and
// liquidityTickPrecisionPairKey one atomic store field instead of two, which
// touches this file's and PoolsLiquidityChart.vue's cross-panel sync — judged
// not worth that risk in a file with CLAUDE.md's documented freeze history for
// a race this narrow.
watch(
  () => store.state.liquidityTickPrecision,
  (precision) => {
    if (typeof precision !== 'number' || state.e2eLocked) return
    // A different width arriving through the store (depth chart pick, route) is a choice.
    if (precision !== state.precision) precisionIsProvisional = false
    // From the route (the link's own ?tick=, already in the query) or from the depth chart
    // (the query follows only after this, through useLiquiditySettingsRoute).
    const routeTick = parseTickParam(route.query.tick)
    const fromRoute = routeTick !== null && precisionForTickType(routeTick) === precision
    applyTickPrecision(precision, !fromRoute)
  }
)

// Bidirectional price-range sync with the pool liquidity depth chart, via the store
// (same-page communication, independent of the low/high route-query deep-link pin).
// Outward: whenever this panel's settled price range changes (slider, typed inputs,
// pool load, tick-width change, ...) publish it so the chart can highlight it. In the
// wall shape the position is a single price (minPriceTrade), published as min === max
// so the chart highlights the matching wall tick instead of a range.
// isApplyingRouteRange is skipped so an inbound chart selection (below) doesn't
// immediately echo itself back out.
watch(
  () => [state.minPriceTrade, state.maxPriceTrade, state.shape] as const,
  ([min, max, shape]) => {
    if (isApplyingRouteRange || state.e2eLocked) return
    // Plain boolean for the pools highlight (equality-guarded: never feeds a watcher loop).
    const single = shape === 'single'
    if (store.state.liquiditySingleRange !== single) store.state.liquiditySingleRange = single
    if (shape === 'wall') {
      if (!(min > 0)) return
      const current = store.state.liquidityPriceRange
      if (current && current.min === min && current.max === min) return
      store.state.liquidityPriceRange = { min, max: min }
      return
    }
    if (!(min > 0) || !(max > min)) return
    const current = store.state.liquidityPriceRange
    if (current && current.min === min && current.max === max) return
    store.state.liquidityPriceRange = { min, max }
  }
)
// A wall-tick click on the chart (min === max in the store). The pin machinery is a
// range mechanism — feeding it low === high leaves state.prices/min/maxPriceTrade
// mutually inconsistent and the snap + enforce watchers oscillate — so a wall
// selection instead drops any pin and drives the wall shape's own controls directly
// (the slider index and the wall price input), exactly like a user edit would.
const applyWallSelection = (price: number) => {
  activeRouteRange = null
  exactRouteRange = null
  pendingRouteRange = null
  if (state.shape !== 'wall') state.shape = 'wall'
  // A wall order sits at an exact price (GD/USD has one at 0.9) that only exists on some
  // tick grids - the wide grid has just 1/2/5 anchors. Snapping 0.9 onto the wide grid
  // turned it into 1 (wrong price shown and signed), and the snap/sync watchers then kept
  // moving the value. Move to the width whose grid has the price as a boundary instead and
  // re-apply the wall on that fresh grid (applyTickPrecision re-centers the range on the
  // mid price, which would otherwise override the wall price). Terminates: the second
  // pass finds the price on-grid. Prices on no grid keep the old nearest-boundary snap.
  if (classifyWallPrice(price, [currentTickType.value]) === null) {
    const wallType = classifyWallPrice(price, TICK_TYPES)
    if (wallType !== null && wallType !== currentTickType.value) {
      precisionIsProvisional = false
      applyTickPrecision(precisionForTickType(wallType))
      pendingRouteRange = { low: price, high: price }
      applyRouteBoundsIfReady('wall-width')
      // No grid yet (the pending wall is applied when it exists): still show the exact price.
      if (pendingRouteRange && state.minPriceTrade !== price) state.minPriceTrade = price
      return
    }
  }
  const dist = state.distribution
  if (dist?.min?.length && state.prices.length === 2) {
    const idx = findNearestGridIndex(dist.min, price)
    if (idx !== null) {
      const high = Math.max(idx, state.prices[1])
      if (state.prices[0] !== idx || state.prices[1] !== high) {
        state.prices = [idx, high]
      }
    }
  }
  if (state.minPriceTrade !== price) state.minPriceTrade = price
}
// Inward: a drag-selection on the chart lands here through the same snapping logic
// as the low/high route-query pin; a single wall-tick click (min === max) switches to
// the wall shape at that price, and a later range selection switches back to the
// focused shape. Deduped by value so the outward sync above can't bounce this back
// and forth indefinitely.
watch(
  () => store.state.liquidityPriceRange,
  (range) => {
    if (!range || state.e2eLocked) return
    if (range.min === range.max) {
      if (!(range.min > 0)) return
      if (state.shape === 'wall' && range.min === state.minPriceTrade) return
      replaceRoutePinWithChartSelection()
      applyWallSelection(range.min)
      return
    }
    if (state.shape === 'wall') state.shape = 'focused'
    if (range.min === state.minPriceTrade && range.max === state.maxPriceTrade) return
    // The chart selection can lie (partly) outside this panel's current grid window —
    // e.g. when the provider price fetch failed and the window was anchored on a
    // default/stale mid price. Pinning such a selection onto the stale grid clamps it
    // to the window edge (the low bound famously collapsed to the bottom tick), so
    // instead rebuild the window around the selection and place it on the FRESH grid.
    // The selection is pinned (pendingRouteRange / exactRouteRange) and placed by
    // applyRouteBoundsIfReady exactly like a link's range: on the containing grid bins in
    // the bin shapes, exact in 'single'/'wall'. The snap watchers skip pinned bounds, so
    // they never fight the placement (an off-grid pin vs snap loop froze tabs, rule 3).
    const currentDist = state.distribution
    const windowLow = currentDist?.min?.length ? currentDist.min[0].toNumber() : undefined
    const windowHigh = currentDist?.max?.length
      ? currentDist.max[currentDist.max.length - 1].toNumber()
      : undefined
    if (
      windowLow === undefined ||
      windowHigh === undefined ||
      range.min < windowLow ||
      range.max > windowHigh
    ) {
      // (not over a price editor the user opened)
      if (!(state.midPrice > 0) || (state.showPriceForm && !userEditingMidPrice)) {
        // No trustworthy mid price yet: the chart's pools-derived reference price is
        // the best available anchor, else the selection's geometric middle.
        state.midPrice = store.state.liquidityReferencePrice ?? Math.sqrt(range.min * range.max)
        state.midPriceResolvedPairKey = currentPairKey()
        state.midPriceSource = 'reference'
        userEditingMidPrice = false
        state.showPriceForm = false
        state.pricesApplied = true
      }
      // Rebuild the window around the price and the selection, then place the selection like
      // any request (containing bins in the bin shapes, exact in single / wall; #110) - the
      // nearest-boundary snap here could add a bin the selection never touches.
      // The old pin goes first: setChartData applies a pending one, which would widen the
      // window toward it and write its bounds before the selection is placed.
      replaceRoutePinWithChartSelection()
      pendingRouteRange = null
      activeRouteRange = null
      exactRouteRange = null
      const visible = visibleRangeFactor()
      state.minPrice = Math.min(state.midPrice * visible, range.min)
      state.maxPrice = Math.max(state.midPrice / visible, range.max)
      state.ticksCalculated = true
      setChartData()
      pendingRouteRange = { low: range.min, high: range.max }
      exactRouteRange = { low: range.min, high: range.max }
      widenedForRequest = null
      applyRouteBoundsIfReady('liquidity-chart-selection')
      return
    }
    replaceRoutePinWithChartSelection()
    pendingRouteRange = { low: range.min, high: range.max }
    exactRouteRange = { low: range.min, high: range.max }
    widenedForRequest = null
    applyRouteBoundsIfReady('liquidity-chart-selection')
  }
)

// Publish this panel's exact grid window so the chart anchors its tick walk at the
// same visibleFrom/visibleTo (state.minPrice/state.maxPrice) this panel's own
// distribution used. The raw tick grid chains each boundary from the previous one,
// so the chart re-deriving the window from midPrice drifts as soon as midPrice moves
// after this panel latched its window (ticksCalculated) — sharing the exact values
// is the only construction that cannot diverge.
watch(
  () => [state.minPrice, state.maxPrice, state.midPrice],
  ([visibleFrom, visibleTo, midPrice]) => {
    if (!(visibleFrom > 0) || !(visibleTo > visibleFrom) || !(midPrice > 0) || state.e2eLocked)
      return
    const current = store.state.liquidityGridWindow
    if (
      current &&
      current.visibleFrom === visibleFrom &&
      current.visibleTo === visibleTo &&
      current.midPrice === midPrice
    )
      return
    store.state.liquidityGridWindow = { visibleFrom, visibleTo, midPrice }
  },
  { immediate: true }
)

// "Lock ratio to current price" sync — see CLAUDE.md anti-freeze rule 3. These are
// invoked explicitly from slider/InputNumber event handlers below (never from a watch()
// pair watching both fields, which would risk an infinite feedback loop) and from
// pair (the Max buttons instead use computeBalancedDepositSplit/applyBalancedMaxDeposit
// below — a single-pass computation, to avoid double-flooring these two functions would
// cause round-tripping through both). Each write is only made when the freshly computed
// value actually differs from the current one beyond a tiny epsilon.
// isSyncingDepositRatio only guards *synchronous* reentrancy (e.g. one sync function
// calling into the other before returning) — it is reset before this synchronous call
// stack unwinds, so it does NOT protect against a future watch() on either field calling
// back into these; do not add such a watch() without re-deriving the guard.
const currentAssetDecimals = () =>
  AssetsService.getAsset(store.state.assetCode, store.state.env)?.decimals ?? 6
const currentCurrencyDecimals = () =>
  AssetsService.getAsset(store.state.currencyCode, store.state.env)?.decimals ?? 6

// Recomputes depositCurrencyAmount = depositAssetAmount * currentCurrencyPerAsset(),
// clamped to balanceCurrency. No-ops when the ratio lock is off, no ratio is currently
// applicable (one-sided selection — see the zeroing watcher below — or a sync is
// already in flight.
//
// `sourceAssetAmount` lets callers pass the value being committed directly instead of
// relying on state.depositAssetAmount already reflecting it: PrimeVue's InputNumber only
// writes its v-model (commits state.depositAssetAmount) on blur/Enter/spin-buttons, NOT on
// every keystroke — its `input` event, which fires per keystroke, instead carries the
// freshly parsed value in `event.value`. Without this, typing into the field would sync
// the currency side against the stale pre-edit amount until the field lost focus.
// The balance a ratio sync may not exceed - none for a loaded side with unknown decimals
// (#108 placeholder: its 0 is not a confirmed zero, and capping at it would wipe the amount).
const ratioSyncCap = (balance: number, known: boolean): BigNumber =>
  state.balancesLoaded && !known ? new BigNumber(Infinity) : new BigNumber(balance)
const syncCurrencyFromAsset = (sourceAssetAmount?: number) => {
  // The 'single' shape targets one specific on-chain bin, whose two sides must be
  // deposited in THAT bin's actual reserve ratio (singleRatioAssetBase/CurrencyBase,
  // sourced from the pool itself — see applySingleSliderPercent below), which
  // depositRatioMode also defers to (it returns null for this shape) — see its own
  // doc comment for why a flat market-price ratio would misallocate a thin bin.
  if (!state.lockDepositRatio || state.isSyncingDepositRatio || isSingleShape.value) return
  const currencyPerAsset = currentCurrencyPerAsset()
  if (currencyPerAsset === null) return
  const assetAmount = sourceAssetAmount ?? state.depositAssetAmount
  if (!Number.isFinite(assetAmount)) return
  const desired = BigNumber.min(
    new BigNumber(assetAmount).multipliedBy(currencyPerAsset),
    ratioSyncCap(state.balanceCurrency, state.balanceCurrencyKnown)
  )
  const rounded = desired.decimalPlaces(currentCurrencyDecimals(), BigNumber.ROUND_FLOOR).toNumber()
  if (
    !Number.isFinite(rounded) ||
    Math.abs(rounded - state.depositCurrencyAmount) < DEPOSIT_AMOUNT_EPSILON
  )
    return
  state.isSyncingDepositRatio = true
  try {
    state.depositCurrencyAmount = rounded
  } finally {
    state.isSyncingDepositRatio = false
  }
}

// Recomputes depositAssetAmount = depositCurrencyAmount / currentCurrencyPerAsset(). Mirror
// of syncCurrencyFromAsset above (see its comments re: `sourceAmount` and the 'single' shape).
const syncAssetFromCurrency = (sourceCurrencyAmount?: number) => {
  if (!state.lockDepositRatio || state.isSyncingDepositRatio || isSingleShape.value) return
  const currencyPerAsset = currentCurrencyPerAsset()
  if (currencyPerAsset === null || currencyPerAsset <= 0) return
  const currencyAmount = sourceCurrencyAmount ?? state.depositCurrencyAmount
  if (!Number.isFinite(currencyAmount)) return
  const desired = BigNumber.min(
    new BigNumber(currencyAmount).dividedBy(currencyPerAsset),
    ratioSyncCap(state.balanceAsset, state.balanceAssetKnown)
  )
  const rounded = desired.decimalPlaces(currentAssetDecimals(), BigNumber.ROUND_FLOOR).toNumber()
  if (
    !Number.isFinite(rounded) ||
    Math.abs(rounded - state.depositAssetAmount) < DEPOSIT_AMOUNT_EPSILON
  )
    return
  state.isSyncingDepositRatio = true
  try {
    state.depositAssetAmount = rounded
  } finally {
    state.isSyncingDepositRatio = false
  }
}

// Shared by both Max buttons below when ratio-lock is on: applies the same balanced
// scarcer-side split as the initial load (computeBalancedDepositSplit), in one BigNumber
// pass, so clicking Max on either side always lands on the SAME ratio-consistent pair of
// amounts regardless of which button was clicked (rather than maxing the clicked side and
// only clamping the other, which can leave the clicked side inconsistent with a clamped
// other side — and rather than round-tripping through the two sync functions twice, which
// floors twice and can undershoot the true balance by a fraction of a unit).
const applyBalancedMaxDeposit = (): boolean => {
  if (!state.lockDepositRatio || isSingleShape.value) return false
  const currencyPerAsset = currentCurrencyPerAsset()
  if (currencyPerAsset === null) return false
  if (!(state.balanceAsset > 0) || !(state.balanceCurrency > 0)) return false
  const currentAsset = AssetsService.getAsset(store.state.assetCode, store.state.env)
  const currentCurrency = AssetsService.getAsset(store.state.currencyCode, store.state.env)
  if (!currentAsset || !currentCurrency) return false
  const split = computeBalancedDepositSplit(
    state.balanceAsset,
    state.balanceCurrency,
    currencyPerAsset,
    currentAsset.decimals,
    currentCurrency.decimals
  )
  state.depositAssetAmount = split.assetAmount
  state.depositCurrencyAmount = split.currencyAmount
  return true
}

// Enforces depositRatioMode's one-sided cases unconditionally (not gated on
// state.lockDepositRatio — this isn't a convenience ratio, it's a hard constraint: when
// the selected range has no bin, full or straddling, on one side, there is nowhere
// on-chain to put that side's deposit). Watching the two deposit fields too (not just
// depositRatioMode) is what actually covers every way the unusable field could get a
// value — typed directly, left over from a previous selection, or set via its own Max
// button (applyBalancedMaxDeposit declines for a one-sided mode, and the fallback in
// setMaxDepositAssetAmount/CurrencyAmount below unconditionally maxes the clicked side,
// so watching only depositRatioMode would let a Max click on the disallowed side stick).
// This still converges (CLAUDE.md anti-freeze rule 3): each branch's own write changes
// the very field being checked to the value the check demands (0), so the next pass
// through this watcher takes neither branch and stops.
//
// Also resyncs the OTHER side when the mode transitions back from one-sided into a
// ratio-lockable one: the field that was just forced to 0 is stale relative to the lock,
// not merely "unset", so leaving it at 0 would silently break the "keep ratio locked"
// promise the checkbox makes until the user happened to retype something.
watch(
  () => [depositRatioMode.value, state.depositAssetAmount, state.depositCurrencyAmount] as const,
  ([mode], previous) => {
    if (!mode) return
    if (mode.kind === 'asset-only') {
      if (state.depositCurrencyAmount !== 0) state.depositCurrencyAmount = 0
      return
    }
    if (mode.kind === 'currency-only') {
      if (state.depositAssetAmount !== 0) state.depositAssetAmount = 0
      return
    }
    const previousMode = previous?.[0]
    if (
      state.lockDepositRatio &&
      (previousMode?.kind === 'asset-only' || previousMode?.kind === 'currency-only')
    ) {
      if (state.depositAssetAmount > 0) syncCurrencyFromAsset()
      else if (state.depositCurrencyAmount > 0) syncAssetFromCurrency()
    }
  },
  { immediate: true }
)

const setMaxDepositAssetAmount = () => {
  console.log(
    `setMaxDepositAssetAmount called: setting depositAssetAmount from ${state.depositAssetAmount} to ${state.balanceAsset}`
  )
  if (!applyBalancedMaxDeposit()) {
    state.depositAssetAmount = state.balanceAsset
  }
  console.log(`After setMax: state.depositAssetAmount = ${state.depositAssetAmount}`)
}
const setMaxDepositCurrencyAmount = () => {
  console.log(
    `setMaxDepositCurrencyAmount called: setting depositCurrencyAmount from ${state.depositCurrencyAmount} to ${state.balanceCurrency}`
  )
  if (!applyBalancedMaxDeposit()) {
    state.depositCurrencyAmount = state.balanceCurrency
  }
  console.log(`After setMax: state.depositCurrencyAmount = ${state.depositCurrencyAmount}`)
}

if (typeof window !== 'undefined' && window.Cypress) {
  window.__ADD_LIQUIDITY_DEBUG = {
    state,
    store,
    setSliderAndTick,
    setChartData,
    applyRouteBoundsIfReady,
    toScaledPrice,
    getSingleTargetPool,
    recalculateSingleDepositBounds,
    loadBalances,
    getRouteDebug: () => ({
      pending: pendingRouteRange,
      active: activeRouteRange,
      ticksCalculated: state.ticksCalculated
    }),
    forceRouteBounds: (low?: number, high?: number) => {
      activeRouteRange = {
        low: typeof low === 'number' ? low : activeRouteRange?.low,
        high: typeof high === 'number' ? high : activeRouteRange?.high
      }
      pendingRouteRange = { low, high }
      exactRouteRange = { low, high }
      widenedForRequest = null
      applyRouteBoundsIfReady('debug-force')
      void nextTick(() => applyRouteBoundsIfReady('debug-force'))
    }
  }
}
</script>
<template>
  <Card :class="props.class">
    <template #content>
      <h2>{{ t('components.addLiquidity.title') }}</h2>

      <div v-if="state.showPriceForm">
        <p>
          {{
            state.midPrice > 0
              ? t('components.addLiquidity.priceEditMessage')
              : t('components.addLiquidity.priceFormMessage')
          }}
        </p>

        <InputGroup class="my-2">
          <InputNumber
            v-model="state.midPriceDraft"
            :min="0"
            :step="0.001"
            :max-fraction-digits="12"
            show-buttons
            data-cy="mid-price-input"
          ></InputNumber>
          <SymbolAddon :text="pairLabel(store.state.pair)" />
          <Button @click="applyMidPriceClick" class="my-2" data-cy="mid-price-apply">{{
            t('components.addLiquidity.apply')
          }}</Button>
          <Button
            v-if="state.midPrice > 0"
            severity="secondary"
            class="my-2"
            @click="cancelMidPriceEdit"
            >{{ t('components.addLiquidity.cancel') }}</Button
          >
        </InputGroup>
      </div>
      <div v-else class="flex flex-wrap items-center gap-2 my-2" data-cy="mid-price-summary">
        <span>
          {{
            t('components.addLiquidity.currentPrice', {
              price: formatNumber(state.midPrice),
              asset: store.state.pair.asset.symbol,
              currency: store.state.pair.currency.symbol
            })
          }}
        </span>
        <span
          class="text-sm opacity-70"
          v-tooltip.top="t('components.addLiquidity.priceSourceHint')"
          data-cy="mid-price-source"
        >
          {{ t(`components.addLiquidity.priceSource.${state.midPriceSource}`) }}
        </span>
        <Button size="small" severity="secondary" @click="editMidPrice" data-cy="edit-mid-price">{{
          t('components.addLiquidity.changePrice')
        }}</Button>
      </div>
      <p>
        {{ t('components.addLiquidity.liquidityShapeDescription') }}
      </p>
      <!-- Narrow form column (phones, and the side column on tablets / laptops): the label sits above its options (full width) and the options share one row / a wrapping grid, so a
           localized label like "Normálne kroky" is never squeezed next to a caption. From @xl/form: label left, options right. -->
      <div
        class="flex flex-col @xl/form:flex-row @xl/form:items-center w-full my-2 gap-1 @xl/form:gap-2"
      >
        <div
          id="tick-size-label"
          class="@xl/form:w-1/4 shrink-0 text-sm"
          v-tooltip.top="t('tooltips.liquidity.precision')"
        >
          {{ t('components.addLiquidity.tickSize') }}:
        </div>
        <div
          class="grid grid-cols-3 gap-1 @xl/form:gap-2 w-full"
          role="group"
          aria-labelledby="tick-size-label"
        >
          <Button
            v-for="type in tickTypes"
            :key="type"
            class="min-w-0 flex flex-col @xl/form:flex-row items-center justify-center gap-0 @xl/form:gap-1 px-1! py-2! text-center leading-tight break-words"
            :data-cy="`tick-type-${type}`"
            :variant="currentTickType === type ? 'outlined' : 'link'"
            :aria-pressed="currentTickType === type"
            @click="selectTickType(type)"
          >
            <span class="text-sm">{{ tickTypeLabel(type) }}</span>
            <span class="text-xs opacity-70" :data-cy="`tick-type-count-${type}`"
              >({{ tickTypeCount(type) }})</span
            >
          </Button>
        </div>
      </div>
      <div
        class="flex flex-col @xl/form:flex-row @xl/form:items-center w-full my-2 gap-1 @xl/form:gap-2"
      >
        <div id="lp-fee-label" class="@xl/form:w-1/4 shrink-0 text-sm">
          {{ t('components.addLiquidity.lpFee') }}:
        </div>
        <div
          class="grid grid-cols-4 @xl/form:grid-cols-7 gap-1 @xl/form:gap-2 w-full"
          role="group"
          aria-labelledby="lp-fee-label"
        >
          <Button
            v-for="tier in lpFeeOptions"
            :key="tier.value.toString()"
            class="min-w-0 flex items-center justify-center px-1! py-2! text-sm whitespace-nowrap"
            :data-cy="`lp-fee-${tier.value}`"
            :variant="state.lpFee === tier.value ? 'outlined' : 'link'"
            :aria-pressed="state.lpFee === tier.value"
            @click="selectLpFee(tier.value)"
            v-tooltip.top="t(tier.tooltipKey)"
          >
            {{ tier.label }}
          </Button>
        </div>
      </div>
      <div
        v-if="
          state.e2eLocked || !state.showPriceForm || (state.showPriceForm && state.pricesApplied)
        "
      >
        <Button
          class="mr-2 mb-2"
          :severity="state.shape === 'focused' ? 'primary' : 'secondary'"
          @click="state.shape = 'focused'"
          v-tooltip.top="t('tooltips.liquidity.shapeFocused')"
        >
          {{ t('components.addLiquidity.shapes.focused') }}
        </Button>
        <Button
          class="mr-2 mb-2"
          :severity="state.shape === 'spread' ? 'primary' : 'secondary'"
          @click="state.shape = 'spread'"
          v-tooltip.top="t('tooltips.liquidity.shapeSpread')"
        >
          {{ t('components.addLiquidity.shapes.spread') }}
        </Button>
        <Button
          class="mr-2 mb-2"
          :severity="state.shape === 'equal' ? 'primary' : 'secondary'"
          @click="state.shape = 'equal'"
          v-tooltip.top="t('tooltips.liquidity.shapeEqual')"
        >
          {{ t('components.addLiquidity.shapes.equal') }}
        </Button>
        <Button
          class="mr-2 mb-2"
          :severity="state.shape === 'single' ? 'primary' : 'secondary'"
          @click="state.shape = 'single'"
          v-tooltip.top="t('tooltips.liquidity.shapeSingle')"
        >
          {{ t('components.addLiquidity.shapes.single') }}
        </Button>
        <Button
          class="mr-2 mb-2"
          :severity="state.shape === 'wall' ? 'primary' : 'secondary'"
          @click="state.shape = 'wall'"
          v-tooltip.top="t('tooltips.liquidity.shapeWall')"
        >
          {{ t('components.addLiquidity.shapes.wall') }}
        </Button>
        <p v-if="state.shape === 'focused'">
          {{ t('components.addLiquidity.descriptions.focused') }}
        </p>
        <p v-if="state.shape === 'spread'">
          {{ t('components.addLiquidity.descriptions.spread') }}
        </p>
        <p v-if="state.shape === 'equal'">
          {{ t('components.addLiquidity.descriptions.equal') }}
        </p>
        <p v-if="state.shape === 'single'">
          {{ t('components.addLiquidity.descriptions.single') }}
        </p>
        <p v-if="state.shape === 'wall'">
          {{ t('components.addLiquidity.descriptions.wall') }}
        </p>
        <!-- <h3>Trading fee</h3>
        <p>
          You can set the trading fee ranging from 0% to 10% with precision on 6 decimal places.
          This trading fee is the liquidity provider income. It is compounded automatically in each
          trading bin. It is recommended to use the common trading fees so that you will aggragate
          your liquidity with other LPs. Trading fee set in here is the base from which the trader's
          fee is calculated according to his engagement level. New traders will pay to you 2x of the
          base fee, while gaining the trading experience reduces the trading fee to the base level.
        </p>
        <InputGroup>
          <InputNumber
            v-model="state.fee"
            :min="0"
            :max="10"
            :step="0.1"
            :max-fraction-digits="6"
            show-buttons
          ></InputNumber>
          <InputGroupAddon>%</InputGroupAddon>
        </InputGroup> -->
        <!-- Hoisted out of the state.shape === 'wall' / v-else split below (and out
             of that split's OWN v-if/v-else, not just the inner v-show wrapper this
             <Chart> used to have) so switching shape never unmounts it. See the
             ROOT CAUSE comment on chartDataStable above: that split toggling
             (which happens on nearly every click while a price-range route pin is
             active — see the route-pin state machine in copilot-instructions.md)
             used to tear down and rebuild this whole subtree, including the
             <Chart>, within well under 100ms — fast enough to race PrimeVue's
             async chart.js construction and crash it (regression:
             playwright/liquidity-chart-click.spec.ts). v-show here (not v-if)
             keeps the component instance alive across every shape change; only
             its CSS visibility follows the shape, matching the ORIGINAL
             visibility rule (shown for every shape except 'wall'/'single', which
             have their own dedicated, chart-less controls below). -->
        <div v-show="state.shape !== 'wall' && state.shape !== 'single'">
          <h3>{{ t('components.addLiquidity.prices') }}</h3>
          <Chart type="bar" :data="chartDataStable" :options="chartOptionsStable" :height="50" />
        </div>
        <div v-if="state.shape === 'wall'">
          <h3>{{ t('components.addLiquidity.priceWall') }}</h3>
          <Slider
            v-model="state.prices[0]"
            class="w-full my-2"
            :step="1"
            :min="0"
            :max="state.sliderMax"
            @change="releaseRoutePriceRange"
          />
          <InputGroup>
            <InputNumber
              v-model="state.minPriceTrade"
              :min="0"
              :max-fraction-digits="state.priceDecimalsLow"
              :step="state.tickLow"
              show-buttons
              @input="releaseRoutePriceRange"
            ></InputNumber>
            <SymbolAddon :text="pairLabel(store.state.pair)" />
          </InputGroup>

          <!-- Laid out by ManageLiquidity's `@container/form`: the `@xl/form:*` variants size the field grids by the room that column has.
               Mounted anywhere else the fields simply stay single-column (the safe fallback). -->
          <div class="grid grid-cols-1 @xl/form:grid-cols-2 gap-2">
            <div class="col">
              <label for="depositAssetAmount">
                {{
                  t('components.addLiquidity.depositAsset', { asset: store.state.pair.asset.name })
                }}
              </label>
              <InputGroup>
                <InputNumber
                  inputId="depositAssetAmount"
                  v-model="state.depositAssetAmount"
                  :min="0"
                  :max="assetBalanceReady ? state.balanceAsset : undefined"
                  :max-fraction-digits="store.state.pair.asset.decimals"
                  :step="1"
                  show-buttons
                  v-tooltip.top="t('tooltips.liquidity.depositAmount')"
                  @input="(e) => syncCurrencyFromAsset(typeof e.value === 'number' ? e.value : 0)"
                ></InputNumber>
                <SymbolAddon :text="store.state.pair.asset.symbol" />
                <InputGroupAddon>
                  <Button
                    @click="setMaxDepositAssetAmount"
                    :disabled="isAssetAtMax"
                    v-tooltip.top="t('tooltips.liquidity.maxButton')"
                    >{{ t('components.addLiquidity.max') }}</Button
                  >
                </InputGroupAddon>
              </InputGroup>
              <Slider
                v-model="state.depositAssetAmount"
                class="w-full mt-2"
                :min="0"
                :max="state.balanceAsset"
                :step="state.balanceAsset > 0 ? state.balanceAsset / 1000 : 1"
                @update:model-value="() => syncCurrencyFromAsset()"
              />
            </div>
            <div class="col">
              <label for="depositCurrencyAmount">
                {{
                  t('components.addLiquidity.depositCurrency', {
                    currency: store.state.pair.currency.name
                  })
                }}
              </label>
              <InputGroup>
                <InputNumber
                  inputId="depositCurrencyAmount"
                  v-model="state.depositCurrencyAmount"
                  :min="0"
                  :max="currencyBalanceReady ? state.balanceCurrency : undefined"
                  :step="1"
                  :max-fraction-digits="store.state.pair.currency.decimals"
                  show-buttons
                  @input="(e) => syncAssetFromCurrency(typeof e.value === 'number' ? e.value : 0)"
                ></InputNumber>
                <SymbolAddon :text="store.state.pair.currency.symbol" />
                <InputGroupAddon>
                  <Button @click="setMaxDepositCurrencyAmount" :disabled="isCurrencyAtMax">{{
                    t('components.addLiquidity.max')
                  }}</Button>
                </InputGroupAddon>
              </InputGroup>
              <Slider
                v-model="state.depositCurrencyAmount"
                class="w-full mt-2"
                :min="0"
                :max="state.balanceCurrency"
                :step="state.balanceCurrency > 0 ? state.balanceCurrency / 1000 : 1"
                @update:model-value="() => syncAssetFromCurrency()"
              />
            </div>
            <div class="@xl/form:col-span-2 flex items-center justify-center gap-2 mt-1">
              <Checkbox
                inputId="lockDepositRatioWall"
                v-model="state.lockDepositRatio"
                binary
                v-tooltip.top="t('tooltips.liquidity.lockDepositRatio')"
              />
              <label for="lockDepositRatioWall" class="text-sm">
                {{ t('components.addLiquidity.lockDepositRatio') }}
              </label>
            </div>
          </div>

          <Message
            v-if="depositAllocationWarning"
            severity="warn"
            :closable="false"
            class="my-2"
            data-cy="deposit-allocation-warning"
          >
            {{ depositAllocationWarning }}
          </Message>
          <AuthenticateButton
            v-if="!authStore.isAuthenticated"
            :label="t('components.addLiquidity.authenticate')"
            data-cy="add-liquidity-authenticate"
          />
          <Button v-else @click="addLiquidityClick" class="my-2" data-cy="add-liquidity-submit">{{
            t('components.addLiquidity.addLiquidity')
          }}</Button>
        </div>

        <div v-else>
          <div class="mx-5 my-2">
            <Slider
              v-model="state.prices"
              range
              class="w-full"
              :step="1"
              :min="0"
              :max="state.sliderMax"
              @change="releaseRoutePriceRange"
            />
          </div>
          <div class="grid grid-cols-1 @xl/form:grid-cols-2 gap-2">
            <div class="col">
              <label for="lowPrice"> {{ t('components.addLiquidity.lowPrice') }} </label>
              <InputGroup data-cy="low-price-group" class="low-price-group">
                <InputNumber
                  inputId="lowPrice"
                  v-model="state.minPriceTrade"
                  :min="0"
                  :max="state.maxPriceTrade"
                  :max-fraction-digits="state.priceDecimalsLow"
                  :step="state.tickLow"
                  show-buttons
                  v-tooltip.top="t('tooltips.liquidity.priceRange')"
                  @input="releaseRoutePriceRange"
                ></InputNumber>
                <SymbolAddon :text="pairLabel(store.state.pair)" />
              </InputGroup>
            </div>
            <div class="col">
              <label for="highPrice"> {{ t('components.addLiquidity.highPrice') }} </label>
              <InputGroup data-cy="high-price-group" class="high-price-group">
                <InputNumber
                  inputId="highPrice"
                  v-model="state.maxPriceTrade"
                  :min="0"
                  :max-fraction-digits="state.priceDecimalsHigh"
                  :step="state.tickHigh"
                  show-buttons
                  v-tooltip.top="t('tooltips.liquidity.priceRange')"
                  @input="releaseRoutePriceRange"
                ></InputNumber>
                <SymbolAddon :text="pairLabel(store.state.pair)" />
              </InputGroup>
            </div>
          </div>

          <div class="grid grid-cols-1 @xl/form:grid-cols-2 gap-2">
            <div class="col">
              <label for="depositAssetAmount">
                {{
                  t('components.addLiquidity.depositAsset', { asset: store.state.pair.asset.name })
                }}
              </label>
              <InputGroup>
                <InputNumber
                  inputId="depositAssetAmount"
                  v-model="state.depositAssetAmount"
                  :min="0"
                  :max="assetBalanceReady ? state.balanceAsset : undefined"
                  :max-fraction-digits="store.state.pair.asset.decimals"
                  :step="1"
                  show-buttons
                  v-tooltip.top="t('tooltips.liquidity.depositAmount')"
                  @input="(e) => syncCurrencyFromAsset(typeof e.value === 'number' ? e.value : 0)"
                ></InputNumber>
                <SymbolAddon :text="store.state.pair.asset.symbol" />
                <InputGroupAddon>
                  <Button
                    @click="setMaxDepositAssetAmount"
                    :disabled="isAssetAtMax"
                    v-tooltip.top="t('tooltips.liquidity.maxButton')"
                    >{{ t('components.addLiquidity.max') }}</Button
                  >
                </InputGroupAddon>
              </InputGroup>
              <Slider
                v-model="state.depositAssetAmount"
                class="w-full mt-2"
                :min="0"
                :max="state.balanceAsset"
                :step="state.balanceAsset > 0 ? state.balanceAsset / 1000 : 1"
                @update:model-value="() => syncCurrencyFromAsset()"
              />
            </div>
            <div class="col">
              <label for="depositCurrencyAmount">
                {{
                  t('components.addLiquidity.depositCurrency', {
                    currency: store.state.pair.currency.name
                  })
                }}
              </label>
              <InputGroup>
                <InputNumber
                  inputId="depositCurrencyAmount"
                  v-model="state.depositCurrencyAmount"
                  :min="0"
                  :max="currencyBalanceReady ? state.balanceCurrency : undefined"
                  :step="1"
                  :max-fraction-digits="store.state.pair.currency.decimals"
                  show-buttons
                  v-tooltip.top="t('tooltips.liquidity.depositAmount')"
                  @input="(e) => syncAssetFromCurrency(typeof e.value === 'number' ? e.value : 0)"
                ></InputNumber>
                <SymbolAddon :text="store.state.pair.currency.symbol" />
                <InputGroupAddon>
                  <Button
                    @click="setMaxDepositCurrencyAmount"
                    :disabled="isCurrencyAtMax"
                    v-tooltip.top="t('tooltips.liquidity.maxButton')"
                    >{{ t('components.addLiquidity.max') }}</Button
                  >
                </InputGroupAddon>
              </InputGroup>
              <Slider
                v-model="state.depositCurrencyAmount"
                class="w-full mt-2"
                :min="0"
                :max="state.balanceCurrency"
                :step="state.balanceCurrency > 0 ? state.balanceCurrency / 1000 : 1"
                @update:model-value="() => syncAssetFromCurrency()"
              />
            </div>
            <div class="@xl/form:col-span-2 flex items-center justify-center gap-2 mt-1">
              <Checkbox
                inputId="lockDepositRatio"
                v-model="state.lockDepositRatio"
                binary
                :disabled="isDepositRatioLockDisabled"
                v-tooltip.top="t(lockDepositRatioTooltipKey)"
              />
              <label
                for="lockDepositRatio"
                class="text-sm"
                :class="{ 'opacity-50': isDepositRatioLockDisabled }"
              >
                {{ t(lockDepositRatioLabelKey) }}
              </label>
            </div>
          </div>

          <div v-if="isSingleShape" class="mt-3">
            <label for="singleDepositSlider" class="block text-sm font-medium">
              {{
                t('components.addLiquidity.singlePortionLabel', {
                  percent: state.singleDepositPercent.toFixed(0)
                })
              }}
            </label>
            <Slider
              id="singleDepositSlider"
              v-model="state.singleDepositPercent"
              :min="0"
              :max="100"
              :step="1"
              :disabled="!state.singleSliderEnabled"
              class="w-full mt-2"
              v-tooltip.top="t('tooltips.liquidity.singlePortion')"
            />
            <div class="flex justify-between text-xs opacity-70 mt-1">
              <span>0%</span>
              <span>100%</span>
            </div>
            <p class="text-xs opacity-70 mt-2">
              <template v-if="state.singleSliderEnabled">
                {{
                  t('components.addLiquidity.singlePortionHint', {
                    assetAmount: formatNumber(state.singleMaxDepositAsset ?? 0),
                    assetSymbol: store.state.pair.asset.symbol,
                    currencyAmount: formatNumber(state.singleMaxDepositCurrency ?? 0),
                    currencySymbol: store.state.pair.currency.symbol
                  })
                }}
              </template>
              <template v-else>
                {{ t('components.addLiquidity.singlePortionUnavailable') }}
              </template>
            </p>
          </div>
          <Message
            v-if="depositAllocationWarning"
            severity="warn"
            :closable="false"
            class="my-2"
            data-cy="deposit-allocation-warning"
          >
            {{ depositAllocationWarning }}
          </Message>
          <AuthenticateButton
            v-if="!authStore.isAuthenticated"
            :label="t('components.addLiquidity.authenticate')"
            data-cy="add-liquidity-authenticate"
          />
          <Button v-else @click="addLiquidityClick" class="my-2" data-cy="add-liquidity-submit">{{
            t('components.addLiquidity.addLiquidity')
          }}</Button>
        </div>
      </div>
    </template>
  </Card>
  <AddLiquidityConfirm
    v-model="review.visible"
    :summary="review.summary"
    :submitting="review.submitting"
    @confirm="onReviewConfirm"
    @cancel="onReviewCancel"
  />
</template>
<style></style>
