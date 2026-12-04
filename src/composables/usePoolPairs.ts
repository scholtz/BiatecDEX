import { computed, reactive, watch, type ComputedRef } from 'vue'
import { useAppStore } from '@/stores/app'
import getAlgodClient from '@/scripts/algo/getAlgodClient'
import { fetchBiatecPools, isTradeApiConfigured } from '@/service/tradeApi'
import { getPools } from 'biatec-concentrated-liquidity-amm'
import { AssetsService, hasKnownDecimals } from '@/service/AssetsService'
import { fetchAlgodAssetParamsCached } from '@/scripts/algo/algodAssetParams'
import { algodForEnv } from '@/scripts/algo/algodForEnv'
import {
  buildPairGraph,
  getAllPairs,
  getAssetsWithPools,
  getMostLiquidPool,
  getMostLiquidPoolForPair,
  getPairedAssets,
  hasPair,
  type PairGraph,
  type PairPool,
  type PairSummary
} from '@/scripts/clamm/pairGraph'

/**
 * Shared "which asset pairs have an existing pool" data source.
 *
 * Rule: existing-pool-only asset selection (Trader dashboard, Liquidity
 * Provider dashboard, AssetInfo pair selectors, Explore Assets add-liquidity
 * action) must all agree on what counts as an existing pair. This composable
 * is the single place that fetches the full pool list for the active network
 * and turns it into the pair graph consumed by every one of those selectors.
 *
 * Data source, following the repo-wide "trade reporter first, on-chain
 * fallback" rule (see CLAUDE.md): `fetchBiatecPools(env)` with no asset
 * filter (returns every Biatec pool) when the trade API is configured for
 * the network; otherwise (or when that call throws / returns empty) on-chain
 * `getPools({ assetId: 0n, poolProviderAppId })` box iteration, the same
 * pattern used elsewhere for a full pool listing. The on-chain path cannot
 * cheaply get per-pool TVL (that needs one status() call per pool), so those
 * pools carry `tvlUsd: 0` — `getMostLiquidPool` then falls back to pool count
 * as the tie-breaker, which is still a meaningful signal.
 *
 * State is cached per network at module scope so every component calling
 * this composable shares one fetch and one graph instead of re-fetching the
 * full pool list per mounted selector.
 */

interface NetworkPoolPairsState {
  graph: PairGraph
  loading: boolean
  /** Set once a load (success or failure) has completed for this network. */
  loaded: boolean
  error: string | null
  /** Incremented on every loadNetwork() call for this network; used to
   *  discard a stale (older) fetch's result if it resolves after a newer
   *  one — see the write-guard at the end of loadNetwork(). */
  generation: number
}

const emptyState = (): NetworkPoolPairsState => ({
  graph: new Map(),
  loading: false,
  loaded: false,
  error: null,
  generation: 0
})

// Reactive so every component's computed()s reading `cache[network]` re-run
// when a load completes, without each caller managing its own watcher.
const cache = reactive<Record<string, NetworkPoolPairsState>>({})

// Dedup concurrent loads of the same network (e.g. several selectors mounting
// at once) into a single in-flight fetch.
const inFlight = new Map<string, Promise<void>>()

const mapPoolToPairPool = (p: {
  poolAppId?: number
  assetIdA?: number | null
  assetIdB?: number | null
  totalTVLAssetAInUSD?: number | null
  totalTVLAssetBInUSD?: number | null
}): PairPool | null => {
  if (p.poolAppId === undefined || p.assetIdA === undefined || p.assetIdA === null) return null
  if (p.assetIdB === undefined || p.assetIdB === null) return null
  return {
    appId: BigInt(p.poolAppId),
    assetA: p.assetIdA,
    assetB: p.assetIdB,
    tvlUsd: (p.totalTVLAssetAInUSD ?? 0) + (p.totalTVLAssetBInUSD ?? 0)
  }
}

