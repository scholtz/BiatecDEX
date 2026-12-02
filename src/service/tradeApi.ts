import axios from 'axios'
import { axiosInstance } from '@/api/axios-instance'
import type { AggregatedPool, AssetStat, BiatecAsset, Pool } from '@/api/models'
import type { FullConfig } from 'biatec-concentrated-liquidity-amm'

// ---------------------------------------------------------------------------
// Per-network Biatec trade API configuration.
//
// The trade API (asset metadata/prices, asset images, trades) is backed by
// AVMTradeReporter, deployed separately per network: api.algorand.scan.biatec.io
// indexes Algorand mainnet, api.testnet.scan.biatec.io indexes Algorand testnet.
// Other networks have no trade API by default, so we must NOT call the mainnet
// endpoint for them (it returns mainnet assets for colliding ids, which corrupts
// metadata such as decimals). Add a base URL here to enable the trade API for a
// given network.
// ---------------------------------------------------------------------------
const TRADE_API_BY_NETWORK: Record<string, string | undefined> = {
  'mainnet-v1.0':
    (import.meta as { env?: Record<string, string | undefined> })?.env?.VITE_TRADE_API_MAINNET ||
    'https://api.algorand.scan.biatec.io',
  'testnet-v1.0':
    (import.meta as { env?: Record<string, string | undefined> })?.env?.VITE_TRADE_API_TESTNET ||
    'https://api.testnet.scan.biatec.io',
  'voimain-v1.0':
    (import.meta as { env?: Record<string, string | undefined> })?.env?.VITE_TRADE_API_VOIMAIN ||
    undefined,
  'aramidmain-v1.0':
    (import.meta as { env?: Record<string, string | undefined> })?.env?.VITE_TRADE_API_ARAMID ||
    undefined,
  'dockernet-v1':
    (import.meta as { env?: Record<string, string | undefined> })?.env?.VITE_TRADE_API_LOCALNET ||
    undefined
}

/** Deadline for the big unfiltered downloads (pool list, asset-stat ~2 MB). */
const LARGE_PAYLOAD_TIMEOUT_MS = 30_000

export const getTradeApiBaseUrl = (env: string): string | undefined => TRADE_API_BY_NETWORK[env]

export const isTradeApiConfigured = (env: string): boolean => !!getTradeApiBaseUrl(env)

// ---------------------------------------------------------------------------
// Per-network Biatec Scan explorer (web UI, not the API) base URL, used for
// linking out to asset/transaction pages. getScanExplorerBaseUrl falls back to the
// mainnet explorer for networks without a dedicated Biatec Scan deployment;
// getScanApplicationUrl returns undefined for them instead.
// ---------------------------------------------------------------------------
const SCAN_EXPLORER_BY_NETWORK: Record<string, string | undefined> = {
  'mainnet-v1.0': 'https://algorand.scan.biatec.io',
  'testnet-v1.0': 'https://testnet.scan.biatec.io'
}

export const getScanExplorerBaseUrl = (env: string): string =>
  SCAN_EXPLORER_BY_NETWORK[env] ?? SCAN_EXPLORER_BY_NETWORK['mainnet-v1.0']!

/**
 * Biatec Scan page of an application (e.g. a pool) on the given network, or
 * undefined when that network has no Biatec Scan deployment (no wrong-network link).
 */
export const getScanApplicationUrl = (
  env: string,
  appId: number | bigint | string
): string | undefined => {
  const base = SCAN_EXPLORER_BY_NETWORK[env]
  return base ? `${base}/application/${appId.toString()}` : undefined
}

/** Image URL for an asset, or undefined when the trade API is not configured. */
export const getAssetImageUrl = (env: string, assetId: number | bigint): string | undefined => {
  const base = getTradeApiBaseUrl(env)
  return base ? `${base}/api/asset/image/${assetId}` : undefined
}

export interface TradeAssetQuery {
  ids?: string
  search?: string
  offset?: number
  size?: number
}

/**
 * Fetch assets from the trade API for the given network. Returns an empty array
 * when the trade API is not configured for that network (never falls back to a
 * different network's endpoint).
 */
export const fetchTradeAssets = async (
  env: string,
  params: TradeAssetQuery
): Promise<BiatecAsset[]> => {
  const base = getTradeApiBaseUrl(env)
  if (!base) return []
  const res = await axiosInstance<BiatecAsset[]>({
    url: `${base}/api/asset`,
    method: 'GET',
    params
  })
  return res?.data ?? []
}

