import { ref } from 'vue'
import type { IAsset } from '@/interface/IAsset'

// customAssets below is a plain module-level object, not Vue-reactive on its own -
// any `computed()` reading AssetsService.getAssets()/getAllAssets() would never
// re-run when ensureCustomAsset() mutates it (e.g. a newly-discovered live asset
// wouldn't show up in a selector until an unrelated reactive dependency changed).
// Consumers that want to stay live must read this ref (even just `void`-ing it) so
// Vue tracks it as a dependency; ensureCustomAsset bumps it on every registration.
export const customAssetsVersion = ref(0)

const assets = {
  localEUR: {
    assetId: 10604,
    name: 'EUR',
    code: 'localEUR',
    symbol: '€',
    decimals: 6,
    isCurrency: true,
    isAsa: true,
    isArc200: false,
    quotes: [1, 10, 100, 1000],
    network: 'dockernet-v1',
    precision: 1
  },
  localUSD: {
    assetId: 10603,
    name: 'USD',
    code: 'localUSD',
    symbol: '$',
    decimals: 6,
    isCurrency: true,
    isAsa: true,
    isArc200: false,
    //quotes: [1, 10, 100, 1000],
    quotes: [1, 10, 100, 1000],
    network: 'dockernet-v1',
    precision: 1
  },
  localALGO: {
    assetId: 0,
    name: 'Algorand',
    symbol: 'Algo',
    code: 'localALGO',
    decimals: 6,
    isCurrency: true,
    isAsa: true,
    isArc200: false,
    quotes: [1, 10, 100, 1000],
    //    quotes: [10, 100, 1000, 10000],
    network: 'dockernet-v1',
    precision: 1
  },
  EUR: {
    assetId: 227855942,
    name: 'EUR',
    code: 'EUR',
    symbol: '€',
    decimals: 6,
    isCurrency: true,
    isAsa: true,
    isArc200: false,
    quotes: [1, 10, 100, 1000],
    network: 'mainnet-v1.0',
    precision: 1
  },
  USD: {
    assetId: 31566704,
    name: 'USD',
    code: 'USD',
    // Circle USDC on mainnet: a 'USDC' route code must resolve here, not to testnet USDC.
    aliases: ['USDC'],
    symbol: '$',
    decimals: 6,
    isCurrency: true,
    isAsa: true,
    isArc200: false,
    //quotes: [1, 10, 100, 1000],
    quotes: [1, 10, 100, 1000],
    network: 'mainnet-v1.0',
    precision: 1
  },
  BTC: {
    assetId: 1058926737,
    name: 'Bitcoin',
    code: 'BTC',
    symbol: 'BTC',
    decimals: 8,
    isCurrency: true,
    isAsa: true,
    isArc200: false,
    quotes: [1, 5, 10, 100],
    //    quotes: [0.01, 0.05, 0.1, 0.5],
    network: 'mainnet-v1.0',
    precision: 1
  },
  ETH: {
    assetId: 887406851,
    name: 'Ethereum',
    symbol: 'ETH',
    code: 'ETH',
    decimals: 8,
    isCurrency: false,
    isAsa: true,
    isArc200: false,
    quotes: [1, 5, 10, 100],
    //    quotes: [0.01, 0.1, 0.5, 1],
    network: 'mainnet-v1.0',
    precision: 1
  },
  ALGO: {
    assetId: 0,
    name: 'Algo',
    symbol: 'Algo',
    code: 'ALGO',
    decimals: 6,
    isCurrency: true,
    isAsa: true,
    isArc200: false,
    quotes: [1, 10, 100, 1000],
    //    quotes: [10, 100, 1000, 10000],
    network: 'mainnet-v1.0',
    precision: 1
  },
  testnetALGO: {
    assetId: 0,
    name: 'Testnet Algorand',
    symbol: 'tAlgo',
    code: 'tAlgo',
    decimals: 6,
    isCurrency: true,
    isAsa: true,
    isArc200: false,
    quotes: [1, 10, 100, 1000],
    network: 'testnet-v1.0',
    precision: 1
  },
  testnetUSDC: {
    // Algorand testnet USDC (Circle) - see playwright/helpers/app.ts TESTNET_USDC_ID.
    assetId: 10458941,
    name: 'USDC',
    symbol: 'USDC',
    code: 'USDC',
    decimals: 6,
    isCurrency: true,
    isAsa: true,
    isArc200: false,
    quotes: [1, 10, 100, 1000],
    network: 'testnet-v1.0',
    precision: 1
  },
  GLD: {
    assetId: 1241944285,
    name: 'Gold',
    code: 'GLD',
    symbol: 'g',
    decimals: 6,
    isCurrency: false,
    isAsa: true,
    isArc200: false,
    quotes: [1, 5, 10, 100],
    //    quotes: [0.5, 1, 2, 5],
    network: 'mainnet-v1.0',
    precision: 1
  },
  GD: {
    assetId: 1241945177,
    name: 'GoldDAO',
    code: 'GD',
    symbol: 'GD',
    decimals: 6,
    isCurrency: true,
    isAsa: true,
    isArc200: false,
    quotes: [1, 5, 10, 100],
    //    quotes: [1, 10, 20, 50],
    network: 'mainnet-v1.0',
    precision: 1
  },
  vote: {
    assetId: 452399768,
    name: 'VoteCoin',
    symbol: '$vote',
    code: 'vote',
    decimals: 6,
    isCurrency: false,
    isAsa: true,
    isArc200: false,
    quotes: [1, 5, 10, 100],
    //    quotes: [10, 200, 1000, 5000],
    network: 'mainnet-v1.0',
    precision: 1
  },
  voi: {
    assetId: 2320775407,
    name: 'Aramid VOI',
    symbol: 'voi',
    code: 'voi',
    decimals: 6,
    isCurrency: false,
    isAsa: true,
    isArc200: false,
    quotes: [1, 5, 10, 100],
    //    quotes: [100, 1000, 10000, 100000],
    network: 'mainnet-v1.0',
    precision: 1
  },
  voiNative: {
    assetId: 0,
    name: 'Voi',
    symbol: 'Voi',
    code: 'voi',
    decimals: 6,
    // Native token must always be selectable as a currency too (see AssetsService
    // docs at the top of this file / getAsset network-scoped resolution) - this was
    // previously false, which silently dropped VOI from every currency dropdown.
    isCurrency: true,
    isAsa: true,
    isArc200: false,
    quotes: [1, 5, 10, 100],
    //    quotes: [100, 1000, 10000, 100000],
    network: 'voimain-v1.0',
    precision: 1
  },
  aUSD: {
    assetId: 302190,
    name: 'aUSD',
    code: 'aUSD',
    symbol: '$',
    decimals: 6,
    isCurrency: true,
    isAsa: true,
    isArc200: false,
    //quotes: [1, 10, 100, 1000],
    quotes: [1, 10, 100, 1000],
    network: 'voimain-v1.0',
    precision: 1
  }
} as { [key: string]: IAsset }

