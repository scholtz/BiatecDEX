import type algosdk from 'algosdk'
import { mapWithConcurrency } from '@/scripts/common/mapWithConcurrency'

export interface AlgodAssetParams {
  name: string | undefined
  unitName: string | undefined
  decimals: number
}

const ALGO_PARAMS: AlgodAssetParams = { name: 'Algorand', unitName: 'ALGO', decimals: 6 }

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
    const info = (await algod.getAssetByID(id).do()) as {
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
