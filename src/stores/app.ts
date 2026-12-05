import { AlgorandClient } from '@algorandfoundation/algokit-utils'
import { shallowReactive, watch } from 'vue'
import { defineStore } from 'pinia'
import { usePrimeVue } from 'primevue/config'
import type { IAsset } from '@/interface/IAsset'
import { useAVMAuthentication } from 'algorand-authentication-component-vue'
import { AssetsService } from '@/service/AssetsService'
import type { ISide } from '@/interface/ISide'
import {
  BiatecClammPoolClient,
  BiatecConfigProviderClient,
  BiatecIdentityProviderClient,
  BiatecPoolProviderClient,
  type FullConfig
} from 'biatec-concentrated-liquidity-amm'
import { useRoute } from 'vue-router'
import { signalrService } from '@/service/signalrService'
import { isSelfPair, setPairIfChanged, type StorePair } from '@/scripts/state/setPairIfChanged'
import {
  DEFAULT_CHART_PROVIDER,
  readStoredChartProvider,
  writeStoredChartProvider,
  type ChartProvider
} from '@/scripts/chart/chartUrl'

const { authStore } = useAVMAuthentication()
interface Network2Pool {
  [key: string]: FullConfig[]
}

const DEFAULT_LAST_ROUND_OFFSET = 100

export interface IState {
  currencySymbol: string
  currencyName: string
  currencyCode: string
  assetName: string
  assetCode: string

  pair: {
    invert: boolean
    currency: IAsset
    asset: IAsset
  }

  env: 'mainnet-v1.0' | 'voimain-v1.0' | 'testnet-v1.0' | 'dockernet-v1'
  envName: string

  // order
  price: number
  quantity: number
  side: number // 0 - buy, 1 - sell

  refreshAccountBalance: boolean
  // auth
  // Surfaces PublicLayout's sign-in wall on demand (see AuthenticateButton.vue and the
  // "Authenticate" CTAs it replaces). router/index.ts's afterEach guard clears this on
  // every real path change, so if a CTA also navigates (like PageHeader.vue's login
  // button), it must await that navigation and only set this true afterward - setting
  // it before, or after an un-awaited/fire-and-forget router.push, races that guard and
  // the wall never appears. A CTA that doesn't navigate can just set this directly.
  forceAuth: boolean

  algodHost: string
  algodPort: number
  algodToken: string

  indexerHost: string
  indexerPort: number
  indexerToken: string

  slippage: number
  // When false, swaps are submitted without slippage protection (minimum to receive = 0)
  slippageProtection: boolean

  // Trader page chart preference (scripts/chart/chartUrl.ts). Persisted in localStorage
  // under biatecdex.chartProvider; AsaChart falls back to the other provider when the
  // network has no chart from this one.
  chartProvider: ChartProvider

  // Numeric tick precision shared between the pool liquidity depth chart and the
  // add-liquidity panel (see tickTypeForPrecision in biatec-concentrated-liquidity-amm).
  // null until either panel picks one.
  liquidityTickPrecision: number | null

  // The pair (`${env}:${assetCode}:${currencyCode}`) liquidityTickPrecision was
  // resolved/chosen for — lets AddLiquidity.vue tell "re-resolving the SAME pair"
  // (stored precision should win) apart from "a genuinely different pair" (the
  // pair's own highest-liquidity default should win instead), across BOTH a route
  // change AND a component remount (AddLiquidity is conditionally re-rendered by
  // ManageLiquidity.vue's route-name v-if/v-else chain, e.g. switching to the
  // remove-liquidity/pool-swap tab and back — a purely component-local variable
  // would reset to null on that remount even though liquidityTickPrecision itself,
  // being store state, survives it, wrongly discarding a still-valid stored choice).
  // See src/scripts/state/resolvePrecisionChoice.ts.
  liquidityTickPrecisionPairKey: string | null

  // Base LP fee tier (scaled by 1e9, e.g. 1_000_000n = 0.1 %) chosen for the liquidity
  // page. Mirrors the `lpFee` route param (see composables/useLiquiditySettingsRoute.ts)
  // so every panel - Add Liquidity's fee buttons, the pools table highlight - shows the
  // same tier. null until the route or Add Liquidity sets one.
  liquidityLpFee: bigint | null

