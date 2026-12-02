import algosdk from 'algosdk'
import type { IAsset } from '@/interface/IAsset'
import { AssetsService } from '@/service/AssetsService'
import { fetchAlgodAssetParams } from '@/scripts/algo/algodAssetParams'

/**
 * algod of `store.state.env`: setChain sets the env and these together, whereas the
 * wallet's active network follows asynchronously - asset params looked up for (and
 * filed under) `store.state.env` must come from this client.
 */
export const storeAlgod = (state: {
  algodToken: string
  algodHost: string
  algodPort: number | string
}): algosdk.Algodv2 => new algosdk.Algodv2(state.algodToken ?? '', state.algodHost, state.algodPort)

/**
 * Signing guard (#108): an asset registered without known decimals (`decimalsUnknown`,
 * stored as 0 while the trade reporter was down) is looked up on algod right before a
 * transaction is built, and the registry corrected. Resolves to `null` when the decimals
 * stay unknown - the caller must refuse to sign, any amount would be mis-scaled.
 */
export const resolveAssetDecimals = async (
  asset: IAsset | undefined,
  network: string,
  algod: algosdk.Algodv2
): Promise<IAsset | null | undefined> => {
  if (!asset || asset.decimalsUnknown !== true) return asset
  const id = Number(asset.assetId)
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
