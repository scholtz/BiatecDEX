import algosdk from 'algosdk'
import getAlgodClient from '@/scripts/algo/getAlgodClient'
import { networks } from '@/scripts/algo/networks'

/**
 * algod of `state.env` - the network the app shows and files asset data under. The
 * wallet's active network (`useNetwork().activeNetworkConfig`) follows a switch
 * asynchronously, so right after one it still points at the previous chain; asset params
 * looked up for `state.env` (#108) must come from this client. Uses the network config
 * registered for the env (`networks.ts`, every selectable network incl. Localnet), else
 * the store's algod.
 */
export const algodForEnv = (state: {
  env: string
  algodToken: string
  algodHost: string
  algodPort: number | string
}): algosdk.Algodv2 => {
  const config = networks[state.env]
  if (config) return getAlgodClient(config)
  return new algosdk.Algodv2(state.algodToken ?? '', state.algodHost, state.algodPort)
}