  // Price range shared between the pool liquidity depth chart and the add-liquidity
  // panel: the chart writes it on drag-select, the add-liquidity panel writes it
  // whenever its own price range settles (slider/typed inputs/pool load), and each
  // reads the other's writes to stay visually in sync. null until either panel sets one.
  liquidityPriceRange: { min: number; max: number } | null
  // True while Add Liquidity is in the 'single' shape: it funds ONE pool spanning the whole
  // range instead of one pool per grid bin (read by the Liquidity pools highlight).
  liquiditySingleRange: boolean

  // Add Liquidity's current grid window, published so the pool liquidity depth chart
  // can anchor its tick walk at the EXACT visibleFrom/visibleTo Add Liquidity's own
  // grid used (state.minPrice/state.maxPrice at the time its distribution was built).
  // The raw tick grid is anchor-sensitive (each boundary chains from the previous
  // one), and Add Liquidity does not re-derive its window on every midPrice move (it
  // latches via ticksCalculated) — so re-deriving the window from midPrice on the
  // chart side drifts whenever the mid price updates after the form latched. Sharing
  // the exact values is the only construction that cannot diverge. One object so the
  // values can never tear.
  liquidityGridWindow: { visibleFrom: number; visibleTo: number; midPrice: number } | null

  // TVL-weighted current price of the pair derived from the existing pools, published
  // by the pool liquidity depth chart. Used by the add-liquidity panel as the mid
  // price fallback when the on-chain pool provider has no price for the pair (common
  // on testnet), instead of asking the user to type one manually. null when unknown.
  liquidityReferencePrice: number | null

  theme: string
  currentTheme: string

  bids: ISide
  offers: ISide

  clientPP: BiatecPoolProviderClient | undefined
  clientIdentity: BiatecIdentityProviderClient | undefined
  clientAMMPool: BiatecClammPoolClient | undefined
  clientConfig: BiatecConfigProviderClient | undefined

  pools: Network2Pool

  refreshMyLiquidity: boolean
  refreshPoolsLiquidity: boolean

  algorand: AlgorandClient
  reloadAccount(): Promise<void>
  lastRoundOffset: number
}
const reloadAccount = async (): Promise<void> => {
  console.log('reload account base')
}
const defaultState: IState = {
  // Match the default pair below (asset EUR, currency USD): setChain now keeps codes that
  // exist on the network, so inverted defaults would stay out of step with the pair.
  currencySymbol: '$',
  currencyName: 'USD',
  currencyCode: 'USD',
  assetCode: 'EUR',
  assetName: 'EUR',

  price: 0,
  quantity: 0,
  side: 0,
  refreshAccountBalance: false,

  pair: {
    invert: false,
    currency: AssetsService.getAsset('USD') as IAsset,
    asset: AssetsService.getAsset('EUR') as IAsset
  },
  forceAuth: false,

  algodHost: 'https://algorand-algod-public.de-4.biatec.io',
  algodPort: 443,
  algodToken: '',

  indexerHost: 'https://mainnet-idx.4160.nodely.dev',
  indexerPort: 443,
  indexerToken: '',

  slippage: 50,
  slippageProtection: true,
  chartProvider: DEFAULT_CHART_PROVIDER,

  liquidityTickPrecision: null,
  liquidityTickPrecisionPairKey: null,
  liquidityLpFee: null,
  liquidityPriceRange: null,
  liquiditySingleRange: false,
  liquidityGridWindow: null,
  liquidityReferencePrice: null,

  env: 'mainnet-v1.0',
  envName: 'Algorand Mainnet',
  theme: 'lara-dark-teal',
  currentTheme: '_empty',
  bids: [],
  offers: [],

  reloadAccount: reloadAccount,

  clientPP: undefined,
  clientIdentity: undefined,
  clientAMMPool: undefined,
  clientConfig: undefined,

  refreshMyLiquidity: false,
  refreshPoolsLiquidity: false,

  pools: {},

  algorand: AlgorandClient.fromConfig({
    algodConfig: {
      server: 'https://algorand-algod-public.de-4.biatec.io',
      port: 443,
      token: ''
    },
    indexerConfig: {
      server: 'https://mainnet-idx.4160.nodely.dev',
      port: 443,
      token: ''
    }
  }),
  lastRoundOffset: DEFAULT_LAST_ROUND_OFFSET
}
/** defaultState with its nested pair, arrays and plain objects copied (never shared with live state). */
const freshDefaults = (): IState => ({
  ...defaultState,
  pair: { ...defaultState.pair },
  // ISide is an index signature; the defaults are arrays, copied as arrays.
  bids: Object.assign([], defaultState.bids),
  offers: Object.assign([], defaultState.offers),
  // filled in place per network
  pools: { ...defaultState.pools }
})

