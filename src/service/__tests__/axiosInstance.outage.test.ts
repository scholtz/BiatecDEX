import { describe, it, expect, vi, beforeEach } from 'vitest'
import { AxiosError, AxiosHeaders, type InternalAxiosRequestConfig } from 'axios'

const getAuthToken = vi.fn<() => Promise<string>>()
const invalidateSharedAuthToken = vi.fn()
vi.mock('@/service/authService', () => ({
  getSharedAuthToken: () => getAuthToken(),
  invalidateSharedAuthToken: () => invalidateSharedAuthToken()
}))

import { axiosInstance, TRADE_API_TIMEOUT_MS } from '@/api/axios-instance'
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
    await axiosInstance({ url: `${freshBase()}/api/pool`, adapter })
    expect(TRADE_API_TIMEOUT_MS).toBeGreaterThan(0)
    expect(TRADE_API_TIMEOUT_MS).toBeLessThanOrEqual(15_000)
    expect(adapter.mock.calls[0]![0].timeout).toBe(TRADE_API_TIMEOUT_MS)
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

  it('drops the shared ARC-14 token when the reporter answers 401', async () => {
    const unauthorized = vi.fn((config: InternalAxiosRequestConfig) =>
      Promise.reject(
        new AxiosError('unauthorized', 'ERR_BAD_REQUEST', config, undefined, {
          status: 401,
          statusText: '',
          headers: {},
          config: { headers: new AxiosHeaders() },
          data: null
        })
      )
    )
    invalidateSharedAuthToken.mockClear()
    await expect(
      axiosInstance({ url: `${freshBase()}/api/pool`, adapter: unauthorized })
    ).rejects.toThrow()
    expect(invalidateSharedAuthToken).toHaveBeenCalledTimes(1)
  })

  it('does not wait forever for the ARC-14 token (algod hanging)', async () => {
    vi.useFakeTimers()
    try {
      getAuthToken.mockReturnValue(new Promise<string>(() => {}))
      const adapter = vi.fn(ok)
      const request = axiosInstance({ url: `${freshBase()}/api/pool`, adapter })
      await vi.advanceTimersByTimeAsync(20_000)
      await request
      expect(adapter).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
})
