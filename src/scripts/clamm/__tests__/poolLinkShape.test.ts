import { describe, it, expect } from 'vitest'
import { poolLinkShape } from '@/scripts/clamm/poolLinkShape'

describe('poolLinkShape (#110)', () => {
  it('a single-price pool opens as a wall', () => {
    expect(poolLinkShape(1.5, 1.5)).toEqual({ shape: 'wall' })
  })

  it('a pool on a width grid opens focused on that width', () => {
    // wide bins 1000-2000-5000
    expect(poolLinkShape(1000, 5000)).toEqual({ shape: 'focused', tickType: 'wide' })
    // normal bins ... 1400, 1600 ...
    expect(poolLinkShape(1400, 1600).shape).toBe('focused')
  })

  // A legacy pool (536-2140) is on no grid: a bin shape would fund other pools.
  it('a pool off every grid opens in single (joins exactly that pool)', () => {
    expect(poolLinkShape(536, 2140)).toEqual({ shape: 'single' })
  })

  it('an explicit width the pool is not on opens in single', () => {
    expect(poolLinkShape(1400, 1600, 'wide')).toEqual({ shape: 'single' })
    expect(poolLinkShape(1000, 2000, 'normal')).toEqual({ shape: 'focused', tickType: 'normal' })
  })
})
