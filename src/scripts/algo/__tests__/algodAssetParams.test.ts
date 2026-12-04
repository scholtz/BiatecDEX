import { describe, it, expect, vi } from 'vitest'
import type algosdk from 'algosdk'
import {
  ALGOD_LOOKUP_TIMEOUT_MS,
  fetchAlgodAssetParams,
  fetchAlgodAssetParamsCached
} from '@/scripts/algo/algodAssetParams'

const algodWith = (
  byId: Record<number, { name?: string; unitName?: string; decimals?: number | bigint } | Error>
) => {
  const getAssetByID = vi.fn((id: number | bigint) => ({
    do: async () => {
      const entry = byId[Number(id)]
      if (entry === undefined) throw new Error('404')
      if (entry instanceof Error) throw entry
      return { params: entry }
    }
  }))
  // Only getAssetByID is used by fetchAlgodAssetParams; a full Algodv2 is not needed here.
  return { algod: { getAssetByID } as unknown as algosdk.Algodv2, getAssetByID }
}

describe('fetchAlgodAssetParams', () => {
  it('reads name, unit name and decimals from algod', async () => {
    const { algod } = algodWith({ 31566704: { name: 'USDC', unitName: 'USDC', decimals: 6n } })
    const out = await fetchAlgodAssetParams(algod, [31566704])
    expect(out.get(31566704)).toEqual({ name: 'USDC', unitName: 'USDC', decimals: 6 })
  })

  it('knows ALGO without a lookup', async () => {
    const { algod, getAssetByID } = algodWith({})
    const out = await fetchAlgodAssetParams(algod, [0])
    expect(out.get(0)).toEqual({ name: 'Algorand', unitName: 'ALGO', decimals: 6 })
    expect(getAssetByID).not.toHaveBeenCalled()
  })

  it('leaves out assets whose params could not be read - decimals are never guessed', async () => {
    const { algod } = algodWith({
      1: new Error('down'),
      2: { name: 'NoDecimals' },
      3: { decimals: 0 }
    })
    const out = await fetchAlgodAssetParams(algod, [1, 2, 3, 4])
    expect(out.has(1)).toBe(false)
    expect(out.has(2)).toBe(false)
    expect(out.has(4)).toBe(false)
    expect(out.get(3)).toEqual({ name: undefined, unitName: undefined, decimals: 0 })
  })

  it('looks every id up once, with bounded concurrency', async () => {
    let running = 0
    let peak = 0
    const getAssetByID = vi.fn(() => ({
      do: async () => {
        running++
        peak = Math.max(peak, running)
        await new Promise((r) => setTimeout(r, 2))
        running--
        return { params: { decimals: 2 } }
      }
    }))
    // Only getAssetByID is used by fetchAlgodAssetParams; a full Algodv2 is not needed here.
    const algod = { getAssetByID } as unknown as algosdk.Algodv2
    const ids = Array.from({ length: 30 }, (_, i) => i + 1)
    const out = await fetchAlgodAssetParams(algod, [...ids, ...ids], { concurrency: 5 })
    expect(out.size).toBe(30)
    expect(getAssetByID).toHaveBeenCalledTimes(30)
    expect(peak).toBeLessThanOrEqual(5)
  })
})

describe('fetchAlgodAssetParams deadline', () => {
  it('gives up on a lookup algod never answers (counts as failed)', async () => {
    vi.useFakeTimers()
    try {
      const getAssetByID = vi.fn((id: number | bigint) => ({
        do: () =>
          Number(id) === 1
            ? new Promise<never>(() => {})
            : Promise.resolve({ params: { decimals: 3 } })
      }))
      // Only getAssetByID is used by fetchAlgodAssetParams; a full Algodv2 is not needed here.
      const algod = { getAssetByID } as unknown as algosdk.Algodv2
      const pending = fetchAlgodAssetParams(algod, [1, 2])
      await vi.advanceTimersByTimeAsync(ALGOD_LOOKUP_TIMEOUT_MS + 1)
      const out = await pending
      expect(out.has(1)).toBe(false)
      expect(out.get(2)?.decimals).toBe(3)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('fetchAlgodAssetParamsCached', () => {
  it('asks algod once per asset and network, and waits 30 s before retrying a failed id', async () => {
    let now = 0
    const { algod, getAssetByID } = algodWith({ 11: { decimals: 6 }, 12: new Error('down') })
    const network = 'cache-test-net'
    const first = await fetchAlgodAssetParamsCached(network, algod, [11, 12], { now: () => now })
    expect(first.get(11)?.decimals).toBe(6)
    expect(first.has(12)).toBe(false)
    expect(getAssetByID).toHaveBeenCalledTimes(2)

    await fetchAlgodAssetParamsCached(network, algod, [11, 12], { now: () => now })
    expect(getAssetByID).toHaveBeenCalledTimes(2)

    now += 30_000
    await fetchAlgodAssetParamsCached(network, algod, [11, 12], { now: () => now })
    expect(getAssetByID).toHaveBeenCalledTimes(3)
    expect(getAssetByID.mock.calls[2]![0]).toBe(12)

    // another network is a different asset
    await fetchAlgodAssetParamsCached('other-net', algod, [11], { now: () => now })
    expect(getAssetByID).toHaveBeenCalledTimes(4)
  })
})

describe('fetchAlgodAssetParamsCached in-flight sharing', () => {
  it('callers asking for the same id at the same time share one algod lookup', async () => {
    const { algod, getAssetByID } = algodWith({ 21: { decimals: 4 } })
    const [a, b] = await Promise.all([
      fetchAlgodAssetParamsCached('share-net', algod, [21]),
      fetchAlgodAssetParamsCached('share-net', algod, [21])
    ])
    expect(a.get(21)?.decimals).toBe(4)
    expect(b.get(21)?.decimals).toBe(4)
    expect(getAssetByID).toHaveBeenCalledTimes(1)
  })
})

describe('fetchAlgodAssetParamsCached per-id settling', () => {
  // Review finding: a caller needing one id waited for a whole unrelated batch to finish.
  it('a joined id resolves as soon as its own lookup settles', async () => {
    const release: Record<number, () => void> = {}
    const getAssetByID = vi.fn((id: number | bigint) => ({
      do: () =>
        new Promise((resolve) => {
          release[Number(id)] = () => resolve({ params: { decimals: Number(id) % 10 } })
        })
    }))
    // Only getAssetByID is used; a full Algodv2 is not needed here.
    const algod = { getAssetByID } as unknown as algosdk.Algodv2
    const big = fetchAlgodAssetParamsCached('per-id-net', algod, [31, 32, 33])
    const single = fetchAlgodAssetParamsCached('per-id-net', algod, [32])
    await new Promise((r) => setTimeout(r, 0))
    release[32]!()
    const one = await single
    expect(one.get(32)?.decimals).toBe(2)
    release[31]!()
    release[33]!()
    expect((await big).size).toBe(3)
  })
})
