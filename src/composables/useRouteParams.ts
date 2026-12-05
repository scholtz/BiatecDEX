import { ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '@/stores/app'
import { AssetsService, hasKnownDecimals } from '@/service/AssetsService'
import { fetchAlgodAssetParams, type AlgodAssetParams } from '@/scripts/algo/algodAssetParams'
import { algodForEnv } from '@/scripts/algo/algodForEnv'
import type { IAsset } from '@/interface/IAsset'
import { isSelfPair, setPairIfChanged, type StorePair } from '@/scripts/state/setPairIfChanged'
import { fetchTradeAssets, isTradeApiConfigured } from '@/service/tradeApi'
import { withTimeout } from '@/scripts/common/withTimeout'
import { routeWritesSettled } from '@/scripts/state/routeQueryWriter'
import { routerRedirectBreaker } from '@/router/redirectCircuitBreaker'

// Background placeholder lookups in flight (one per asset, however often the route changes;
// each lookup is bounded by fetchAlgodAssetParams' own deadline).
const placeholderLookups = new Set<string>()

export function useRouteParams() {
  const store = useAppStore()
  const route = useRoute()
  const router = useRouter()

  // Latched true once the first setRoutesVars run (network switch + asset
  // resolution, including any async algod lookup for unknown asa-<id> slugs) has
  // completed, so views can defer mounting pair-dependent panels until the store
  // actually reflects the route.
  const routesReady = ref(false)

  // Guards against an older, slower run finishing after a newer one and clobbering the
  // store with stale route data - this is now a real possibility (not just theoretical)
  // since the trade-API fallback below can make a cold-cache run take a network round
  // trip, and nothing cancels an in-flight run when route params change again meanwhile.
  let latestRunToken = 0

  const setRoutesVars = async () => {
    console.log('setRoutesVars', route.params)
    const runToken = ++latestRunToken

    // ManageLiquidity.vue gates its entire content behind routesReady - a thrown error
    // partway through this run (network switch, asset lookup, pair selection) must not
    // leave that gate closed forever. finally still checks runToken so a run superseded
    // by a newer one doesn't get the last word over that newer run's own result.
    try {
      await runSetRoutesVars(runToken)
    } finally {
      if (runToken === latestRunToken) {
        routesReady.value = true
      }
    }
  }

  const runSetRoutesVars = async (runToken: number) => {
    if (route.params.network as 'mainnet-v1.0' | 'voimain-v1.0' | 'testnet-v1.0' | 'dockernet-v1') {
      const network = route.params.network as
        'mainnet-v1.0' | 'voimain-v1.0' | 'testnet-v1.0' | 'dockernet-v1'
      // Must go through setChain (not a bare env assignment): setChain is what
      // reconfigures algod/indexer and the Biatec client apps (clientPP etc.) for
      // the routed chain. Assigning env directly left all of those pointing at the
      // previously active network, so e.g. a direct testnet URL kept querying the
      // MAINNET pool provider for prices.
      if (store.state.env !== network) {
        store.setChain(network)
      }
    }
    const network = store.state.env

    // Helper function to find asset by various methods, preferring assets on the
    // routed network (codes and names can collide across chains).
    const findAsset = async (code: string) => {
      // Exact/case-insensitive code match, including asa-<id>/asa<id> slugs of
      // already-registered custom assets.
      let asset = AssetsService.getAsset(code, network)
      const idMatch = /^asa-?(\d+)$/i.exec(code.trim())
      // An asa-<id> slug names an asset of THIS network; getAsset may have fallen back to
      // another network's entry for the same id, which is a different asset.
      if (idMatch && asset && asset.network !== network) asset = undefined
      if (asset && hasKnownDecimals(asset)) return asset

      // A placeholder registered without decimals (#108) resolves the route at once - the
      // order and deposit forms refuse it until its decimals are known - and is corrected in
      // the background (uncached: an interactive navigation retries algod every time); the
      // registry watcher below then pushes the corrected entry into the pair (#110:
      // navigations used to wait up to 8 s here).
      if (asset && asset.network === network) {
        const placeholderId = Number(asset.assetId)
        const lookupKey = `${network}:${placeholderId}`
        if (placeholderLookups.has(lookupKey)) return asset
        placeholderLookups.add(lookupKey)
        // Inside the chain: building the client can throw (bad node settings), which must
        // not reject findAsset - the placeholder still resolves the route.
        // The client is built in a later microtask: if the network changed by then, that
        // client is another chain's - its answer for this id is an unrelated asset.
        void Promise.resolve()
          .then(() =>
            store.state.env === network
              ? fetchAlgodAssetParams(algodForEnv(store.state), [placeholderId])
              : new Map<number, AlgodAssetParams>()
          )
          .then((found) => {
            const params = found.get(placeholderId)
            if (params) {
              AssetsService.ensureCustomAsset({
                assetId: placeholderId,
                network,
                name: params.name,
                unitName: params.unitName,
                decimals: params.decimals
              })
            }
          })
          .catch((e) => console.error(`Asset ${placeholderId} params lookup failed`, e))
          .finally(() => placeholderLookups.delete(lookupKey))
        return asset
      }

      // An asa-<id> slug for an asset not (yet) registered on this device: fetch its params
      // from the routed network's algod and register them, so bookmarked and shared
      // liquidity URLs work on a fresh browser and amounts are never scaled with a guessed
      // 0 decimals.
      const lookupId = asset ? Number(asset.assetId) : idMatch ? Number(idMatch[1]) : null
      if (lookupId !== null) {
        let params: AlgodAssetParams | undefined
        try {
          // Uncached on purpose: an interactive navigation retries algod every time.
          params = (await fetchAlgodAssetParams(algodForEnv(store.state), [lookupId])).get(lookupId)
        } catch (e) {
          console.error(`Failed to load asset ${lookupId} from algod (${network})`, e)
        }
        if (!params) console.error(`Asset ${lookupId} params unavailable from algod (${network})`)
        if (params) {
          return AssetsService.ensureCustomAsset({
            assetId: lookupId,
            network,
            name: params.name,
            unitName: params.unitName,
            decimals: params.decimals
          })
        }
        // A placeholder still resolves the route (the order and deposit forms refuse an
        // asset with decimalsUnknown), and the next successful lookup corrects it.
        return asset ?? null
      }

      const allAssets = AssetsService.getAssets()
      // Entries of the routed network only (#110): another network's entry with a matching
      // name is a different asset - even id 0 (VOI is not ALGO). Native-code aliases between
      // Algo chains are getAsset's job (above).
      const preferNetwork = (predicate: (a: IAsset) => boolean): IAsset | undefined =>
        allAssets.find((a) => a.network === network && predicate(a))

      // Try to find by name (lowercased)
      asset = preferNetwork((a) => a.name.toLowerCase() === code.toLowerCase())
      if (asset) return asset

      // Try to find by name containing the code (case-insensitive)
      asset = preferNetwork((a) => a.name.toLowerCase().includes(code.toLowerCase()))
      if (asset) return asset

      // Try to find by code containing the search term (case-insensitive)
      asset = preferNetwork((a) => a.code.toLowerCase().includes(code.toLowerCase()))
      if (asset) return asset

      // Last resort: a live/uncurated asset (e.g. a newly-launched token) that
      // isn't in the static catalog and has never been registered as a custom
      // asset in this browser yet. This is exactly the "cold cache" case a
      // direct deep link or first-ever visit hits - without this, the asset
      // would never resolve here (nothing else registers it before routesReady
      // latches true), leaving the pair-dependent panels (pool chart,
      // MyLiquidity, AddLiquidity) mounted against a stale/empty pair with no
      // pools shown, and nothing to trigger a re-fetch once the asset became
      // known some other way.
      if (isTradeApiConfigured(network)) {
        try {
          const results = await withTimeout(
            fetchTradeAssets(network, { search: code, size: 5 }),
            5000,
            `Timed out searching trade API for asset "${code}"`
          )
          const lowerCode = code.toLowerCase()
          // No unqualified results[0] fallback: the backend's search is fuzzy, and
          // blindly taking its top hit for a mistyped/delisted code would silently
          // open a completely different, unrelated trading pair. Require the code to
          // at least appear in the candidate's own name/unitName before accepting it.
          const match =
            results.find((a) => a.params?.unitName?.toLowerCase() === lowerCode) ??
            results.find((a) => a.params?.name?.toLowerCase() === lowerCode) ??
            results.find(
              (a) =>
                a.params?.unitName?.toLowerCase().includes(lowerCode) ||
                a.params?.name?.toLowerCase().includes(lowerCode)
            )
          if (match) {
            return AssetsService.ensureCustomAsset({
              assetId: match.index,
              network,
              name: match.params?.name ?? undefined,
              unitName: match.params?.unitName ?? undefined,
              decimals: match.params?.decimals
            })
          }
        } catch (e) {
          console.error(`Failed to search trade API for asset "${code}" (${network})`, e)
        }
      }

      return null
    }

    // The two lookups have no data dependency on each other (only the resulting
    // state writes do), so run them concurrently - on a cold cache where both codes
    // need the network trade-API fallback, this halves the wait before routesReady.
    // allSettled (not all): a rejection on one side must not discard the other side's
    // already-resolved asset nor skip the routesReady latch below - every findAsset
    // branch already catches its own errors and resolves to null, but a future change
    // to it (or to AssetsService) rejecting here must not regress to that fail-fast
    // behavior.
    const [assetSettled, currencySettled] = await Promise.allSettled([
      route.params.assetCode ? findAsset(route.params.assetCode as string) : Promise.resolve(null),
      route.params.currencyCode
        ? findAsset(route.params.currencyCode as string)
        : Promise.resolve(null)
    ])
    if (assetSettled.status === 'rejected') {
      console.error('Failed to resolve route assetCode', assetSettled.reason)
    }
    if (currencySettled.status === 'rejected') {
      console.error('Failed to resolve route currencyCode', currencySettled.reason)
    }
    const assetResolved = assetSettled.status === 'fulfilled' ? assetSettled.value : null
    const currencyResolved = currencySettled.status === 'fulfilled' ? currencySettled.value : null

    // A newer call to setRoutesVars (triggered by a further route-param change while the
    // above was in flight) has already taken over - applying this stale result now would
    // silently revert the store to the wrong pair.
    if (runToken !== latestRunToken) return
    // An alias and the code it names (USDC/USD) are one asset - no pair: the store keeps its
    // pair and codes (setPairIfChanged refuses a self-pair too), and the URL is put back on
    // that pair so it never names something else than the page shows. One replace to codes
    // that are never a self-pair: it cannot come back here (anti-freeze rule 1).
    if (isSelfPair(assetResolved ?? undefined, currencyResolved ?? undefined)) {
      const { assetCode, currencyCode } = store.state
      // Codes of this network only: during a switch they may still name the previous one's.
      const codesOfNetwork =
        AssetsService.getAsset(assetCode, network)?.network === network &&
        AssetsService.getAsset(currencyCode, network)?.network === network
      if (
        codesOfNetwork &&
        router &&
        route.name &&
        assetCode &&
        currencyCode &&
        assetCode !== currencyCode &&
        // Anti-freeze rule 1: the last line of defense for an automatic redirect.
        routerRedirectBreaker.allowRedirect('self-pair-correction')
      ) {
        // The path changes (no query-only write): pending query writes of the shared writer
        // land first, and the query is copied as it is then - never an older snapshot.
        await routeWritesSettled()
        if (runToken !== latestRunToken) return
        // A pool link (add-liquidity) names a pool of no pair the store holds: the pair page
        // instead, without the pool id. Neither kind keeps low/high.
        const poolLink = route.params.ammAppId !== undefined
        const { ammAppId: _pool, ...params } = route.params
        const { low: _low, high: _high, ...query } = route.query
        void router.replace(
          poolLink
            ? {
                name: 'liquidity-with-assets',
                params: { ...params, assetCode, currencyCode },
                query
              }
            : {
                name: route.name,
                params: { ...route.params, assetCode, currencyCode },
                // A price range belongs to the pair the link named, not to the corrected one.
                query
              }
        )
      } else {
        // Not correctable now (no router, codes of another network, breaker tripped): the page
        // shows the store's pair while the URL names the self-pair - say so.
        console.warn('route names one asset on both sides, URL left as it is', route.fullPath)
      }
      return
    }
    // One side resolved and equal to the code kept on the other side (the other route side
    // not resolvable yet): writing it would make the codes name one asset twice while the
    // pair says another - leave both as they are.
    if (
      (assetResolved === null) !== (currencyResolved === null) &&
      isSelfPair(
        assetResolved ?? AssetsService.getAsset(store.state.assetCode, network),
        currencyResolved ?? AssetsService.getAsset(store.state.currencyCode, network)
      )
    ) {
      return
    }

    if (assetResolved) {
      store.state.assetCode = assetResolved.code
      store.state.assetName = assetResolved.name
    }
    if (currencyResolved) {
      store.state.currencyCode = currencyResolved.code
      store.state.currencyName = currencyResolved.name
      store.state.currencySymbol = currencyResolved.symbol
    }
    // Computed once, after both codes are applied: computing it separately after each
    // write (as this used to) meant a navigation that changes both assetCode and
    // currencyCode together ran selectPrimaryAsset/setPairIfChanged twice, the first
    // time pairing the new asset with the OLD, not-yet-updated currency - a wasted call
    // that could momentarily write a wrong intermediate pair to the store.
    if (assetResolved || currencyResolved) {
      const pair = AssetsService.selectPrimaryAsset(
        store.state.assetCode,
        store.state.currencyCode,
        network
      )
      if (pair && pair.asset && pair.currency) {
        // Anti-freeze rule: never assign store.state.pair directly — a fresh
        // but identical object re-fires every pair watcher (see setPairIfChanged).
        setPairIfChanged(store.state, pair as StorePair)
      }
    }
    console.log('store.state', store.state)
  }

  // Call initially to set route vars
  void setRoutesVars()

  // Watch for route parameter changes. One watcher over all three params (not three
  // separate watch() calls) so a single navigation that changes network+assetCode+
  // currencyCode together (e.g. AssetInfo.vue's pair combobox) triggers exactly one
  // setRoutesVars() run instead of up to three concurrent ones - each of which now does
  // its own live trade-API round trips via findAsset's fallback above.
  watch(
    () => [route.params.network, route.params.assetCode, route.params.currencyCode],
    () => {
      void setRoutesVars()
    },
    { deep: true }
  )

  // A pair side registered as a decimals placeholder (#108: trade reporter and algod
  // unavailable) is corrected in the registry by whichever source learns the decimals
  // first; push the corrected entry into the store pair at once, or the order form keeps
  // refusing and balances keep a 0-decimal scale until the next navigation. Watches only
  // the registry version (never the pair) and writes through setPairIfChanged, so it
  // cannot feed back into itself.
  watch(
    () => AssetsService.customAssetsVersion.value,
    () => {
      const current = store.state.pair
      const env = store.state.env
      // A placeholder, or another network's entry for the id (its decimals belong to a
      // different asset), is replaced once the registry has the right entry.
      const needsUpdate = (a?: IAsset) =>
        !!a && (a.decimalsUnknown === true || (Number(a.assetId) !== 0 && a.network !== env))
      if (!needsUpdate(current?.asset) && !needsUpdate(current?.currency)) return
      // Only a corrected pair of THIS network is written: during a network switch the codes
      // still name the previous network's assets (setRoutesVars sets them next).
      const correct = (a?: IAsset) =>
        !!a && a.decimalsUnknown !== true && (Number(a.assetId) === 0 || a.network === env)
      const pair = AssetsService.selectPrimaryAsset(
        store.state.assetCode,
        store.state.currencyCode,
        store.state.env
      )
      if (pair && correct(pair.asset) && correct(pair.currency)) {
        setPairIfChanged(store.state, pair as StorePair)
        return
      }
      // One side corrected while the other is still a placeholder: that side is written at
      // once (by its own id - a placeholder of THIS network only; another network's entry is
      // left to the codes above, the same id there being an unrelated asset).
      if (!current?.asset || !current.currency) return
      const corrected = (side: IAsset): IAsset => {
        if (side.decimalsUnknown !== true || side.network !== env) return side
        const entry = AssetsService.getAssetById(BigInt(side.assetId), env)
        return entry && correct(entry) ? entry : side
      }
      const asset = corrected(current.asset)
      const currency = corrected(current.currency)
      if (asset !== current.asset || currency !== current.currency) {
        setPairIfChanged(store.state, { ...current, asset, currency })
      }
    }
  )

  return {
    setRoutesVars,
    routesReady
  }
}
