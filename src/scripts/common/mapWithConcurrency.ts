export type Settled<R> = { ok: true; value: R } | { ok: false; error: Error }

/**
 * Runs `fn` over `items` with at most `limit` calls in flight, results in input
 * order. Every item settles (a throw becomes `{ ok: false }`), so one failing
 * pool/asset lookup never discards the others. A non-finite or < 1 limit runs
 * one at a time.
 */
export const mapWithConcurrency = async <T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<Settled<R>[]> => {
  const results: Settled<R>[] = new Array(items.length)
  const workers = Math.min(
    items.length,
    Number.isFinite(limit) && limit >= 1 ? Math.floor(limit) : 1
  )
  let next = 0
  const worker = async () => {
    // Each iteration claims a distinct index; the guard caps a worker at items.length rounds.
    for (let guard = 0; guard < items.length && next < items.length; guard++) {
      const index = next++
      try {
        results[index] = { ok: true, value: await fn(items[index]!, index) }
      } catch (e) {
        results[index] = { ok: false, error: e instanceof Error ? e : new Error(String(e)) }
      }
    }
  }
  await Promise.all(Array.from({ length: workers }, worker))
  return results
}