/**
 * On-chain fallback only (#108): the reporter's asset catalog is what normally names the
 * pooled assets, so while it is down a pair whose asset this browser has never seen
 * would be missing from every selector (AssetInfo skips pairs with an unknown side).
 * Register those assets from algod - with their real decimals, never a guess - in the
 * background; selectors pick them up through AssetsService.customAssetsVersion.
 */
// Ids algod could not describe are tried again (#110) - otherwise their pairs stayed out of
// every selector until a reload. A few times, after the lookup's own 30 s back-off.
export const UNKNOWN_ASSET_RETRY_MS = 31_000
export const UNKNOWN_ASSET_MAX_ATTEMPTS = 4
// One retry chain per network: a newer run (re-load, invalidate) takes the network's token,
// and an older chain stops at its next step - also when the runs overlap.
const unknownAssetChain = new Map<string, number>()

const registerUnknownPoolAssets = async (
  network: string,
  // Resolved on every attempt: a node changed meanwhile (Settings) is used by the retries.
  getAlgod: () => ReturnType<typeof getAlgodClient> | null,
  pools: PairPool[],
  attempt = 1,
  chain = 0
): Promise<void> => {
  const token = attempt === 1 ? (unknownAssetChain.get(network) ?? 0) + 1 : chain
  if (attempt === 1) unknownAssetChain.set(network, token)
  const superseded = () => unknownAssetChain.get(network) !== token
  if (superseded()) return
  const unknown = Array.from(new Set(pools.flatMap((p) => [p.assetA, p.assetB]))).filter((id) => {
    if (id === 0) return false
    // getAssetById falls back to another network's entry for the same id: only an
    // entry of THIS network counts as known.
    const known = AssetsService.getAssetById(id, network)
    return !(hasKnownDecimals(known) && known?.network === network)
  })
  if (unknown.length === 0) return
  const algod = getAlgod()
  try {
    if (!algod) throw new Error('no algod client for the network (node settings)')
    // Background: a screen blocking on its own lookups goes first.
    const params = await fetchAlgodAssetParamsCached(network, algod, unknown, {
      background: true
    })
    const inputs = unknown.flatMap((assetId) => {
      const p = params?.get(assetId)
      return p
        ? [{ assetId, network, name: p.name, unitName: p.unitName, decimals: p.decimals }]
        : []
    })
    if (inputs.length > 0) AssetsService.ensureCustomAssets(inputs)
  } catch (error) {
    console.error('usePoolPairs: algod asset metadata lookup failed', network, error)
  }
  // Whatever is still unknown is retried later (the next step filters what got registered).
  if (attempt < UNKNOWN_ASSET_MAX_ATTEMPTS && !superseded()) {
    setTimeout(
      () => void registerUnknownPoolAssets(network, getAlgod, pools, attempt + 1, token),
      UNKNOWN_ASSET_RETRY_MS
    )
  }
}

/**
 * Load the pair graph for `network`, mutating the (always-kept) cache entry
 * in place rather than replacing it, so a concurrent reader's reference into
 * `cache[network]` is never orphaned mid-load.
 *
 * Concurrent calls for the same network are deduped into one in-flight fetch
 * UNLESS `force` is set (see `invalidate`), in which case a fresh fetch is
 * started and registered as the new in-flight promise regardless of one
 * already running. The older (now-stale) fetch is left to finish, but its
 * result is discarded via the generation guard below instead of being
 * written back — otherwise it could resolve after the fresh fetch and
 * silently overwrite newer data with older data (e.g. a pool created right
 * after `invalidate()` was called would disappear again).
 *
 * Callers pass `getAlgod`/`poolProviderAppId` lazily so the on-chain fallback
 * is only evaluated when actually needed (trade API not configured, throws,
 * or returns nothing).
 */
