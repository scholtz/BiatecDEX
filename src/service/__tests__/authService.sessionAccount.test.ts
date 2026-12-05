import { describe, it, expect, vi, beforeEach } from 'vitest'

const { generateAlgorandAccount } = vi.hoisted(() => ({
  generateAlgorandAccount: vi.fn()
}))
vi.mock('arc76', () => ({ generateAlgorandAccount }))
vi.mock('@/stores/app', () => ({ useAppStore: vi.fn() }))

import { getSessionAccount } from '@/service/authService'

beforeEach(() => {
  generateAlgorandAccount.mockReset()
})

describe('getSessionAccount (#110)', () => {
  // Every trade reporter request derived the ARC-76 session account again (PBKDF2, ~1M rounds).
  it('derives the session account once and shares it, also between parallel callers', async () => {
    generateAlgorandAccount.mockResolvedValue({ addr: 'A', sk: new Uint8Array() })
    const [a, b] = await Promise.all([getSessionAccount('s-1'), getSessionAccount('s-1')])
    expect(await getSessionAccount('s-1')).toBe(a)
    expect(b).toBe(a)
    expect(generateAlgorandAccount).toHaveBeenCalledTimes(1)
  })

  it('derives again for another session id', async () => {
    generateAlgorandAccount.mockResolvedValue({ addr: 'B', sk: new Uint8Array() })
    await getSessionAccount('s-2')
    await getSessionAccount('s-3')
    expect(generateAlgorandAccount).toHaveBeenCalledTimes(2)
  })

  it('does not keep a failed derivation', async () => {
    generateAlgorandAccount
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({ addr: 'C', sk: new Uint8Array() })
    await expect(getSessionAccount('s-4')).rejects.toThrow('boom')
    expect((await getSessionAccount('s-4')).addr).toBe('C')
  })
})