// ---------------------------------------------------------------------------
// Runtime registry of user-selected assets that are not in the curated catalog.
// Persisted so synthetic codes survive reloads and bookmarked liquidity URLs.
// Lets users create a pool for ANY Algorand asset pair (selected via the
// trade API search) without each asset being hard-coded above.
// ---------------------------------------------------------------------------
const CUSTOM_ASSETS_KEY = 'biatec.customAssets'

const loadCustomAssets = (): { [key: string]: IAsset } => {
  if (typeof window === 'undefined') return {}
  try {
    const raw = window.localStorage.getItem(CUSTOM_ASSETS_KEY)
    return raw ? (JSON.parse(raw) as { [key: string]: IAsset }) : {}
  } catch {
    return {}
  }
}

/**
 * Entries persisted by builds before #108 could carry a guessed 0 decimals without the
 * `decimalsUnknown` flag - with or without a name (several paths registered a name but
 * no decimals). Flag every live-registered entry with 0 decimals once: the next source
 * that knows the decimals rewrites it (a real 0-decimal asset just gets confirmed).
 */
export const markLegacyGuessedDecimals = (entries: {
  [key: string]: IAsset
}): { [key: string]: IAsset } => {
  const out: { [key: string]: IAsset } = {}
  for (const [key, asset] of Object.entries(entries)) {
    const guessed = asset.assetId !== 0 && asset.decimals === 0
    out[key] = guessed && !asset.decimalsUnknown ? { ...asset, decimalsUnknown: true } : asset
  }
  return out
}

/** Whether an asset's decimals can be trusted (not a placeholder registered without them). */
export const hasKnownDecimals = (asset: IAsset | undefined | null): boolean =>
  !!asset && asset.decimalsUnknown !== true

// Bumped when persisted entries need a one-time migration (2: legacy guessed decimals).
const CUSTOM_ASSETS_VERSION_KEY = 'biatec.customAssets.version'
const CUSTOM_ASSETS_VERSION = '2'