export const useAppStore = defineStore('app', () => {
  usePrimeVue()
  // Inside the store setup (Pinia runs it in the app's injection context), not at module
  // scope: there useRoute() had no app to inject from and returned undefined, so setChain
  // never saw the route's pair (#110).
  const route = useRoute()
  // main.ts installs the router before anything reads the store; a store created earlier
  // would never see a route, so a deep link's pair would silently be lost.
  if (!route) console.warn('app store created before the router: setChain cannot read the route')
  let lastTheme = localStorage.getItem('lastTheme')
  if (!lastTheme) lastTheme = 'lara-dark-teal'
  // Nested defaults copied: components mutate pair / arrays in place, which must never
  // reach defaultState (resetConfiguration restores from it).
  const initState = freshDefaults()
  initState.theme = lastTheme
  console.log('initState.currentTheme:', initState.currentTheme, initState.theme)
  if (initState.currentTheme != initState.theme) {
    console.log('setting theme:', initState.theme)
    console.log(`setting theme from ${initState.currentTheme} to ${initState.theme}`)
    // PrimeVue.changeTheme(initState.currentTheme, initState.theme, 'theme-link')
    // PrimeVue.changeTheme(initState.currentTheme, initState.theme, 'theme-link-custom')
    initState.currentTheme = initState.theme
  }

  initState.chartProvider = readStoredChartProvider()

  const state = shallowReactive(initState as IState)

  watch(
    state,
    async (newState, oldState) => {
      console.log('state update', oldState, newState)
      // localStorage.setItem(
      //   'state',
      //   JSON.stringify(newState, (_, value) =>
      //     typeof value === 'bigint' ? `${value.toString()}n` : value
      //   )
      // )

      if (state.currentTheme != state.theme) {
        console.log(`setting theme from ${state.currentTheme} to ${state.theme}`)
        // PrimeVue.changeTheme(state.currentTheme, state.theme, 'theme-link')
        // PrimeVue.changeTheme(state.currentTheme, state.theme, 'theme-link-custom')
        state.currentTheme = state.theme
      }
    },
    { deep: true }
  )

  // The network whose default node was last applied: setChain is also called for the
  // network already active (App.vue, on every sign-in / sign-out), and that must keep a node
  // the user set in Settings (#110). Defaults apply only when the network changes.
  let nodeConfiguredFor: string | null = null
  // One watcher for the store's lifetime (it used to be added again on every setChain).
  watch(
    () => state.lastRoundOffset,
    () => {
      state.algorand?.setDefaultValidityWindow(state.lastRoundOffset)
    }
  )
  /**
   * `node`: an algod to use instead of the network default (Settings' presets) - applied
   * before the AlgorandClient and the Biatec clients are built, so they use it too.
   */
  const setChain = (
    chain: 'mainnet-v1.0' | 'voimain-v1.0' | 'testnet-v1.0' | 'dockernet-v1',
    node?: { host: string; port: number; token: string }
  ) => {
    console.log('setChain', chain)
    // (state.env too: a network changed behind setChain's back)
    const networkChanged = state.env !== chain
    const applyNodeDefaults = nodeConfiguredFor !== chain || networkChanged
    nodeConfiguredFor = chain
    state.env = chain
    // Re-point the live trade-data hub connection (see tradeApi.ts/signalrService.ts for the
    // per-network AVMTradeReporter deployments this switches between).
    void signalrService.setNetwork(chain)
    // Test hook: expose the active network so E2E tests can await network switches.
    if (typeof window !== 'undefined') window.__BIATEC_ENV = chain
    switch (applyNodeDefaults ? chain : null) {
      case 'mainnet-v1.0':
        state.envName = 'Algorand'
        state.algodHost = 'https://algorand-algod-public.de-4.biatec.io'
        state.algodPort = 443
        state.algodToken = ''
        state.indexerHost = 'https://mainnet-idx.4160.nodely.dev'
        state.indexerPort = 443
        state.indexerToken = ''
        break
      case 'voimain-v1.0':
        state.envName = 'VOI'
        state.algodHost = 'https://mainnet-api.voi.nodely.dev'
        state.algodPort = 443
        state.algodToken = ''
        state.indexerHost = 'https://mainnet-idx.voi.nodely.dev'
        state.indexerPort = 443
        state.indexerToken = ''
        break
      case 'testnet-v1.0':
        state.envName = 'Algorand Testnet'
        state.algodHost = 'https://testnet-api.4160.nodely.dev'
        state.algodPort = 443
        state.algodToken = ''
        state.indexerHost = 'https://testnet-idx.4160.nodely.dev'
        state.indexerPort = 443
        state.indexerToken = ''
        break
      // Localnet must get its own algod too: leaving the previous network's node in place
      // sent every on-chain call of a Localnet session to another chain (#110).
      case 'dockernet-v1':
        state.envName = 'Sandbox'
        state.algodHost = 'http://localhost'
        state.algodPort = 4001
        state.algodToken = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
        state.indexerHost = 'http://localhost'
        state.indexerPort = 8980
        state.indexerToken = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
        break
    }
    if (node) {
      state.algodHost = node.host
      state.algodPort = node.port
      state.algodToken = node.token
    }
    state.algorand = AlgorandClient.fromConfig({
      algodConfig: {
        server: state.algodHost,
        port: state.algodPort,
        token: state.algodToken
      },
      indexerConfig: {
        server: state.indexerHost,
        port: state.indexerPort,
        token: state.indexerToken
      }
    })
    state.algorand.setDefaultValidityWindow(state.lastRoundOffset)
    // testnet Config/Identity/PP  741107917n 741107914n 741107916n
    //Config/Identity/PP 21180n 21178n 21179n

    let account = authStore.account
    if (!account) account = 'TESTNTTTJDHIF5PJZUBTTDYYSKLCLM6KXCTWIOOTZJX5HO7263DPPMM2SU' // dummy address with balance on every network
    if (chain === 'dockernet-v1') {
      // No Biatec deployment is configured for Localnet (the case below is commented out):
      // without this the previous network's clients - its app ids on its node - stayed in
      // place and every contract call of a Localnet session went to that chain (#110).
      state.clientConfig = undefined
      state.clientIdentity = undefined
      state.clientPP = undefined
    }
    if (account) {
      switch (chain) {
        case 'mainnet-v1.0':
          //Config/Identity/PP 3074197827n 3074197744n 3074197785n
          state.envName = 'Algorand'
          state.clientConfig = new BiatecConfigProviderClient({
            algorand: state.algorand,
            appId: 3074197827n,
            defaultSender: account
          })
          state.clientIdentity = new BiatecIdentityProviderClient({
            algorand: state.algorand,
            appId: 3074197744n,
            defaultSender: account
          })
          state.clientPP = new BiatecPoolProviderClient({
            algorand: state.algorand,
            appId: 3074197785n,
            defaultSender: account
          })
          break
        case 'voimain-v1.0':
          //Config/Identity/PP 40133596n 40133594n 40133595n
          state.envName = 'VOI'
          state.clientConfig = new BiatecConfigProviderClient({
            algorand: state.algorand,
            appId: 40133596n,
            defaultSender: account
          })
          state.clientIdentity = new BiatecIdentityProviderClient({
            algorand: state.algorand,
            appId: 40133594n,
            defaultSender: account
          })
          state.clientPP = new BiatecPoolProviderClient({
            algorand: state.algorand,
            appId: 40133595n,
            defaultSender: account
          })
          break
        case 'testnet-v1.0':
          //Config/Identity/PP 741107917n 741107914n 741107916n
          state.envName = 'Algorand Testnet'
          state.clientConfig = new BiatecConfigProviderClient({
            algorand: state.algorand,
            appId: 741107917n,
            defaultSender: account
          })
          state.clientIdentity = new BiatecIdentityProviderClient({
            algorand: state.algorand,
            appId: 741107914n,
            defaultSender: account
          })
          state.clientPP = new BiatecPoolProviderClient({
            algorand: state.algorand,
            appId: 741107916n,
            defaultSender: account
          })
          break
        // case 'dockernet-v1':
        //   state.clientConfig = new BiatecConfigProviderClient({
        //     algorand: state.algorand,
        //     appId: 21180n,
        //     defaultSender: authStore.account
        //   })
        //   state.clientIdentity = new BiatecIdentityProviderClient({
        //     algorand: state.algorand,
        //     appId: 21178n,
        //     defaultSender: authStore.account
        //   })
        //   state.clientPP = new BiatecPoolProviderClient({
        //     algorand: state.algorand,
        //     appId: 21179n,
        //     defaultSender: authStore.account
        //   })
        //   console.log('dockernet-v1 clientPP', state.clientPP, state.clientConfig)
        //   break
      }
    } else {
      console.log('authStore.account not found')
    }
    // An asa<id> code names an asset of the network it was picked on: after a network
    // switch the same id is an unrelated asset here (kept codes below).
    const isIdCode = (code: string) => /^asa-?\d+$/i.test(code.trim())
    const keptCodeUsable = (code: string) => !(networkChanged && isIdCode(code))
    // The route's codes count only for a route OF this chain (a deep link that useRouteParams
    // applies with setChain(route network)), or one without a network: a route of another
    // network is the old page during a switch, its codes naming other assets here. Resolved
    // like useRouteParams does (asa-<id> slugs, case, aliases), never another chain's entry.
    const routeParamsNetwork = route?.params?.network
    const routeUsable = !routeParamsNetwork || routeParamsNetwork === chain
    const onChainAsset = (code: string): IAsset | undefined => {
      const found = AssetsService.getAsset(code, chain)
      return found && found.network === chain ? found : undefined
    }
    const routeSide = (raw: string | string[] | undefined): IAsset | undefined =>
      routeUsable && typeof raw === 'string' && raw !== '' ? onChainAsset(raw) : undefined
    let routeAsset = routeSide(route?.params?.assetCode)
    let routeCurrency = routeSide(route?.params?.currencyCode)
    // An alias and the code it names (USDC/USD) are one asset: such a route names no pair.
    if (isSelfPair(routeAsset, routeCurrency)) {
      routeAsset = undefined
      routeCurrency = undefined
    }
    // A route of this chain naming a side not registered yet (useRouteParams resolves it via
    // a placeholder): the pair already selected on this chain stays as it is - a kept code
    // or a default in its place would move the pair away from the link, for the route to
    // move it back (#110).
    const rawCode = (raw: string | string[] | undefined) => typeof raw === 'string' && raw !== ''
    const routeSidePending =
      routeUsable &&
      ((rawCode(route?.params?.assetCode) && !routeAsset) ||
        (rawCode(route?.params?.currencyCode) && !routeCurrency))
    if (
      routeSidePending &&
      !networkChanged &&
      state.pair?.asset?.network === chain &&
      state.pair?.currency?.network === chain &&
      state.pair.asset.code === state.assetCode &&
      state.pair.currency.code === state.currencyCode
    ) {
      console.log('route side not registered yet, keeping the pair of this chain')
      return
    }
    // The pair has to be rebuilt (another chain's): from kept codes or the network's defaults,
    // never from half the route - its one side with a kept or default other side is a pair
    // the link never named, and every pair loader would run for it until useRouteParams
    // registers the other side and writes the real pair.
    if (routeSidePending) {
      routeAsset = undefined
      routeCurrency = undefined
    }
    // Codes that exist on this network are kept: setChain also runs for the network already
    // active (presets, App.vue on every sign-in), and must not move the selected pair (#110).
    // An asa<id> code is not kept across a network switch (an unrelated asset there).
    const kept = (code: string) => (keptCodeUsable(code) ? onChainAsset(code) : undefined)
    let asset = routeAsset ?? kept(state.assetCode)
    let currency = routeCurrency ?? kept(state.currencyCode)
    // Never one asset on both sides (setPairIfChanged refuses it, and the codes would then
    // disagree with the pair): a side taken from the route wins over a kept one.
    if (isSelfPair(asset, currency)) {
      if (routeCurrency && !routeAsset) asset = undefined
      else currency = undefined
    }
    if (!asset) {
      console.log('asset not found, setting default asset')
      asset = AssetsService.getAssets().find((n) => n.network == chain && !isSelfPair(n, currency))
    }
    if (!currency) {
      console.log('currency not found, setting default currency')
      currency = AssetsService.getCurrencies().find(
        (n) => n.network == chain && !isSelfPair(asset, n)
      )
    }
    // Codes and pair from the same two sides: the route's in its own (canonical) order.
    if (asset) {
      state.assetCode = asset.code
      state.assetName = asset.name
    }
    if (currency) {
      state.currencyCode = currency.code
      state.currencyName = currency.name
      state.currencySymbol = currency.symbol
    }
    // The route's pair only when BOTH its sides resolved; a side not registered yet is left
    // to useRouteParams (a pair of another network is still replaced below: the store never
    // keeps another chain's pair).
    if (asset && currency && routeAsset && routeCurrency) {
      // Anti-freeze rule 2: through setPairIfChanged, both sides in ONE write.
      setPairIfChanged(state, { ...state.pair, asset, currency })
    }
    // A pair of another network (e.g. after a Settings preset - no route param re-applies it)
    // is rebuilt from the codes; a pair of this network is left to the route (useRouteParams).
    const pairOnChain = (a?: IAsset) => !!a && a.network === chain
    // ...as is a pair whose sides disagree with the codes (a write refused as a self-pair).
    const pairMatchesCodes =
      state.pair?.asset?.code === state.assetCode &&
      state.pair?.currency?.code === state.currencyCode
    if (
      !pairOnChain(state.pair?.asset) ||
      !pairOnChain(state.pair?.currency) ||
      !pairMatchesCodes
    ) {
      const pair = AssetsService.selectPrimaryAsset(state.assetCode, state.currencyCode, chain)
      if (pair?.asset && pair.currency) {
        setPairIfChanged(state, pair as StorePair)
        // The canonical order may swap the sides: the codes follow the pair.
        state.assetCode = pair.asset.code
        state.assetName = pair.asset.name
        state.currencyCode = pair.currency.code
        state.currencyName = pair.currency.name
        state.currencySymbol = pair.currency.symbol
      }
    }
    console.log('state', state)
  }

  setChain('mainnet-v1.0')

  /** The next setChain re-applies its network's defaults (resetConfiguration). */
  const forgetNodeConfiguration = () => {
    nodeConfiguredFor = null
  }

  return { state, setChain, forgetNodeConfiguration }
})

