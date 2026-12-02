/** Assets with total TVL at or below this USD amount are hidden from Explore Assets. */
export const MIN_ASSET_TVL_USD = 100

/** True when the asset's total TVL is strictly above the Explore Assets minimum. */
export const hasMinimumTvl = (totalTvlUsd: number): boolean =>
  Number.isFinite(totalTvlUsd) && totalTvlUsd > MIN_ASSET_TVL_USD

/**
 * Whether Explore Assets lists a row. Rows whose USD TVL could not be computed
 * (`tvlUsdKnown: false` - the on-chain fallback while the trade reporter is down has no
 * USD prices, #108) are listed when their pools hold any liquidity; otherwise the $100
 * minimum would hide every asset.
 */
export const isExploreAssetVisible = (row: {
  totalTvlUsd: number
  tvlUsdKnown?: boolean
  hasLiquidity?: boolean
}): boolean =>
  row.tvlUsdKnown === false ? row.hasLiquidity === true : hasMinimumTvl(row.totalTvlUsd)