const migrateCustomAssets = (entries: { [key: string]: IAsset }): { [key: string]: IAsset } => {
  if (typeof window === 'undefined') return entries
  try {
    if (window.localStorage.getItem(CUSTOM_ASSETS_VERSION_KEY) === CUSTOM_ASSETS_VERSION) {
      return entries
    }
    // Runs once: entries written later with real decimals 0 and no name must not be
    // re-flagged on every load.
    const migrated = markLegacyGuessedDecimals(entries)
    window.localStorage.setItem(CUSTOM_ASSETS_KEY, JSON.stringify(migrated))
    window.localStorage.setItem(CUSTOM_ASSETS_VERSION_KEY, CUSTOM_ASSETS_VERSION)
    return migrated
  } catch {
    return entries
  }
}

let customAssets: { [key: string]: IAsset } = migrateCustomAssets(loadCustomAssets())

const persistCustomAssets = () => {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(CUSTOM_ASSETS_KEY, JSON.stringify(customAssets))
  } catch {
    /* ignore quota / serialization errors */
  }
}

export interface CustomAssetInput {
  assetId: number
  network: string
  name?: string
  unitName?: string
  decimals?: number
  isCurrency?: boolean
}

const ALGO_NATIVE_CODES = new Set(['algo', 'talgo', 'localalgo'])
const ALGO_NATIVE_NETWORKS = new Set([
  'mainnet-v1.0',
  'testnet-v1.0',
  'dockernet-v1',
  'aramidmain-v1.0'
])

/** Whether the network's native asset (id 0) is Algo - Aramid has no catalog entry for it. */
export const isAlgoNativeNetwork = (network: string): boolean => ALGO_NATIVE_NETWORKS.has(network)

