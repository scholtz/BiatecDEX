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
  // The caller's own cancellation is not the reporter failing.
  if (error.code === 'ERR_CANCELED') return false
  const status = error.response?.status
  if (status === undefined) return true
  return status === 502 || status === 503 || status === 504
}

export interface TradeApiBreaker {
  /**
   * 'pass' (closed), 'probe' (half-open: this request holds the one probe slot) or
   * 'blocked' (fail fast).
   */
  acquire(key: string): 'pass' | 'probe' | 'blocked'
  /** What `acquire` would answer now, WITHOUT claiming the probe slot. */
  peek(key: string): 'pass' | 'probe' | 'blocked'
  /** Whether a request to `key` may be sent now (claims the probe slot when half-open). */
  tryAcquire(key: string): boolean
  recordSuccess(key: string): void
  /** Start time of the probe holding the slot (its identity), or null. */
  currentProbe(key: string): number | null
  /**
   * A request ended with neither an answer nor an outage (e.g. cancelled): frees the probe
   * slot - only if `probe` (from currentProbe at acquire time) still holds it.
   */
  releaseProbe(key: string, probe?: number | null): void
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
  lastFailureAt: number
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
  // POLICY - accepted trade-offs, frozen after several review rounds (#108):
  // - counts only "reporter unreachable" signals (no answer, timeout, 502/503/504); a
  //   running reporter's 404/429/500 never opens it, and any HTTP answer closes it;
  // - opens on 2 consecutive failures of different endpoints, or 3 of the same one (a
  //   slow link timing out one big call is not an outage, a reporter hanging on it is);
  // - failures older than the cooldown are forgotten (two failures an hour apart are
  //   not an outage);
  // - a false trip only costs 30 s on the (correct, slower) on-chain path, a missed
  //   outage costs a 12 s wait per request - so it errs towards tripping.
  const sameEndpointThreshold = failureThreshold + 1
  const tripped = (entry: BreakerEntry | undefined): boolean =>
    !!entry &&
    entry.failures >= failureThreshold &&
    (failureThreshold === 1 || entry.endpoints.size >= 2 || entry.failures >= sameEndpointThreshold)
  // Longest a probe may legitimately run (the 30 s large-payload deadline plus the ARC-14
  // token's algod round trip) before its slot is handed to another request.
  const probeTimeoutMs = options.probeTimeoutMs ?? 50_000
  const now = options.now ?? (() => Date.now())
  const entries = new Map<string, BreakerEntry>()

  const peek = (key: string): 'pass' | 'probe' | 'blocked' => {
    const entry = entries.get(key)
    if (!entry || !tripped(entry)) return 'pass'
    const t = now()
    if (t < entry.openUntil) return 'blocked'
    // Half-open: one probe at a time. A probe that never reported back (should not
    // happen - every request has a deadline) frees the slot after probeTimeoutMs.
    if (entry.probeStartedAt !== null && t - entry.probeStartedAt < probeTimeoutMs) {
      return 'blocked'
    }
    return 'probe'
  }
  const acquire = (key: string): 'pass' | 'probe' | 'blocked' => {
    const access = peek(key)
    if (access === 'probe') entries.get(key)!.probeStartedAt = now()
    return access
  }

  return {
    acquire,
    peek,
    tryAcquire(key) {
      return acquire(key) !== 'blocked'
    },
    recordSuccess(key) {
      entries.delete(key)
    },
    currentProbe(key) {
      return entries.get(key)?.probeStartedAt ?? null
    },
    releaseProbe(key, probe) {
      const entry = entries.get(key)
      if (!entry) return
      if (probe !== undefined && entry.probeStartedAt !== probe) return
      entry.probeStartedAt = null
    },
    recordFailure(key, endpoint = '') {
      const t = now()
      const stored = entries.get(key)
      // A failure older than the cooldown does not count towards a new one - unless the
      // breaker is already open (a failed probe comes after the cooldown and must re-open).
      const previous =
        stored && (tripped(stored) || t - stored.lastFailureAt <= cooldownMs) ? stored : undefined
      const endpoints = new Set(previous?.endpoints ?? [])
      endpoints.add(endpoint)
      entries.set(key, {
        failures: (previous?.failures ?? 0) + 1,
        endpoints,
        lastFailureAt: t,
        openUntil: t + cooldownMs,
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
