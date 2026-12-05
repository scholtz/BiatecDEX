import { describe, it, expect, vi, beforeEach } from 'vitest'
import { AxiosError, AxiosHeaders, type InternalAxiosRequestConfig } from 'axios'

const getAuthToken = vi.fn<() => Promise<string>>()
vi.mock('@/service/authService', () => ({ getAuthToken: () => getAuthToken() }))

import {
  axiosInstance,
  TRADE_API_SLOW_TIMEOUT_MS,
  TRADE_API_TIMEOUT_MS
} from '@/api/axios-instance'
import { tradeApiBreaker, TradeApiUnavailableError } from '@/service/tradeApiHealth'

let host = 0
const freshBase = () => `https://reporter-${++host}.example`

const ok = (config: InternalAxiosRequestConfig) =>
  Promise.resolve({ data: [1], status: 200, statusText: 'OK', headers: {}, config })

beforeEach(() => {
  getAuthToken.mockReset()
  getAuthToken.mockResolvedValue('SigTx token')
})

describe('axiosInstance (trade reporter client)', () => {
  it('gives every request a timeout so a hanging reporter cannot block the page', async () => {
    const adapter = vi.fn(ok)
    await axiosInstance({ url: `${freshBase()}/api/asset`, adapter })
    expect(TRADE_API_TIMEOUT_MS).toBeGreaterThan(0)
    expect(TRADE_API_TIMEOUT_MS).toBeLessThanOrEqual(15_000)
    expect(adapter.mock.calls[0]![0].timeout).toBe(TRADE_API_TIMEOUT_MS)
  })

  it('gives the known-heavy endpoints a longer deadline', async () => {
    const adapter = vi.fn(ok)
    await axiosInstance({ url: `${freshBase()}/api/trade`, adapter })
    expect(adapter.mock.calls[0]![0].timeout).toBe(TRADE_API_SLOW_TIMEOUT_MS)
  })

  it('keeps an explicit per-request timeout', async () => {
    const adapter = vi.fn(ok)
    await axiosInstance({ url: `${freshBase()}/api/asset-stat`, adapter, timeout: 30_000 })
    expect(adapter.mock.calls[0]![0].timeout).toBe(30_000)
  })

  it('fails fast without a network call once the reporter has failed', async () => {
    const base = freshBase()
    // Like the real XHR adapter, the error carries the request config.
    const failing = vi.fn((config: InternalAxiosRequestConfig) =>
      Promise.reject(new AxiosError('Network Error', 'ERR_NETWORK', config))
    )
    await expect(axiosInstance({ url: `${base}/api/pool`, adapter: failing })).rejects.toThrow()
    await expect(
      axiosInstance({ url: `${base}/api/asset-stat`, adapter: failing })
    ).rejects.toThrow()
    const second = vi.fn(ok)
    await expect(
      axiosInstance({ url: `${base}/api/asset`, adapter: second })
    ).rejects.toBeInstanceOf(TradeApiUnavailableError)
    expect(second).not.toHaveBeenCalled()
    // the fast-fail itself must not keep the breaker open longer
    expect(tradeApiBreaker.isOpen(new URL(base).origin)).toBe(true)
  })

  it('treats a 5xx answer as an outage too', async () => {
    const base = freshBase()
    const failing = vi.fn((config: InternalAxiosRequestConfig) =>
      Promise.reject(
        new AxiosError('bad gateway', 'ERR_BAD_RESPONSE', config, undefined, {
          status: 502,
          statusText: '',
          headers: {},
          config: { headers: new AxiosHeaders() },
          data: null
        })
      )
    )
    await expect(axiosInstance({ url: `${base}/api/pool`, adapter: failing })).rejects.toThrow()
    await expect(
      axiosInstance({ url: `${base}/api/asset-stat`, adapter: failing })
    ).rejects.toThrow()
    expect(tradeApiBreaker.isOpen(new URL(base).origin)).toBe(true)
  })

  it('does not open the breaker on a 404', async () => {
    const base = freshBase()
    const notFound = vi.fn((config: InternalAxiosRequestConfig) =>
      Promise.reject(
        new AxiosError('nf', 'ERR_BAD_REQUEST', config, undefined, {
          status: 404,
          statusText: '',
          headers: {},
          config: { headers: new AxiosHeaders() },
          data: null
        })
      )
    )
    await expect(axiosInstance({ url: `${base}/api/x`, adapter: notFound })).rejects.toThrow()
    expect(tradeApiBreaker.isOpen(new URL(base).origin)).toBe(false)
  })

  // Review finding: a probe answered with a 4xx left the probe slot taken, so the breaker
  // stayed half-open (failing every request) although the reporter had recovered.
  it('closes the breaker when the probe gets any HTTP answer, even a 4xx', async () => {
    vi.useFakeTimers()
    try {
      const base = freshBase()
      const origin = new URL(base).origin
      const down = vi.fn((config: InternalAxiosRequestConfig) =>
        Promise.reject(new AxiosError('Network Error', 'ERR_NETWORK', config))
      )
      await expect(axiosInstance({ url: `${base}/api/pool`, adapter: down })).rejects.toThrow()
      await expect(
        axiosInstance({ url: `${base}/api/asset-stat`, adapter: down })
      ).rejects.toThrow()
      expect(tradeApiBreaker.isOpen(origin)).toBe(true)
      await vi.advanceTimersByTimeAsync(31_000)
      const notFound = vi.fn((config: InternalAxiosRequestConfig) =>
        Promise.reject(
          new AxiosError('nf', 'ERR_BAD_REQUEST', config, undefined, {
            status: 404,
            statusText: '',
            headers: {},
            config: { headers: new AxiosHeaders() },
            data: null
          })
        )
      )
      await expect(axiosInstance({ url: `${base}/api/x`, adapter: notFound })).rejects.toThrow()
      expect(tradeApiBreaker.isOpen(origin)).toBe(false)
      const next = vi.fn(ok)
      await axiosInstance({ url: `${base}/api/pool`, adapter: next })
      expect(next).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('axiosInstance probe ownership and slow paths (#110)', () => {
  it('a reporter under a path prefix still gets the slow-endpoint deadline', async () => {
    const adapter = vi.fn(ok)
    await axiosInstance({ url: `${freshBase()}/reporter/api/trade`, adapter })
    expect(adapter.mock.calls[0]![0].timeout).toBe(TRADE_API_SLOW_TIMEOUT_MS)
  })

  it('a cancelled request that is not the probe does not free the probe slot', async () => {
    const base = freshBase()
    const release = vi.spyOn(tradeApiBreaker, 'releaseProbe')
    const cancelled = vi.fn((config: InternalAxiosRequestConfig) =>
      Promise.reject(new AxiosError('canceled', 'ERR_CANCELED', config))
    )
    await expect(axiosInstance({ url: `${base}/api/asset`, adapter: cancelled })).rejects.toThrow()
    expect(release).not.toHaveBeenCalled()
    release.mockRestore()
  })

  // Review (#110): the token (algod, no deadline) is awaited BEFORE the breaker is asked -
  // a half-open probe slot claimed first was held for the whole token wait.
  it('does not touch the breaker while the auth token is still pending', async () => {
    let resolveToken: (token: string) => void = () => undefined
    getAuthToken.mockReturnValueOnce(new Promise<string>((resolve) => (resolveToken = resolve)))
    const acquire = vi.spyOn(tradeApiBreaker, 'acquire')
    const adapter = vi.fn(ok)
    const request = axiosInstance({ url: `${freshBase()}/api/asset`, adapter })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(acquire).not.toHaveBeenCalled()
    resolveToken('SigTx token')
    await request
    expect(acquire).toHaveBeenCalledTimes(1)
    acquire.mockRestore()
  })

  // Review (#110): an open breaker fails fast BEFORE the token (an algod round trip with no
  // deadline) - only the probe claim waits for it.
  it('fails fast on an open breaker without waiting for the auth token', async () => {
    const base = freshBase()
    const failing = vi.fn((config: InternalAxiosRequestConfig) =>
      Promise.reject(new AxiosError('Network Error', 'ERR_NETWORK', config))
    )
    await expect(axiosInstance({ url: `${base}/api/pool`, adapter: failing })).rejects.toThrow()
    await expect(
      axiosInstance({ url: `${base}/api/asset-stat`, adapter: failing })
    ).rejects.toThrow()
    getAuthToken.mockReset()
    getAuthToken.mockReturnValue(new Promise<string>(() => undefined))
    await expect(
      axiosInstance({ url: `${base}/api/asset`, adapter: vi.fn(ok) })
    ).rejects.toBeInstanceOf(TradeApiUnavailableError)
    expect(getAuthToken).not.toHaveBeenCalled()
  })

  // Review (#110): a probe rejected with a non-Axios error (transformRequest throwing) held
  // the half-open slot for 50 s - every other reporter call failed fast meanwhile.
  it('frees the probe slot when the probe fails with a non-Axios error', async () => {
    vi.useFakeTimers()
    try {
      const base = freshBase()
      const down = vi.fn((config: InternalAxiosRequestConfig) =>
        Promise.reject(new AxiosError('Network Error', 'ERR_NETWORK', config))
      )
      await expect(axiosInstance({ url: `${base}/api/pool`, adapter: down })).rejects.toThrow()
      await expect(
        axiosInstance({ url: `${base}/api/asset-stat`, adapter: down })
      ).rejects.toThrow()
      await vi.advanceTimersByTimeAsync(31_000)
      const adapter = vi.fn(ok)
      await expect(
        axiosInstance({
          url: `${base}/api/asset`,
          adapter,
          transformRequest: [
            () => {
              throw new TypeError('cannot serialize')
            }
          ]
        })
      ).rejects.toBeInstanceOf(TypeError)
      // The slot is free again: the next request is sent (as the new probe).
      const next = vi.fn(ok)
      await axiosInstance({ url: `${base}/api/pool`, adapter: next })
      expect(next).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
})
