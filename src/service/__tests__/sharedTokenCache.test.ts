import { describe, it, expect, vi } from 'vitest'
import { createSharedTokenCache } from '@/service/sharedTokenCache'

describe('createSharedTokenCache', () => {
  // #108 review: every reporter request derived its own ARC-76 key (PBKDF2, ~1M rounds)
  // in parallel; under the request deadline that sent requests unauthenticated on phones.
  it('shares one in-flight token between parallel callers', async () => {
    let resolve: (v: string) => void = () => {}
    const fetch = vi.fn(() => new Promise<string>((r) => (resolve = r)))
    const cache = createSharedTokenCache(fetch, { ttlMs: 60_000, now: () => 0 })
    const a = cache.get('net')
    const b = cache.get('net')
    resolve('token-1')
    expect(await a).toBe('token-1')
    expect(await b).toBe('token-1')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('reuses the token until it expires, per key', async () => {
    let now = 0
    let n = 0
    const fetch = vi.fn(async () => `token-${++n}`)
    const cache = createSharedTokenCache(fetch, { ttlMs: 60_000, now: () => now })
    expect(await cache.get('net')).toBe('token-1')
    now += 59_999
    expect(await cache.get('net')).toBe('token-1')
    expect(await cache.get('other')).toBe('token-2')
    now += 1
    expect(await cache.get('net')).toBe('token-3')
  })

  it('does not keep a failed fetch', async () => {
    const fetch = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('algod down'))
      .mockResolvedValueOnce('token-ok')
    const cache = createSharedTokenCache(fetch, { ttlMs: 60_000, now: () => 0 })
    await expect(cache.get('net')).rejects.toThrow('algod down')
    expect(await cache.get('net')).toBe('token-ok')
  })
})
