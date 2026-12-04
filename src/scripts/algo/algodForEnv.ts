import algosdk from 'algosdk'
import getAlgodClient from '@/scripts/algo/getAlgodClient'
import { networks } from '@/scripts/algo/networks'

// Networks whose algod setChain writes into the store together with the env (and that the
// user may then override in Settings) - for these the store's algod is authoritative.
const STORE_CONFIGURED = new Set(['mainnet-v1.0', 'voimain-v1.0', 'testnet-v1.0', 'dockernet-v1'])

/**
 * algod of `state.env` - the network the app shows and files asset data under. The
 * wallet's active network (`useNetwork().activeNetworkConfig`) follows a switch
 * asynchronously, so right after one it still points at the previous chain; asset params
 * looked up for `state.env` (#108) must come from this client. The store's algod (with the
 * user's Settings override) for networks setChain configures; for the others (Aramid -
 * setChain leaves the previous network's host there) the `networks.ts` config.
 */
export const algodForEnv = (state: {
  env: string
  algodToken: string
  algodHost: string
  algodPort: number | string
}): algosdk.Algodv2 => {
  const config = STORE_CONFIGURED.has(state.env) ? undefined : networks[state.env]
  if (config) return getAlgodClient(config)
  return new algosdk.Algodv2(state.algodToken ?? '', state.algodHost, state.algodPort)
}