const loadNetwork = (
  network: string,
  getAlgod: () => ReturnType<typeof getAlgodClient> | null,
  poolProviderAppId: () => bigint | null,
  force = false
): Promise<void> => {
  if (!force) {
    const existing = inFlight.get(network)
    if (existing) return existing
  }

  // Reactivity pitfall: `cache` is a Vue reactive() object, which only wraps
  // nested objects in its own reactive proxy lazily, on GET — a SET stores
  // the raw value as-is. So `const state = emptyState(); cache[network] =
  // state` would leave `state` pointing at the RAW (unwrapped) object; every
  // later `state.xxx = ...` mutation would bypass the proxy's set trap and
  // never fire Vue's reactivity, silently freezing every computed derived
  // from `cache` (loading/loaded/graph) at their first-read value forever.
  // Reading `state` back via `cache[network]` (a GET) after ensuring the key
  // exists gets the properly wrapped reactive reference instead.
  if (!cache[network]) cache[network] = emptyState()
  const state = cache[network]
  // Captured now: this run's result may only be written back if this is
  // still the MOST RECENT run when it resolves (see the guard below). A
  // forced reload (invalidate()) starts a new run without waiting for an
  // already-running one to finish, so that older run's fetch can genuinely
  // resolve after the new one's — without this guard its stale result would
  // silently overwrite the fresh graph.
  const generation = ++state.generation
  state.loading = true
  state.error = null

  const promise = (async () => {
    let pairPools: PairPool[] = []
    let reporterFailed = false

    if (isTradeApiConfigured(network)) {
      try {
        const pools = await fetchBiatecPools(network)
        pairPools = pools.map(mapPoolToPairPool).filter((p): p is PairPool => p !== null)
        if (pairPools.length === 0) reporterFailed = true
      } catch (error) {
        console.error('usePoolPairs: trade reporter pool fetch failed', network, error)
        reporterFailed = true
      }
    } else {
      reporterFailed = true
    }

    let onChainSucceeded = false
    if (reporterFailed) {
      try {
        const algod = getAlgod()
        const appId = poolProviderAppId()
        if (algod && appId) {
          const onChainPools = await getPools({ algod, assetId: 0n, poolProviderAppId: appId })
          pairPools = onChainPools.map((p) => ({
            appId: p.appId,
            assetA: Number(p.assetA),
            assetB: Number(p.assetB),
            tvlUsd: 0
          }))
          onChainSucceeded = true
        }
      } catch (error) {
        console.error('usePoolPairs: on-chain pool fallback failed', network, error)
      }
    }

    // cache[network] is never deleted (see invalidate), so `state` is always
    // still the live cache entry here — no orphaned-object risk. But a newer
    // run (invalidate() called while this one was still in flight) may have
    // already started and even finished by now — discard this stale result
    // entirely rather than let it clobber the fresher one.
    if (state.generation !== generation) return
    // A reload that got the pools from the reporter makes an older retry chain pointless; a
    // run that got no pool list at all leaves it running (supersede only with a result).
    if (!reporterFailed) unknownAssetChain.set(network, (unknownAssetChain.get(network) ?? 0) + 1)
    // Only the current run registers (and retries): a superseded run's older pool list
    // must not take over the retry chain of the newer one.
    if (onChainSucceeded) void registerUnknownPoolAssets(network, getAlgod, pairPools)
    state.graph = buildPairGraph(pairPools)
    // Neither source could be consulted successfully (reporter unconfigured/
    // threw/empty AND the on-chain fallback threw or had nothing to fetch
    // with yet, e.g. wallet not connected) — an empty graph here means "we
    // don't know", not "this network genuinely has zero pools". Consumers
    // (e.g. AssetInfo's pair selector) use this to show a degraded-state
    // notice instead of silently presenting an empty, final-looking list.
    state.error = !reporterFailed || onChainSucceeded ? null : 'pool-graph-unavailable'
    state.loading = false
    state.loaded = true
  })().finally(() => {
    // Only clear the dedup slot if it's still THIS promise — a later forced
    // load may already have registered its own promise in its place.
    if (inFlight.get(network) === promise) inFlight.delete(network)
  })

  inFlight.set(network, promise)
  return promise
}