export const AssetsService = {
  customAssetsVersion,
  getCurrencies() {
    return Object.values(this.getAllAssets()).filter((a) => a.isCurrency == true)
  },
  getAssets() {
    return Object.values(this.getAllAssets())
  },
  getAsset(code: string, network?: string): IAsset | undefined {
    if (!code) return undefined
    // Synthetic per-id slugs: the registry stores them as `asa<id>` but URLs built by
    // the assets/LP dashboards use `asa-<id>` — accept both and resolve by asset id.
    const idMatch = /^asa-?(\d+)$/i.exec(code.trim())
    if (idMatch) {
      const byId = this.getAssetById(BigInt(idMatch[1]), network)
      // With a network: only that network's entry (getAssetById falls back to any network's
      // entry for the id, which is a different asset there - #110).
      return network && byId && byId.network !== network ? undefined : byId
    }
    const assets = this.getAllAssets()
    const lowered = code.toLowerCase()
    // Registry keys and asset codes can differ ('testnetALGO' → code 'tAlgo',
    // 'testnetUSDC' → code 'USDC'), and URLs/route params carry the CODE — so
    // both must resolve, with the key match kept first for backward compat.
    if (network) {
      // Codes can repeat across networks (e.g. 'voi' on mainnet + voimain) — prefer
      // the entry on the requested network before falling back to legacy resolution.
      for (const [k, v] of Object.entries(assets)) {
        if (k.toLowerCase() === lowered && v.network === network) return v
      }
      for (const v of Object.values(assets)) {
        if (v.code.toLowerCase() === lowered && v.network === network) return v
      }
      for (const v of Object.values(assets)) {
        if (v.network === network && v.aliases?.some((a) => a.toLowerCase() === lowered)) return v
      }
      // Never another network's entry (#110): the same code there is a different asset
      // ('USDC' on mainnet used to resolve to testnet USDC 10458941). An Algo code of another
      // Algo-native chain ('tAlgo' on mainnet, 'ALGO' on testnet) means asset id 0, so the
      // requested network's own native entry is returned.
      // Only the ALGO family of codes, and only on chains whose native asset IS Algo: 'voi'
      // on testnet is not a way to say tAlgo, and 'ALGO' on Voi is not VOI.
      if (!ALGO_NATIVE_CODES.has(lowered) || !ALGO_NATIVE_NETWORKS.has(network)) return undefined
      // This network's own native entry - never another network's (none for Aramid yet).
      return Object.values(assets).find((v) => Number(v.assetId) === 0 && v.network === network)
    }
    // direct match first (legacy lookup without a network)
    if (code in assets) return assets[code]
    // attempt case-insensitive lookup (some entries like 'vote' / 'voi' are lowercase)
    for (const [k, v] of Object.entries(assets)) {
      if (k.toLowerCase() === lowered) return v
    }
    for (const v of Object.values(assets)) {
      if (v.code.toLowerCase() === lowered) return v
    }
    return undefined
  },
  getAssetById(assetId: bigint | number, network?: string): IAsset | undefined {
    const assets = Object.values(this.getAllAssets())
    const id = BigInt(assetId)
    if (network) {
      // Asset ids are chain-scoped: the same numeric id can exist on several networks
      // as unrelated assets, so a network match must win over any first-found entry.
      const onNetwork = assets.find((a) => BigInt(a.assetId) === id && a.network === network)
      if (onNetwork) return onNetwork
    }
    return assets.find((a) => BigInt(a.assetId) === id)
  },
  getAllAssets() {
    // Curated catalog takes precedence over runtime-registered assets.
    return { ...customAssets, ...assets }
  },
  /**
   * Ensure an asset exists in the service and return it. If the asset id is
   * already in the catalog (or previously registered) the existing entry is
   * reused so curated codes / quotes are preserved; otherwise a synthetic
   * `asa<id>` asset is registered and persisted.
   */
  ensureCustomAsset(input: CustomAssetInput): IAsset {
    return this.ensureCustomAssets([input])[0]
  },
  /**
   * Batched form of ensureCustomAsset() for registering many assets from one
   * bulk fetch (e.g. useLiveAssetCatalog's asset-stat response). Calling
   * ensureCustomAsset() once per item in a loop is O(n^2) and was measured to
   * freeze the tab for ~1s on a cold customAssets cache: every single call
   * rebuilds getAllAssets() (spreads the whole catalog) just to check
   * existence, re-spreads customAssets again to add one entry, then
   * JSON.stringifies the growing object and does a synchronous
   * localStorage.setItem - all repeated per asset. This builds one lookup
   * index and persists/notifies exactly once for the whole batch instead.
   */
  ensureCustomAssets(inputs: CustomAssetInput[]): IAsset[] {
    if (inputs.length === 0) return []

    // First-match wins on any (id, network) collision across dictionaries, same
    // as the .find() this replaces (Array.prototype.find() returns the first
    // match in iteration order) - a plain Map.set() here would be last-match
    // and could silently resolve a colliding id to a different entry.
    const byKey = new Map<string, IAsset>()
    let algoAsset: IAsset | undefined
    for (const asset of Object.values(this.getAllAssets())) {
      const key = `${BigInt(asset.assetId)}:${asset.network}`
      if (!byKey.has(key)) byKey.set(key, asset)
      if (!algoAsset && BigInt(asset.assetId) === 0n) algoAsset = asset
    }

    const additions: { [key: string]: IAsset } = {}
    const staleKeys = new Set<string>()
    const results: IAsset[] = []

    for (const input of inputs) {
      const id = BigInt(input.assetId)
      // Only reuse an entry on the SAME network — the same numeric id on another
      // chain is a different asset (reusing it corrupts name/decimals). ALGO
      // (id 0) is the one id that is identical on every chain, so any existing
      // entry is fine there.
      const existing = byKey.get(`${id}:${input.network}`) ?? (id === 0n ? algoAsset : undefined)
      // An entry registered without decimals (stored as 0) is replaced as soon as a
      // source knows them - otherwise a guess made while the trade reporter was down
      // would stay persisted and mis-scale the asset's amounts for good (#108).
      const upgrade = existing?.decimalsUnknown === true && input.decimals !== undefined
      if (existing && !upgrade) {
        results.push(existing)
        continue
      }

      const code = input.assetId === 0 ? 'ALGO' : `asa${input.assetId}`
      const asset: IAsset = {
        // A corrected entry keeps its other settings (isCurrency, quotes, ...).
        ...(upgrade ? existing : {}),
        assetId: input.assetId,
        name:
          input.name ||
          (upgrade ? existing.name : undefined) ||
          (input.assetId === 0 ? 'Algorand' : `Asset #${input.assetId}`),
        symbol:
          input.unitName ||
          input.name ||
          (upgrade ? existing.symbol : undefined) ||
          (input.assetId === 0 ? 'ALGO' : code),
        code,
        decimals: input.decimals ?? (input.assetId === 0 ? 6 : 0),
        // Defaults to NOT a currency: an arbitrary newly-discovered live asset
        // shouldn't flood every "currency" (quote) dropdown - it's still fully
        // selectable as the "asset" (base) side either way. Pass isCurrency: true
        // explicitly for tokens that should also appear as a quote option.
        isCurrency: input.isCurrency ?? (upgrade ? existing.isCurrency : false),
        isAsa: true,
        isArc200: false,
        quotes: upgrade ? existing.quotes : [1, 10, 100, 1000],
        network: input.network,
        precision: upgrade ? existing.precision : 1
      }
      if (upgrade) delete asset.decimalsUnknown
      else if (input.decimals === undefined && input.assetId !== 0) asset.decimalsUnknown = true
      // Stored per network (`asa<id>@<network>`): the same numeric id on another chain is
      // a different asset, and a code-only key let registering one overwrite the other
      // (#108 made such registrations routine). The asset's `code` - and so its URLs -
      // stays `asa<id>`; entries persisted under the old code-only key keep working.
      const storageKey = input.assetId === 0 ? code : `${code}@${input.network}`
      if (upgrade) {
        for (const [key, value] of Object.entries(customAssets)) {
          if (value === existing) staleKeys.add(key)
        }
      }
      additions[storageKey] = asset
      byKey.set(`${id}:${input.network}`, asset)
      if (id === 0n) algoAsset = asset
      results.push(asset)
    }

    if (Object.keys(additions).length > 0) {
      const kept = Object.fromEntries(
        Object.entries(customAssets).filter(([key]) => !staleKeys.has(key))
      )
      customAssets = { ...kept, ...additions }
      persistCustomAssets()
      customAssetsVersion.value++
    }

    return results
  },
  selectPrimaryAsset(code1: string, code2: string, network?: string) {
    const asset1Code = code1.toLowerCase()
    const asset2Code = code2.toLowerCase()
    // Network-aware resolution: codes collide across chains (testnet USDC vs
    // mainnet USD/USDC), and ranking a pair against the wrong chain's entry
    // produced pairs mixing assets of two networks (→ "asset pair is not
    // registered" from the pool provider).
    const asset1 = this.getAsset(asset1Code, network)
    const asset2 = this.getAsset(asset2Code, network)
    // Both codes naming ONE asset (an alias and its code: /USDC/USD on mainnet, #110) is no
    // pair: no sides, so no caller writes an asset-paired-with-itself pair (and no redirect).
    if (
      asset1 &&
      asset2 &&
      // Number: BigInt() throws on a malformed (non-integer) id, and this runs in a router guard.
      Number(asset1.assetId) === Number(asset2.assetId) &&
      asset1.network === asset2.network
    ) {
      return { invert: false, asset: undefined, currency: undefined }
    }

    // Lower rank = stronger claim to be the quote currency. The comparison
    // MUST be antisymmetric: the router's pair-ordering guard redirects
    // whenever invert is true, so if both orderings of a pair answered
    // invert:true (e.g. two isCurrency assets, or two unknown codes) the
    // guard would swap the URL back and forth forever and freeze the browser.
    const currencyRank = (code: string, asset?: IAsset): number => {
      if (code === 'usd') return 1
      // Folks Finance fUSDC (mainnet 971384592) is a USD stablecoin too. Dynamically
      // discovered assets carry an `asa<id>` code, so match the symbol / id as well,
      // otherwise the alphabetical tie-break made EURS the quote of EURS/fUSDC.
      if (
        code === 'fusdc' ||
        asset?.symbol?.toLowerCase() === 'fusdc' ||
        (asset !== undefined && String(asset.assetId) === '971384592')
      ) {
        return 2
      }
      // USD stablecoins are quote currencies like 'usd' itself: a pair such as
      // tAlgo/USDC must keep USDC as the quote (prices in USDC), so USDC ranks
      // ABOVE native chain tokens — /liquidity/:network/tAlgo/USDC is canonical
      // and never redirects to USDC/tAlgo.
      if (code === 'usdc') return 2
      if (code === 'eur') return 3
      if (code === 'gd') return 4
      // Native chain tokens (ALGO, tAlgo, voi, localALGO — asset id 0) rank
      // like ALGO so every chain orders e.g. native/USDC the same way.
      if (code === 'algo') return 5
      if (asset && Number(asset.assetId) === 0 && asset.isCurrency) return 5
      if (asset?.isCurrency) return 6
      return 7
    }

    // Ranked by the RESOLVED asset's own code: an alias ('USDC' for mainnet USD, #110) must
    // rank like the asset it names, or the order would depend on which code a link used.
    const key1 = asset1?.code.toLowerCase() ?? asset1Code
    const key2 = asset2?.code.toLowerCase() ?? asset2Code
    const rank1 = currencyRank(key1, asset1)
    const rank2 = currencyRank(key2, asset2)

    // Equal ranks tie-break alphabetically so the asset/currency split is the
    // SAME regardless of argument order — call sites pass the pair in both
    // orders and must all agree on which side is the quote currency.
    const firstIsCurrency = rank1 !== rank2 ? rank1 < rank2 : key1 !== key2 && key1 < key2

    if (firstIsCurrency) {
      // asset1 is the quote currency → swap so it ends up second.
      return {
        invert: true,
        currency: asset1,
        asset: asset2
      }
    }

    return {
      invert: false,
      currency: asset2,
      asset: asset1
    }
  }
}
