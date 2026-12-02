import { describe, it, expect } from 'vitest'
import { mapWithConcurrency } from '@/scripts/common/mapWithConcurrency'

const tick = () => new Promise((r) => setTimeout(r, 1))

describe('mapWithConcurrency', () => {
  it('keeps the input order in the results', async () => {
    const out = await mapWithConcurrency([3, 1, 2], 2, async (n) => {
      await new Promise((r) => setTimeout(r, n))
      return n * 10
    })
    expect(out.map((r) => (r.ok ? r.value : null))).toEqual([30, 10, 20])
  })

  it('never runs more than the limit at once', async () => {
    let running = 0
    let peak = 0
    await mapWithConcurrency(
      Array.from({ length: 20 }, (_, i) => i),
      4,
      async () => {
        running++
        peak = Math.max(peak, running)
        await tick()
        running--
      }
    )
    expect(peak).toBe(4)
  })

  it('settles every item: a failure becomes an error entry, not a rejection', async () => {
    const out = await mapWithConcurrency([1, 2, 3], 2, async (n) => {
      if (n === 2) throw new Error('two')
      return n
    })
    expect(out[0]).toEqual({ ok: true, value: 1 })
    expect(out[1]).toMatchObject({ ok: false })
    expect(out[2]).toEqual({ ok: true, value: 3 })
  })

  it('terminates on degenerate input', async () => {
    expect(await mapWithConcurrency([], 4, async () => 1)).toEqual([])
    expect(await mapWithConcurrency([1, 2], 0, async (n) => n)).toHaveLength(2)
    expect(await mapWithConcurrency([1, 2], Number.NaN, async (n) => n)).toHaveLength(2)
    expect(await mapWithConcurrency([1, 2], -3, async (n) => n)).toHaveLength(2)
  })
})
