import type algosdk from 'algosdk'
import { mapWithConcurrency } from '@/scripts/common/mapWithConcurrency'
import { withTimeout } from '@/scripts/common/withTimeout'

/** A lookup algod does not answer in time counts as failed (callers block on the result). */
export const ALGOD_LOOKUP_TIMEOUT_MS = 8_000

export interface AlgodAssetParams {
  name: string | undefined
  unitName: string | undefined
  decimals: number
}

const ALGO_PARAMS: AlgodAssetParams = { name: 'Algorand', unitName: 'ALGO', decimals: 6 }

// Shared limit for the cached lookups of every caller (public algod): a released slot is
// handed straight to the next waiter, so at most MAX_PARALLEL_LOOKUPS run at once.
const MAX_PARALLEL_LOOKUPS = 16
let activeLookups = 0
const lookupQueue: { key: string; start: () => void }[] = []
const withLookupSlot = async <T>(
  key: string,
  fn: () => Promise<T>,
  priority = false
): Promise<T> => {
  if (activeLookups < MAX_PARALLEL_LOOKUPS) activeLookups++
  // A caller blocking a screen goes ahead of a background batch.
  else
    await new Promise<void>((start) =>
      priority ? lookupQueue.unshift({ key, start }) : lookupQueue.push({ key, start })
    )
  try {
    return await fn()
  } finally {
    const next = lookupQueue.shift()
    if (next) next.start()
    else activeLookups--
  }
}
/** A blocking caller joined a lookup still waiting in the queue: move it to the front. */
const promoteQueuedLookup = (key: string) => {
  const index = lookupQueue.findIndex((entry) => entry.key === key)
  if (index > 0) lookupQueue.unshift(...lookupQueue.splice(index, 1))
}

const paramsCache = new Map<string, AlgodAssetParams>()
// Lookups in flight, shared by every caller asking for the same id at the same time
// (usePoolPairs, Explore and the Trader dashboard often ask together).
const inFlight = new Map<string, Promise<AlgodAssetParams | undefined>>()
const failedAt = new Map<string, number>()
const FAILED_RETRY_MS = 30_000

/**
 * `fetchAlgodAssetParams` for pollers: answers are cached for the session per network
 * (asset params never change), and an id whose lookup failed is not retried for 30 s.
 */
export const fetchAlgodAssetParamsCached = async (
  network: string,
  algod: algosdk.Algodv2,
  ids: readonly number[],
  options: { now?: () => number; background?: boolean } = {}
): Promise<Map<number, AlgodAssetParams>> => {
  const now = options.now ?? (() => Date.now())
  const out = new Map<number, AlgodAssetParams>()
  const missing: number[] = []
  const joined: [number, Promise<AlgodAssetParams | undefined>][] = []
  for (const id of new Set(ids)) {
    const key = `${network}:${id}`
    const hit = paramsCache.get(key)
    const pending = inFlight.get(key)
    if (hit) out.set(id, hit)
    else if (pending) {
      if (!options.background) promoteQueuedLookup(key)
      joined.push([id, pending])
    } else if (now() - (failedAt.get(key) ?? -Infinity) >= FAILED_RETRY_MS) missing.push(id)
  }
  if (missing.length > 0) {
    for (const id of missing) {
      const key = `${network}:${id}`
      // One lookup per id under the shared limit: a caller joining this id waits for this
      // id only, never for an unrelated batch of hundreds started by another caller.
      const one = withLookupSlot(
        key,
        () => fetchAlgodAssetParams(algod, [id]),
        !options.background
      ).then((fetched) => fetched.get(id))
      inFlight.set(key, one)
      joined.push([id, one])
      void one.then(
        (params) => {
          inFlight.delete(key)
          if (params) {
            paramsCache.set(key, params)
            failedAt.delete(key)
          } else {
            failedAt.set(key, now())
          }
        },
        () => {
          // Never kept: a rejected lookup is retried after the usual wait.
          inFlight.delete(key)
          failedAt.set(key, now())
        }
      )
    }
  }
  for (const [id, pending] of joined) {
    const params = await pending.catch(() => undefined)
    if (params) out.set(id, params)
  }
  return out
}

/**
 * Asset metadata straight from algod, for when the trade reporter cannot provide it
 * (#108). Ids whose params cannot be read - lookup failed, or no decimals in the
 * answer - are left out of the result: callers must not register an asset with
 * guessed decimals, it would mis-scale every amount of that asset.
 */
export const fetchAlgodAssetParams = async (
  algod: algosdk.Algodv2,
  ids: readonly number[],
  options: { concurrency?: number } = {}
): Promise<Map<number, AlgodAssetParams>> => {
  const out = new Map<number, AlgodAssetParams>()
  const unique = Array.from(new Set(ids))
  if (unique.includes(0)) out.set(0, ALGO_PARAMS)
  const lookups = unique.filter((id) => id !== 0)
  const settled = await mapWithConcurrency(lookups, options.concurrency ?? 8, async (id) => {
    const info = (await withTimeout(
      algod.getAssetByID(id).do(),
      ALGOD_LOOKUP_TIMEOUT_MS,
      `Timed out loading asset ${id} from algod`
    )) as {
      params?: { name?: string; unitName?: string; decimals?: number | bigint }
    }
    return info?.params
  })
  settled.forEach((result, i) => {
    if (!result.ok || result.value?.decimals === undefined) return
    const p = result.value
    out.set(lookups[i]!, {
      name: p.name || undefined,
      unitName: p.unitName || undefined,
      decimals: Number(p.decimals)
    })
  })
  return out
}
