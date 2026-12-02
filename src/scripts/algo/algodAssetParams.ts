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

const paramsCache = new Map<string, AlgodAssetParams>()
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
  now: () => number = () => Date.now()
): Promise<Map<number, AlgodAssetParams>> => {
  const out = new Map<number, AlgodAssetParams>()
  const missing: number[] = []
  for (const id of new Set(ids)) {
    const key = `${network}:${id}`
    const hit = paramsCache.get(key)
    if (hit) out.set(id, hit)
    else if (now() - (failedAt.get(key) ?? -Infinity) >= FAILED_RETRY_MS) missing.push(id)
  }
  if (missing.length === 0) return out
  const fetched = await fetchAlgodAssetParams(algod, missing, { concurrency: 16 })
  for (const id of missing) {
    const key = `${network}:${id}`
    const params = fetched.get(id)
    if (params) {
      paramsCache.set(key, params)
      failedAt.delete(key)
      out.set(id, params)
    } else {
      failedAt.set(key, now())
    }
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
