import { describe, it, expect } from 'vitest'
import { poolLinkShape } from '@/scripts/clamm/poolLinkShape'

describe('poolLinkShape (#110)', () => {
  it('a single-price pool opens as a wall', () => {
    expect(poolLinkShape(1.5, 1.5)).toEqual({ shape: 'wall' })
  })

  it('invalid or inverted bounds are not a wall', () => {
    expect(poolLinkShape(2000, 1000)).toEqual({ shape: 'single' })
    expect(poolLinkShape(Number.NaN, 5)).toEqual({ shape: 'single' })
    expect(poolLinkShape(0, 0)).toEqual({ shape: 'single' })
  })

  it('a pool that is exactly one bin of a width opens focused on that width', () => {
    // wide bins 1000-2000-5000
    expect(poolLinkShape(1000, 2000)).toEqual({ shape: 'focused', tickType: 'wide' })
    // normal bins ... 1400, 1600 ...
    expect(poolLinkShape(1400, 1600)).toEqual({ shape: 'focused', tickType: 'normal' })
  })

  // Review: a pool spanning several bins (1000-5000 = two wide bins) is not one bin - a bin
  // shape would fund the bins inside it, never the pool.
  it('a pool spanning several bins opens in single', () => {
    expect(poolLinkShape(1000, 5000)).toEqual({ shape: 'single' })
    expect(poolLinkShape(1400, 1800)).toEqual({ shape: 'single' })
  })

  // A legacy pool (536-2140) is on no grid: a bin shape would fund other pools.
  it('a pool off every grid opens in single (joins exactly that pool)', () => {
    expect(poolLinkShape(536, 2140)).toEqual({ shape: 'single' })
  })

  it('an explicit width the pool is not on opens in single', () => {
    expect(poolLinkShape(1400, 1600, 'wide')).toEqual({ shape: 'single' })
    // 1000-2000 on normal ticks is many normal bins
    expect(poolLinkShape(1000, 2000, 'normal')).toEqual({ shape: 'single' })
    expect(poolLinkShape(1000, 1100, 'normal')).toEqual({ shape: 'focused', tickType: 'normal' })
  })
})
