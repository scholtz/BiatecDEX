import { describe, expect, it } from 'vitest'
import { MIN_ASSET_TVL_USD, hasMinimumTvl, isExploreAssetVisible } from '../minTvl'

describe('hasMinimumTvl', () => {
  it('uses a $100 threshold', () => {
    expect(MIN_ASSET_TVL_USD).toBe(100)
  })

  it('hides assets at or below the threshold', () => {
    expect(hasMinimumTvl(0)).toBe(false)
    expect(hasMinimumTvl(99.99)).toBe(false)
    expect(hasMinimumTvl(100)).toBe(false)
  })

  it('shows assets above the threshold', () => {
    expect(hasMinimumTvl(100.01)).toBe(true)
    expect(hasMinimumTvl(1_000_000)).toBe(true)
  })

  it('hides non-finite values', () => {
    expect(hasMinimumTvl(NaN)).toBe(false)
    expect(hasMinimumTvl(-5)).toBe(false)
  })
})

describe('isExploreAssetVisible', () => {
  it('applies the USD minimum when the TVL in USD is known', () => {
    expect(isExploreAssetVisible({ totalTvlUsd: 500, hasLiquidity: true })).toBe(true)
    expect(isExploreAssetVisible({ totalTvlUsd: 50, hasLiquidity: true })).toBe(false)
    expect(isExploreAssetVisible({ totalTvlUsd: 500, tvlUsdKnown: true })).toBe(true)
  })

  // Regression (#108): with the trade reporter down there are no USD prices, every TVL is
  // $0 and the minimum used to hide every asset - Explore showed an empty table.
  it('shows an asset whose USD TVL is unknown when its pools hold liquidity', () => {
    expect(isExploreAssetVisible({ totalTvlUsd: 0, tvlUsdKnown: false, hasLiquidity: true })).toBe(
      true
    )
    expect(isExploreAssetVisible({ totalTvlUsd: 0, tvlUsdKnown: false, hasLiquidity: false })).toBe(
      false
    )
    expect(isExploreAssetVisible({ totalTvlUsd: 0, tvlUsdKnown: false })).toBe(false)
  })
})
