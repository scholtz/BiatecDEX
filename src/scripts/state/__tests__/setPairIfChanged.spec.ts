import { describe, it, expect } from 'vitest'
import { setPairIfChanged, type StorePair } from '../setPairIfChanged'
import type { IAsset } from '@/interface/IAsset'

const makeAsset = (overrides: Partial<IAsset>): IAsset => ({
  assetId: 0,
  name: 'Testnet Algorand',
  symbol: 'tAlgo',
  code: 'tAlgo',
  decimals: 6,
  isCurrency: true,
  isAsa: true,
  isArc200: false,
  quotes: [1, 10, 100, 1000],
  network: 'testnet-v1.0',
  precision: 1,
  ...overrides
})

const tAlgo = makeAsset({})
const usdc = makeAsset({ assetId: 10458941, name: 'USDC', symbol: 'USDC', code: 'USDC' })

describe('setPairIfChanged', () => {
  // #108: a placeholder registered without decimals (trade reporter down) is replaced in
  // the registry once the decimals are known; the store pair must take the corrected
  // object, or the order form keeps refusing and balances keep a 0-decimal scale.
  it('replaces a decimals placeholder with the corrected asset', () => {
    const placeholder = makeAsset({
      assetId: 123,
      code: 'asa123',
      decimals: 0,
      decimalsUnknown: true
    })
    const state = { pair: { invert: false, asset: placeholder, currency: tAlgo } as StorePair }
    const corrected = makeAsset({ assetId: 123, code: 'asa123', decimals: 6 })
    expect(setPairIfChanged(state, { invert: false, asset: corrected, currency: tAlgo })).toBe(true)
    expect(state.pair.asset.decimals).toBe(6)
    // and converges: the same corrected pair again is a no-op
    expect(
      setPairIfChanged(state, { invert: false, asset: { ...corrected }, currency: tAlgo })
    ).toBe(false)
  })

  it('does not touch the store when the pair is semantically identical', () => {
    const state = { pair: { invert: false, asset: usdc, currency: tAlgo } as StorePair }
    const before = state.pair
    // Fresh object with fresh (but equal) asset objects — the exact shape every
    // sync function produces on every run. Writing it unconditionally replaced
    // store.state.pair with a new object each pass, re-triggering every watcher
    // of the pair and feeding endless reactive cascades (browser RESULT_CODE_HUNG;
    // Vue's recursive-update detection is dev-only and cannot save production).
    const changed = setPairIfChanged(state, {
      invert: true, // invert intentionally differs — no consumer reads it
      asset: { ...usdc },
      currency: { ...tAlgo }
    })
    expect(changed).toBe(false)
    expect(state.pair).toBe(before)
  })

  it('replaces the pair when the asset side actually changed', () => {
    const state = { pair: { invert: false, asset: usdc, currency: tAlgo } as StorePair }
    const next = { invert: false, asset: tAlgo, currency: usdc }
    expect(setPairIfChanged(state, next)).toBe(true)
    expect(state.pair).toBe(next)
  })

  it('replaces the pair when the same code points to another network', () => {
    const state = { pair: { invert: false, asset: usdc, currency: tAlgo } as StorePair }
    const mainnetUsdc = makeAsset({
      assetId: 31566704,
      code: 'USDC',
      name: 'USDC',
      network: 'mainnet-v1.0'
    })
    expect(setPairIfChanged(state, { invert: false, asset: mainnetUsdc, currency: tAlgo })).toBe(
      true
    )
  })

  it('writes when there is no pair yet', () => {
    // StorePair itself is non-optional; this simulates the store's not-yet-initialized state.
    const state = { pair: undefined as unknown as StorePair }
    expect(setPairIfChanged(state, { invert: false, asset: usdc, currency: tAlgo })).toBe(true)
  })

  // #110: an alias and the code it names (mainnet USDC -> USD) resolve to ONE asset; such a
  // "pair" is never written (pools, depth and deposits would run for an asset vs itself).
  it('never writes the same asset on both sides', () => {
    const state = { pair: { invert: false, asset: usdc, currency: tAlgo } as StorePair }
    const alias = { ...usdc, code: 'USDC-alias' }
    expect(setPairIfChanged(state, { invert: false, asset: usdc, currency: alias })).toBe(false)
    expect(state.pair.asset).toBe(usdc)
    expect(state.pair.currency).toBe(tAlgo)
  })
})
