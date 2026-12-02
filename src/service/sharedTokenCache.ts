import { withTimeout } from '@/scripts/common/withTimeout'

/**
 * One token per key, shared by every concurrent caller and reused for `ttlMs`.
 * A fetch that fails - or hangs past `fetchTimeoutMs` - is forgotten at once, so the
 * next caller tries again; `invalidate` drops a token the server rejected.
 */
export const createSharedTokenCache = (options: {
  ttlMs: number
  fetchTimeoutMs?: number
  now?: () => number
}) => {
  const now = options.now ?? (() => Date.now())
  const entries = new Map<string, { at: number; token: Promise<string> }>()
  return {
    get(key: string, fetch: () => Promise<string>): Promise<string> {
      const hit = entries.get(key)
      if (hit && now() - hit.at < options.ttlMs) return hit.token
      const token =
        options.fetchTimeoutMs !== undefined
          ? withTimeout(fetch(), options.fetchTimeoutMs, 'Timed out creating the auth token')
          : fetch()
      const entry = { at: now(), token }
      entries.set(key, entry)
      token.catch(() => {
        if (entries.get(key) === entry) entries.delete(key)
      })
      return token
    },
    invalidate(key: string): void {
      entries.delete(key)
    }
  }
}
