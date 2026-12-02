import axios, { type AxiosInstance, type AxiosRequestConfig } from 'axios'
import { getSharedAuthToken, invalidateSharedAuthToken } from '../service/authService'
import {
  isTradeApiOutage,
  tradeApiBreaker,
  TradeApiUnavailableError
} from '../service/tradeApiHealth'

/**
 * Deadline of one trade reporter request. Without it a hanging reporter kept every
 * page empty and the on-chain fallbacks never ran (#108). Callers downloading a big
 * payload (asset-stat, ~2 MB) pass a longer `timeout` explicitly.
 */
export const TRADE_API_TIMEOUT_MS = 12_000

/**
 * Hang guard for the shared ARC-14 token (algod round trip + one ARC-76 derivation, which
 * can take a few seconds on a phone): generous, it only stops a hanging algod from stalling
 * every request.
 */
const AUTH_TOKEN_TIMEOUT_MS = 15_000

// A shared axios instance used by the generated client and service/tradeApi.ts - i.e. only
// for the trade reporter (AVMTradeReporter) API.
const instance: AxiosInstance = axios.create({
  baseURL:
    (import.meta as { env?: Record<string, string | undefined> })?.env?.VITE_API_BASE_URL ||
    'https://api.algorand.scan.biatec.io',
  timeout: TRADE_API_TIMEOUT_MS
})

const urlOf = (config: AxiosRequestConfig): URL | null => {
  try {
    return new URL(config.url ?? '', config.baseURL ?? undefined)
  } catch {
    return null
  }
}
const originOf = (config: AxiosRequestConfig): string | null => urlOf(config)?.origin ?? null

const withDeadline = <T>(promise: Promise<T>, ms: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out')), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })

instance.interceptors.request.use(async (cfg) => {
  // A reporter that just failed is skipped for a cooldown, so callers reach their
  // on-chain fallback at once instead of each waiting for its own timeout.
  const origin = originOf(cfg)
  if (origin && !tradeApiBreaker.tryAcquire(origin)) {
    throw new TradeApiUnavailableError(origin)
  }
  // Attach ARC-0014 Authorization automatically, unless the caller set one.
  if (!cfg.headers.has('Authorization')) {
    try {
      cfg.headers.set(
        'Authorization',
        await withDeadline(getSharedAuthToken(), AUTH_TOKEN_TIMEOUT_MS)
      )
    } catch {
      // ignore token failures; request proceeds unauthenticated
    }
  }
  return cfg
})

instance.interceptors.response.use(
  (response) => {
    const origin = originOf(response.config)
    if (origin) tradeApiBreaker.recordSuccess(origin)
    return response
  },
  // `unknown`: a rejected request carries an untyped reason; it is narrowed below and
  // passed on unchanged.
  (error: unknown) => {
    if (axios.isAxiosError(error) && error.config) {
      const url = urlOf(error.config)
      const origin = url?.origin ?? null
      if (origin && isTradeApiOutage(error)) tradeApiBreaker.recordFailure(origin, url?.pathname)
      // Any other HTTP answer (404, 401, ...) proves the reporter is reachable: close the
      // breaker, or a probe answered with a 4xx would keep it half-open.
      else if (origin && error.response) tradeApiBreaker.recordSuccess(origin)
      // A rejected ARC-14 token is not reused for the rest of its cache lifetime.
      if (error.response?.status === 401) invalidateSharedAuthToken()
    }
    return Promise.reject(error)
  }
)

export const axiosInstance = <R = unknown>(config: AxiosRequestConfig) => {
  return instance.request<R>(config)
}
