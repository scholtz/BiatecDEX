import axios, { type AxiosInstance, type AxiosRequestConfig } from 'axios'
import { getAuthToken } from '../service/authService'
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
 * Endpoints whose answers are legitimately slow on a healthy reporter (big unfiltered
 * downloads, paged trade history with filters + sort, cross-DEX aggregation): they get
 * this deadline unless the caller set its own, so a slow answer is not taken for an outage.
 */
export const TRADE_API_SLOW_TIMEOUT_MS = 30_000
const SLOW_PATHS = ['/api/trade', '/api/aggregated-pool', '/api/pool', '/api/asset-stat']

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

// Requests that hold the breaker's half-open probe slot: only such a request may free the
// slot when it ends without an answer (#110) - not just any cancelled request.
// (value: the probe's start time - a newer probe admitted after a stuck one is not freed by
// the stuck one ending)
const probeRequests = new WeakMap<object, number | null>()

/**
 * Records the probe slot a request claimed, for the wrapper below: a rejection that is no
 * AxiosError (transformRequest throwing, ...) never reaches the release in the response
 * interceptor, and the slot would block every reporter call for 50 s. A class instance on
 * purpose: axios' config merge copies plain objects, which would hide the write.
 */
class ProbeHolder {
  origin: string | null = null
  probe: number | null = null
}
type ProbeHolderConfig = { probeHolder?: ProbeHolder }

instance.interceptors.request.use(async (cfg) => {
  const url = urlOf(cfg)
  const origin = url?.origin ?? null
  // A reporter that just failed is skipped for a cooldown, so callers reach their
  // on-chain fallback at once instead of each waiting for its own timeout - checked before
  // the token, which costs an algod round trip (peek: no probe slot is claimed yet).
  if (origin && tradeApiBreaker.peek(origin) === 'blocked') {
    throw new TradeApiUnavailableError(origin)
  }
  // Attach ARC-0014 Authorization automatically, unless the caller set one. BEFORE the
  // probe slot is claimed below: the token waits on algod (no deadline), and a half-open
  // probe slot claimed first would be held - every other request failing fast - for that
  // wait.
  if (!cfg.headers.has('Authorization')) {
    try {
      // Not under the request deadline: the token depends only on algod (not on the
      // reporter), and without algod neither the fallbacks nor trading work anyway.
      cfg.headers.set('Authorization', await getAuthToken())
    } catch {
      // ignore token failures; request proceeds unauthenticated
    }
  }
  // The breaker may have changed during the token wait: ask again, now claiming the slot.
  if (origin) {
    const access = tradeApiBreaker.acquire(origin)
    if (access === 'blocked') throw new TradeApiUnavailableError(origin)
    if (access === 'probe') {
      const probe = tradeApiBreaker.currentProbe(origin)
      probeRequests.set(cfg, probe)
      const holder = (cfg as ProbeHolderConfig).probeHolder
      if (holder) {
        holder.origin = origin
        holder.probe = probe
      }
    }
  }
  // endsWith: a reporter served under a path prefix (VITE_TRADE_API_*) matches too.
  if (
    cfg.timeout === TRADE_API_TIMEOUT_MS &&
    url &&
    SLOW_PATHS.some((path) => url.pathname.endsWith(path))
  ) {
    cfg.timeout = TRADE_API_SLOW_TIMEOUT_MS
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
      // Neither (e.g. cancelled): the half-open probe must not hold its slot for 50 s.
      else if (origin && probeRequests.has(error.config)) {
        tradeApiBreaker.releaseProbe(origin, probeRequests.get(error.config))
      }
    }
    return Promise.reject(error)
  }
)

export const axiosInstance = <R = unknown>(config: AxiosRequestConfig) => {
  const holder = new ProbeHolder()
  const request: AxiosRequestConfig & ProbeHolderConfig = { ...config, probeHolder: holder }
  // `unknown`: a rejected request carries an untyped reason; it is passed on unchanged.
  return instance.request<R>(request).catch((error: unknown) => {
    // An AxiosError was settled by the response interceptor (failure, answer or release).
    // The release is identity-guarded (only this request's own probe), so it is also safe for
    // an Axios error whose config the interceptor did not recognise (a cloned config).
    if (holder.origin !== null && !(axios.isAxiosError(error) && error.response)) {
      tradeApiBreaker.releaseProbe(holder.origin, holder.probe)
    }
    throw error
  })
}
