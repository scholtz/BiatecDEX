import { isAxiosError } from 'axios'

// ---------------------------------------------------------------------------
// Trade reporter (AVMTradeReporter) outage handling.
//
// The reporter only accelerates the DEX (asset metadata, stats, pool index, trade
// history). Every view has an on-chain path, but a fallback only runs once the
// reporter call has FAILED - a hanging reporter used to keep every page empty
// forever (#108). So: every request has a deadline (axios-instance.ts), and once
// the reporter of a network failed, further requests to it fail immediately for a
// cooldown instead of each waiting for its own timeout. After the cooldown one
// probe request goes through; its outcome closes or re-opens the breaker.
// ---------------------------------------------------------------------------

/** Thrown instead of sending a request while the reporter is known to be down. */
export class TradeApiUnavailableError extends Error {
  constructor(public readonly origin: string) {
    super(`Trade reporter ${origin} is temporarily unavailable`)
    this.name = 'TradeApiUnavailableError'
  }
}

/**
 * True when an error means the reporter itself is unreachable (no answer, timeout, or
 * the gateway reporting the service down: 502/503/504). Not for an answer from a
 * running reporter (404, 429 rate limit, a 500 of one endpoint), and never for the
 * breaker's own fast-fail (counting that would extend the cooldown forever).
 */
// `unknown`: axios rejections (and anything thrown in an interceptor) are untyped; this
// narrows them.
export const isTradeApiOutage = (error: unknown): boolean => {
  if (error instanceof TradeApiUnavailableError) return false
  if (!isAxiosError(error)) return false
  const status = error.response?.status
  if (status === undefined) return true
  return status === 502 || status === 503 || status === 504
}

export interface TradeApiBreaker {
  /** Whether a request to `key` may be sent now (claims the probe slot when half-open). */
  tryAcquire(key: string): boolean
  recordSuccess(key: string): void
  /** `endpoint` (URL path): the breaker opens only once different endpoints failed. */
  recordFailure(key: string, endpoint?: string): void
  /** Whether `key` is currently considered down (cooldown running or awaiting a probe). */
  isOpen(key: string): boolean
}

interface BreakerEntry {
  /** consecutive outage failures; the breaker opens at `failureThreshold` */
  failures: number
  /** endpoints among those failures: one slow endpoint alone is not an outage */
  endpoints: Set<string>
  openUntil: number
  probeStartedAt: number | null
}

export const createTradeApiBreaker = (
  options: {
    cooldownMs?: number
    probeTimeoutMs?: number
    failureThreshold?: number
    now?: () => number
  } = {}
): TradeApiBreaker => {
  const cooldownMs = options.cooldownMs ?? 30_000
  // One lost request is not an outage; a hanging reporter fails every parallel request
  // of a page load at once, so the second consecutive failure - of a different endpoint
  // (one slow endpoint on a slow link is not an outage) - opens the breaker.
  const failureThreshold = Math.max(1, options.failureThreshold ?? 2)
  // A single endpoint failing again and again (e.g. sequential chunks of one call) also
  // trips it, just later.
  const sameEndpointThreshold = failureThreshold + 1
  const tripped = (entry: BreakerEntry | undefined): boolean =>
    !!entry &&
    entry.failures >= failureThreshold &&
    (failureThreshold === 1 || entry.endpoints.size >= 2 || entry.failures >= sameEndpointThreshold)
  // Longest a probe may legitimately run (the 30 s large-payload deadline + the 15 s
  // ARC-14 token guard) before its slot is handed to another request.
  const probeTimeoutMs = options.probeTimeoutMs ?? 50_000
  const now = options.now ?? (() => Date.now())
  const entries = new Map<string, BreakerEntry>()

  return {
    tryAcquire(key) {
      const entry = entries.get(key)
      if (!entry || !tripped(entry)) return true
      const t = now()
      if (t < entry.openUntil) return false
      // Half-open: one probe at a time. A probe that never reported back (should not
      // happen - every request has a deadline) frees the slot after probeTimeoutMs.
      if (entry.probeStartedAt !== null && t - entry.probeStartedAt < probeTimeoutMs) return false
      entry.probeStartedAt = t
      return true
    },
    recordSuccess(key) {
      entries.delete(key)
    },
    recordFailure(key, endpoint = '') {
      const previous = entries.get(key)
      const endpoints = new Set(previous?.endpoints ?? [])
      endpoints.add(endpoint)
      entries.set(key, {
        failures: (previous?.failures ?? 0) + 1,
        endpoints,
        openUntil: now() + cooldownMs,
        probeStartedAt: null
      })
    },
    isOpen(key) {
      return tripped(entries.get(key))
    }
  }
}

/** The app-wide breaker, keyed by the reporter's origin (one per network). */
export const tradeApiBreaker = createTradeApiBreaker()
