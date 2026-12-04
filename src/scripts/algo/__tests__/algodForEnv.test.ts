import { describe, it, expect, vi } from 'vitest'
import type { NetworkConfig } from '@txnlab/use-wallet-vue'
import algosdk from 'algosdk'

const { fromConfig } = vi.hoisted(() => ({
  fromConfig: vi.fn((config: NetworkConfig) => ({ server: config.algod.baseServer }))
}))
vi.mock('@/scripts/algo/getAlgodClient', () => ({ default: fromConfig }))

import { algodForEnv } from '@/scripts/algo/algodForEnv'

const store = (env: string) => ({
  env,
  algodToken: '',
  algodHost: 'https://previous-network.example',
  algodPort: 443
})

describe('algodForEnv', () => {
  // #108 review: the store's algod fields are not set for every network (Localnet), and the
  // wallet network follows a switch asynchronously - the env's own network config decides.
  it('uses the network config for networks setChain leaves unconfigured (Aramid)', () => {
    expect(algodForEnv(store('aramidmain-v1.0'))).toEqual({
      server: 'https://algod.aramidmain.a-wallet.net'
    })
  })

  // Review finding: the user's Settings node must be honoured where setChain sets the
  // store's algod together with the env.
  it('uses the store algod (Settings override) for networks setChain configures', () => {
    fromConfig.mockClear()
    expect(algodForEnv(store('testnet-v1.0'))).toBeInstanceOf(algosdk.Algodv2)
    expect(algodForEnv(store('mainnet-v1.0'))).toBeInstanceOf(algosdk.Algodv2)
    expect(fromConfig).not.toHaveBeenCalled()
  })

  it('falls back to the store algod for a network without a config', () => {
    fromConfig.mockClear()
    expect(algodForEnv(store('unknown-net'))).toBeInstanceOf(algosdk.Algodv2)
    expect(fromConfig).not.toHaveBeenCalled()
  })
})