export interface AssetStatQuery {
  protocol?: 'Pact' | 'Tiny' | 'Biatec'
  sortBy?: string
  direction?: 'Asc' | 'Desc'
}

/**
 * Fetch server-computed per-asset stats (TVL, volume, fees, APR) from the trade
 * API's `api/asset-stat` endpoint for the given network. This replaces the
 * frontend's slow on-chain aggregation for first paint; callers should fall
 * back to on-chain aggregation if this throws (network/auth error) or when the
 * trade API is not configured for the active network.
 */
export interface BiatecPoolQuery {
  assetIdA?: number
  assetIdB?: number
  size?: number
}

/**
 * Fetch pre-indexed Biatec pool state (reserves, price range, fee, LP token id)
 * from the trade API's `api/pool` endpoint. When both assetIdA and assetIdB are
 * given the server matches the pair in either orientation. This replaces the
 * slow on-chain pattern of listing pool-provider boxes and calling status() per
 * pool; callers must fall back to that on-chain path when this throws, returns
 * an empty array, or the trade API is not configured for the active network.
 */
export const fetchBiatecPools = async (
  env: string,
  params: BiatecPoolQuery = {}
): Promise<Pool[]> => {
  const base = getTradeApiBaseUrl(env)
  if (!base) return []
  const res = await axiosInstance<Pool[]>({
    url: `${base}/api/pool`,
    method: 'GET',
    params: { protocol: 'Biatec', size: 10000, ...params },
    // The full pool list is large: a slow connection must not be mistaken for an outage.
    timeout: LARGE_PAYLOAD_TIMEOUT_MS
  })
  return res?.data ?? []
}

/**
 * Map a trade-reporter Pool to the on-chain FullConfig shape produced by
 * getPools() (box iteration). Prices/fee come back as real decimals from the
 * API and are rescaled to the contract's 1e9 fixed-point representation.
 * Returns null for rows missing the identifying fields.
 */
export const mapBiatecPoolToFullConfig = (p: Pool): FullConfig | null => {
  if (!p.poolAppId || p.assetIdA === undefined || p.assetIdA === null) return null
  if (p.assetIdB === undefined || p.assetIdB === null) return null
  return {
    appId: BigInt(p.poolAppId),
    assetA: BigInt(p.assetIdA),
    assetB: BigInt(p.assetIdB),
    min: BigInt(Math.round((p.pMin ?? 0) * 1e9)),
    max: BigInt(Math.round((p.pMax ?? 0) * 1e9)),
    fee: BigInt(Math.round((p.lpFee ?? 0) * 1e9)),
    lpTokenId: BigInt(p.assetIdLP ?? 0),
    verificationClass: Number(p.verificationClass ?? 0)
  }
}

// Dedupes concurrent calls with no query filter (the common "give me everything" shape):
// useLiveAssetCatalog.ts and LiquidityProviderDashboard.vue's unauthenticated pool listing
// both fetch the full, unfiltered per-network payload on the same mount/network-switch -
// without this they fire two near-identical GETs back to back for the same data.
const assetStatsInFlight = new Map<string, Promise<AssetStat[]>>()

export const fetchAssetStats = async (
  env: string,
  params: AssetStatQuery = {}
): Promise<AssetStat[]> => {
  const base = getTradeApiBaseUrl(env)
  if (!base) return []
  const isUnfiltered = Object.keys(params).length === 0
  if (isUnfiltered) {
    const existing = assetStatsInFlight.get(env)
    if (existing) return existing
  }
  const promise = (async () => {
    const res = await axiosInstance<AssetStat[]>({
      url: `${base}/api/asset-stat`,
      method: 'GET',
      params,
      // ~2 MB unfiltered: a slow connection must not be mistaken for an outage.
      timeout: LARGE_PAYLOAD_TIMEOUT_MS
    })
    return res?.data ?? []
  })()
  if (isUnfiltered) {
    assetStatsInFlight.set(env, promise)
    void promise.finally(() => {
      if (assetStatsInFlight.get(env) === promise) assetStatsInFlight.delete(env)
    })
  }
  return promise
}

const ASSET_STATS_CACHE_MS = 60_000
const assetStatsCache = new Map<string, { at: number; stats: AssetStat[] }>()

