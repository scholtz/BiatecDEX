import type algosdk from 'algosdk'
import type { IAsset } from '@/interface/IAsset'
import { AssetsService } from '@/service/AssetsService'
import { fetchAlgodAssetParams } from '@/scripts/algo/algodAssetParams'

/**
 * Signing guard (#108): an asset registered without known decimals (`decimalsUnknown`,
 * stored as 0 while the trade reporter was down) - or another network's entry for the
 * same id - is looked up on algod right before a
 * transaction is built, and the registry corrected. Resolves to `null` when the decimals
 * stay unknown - the caller must refuse to sign, any amount would be mis-scaled.
 */
export const resolveAssetDecimals = async (
  asset: IAsset | undefined,
  network: string,
  algod: algosdk.Algodv2
): Promise<IAsset | null | undefined> => {
  if (!asset) return asset
  const id = Number(asset.assetId)
  // getAsset/getAssetById may fall back to another network's entry for the same id: its
  // decimals belong to a different asset. The native asset (id 0) is the same everywhere.
  const foreign = id !== 0 && asset.network !== network
  if (asset.decimalsUnknown !== true && !foreign) return asset
  // Uncached on purpose: an explicit action retries algod every time.
  const params = (await fetchAlgodAssetParams(algod, [id])).get(id)
  if (!params) return null
  return AssetsService.ensureCustomAsset({
    assetId: id,
    network,
    name: params.name,
    unitName: params.unitName,
    decimals: params.decimals
  })
}

/**
 * The asset with id `assetId` on `network`, with known decimals: from the registry (an
 * entry of another network with the same id does not count), else from algod (and
 * registered). `null` when algod cannot tell - the caller must not sign.
 */
export const resolveAssetById = async (
  assetId: number | bigint,
  network: string,
  algod: algosdk.Algodv2
): Promise<IAsset | null> => {
  const known = AssetsService.getAssetById(assetId, network)
  const onNetwork =
    known && (Number(known.assetId) === 0 || known.network === network) ? known : undefined
  if (onNetwork) return (await resolveAssetDecimals(onNetwork, network, algod)) ?? null
  const id = Number(assetId)
  const params = (await fetchAlgodAssetParams(algod, [id])).get(id)
  if (!params) return null
  return AssetsService.ensureCustomAsset({
    assetId: id,
    network,
    name: params.name,
    unitName: params.unitName,
    decimals: params.decimals
  })
}
