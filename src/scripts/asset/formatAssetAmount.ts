import formatNumber from '@/scripts/asset/formatNumber'
import type { IAsset } from '@/interface/IAsset'

/**
 * A base-unit balance of `asset`, formatted with its decimals and symbol - or '—' when the
 * decimals are unknown (a placeholder registered while the trade reporter was down stores
 * 0, which would show 1.5 tokens as 1,500,000; #110).
 */
export const formatAssetAmount = (
  amount: number | bigint,
  asset: Pick<IAsset, 'decimals' | 'symbol' | 'decimalsUnknown'>,
  language?: string
): string =>
  asset.decimalsUnknown
    ? '—'
    : formatNumber(amount, asset.decimals, undefined, true, language, asset.symbol)
