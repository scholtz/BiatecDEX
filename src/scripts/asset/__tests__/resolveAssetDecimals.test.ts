import { describe, it, expect, vi } from 'vitest'
import type algosdk from 'algosdk'
import { resolveAssetById, resolveAssetDecimals } from '@/scripts/asset/resolveAssetDecimals'
import { AssetsService } from '@/service/AssetsService'
import type { IAsset } from '@/interface/IAsset'

const network = 'resolve-test-net'
const algodWith = (params: { decimals?: number; name?: string } | Error) => {
  const getAssetByID = vi.fn(() => ({
    do: async () => {
      if (params instanceof Error) throw params
      return { params }
    }
  }))
  // Only getAssetByID is used; a full Algodv2 is not needed here.
  return { algod: { getAssetByID } as unknown as algosdk.Algodv2, getAssetByID }
}

describe('resolveAssetDecimals (#108 signing guard)', () => {
  it('returns an asset with known decimals as is, without asking algod', async () => {
    const [known] = AssetsService.ensureCustomAssets([{ assetId: 910001, network, decimals: 6 }])
    const { algod, getAssetByID } = algodWith({ decimals: 2 })
    expect(await resolveAssetDecimals(known, network, algod)).toBe(known)
    expect(getAssetByID).not.toHaveBeenCalled()
  })

  it('resolves a placeholder through algod and corrects the registry', async () => {
    const [placeholder] = AssetsService.ensureCustomAssets([{ assetId: 910002, network }])
    expect(placeholder!.decimalsUnknown).toBe(true)
    const { algod } = algodWith({ decimals: 0, name: 'Real zero-decimal' })
    const resolved = await resolveAssetDecimals(placeholder, network, algod)
    expect(resolved?.decimals).toBe(0)
    expect(resolved?.decimalsUnknown).toBeUndefined()
    expect(AssetsService.getAssetById(910002, network)?.decimalsUnknown).toBeUndefined()
  })

  it('looks up an entry of another network instead of using its decimals', async () => {
    const [foreign] = AssetsService.ensureCustomAssets([
      { assetId: 910004, network: 'some-other-net', decimals: 2 }
    ])
    const { algod } = algodWith({ decimals: 6 })
    const resolved = await resolveAssetDecimals(foreign, network, algod)
    expect(resolved?.decimals).toBe(6)
    expect(resolved?.network).toBe(network)
  })

  it('returns null when the decimals stay unknown (the caller refuses to sign)', async () => {
    const [placeholder] = AssetsService.ensureCustomAssets([{ assetId: 910003, network }])
    const { algod } = algodWith(new Error('algod down'))
    expect(await resolveAssetDecimals(placeholder, network, algod)).toBeNull()
  })

  it('passes an unresolved side through as undefined', async () => {
    const { algod } = algodWith({ decimals: 6 })
    expect(
      await resolveAssetDecimals(undefined as IAsset | undefined, network, algod)
    ).toBeUndefined()
  })
})

describe('resolveAssetById (#108 pool swap)', () => {
  it('registers an asset this device has never seen from algod', async () => {
    const { algod } = algodWith({ decimals: 6, name: 'Never seen' })
    const asset = await resolveAssetById(910010, network, algod)
    expect(asset?.decimals).toBe(6)
    expect(AssetsService.getAssetById(910010, network)?.name).toBe('Never seen')
  })

  it('ignores another network entry for the same id', async () => {
    AssetsService.ensureCustomAssets([{ assetId: 910011, network: 'other-net', decimals: 2 }])
    const { algod } = algodWith({ decimals: 8 })
    expect((await resolveAssetById(910011, network, algod))?.decimals).toBe(8)
  })

  it('returns null when algod cannot tell', async () => {
    const { algod } = algodWith(new Error('down'))
    expect(await resolveAssetById(910012, network, algod)).toBeNull()
  })
})