/**
 * `fetchAssetStats` for callers that only need a couple of values (USD prices) and tolerate
 * a minute-old answer: the unfiltered list is downloaded at most once per network per minute.
 * A failed fetch is not cached.
 */
export const fetchAssetStatsCached = async (
  env: string,
  maxAgeMs = ASSET_STATS_CACHE_MS
): Promise<AssetStat[]> => {
  const hit = assetStatsCache.get(env)
  if (hit && Date.now() - hit.at < maxAgeMs) return [...hit.stats]
  const stats = await fetchAssetStats(env)
  // An empty answer (backend still warming up) must not blank the USD values for a minute.
  if (stats.length > 0) assetStatsCache.set(env, { at: Date.now(), stats })
  return stats
}

/**
 * Cross-DEX pair price (currency per asset, i.e. B per A) from one aggregated-pool
 * row. The trade reporter sums the virtual reserves of every pool of the pair that
 * takes part in price discovery (empty, depleted and out-of-range pools excluded),
 * across all protocols it indexes, so `sumB / sumA` is the market valuation rather
 * than the last trade of a single (possibly stale) Biatec pool. The API returns the
 * pair in both orientations; this picks the row whose `assetIdA` is the requested
 * base asset and inverts the other orientation when only that one is present.
 * Returns null when no row yields a finite positive price.
 */
export const aggregatedPoolPairPrice = (
  rows: AggregatedPool[],
  assetIdA: number,
  assetIdB: number
): number | null => {
  for (const row of rows) {
    const sumA = row.virtualSumALevel1ForPrice ?? 0
    const sumB = row.virtualSumBLevel1ForPrice ?? 0
    if (!(sumA > 0) || !(sumB > 0)) continue
    if (row.assetIdA === assetIdA && row.assetIdB === assetIdB) {
      const price = sumB / sumA
      return Number.isFinite(price) && price > 0 ? price : null
    }
    if (row.assetIdA === assetIdB && row.assetIdB === assetIdA) {
      const price = sumA / sumB
      return Number.isFinite(price) && price > 0 ? price : null
    }
  }
  return null
}

/**
 * Fetch the cross-DEX valuation of a pair from the trade API's `api/aggregated-pool`
 * endpoint (see `aggregatedPoolPairPrice`). Resolves to null (never throws) when the
 * trade API is not configured for the network, the request fails, or the pair has no
 * price-discovery liquidity - callers fall back to the on-chain pool provider price.
 */
export const fetchAggregatedPairPrice = async (
  env: string,
  assetIdA: number,
  assetIdB: number
): Promise<number | null> => {
  const base = getTradeApiBaseUrl(env)
  if (!base) return null
  try {
    const res = await axiosInstance<AggregatedPool[]>({
      url: `${base}/api/aggregated-pool`,
      method: 'GET',
      params: { assetIdA, assetIdB, size: 10 }
    })
    return aggregatedPoolPairPrice(res?.data ?? [], assetIdA, assetIdB)
  } catch (e) {
    console.warn('aggregated pair price unavailable', e)
    return null
  }
}

const scanLatestBlockWarned = new Set<string>()

/**
 * Latest block Biatec Scan has fully processed (public `api/coingecko/latest-block`).
 * Plain axios, not the shared instance: the endpoint is public, so no ARC-14 token (and no algod
 * round-trip / CORS preflight) per poll. Resolves to null (never throws) when the trade API is not
 * configured, the endpoint is disabled or unavailable, or the payload is malformed - callers treat
 * that as "unknown", not as a lag. A failure is logged once per network, not on every poll.
 */
export const fetchScanLatestBlock = async (
  env: string
): Promise<{ round: number; timestampSec: number } | null> => {
  const base = getTradeApiBaseUrl(env)
  if (!base) return null
  try {
    const res = await axios.get<{
      block?: { blockNumber?: number | string; blockTimestamp?: number | string }
    }>(`${base}/api/coingecko/latest-block`, { timeout: 10_000 })
    const round = Number(res?.data?.block?.blockNumber)
    const timestampSec = Number(res?.data?.block?.blockTimestamp)
    if (!Number.isInteger(round) || round <= 0) return null
    if (!Number.isFinite(timestampSec) || timestampSec <= 0) return null
    return { round, timestampSec }
  } catch (e) {
    if (!scanLatestBlockWarned.has(env)) {
      scanLatestBlockWarned.add(env)
      console.warn('scan latest block unavailable', e)
    }
    return null
  }
}
