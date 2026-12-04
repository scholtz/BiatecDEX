import { describe, it, expect } from 'vitest'
import { formatAssetAmount } from '@/scripts/asset/formatAssetAmount'

describe('formatAssetAmount (#110)', () => {
  it('formats a base-unit amount with the asset decimals and symbol', () => {
    expect(formatAssetAmount(1_500_000n, { decimals: 6, symbol: 'USDC' }, 'en')).toBe(
      '1.500000 USDC'
    )
  })

  // A placeholder registered without decimals stores 0: 1.5 USDC would read 1,500,000.
  it('shows a dash instead of a guessed scale when the decimals are unknown', () => {
    expect(
      formatAssetAmount(1_500_000n, { decimals: 0, symbol: 'X', decimalsUnknown: true }, 'en')
    ).toBe('—')
  })
})