export interface UsePoolPairsResult {
  /** Whether the pair graph for the active network is still loading. */
  loading: ComputedRef<boolean>
  /** Non-null once a load has completed, even if both sources failed. */
  loaded: ComputedRef<boolean>
  /** Set when the most recent load's reporter AND on-chain fallback both
   *  failed (never set just because a network genuinely has zero pools) —
   *  lets a selector tell "no pairs exist yet" apart from "couldn't find out". */
  error: ComputedRef<string | null>
  /** Every asset id that has at least one existing pool on the active network. */
  assetsWithPools: ComputedRef<Set<number>>
  /** Every distinct existing pair, once each, most liquid first (see getAllPairs). */
  allPairs: ComputedRef<PairSummary[]>
  /** Asset ids paired with `assetId` through an existing pool, most liquid first. */
  pairedAssets: (assetId: number) => number[]
  /** Whether an existing pool pairs the two assets (either orientation). */
  hasPair: (assetIdA: number, assetIdB: number) => boolean
  /** The single most liquid pool for `assetId`, ranked by aggregated pair TVL,
   *  or null when it has no pool. */
  mostLiquidPool: (assetId: number) => { otherAssetId: number; pool: PairPool } | null
  /** The single most liquid pool of a known pair, or null when it has none. */
  mostLiquidPoolForPair: (assetIdA: number, assetIdB: number) => PairPool | null
  /** Force a re-fetch for the active network (e.g. after creating a new pool). */
  invalidate: () => void
}

export function usePoolPairs(): UsePoolPairsResult {
  const store = useAppStore()

  const currentState = computed<NetworkPoolPairsState>(() => cache[store.state.env] ?? emptyState())

  const load = (force = false) => {
    const network = store.state.env
    // algod of store.state.env (setChain sets both together), not the wallet's active
    // network, which follows asynchronously: right after a network switch that one still
    // points at the previous chain, whose pools and asset params must not be filed here.
    const algodForNetwork = (() => {
      try {
        return algodForEnv(store.state)
      } catch {
        return null
      }
    })()
    // Captured with the algod: read after a slow reporter failure it could already be
    // the next network's pool provider.
    const poolProviderAppIdForNetwork = store.state.clientPP?.appId ?? null
    void loadNetwork(
      network,
      // The current node of this network while it is still the active one (a Settings change
      // reaches the retries), else the one captured with it.
      () => {
        if (store.state.env !== network) return algodForNetwork
        try {
          return algodForEnv(store.state)
        } catch {
          return algodForNetwork
        }
      },
      () => poolProviderAppIdForNetwork,
      force
    )
  }

  // Guarded by the module-level cache/in-flight map, so switching back to an
  // already-loaded network is a no-op — this converges rather than looping.
  // Wrapped (not passed directly) so watch's (newValue, oldValue) args never
  // reach `load`'s own `force` parameter.
  watch(
    () => store.state.env,
    () => load(),
    { immediate: true }
  )

  const graph = computed(() => currentState.value.graph)

  return {
    loading: computed(() => currentState.value.loading),
    loaded: computed(() => currentState.value.loaded),
    error: computed(() => currentState.value.error),
    assetsWithPools: computed(() => getAssetsWithPools(graph.value)),
    allPairs: computed(() => getAllPairs(graph.value)),
    pairedAssets: (assetId: number) => getPairedAssets(graph.value, assetId),
    hasPair: (assetIdA: number, assetIdB: number) => hasPair(graph.value, assetIdA, assetIdB),
    mostLiquidPool: (assetId: number) => getMostLiquidPool(graph.value, assetId),
    mostLiquidPoolForPair: (assetIdA: number, assetIdB: number) =>
      getMostLiquidPoolForPair(graph.value, assetIdA, assetIdB),
    invalidate: () => load(true)
  }
}
