import { describe, it, expect } from 'vitest'
import { AxiosError, AxiosHeaders } from 'axios'
import {
  createTradeApiBreaker,
  isTradeApiOutage,
  TradeApiUnavailableError
} from '@/service/tradeApiHealth'

const httpError = (status: number) =>
  new AxiosError('fail', 'ERR_BAD_RESPONSE', undefined, undefined, {
    status,
    statusText: '',
    headers: {},
    config: { headers: new AxiosHeaders() },
    data: null
  })

describe('isTradeApiOutage', () => {
  it('treats network errors, timeouts and gateway errors as an outage', () => {
    expect(isTradeApiOutage(new AxiosError('Network Error', 'ERR_NETWORK'))).toBe(true)
    expect(isTradeApiOutage(new AxiosError('timeout', 'ECONNABORTED'))).toBe(true)
    expect(isTradeApiOutage(new AxiosError('timeout', 'ETIMEDOUT'))).toBe(true)
    expect(isTradeApiOutage(httpError(502))).toBe(true)
    expect(isTradeApiOutage(httpError(503))).toBe(true)
    expect(isTradeApiOutage(httpError(504))).toBe(true)
  })

  it('does not treat an answer of a running reporter as an outage', () => {
    // a rate limit or one failing endpoint must not push every page onto the chain
    expect(isTradeApiOutage(httpError(429))).toBe(false)
    expect(isTradeApiOutage(httpError(500))).toBe(false)
    expect(isTradeApiOutage(httpError(404))).toBe(false)
    expect(isTradeApiOutage(new AxiosError('canceled', 'ERR_CANCELED'))).toBe(false)
    expect(isTradeApiOutage(httpError(400))).toBe(false)
    expect(isTradeApiOutage(new Error('boom'))).toBe(false)
    expect(isTradeApiOutage(undefined)).toBe(false)
  })

  it('never counts its own fast-fail as a new outage (would extend the cooldown forever)', () => {
    expect(isTradeApiOutage(new TradeApiUnavailableError('https://x'))).toBe(false)
  })
})

