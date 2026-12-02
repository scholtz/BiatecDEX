import algosdk from 'algosdk'
import { generateAlgorandAccount } from 'arc76'
import { makeArc14AuthHeader, makeArc14TxWithSuggestedParams } from 'arc14'
import { uuidv7 } from 'uuidv7'
import { useAppStore } from '@/stores/app'
import { createSharedTokenCache } from './sharedTokenCache'

let sessionCache: string | null = null

export function getSessionId(): string {
  if (sessionCache) return sessionCache
  try {
    const existing = localStorage.getItem('session')
    if (existing) {
      sessionCache = existing
      return existing
    }
  } catch {
    // ignore
  }
  const s = uuidv7()
  try {
    localStorage.setItem('session', s)
  } catch {
    // ignore
  }
  sessionCache = s
  return s
}

interface AlgodConnection {
  token: string
  host: string
  port: string | number
}

const activeAlgodConnection = (): AlgodConnection => {
  const store = useAppStore()
  return {
    token: store.state.algodToken,
    host: store.state.algodHost,
    port: store.state.algodPort
  }
}

/**
 * `connection` defaults to the active network's algod, read BEFORE the slow ARC-76
 * derivation - a network switch during it must not produce a token for the new network
 * (the shared cache files it under the network it was asked for).
 */
export async function getAuthToken(
  connection: AlgodConnection = activeAlgodConnection()
): Promise<string> {
  const session = getSessionId()
  const account: algosdk.Account = await generateAlgorandAccount(session)
  // Suggested params (genesis + validity round window) must come from the active
  // network's algod, not be hardcoded: a fixed round window goes stale within
  // ~45-50 minutes and a fixed genesis only ever authenticates against mainnet.
  const algod = new algosdk.Algodv2(connection.token, connection.host, connection.port)
  const params = await algod.getTransactionParams().do()
  const tx = await makeArc14TxWithSuggestedParams(
    'BiatecScan#ARC14',
    account.addr.toString(),
    params
  )
  const signed = tx.signTxn(account.sk)
  const header = makeArc14AuthHeader(signed)
  return header
}

// ARC-14 token reuse: getAuthToken derives the ARC-76 session account (PBKDF2, ~1M rounds)
// and asks algod for params on every call. The trade reporter client fires several requests
// per page, so one token per network (algod host) is shared and reused for 5 minutes - far
// inside the ARC-14 transaction's validity window.
// A derivation that hangs (algod not answering) is dropped after 15 s, not cached.
const authTokenCache = createSharedTokenCache({ ttlMs: 5 * 60_000, fetchTimeoutMs: 15_000 })

export function getSharedAuthToken(): Promise<string> {
  const connection = activeAlgodConnection()
  return authTokenCache.get(connection.host ?? '', () => getAuthToken(connection))
}

/** Drop the shared token of the active network (the reporter answered 401 with it). */
export function invalidateSharedAuthToken(): void {
  authTokenCache.invalidate(activeAlgodConnection().host ?? '')
}