/**
 * Settings' algod presets. Each is a node of one network, so the network switches with it:
 * pointing algod at another chain while `env` stayed put filed one chain's data under the
 * other (#110). The node goes through setChain, so the AlgorandClient and the Biatec
 * clients are rebuilt on it (also when the network was already active).
 */
export const applyAlgodPreset = (preset: 'mainnet' | 'localnet') => {
  const app = useAppStore()
  if (preset === 'mainnet') {
    app.setChain('mainnet-v1.0', {
      host: 'https://mainnet-api.algonode.cloud',
      port: 443,
      token: ''
    })
  } else {
    app.setChain('dockernet-v1', {
      host: 'http://localhost',
      port: 4001,
      token: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    })
  }
}

/**
 * Set and persist the trader chart provider - the only writer of the preference (explicit,
 * not a store watcher: resetConfiguration also writes state, and the preference must only
 * change on a user's choice).
 */
export const setChartProvider = (provider: ChartProvider) => {
  const app = useAppStore()
  if (app.state.chartProvider !== provider) app.state.chartProvider = provider
  writeStoredChartProvider(provider)
}

// localStorage.clear() also drops biatecdex.chartProvider; defaultState is 'biatec'.
export const resetConfiguration = () => {
  localStorage.clear()
  const app = useAppStore()
  // In place: replacing app.state orphaned the object setChain and the watchers hold. Nested
  // defaults are copied (components mutate pair/arrays in place, which must never reach
  // defaultState), and the pair goes through setPairIfChanged (anti-freeze rule 2).
  // (Every IState field has a default, so nothing of the old state survives.) `env` is left to
  // setChain: assigned here first, setChain would take a switch from testnet / Voi back to
  // the default network for a same-network call.
  const { pair, env, ...rest } = freshDefaults()
  Object.assign(app.state, rest)
  setPairIfChanged(app.state, pair)
  // ...which also cleared the contract clients: rebuild them for the (default) network, with
  // its default node.
  app.forgetNodeConfiguration()
  app.setChain(env as Parameters<typeof app.setChain>[0])

  console.log('state is at default')
}