describe('createTradeApiBreaker', () => {
  const setup = (cooldownMs = 30_000) => {
    let now = 1_000_000
    const breaker = createTradeApiBreaker({ cooldownMs, failureThreshold: 1, now: () => now })
    return { breaker, advance: (ms: number) => (now += ms) }
  }

  it('opens only after consecutive failures of different endpoints; a success resets', () => {
    const breaker = createTradeApiBreaker({ failureThreshold: 2, now: () => 0 })
    breaker.recordFailure('a', '/api/pool')
    expect(breaker.isOpen('a')).toBe(false)
    expect(breaker.tryAcquire('a')).toBe(true)
    breaker.recordSuccess('a')
    breaker.recordFailure('a', '/api/pool')
    expect(breaker.isOpen('a')).toBe(false)
    breaker.recordFailure('a', '/api/asset-stat')
    expect(breaker.isOpen('a')).toBe(true)
    expect(breaker.tryAcquire('a')).toBe(false)
  })

  // Review finding: one slow endpoint on a slow connection (e.g. two trade-history pages
  // timing out) must not mark the whole reporter down.
  // Review finding: two failures an hour apart are not an outage.
  it('forgets failures older than the cooldown', () => {
    let now = 0
    const breaker = createTradeApiBreaker({
      cooldownMs: 30_000,
      failureThreshold: 2,
      now: () => now
    })
    breaker.recordFailure('a', '/api/pool')
    now += 60 * 60_000
    breaker.recordFailure('a', '/api/asset')
    expect(breaker.isOpen('a')).toBe(false)
    breaker.recordFailure('a', '/api/trade')
    expect(breaker.isOpen('a')).toBe(true)
  })

  it('a failed probe re-opens it even though the probe comes after the cooldown', () => {
    let now = 0
    const breaker = createTradeApiBreaker({
      cooldownMs: 30_000,
      failureThreshold: 2,
      now: () => now
    })
    breaker.recordFailure('a', '/api/pool')
    breaker.recordFailure('a', '/api/asset')
    now += 30_000
    expect(breaker.tryAcquire('a')).toBe(true)
    now += 12_000 // the probe times out
    breaker.recordFailure('a', '/api/pool')
    expect(breaker.isOpen('a')).toBe(true)
    expect(breaker.tryAcquire('a')).toBe(false)
  })

  it('releaseProbe frees the slot of a probe that ended without an answer', () => {
    let now = 0
    const breaker = createTradeApiBreaker({
      cooldownMs: 30_000,
      failureThreshold: 1,
      now: () => now
    })
    breaker.recordFailure('a', '/api/pool')
    now += 30_000
    expect(breaker.tryAcquire('a')).toBe(true)
    expect(breaker.tryAcquire('a')).toBe(false)
    breaker.releaseProbe('a')
    expect(breaker.tryAcquire('a')).toBe(true)
  })

  it('releaseProbe with an older probe identity does not free a newer probe', () => {
    let now = 0
    const breaker = createTradeApiBreaker({
      cooldownMs: 30_000,
      probeTimeoutMs: 50_000,
      failureThreshold: 1,
      now: () => now
    })
    breaker.recordFailure('a', '/api/pool')
    now += 30_000
    expect(breaker.acquire('a')).toBe('probe')
    const stuck = breaker.currentProbe('a')
    now += 50_000 // the first probe is stuck: a new one is admitted
    expect(breaker.acquire('a')).toBe('probe')
    breaker.releaseProbe('a', stuck)
    expect(breaker.acquire('a')).toBe('blocked')
  })

  it('needs one more failure when only one endpoint keeps failing', () => {
    const breaker = createTradeApiBreaker({ failureThreshold: 2, now: () => 0 })
    breaker.recordFailure('a', '/api/trade')
    breaker.recordFailure('a', '/api/trade')
    expect(breaker.isOpen('a')).toBe(false)
    expect(breaker.tryAcquire('a')).toBe(true)
    // ...but a reporter hanging on that one endpoint is still detected
    breaker.recordFailure('a', '/api/trade')
    expect(breaker.isOpen('a')).toBe(true)
  })

  it('lets requests through while the reporter is healthy', () => {
    const { breaker } = setup()
    expect(breaker.tryAcquire('a')).toBe(true)
    expect(breaker.tryAcquire('a')).toBe(true)
    expect(breaker.isOpen('a')).toBe(false)
  })

  it('opens after a failure and fails fast during the cooldown, per key', () => {
    const { breaker, advance } = setup()
    breaker.recordFailure('a')
    expect(breaker.isOpen('a')).toBe(true)
    expect(breaker.tryAcquire('a')).toBe(false)
    advance(29_999)
    expect(breaker.tryAcquire('a')).toBe(false)
    // another network is unaffected
    expect(breaker.tryAcquire('b')).toBe(true)
  })

  it('lets exactly one probe through after the cooldown', () => {
    const { breaker, advance } = setup()
    breaker.recordFailure('a')
    advance(30_000)
    expect(breaker.tryAcquire('a')).toBe(true)
    expect(breaker.tryAcquire('a')).toBe(false)
  })

  it('closes when the probe succeeds', () => {
    const { breaker, advance } = setup()
    breaker.recordFailure('a')
    advance(30_000)
    expect(breaker.tryAcquire('a')).toBe(true)
    breaker.recordSuccess('a')
    expect(breaker.isOpen('a')).toBe(false)
    expect(breaker.tryAcquire('a')).toBe(true)
    expect(breaker.tryAcquire('a')).toBe(true)
  })

  it('re-opens for another cooldown when the probe fails', () => {
    const { breaker, advance } = setup()
    breaker.recordFailure('a')
    advance(30_000)
    expect(breaker.tryAcquire('a')).toBe(true)
    breaker.recordFailure('a')
    expect(breaker.tryAcquire('a')).toBe(false)
    advance(29_999)
    expect(breaker.tryAcquire('a')).toBe(false)
    advance(1)
    expect(breaker.tryAcquire('a')).toBe(true)
  })

  it('does not get stuck when a probe never reports back', () => {
    const { breaker, advance } = setup()
    breaker.recordFailure('a')
    advance(30_000)
    expect(breaker.tryAcquire('a')).toBe(true)
    // the probe vanished (no success/failure recorded): a new probe is allowed later
    advance(60_000)
    expect(breaker.tryAcquire('a')).toBe(true)
  })

  it('keeps the probe slot for as long as the slowest request may legitimately run', () => {
    let now = 0
    const breaker = createTradeApiBreaker({
      cooldownMs: 30_000,
      probeTimeoutMs: 40_000,
      failureThreshold: 1,
      now: () => now
    })
    breaker.recordFailure('a')
    now += 30_000
    expect(breaker.tryAcquire('a')).toBe(true)
    // asset-stat (30 s) + ARC-14 token (5 s) still running: no second probe
    now += 35_000
    expect(breaker.tryAcquire('a')).toBe(false)
    now += 5_000
    expect(breaker.tryAcquire('a')).toBe(true)
  })
})
