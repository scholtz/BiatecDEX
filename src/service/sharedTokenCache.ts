/**
 * One token per key, shared by every concurrent caller and reused for `ttlMs`.
 * A failed fetch is forgotten at once, so the next caller tries again.
 */
export const createSharedTokenCache = (
  fetch: () => Promise<string>,
  options: { ttlMs: number; now?: () => number }
) => {
  const now = options.now ?? (() => Date.now())
  const entries = new Map<string, { at: number; token: Promise<string> }>()
  return {
    get(key: string): Promise<string> {
      const hit = entries.get(key)
      if (hit && now() - hit.at < options.ttlMs) return hit.token
      const token = fetch()
      const entry = { at: now(), token }
      entries.set(key, entry)
      token.catch(() => {
        if (entries.get(key) === entry) entries.delete(key)
      })
      return token
    }
  }
}
