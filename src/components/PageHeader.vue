<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue'
import { useAppStore } from '../stores/app'
import Menubar from 'primevue/menubar'
import Menu from 'primevue/menu'
import Badge from 'primevue/badge'
import logoUrl from '../assets/projects/dex-v2-color.svg'
import { isSelfPair, setPairIfChanged } from '@/scripts/state/setPairIfChanged'
import { routeWritesSettled } from '@/scripts/state/routeQueryWriter'
import { AssetsService } from '../service/AssetsService'
import type { MenuItem } from 'primevue/menuitem'
import {
  isNavigationFailure,
  NavigationFailureType,
  useRoute,
  useRouter,
  type LocationQuery
} from 'vue-router'
import { useAVMAuthentication } from 'algorand-authentication-component-vue'
import { useToast } from 'primevue/usetoast'
import { useI18n } from 'vue-i18n'
import { getSupportedLocales, setLocale, getCurrentLocale, type SupportedLocale } from '@/i18n'
import { useTheme } from '@/composables/useTheme'
import { useLocalizedRoute } from '@/composables/useLocalizedRoute'
const { isDark, toggleTheme } = useTheme()
const router = useRouter()
const route = useRoute()
// A network switch keeps the page settings in the query (?tick=, &lpFee=, ...) but not a
// price range: low/high are the previous pair's, of the previous chain.
const withoutRange = (query: LocationQuery): LocationQuery => {
  const { low: _low, high: _high, ...rest } = query
  return rest
}
const store = useAppStore()
const { authStore, logout } = useAVMAuthentication()

// logout() is async: it disconnects the wallet that was used to sign in.
async function onLogout() {
  // Clear the wall first: the wallet disconnect inside logout() can be slow, or never settle.
  store.state.forceAuth = false
  try {
    await logout()
  } catch (error) {
    console.error('Logout failed', error)
  }
}
const { t, locale } = useI18n()
const toast = useToast()
const supportedLocales = getSupportedLocales()
const selectedLocale = ref<SupportedLocale>(getCurrentLocale())
const { switchLangPath, helpIndexPath } = useLocalizedRoute()

const exposeAuthStoreForTests = () => {
  if (typeof window !== 'undefined') {
    window.__authStore = authStore
  }
}

exposeAuthStoreForTests()

onMounted(() => {
  setAssetFromRoute()
  setCurrencyFromRoute()
})

watch(
  () => authStore.isAuthenticated,
  () => {
    exposeAuthStoreForTests()
    setAssetFromRoute()
    setCurrencyFromRoute()
    makeMenu()
  }
)
// The pair AND its codes written ONCE from both route codes (anti-freeze rules 2 and 8:
// through setPairIfChanged, never an in-place swap; never a mixed new-asset/old-currency
// pair, and never codes that disagree with the pair). A side not registered yet is left to
// useRouteParams, which registers it and writes the pair then.
const syncPairFromRoute = () => {
  // A route of another network than the active one: its pair is applied by useRouteParams
  // AFTER it switched the network (setChain) - written now, the store would hold another
  // chain's pair, which every pair watcher would load with this network's clients.
  if (route.params.network && route.params.network !== store.state.env) return
  const network = (route.params.network as string) || store.state.env
  const asset = AssetsService.getAsset(route.params.assetCode as string, network)
  const currency = AssetsService.getAsset(route.params.currencyCode as string, network)
  // An alias and the code it names (USDC/USD) are one asset: no pair, no codes.
  if (!asset || !currency || isSelfPair(asset, currency)) return
  store.state.assetCode = asset.code
  store.state.assetName = asset.name
  store.state.currencyCode = currency.code
  store.state.currencyName = currency.name
  if (currency.symbol) store.state.currencySymbol = currency.symbol
  setPairIfChanged(store.state, { ...store.state.pair, asset, currency })
}
const setAssetFromRoute = () => {
  console.log('setAssetFromRoute', route.params.assetCode)
  if (route.params.assetCode) syncPairFromRoute()
  console.log('store.state.pair', store.state.pair)
  makeMenu()
}
watch(
  () => route?.params?.assetCode,
  () => {
    setAssetFromRoute()
  }
)
const setCurrencyFromRoute = () => {
  if (route.params.currencyCode) syncPairFromRoute()
  makeMenu()
}
watch(
  () => route?.params?.currencyCode,
  () => {
    setCurrencyFromRoute()
  }
)

const items = ref<MenuItem[]>([])
const settingsMenuItems = ref<MenuItem[]>([])
const settingsMenuRef = ref()

const changeLocale = async (code: SupportedLocale) => {
  if (code === selectedLocale.value) {
    return
  }

  // Compute the localized equivalent URL first (before setLocale updates activeLang).
  const targetPath = switchLangPath(code)
  await setLocale(code)
  selectedLocale.value = code
  makeMenu()
  await router.push(targetPath)
}

const makeMenu = () => {
  const menuItems: MenuItem[] = []
  // Top-level items directly in menubar (Explore, Trader, LP Dashboard)
  menuItems.push(
    {
      label: t('layout.header.menu.explore'),
      icon: 'pi pi-list',
      route: '/explore-assets'
    },
    {
      label: t('layout.header.menu.trader'),
      icon: 'pi pi-chart-line',
      route: '/trader'
    },
    {
      label: t('layout.header.menu.liquidity'),
      icon: 'pi pi-chart-bar',
      route: '/liquidity-provider'
    }
  )

  // Build settings popup menu items (environment + language + link to configuration)
  settingsMenuItems.value = [
    {
      label: t('layout.header.menu.dex'),
      icon: 'pi pi-home',
      tooltip: t('tooltips.header.dex'),
      items: [
        {
          label: t('layout.header.menu.trading'),
          icon: 'pi pi-dollar',
          command: () => router.push('/trade')
        },
        {
          label: t('layout.header.menu.manageLiquidity'),
          icon: 'pi pi-flag',
          command: async () => {
            if (
              route.name === 'home' ||
              route.name === 'trade' ||
              route.name === 'tradeWithAssets'
            ) {
              router.push({
                name: 'liquidity-with-assets',
                params: {
                  network: store.state.env,
                  assetCode: store.state.assetCode,
                  currencyCode: store.state.currencyCode
                }
              })
            } else {
              router.push(
                `/liquidity/${store.state.env}/${store.state.assetCode}/${store.state.currencyCode}`
              )
            }
          }
        },
        {
          label: t('layout.header.menu.about'),
          icon: 'pi pi-question',
          command: () => router.push('/about')
        },
        {
          label: t('layout.header.menu.documentation'),
          icon: 'pi pi-book',
          url: 'https://docs.dex.biatec.io/',
          target: '_blank'
        }
      ]
    },
    {
      label: t('layout.header.menu.environment', { environment: store.state.envName }),
      icon: 'pi pi-server',
      tooltip: t('tooltips.header.environment'),
      items: [
        ...(
          [
            { label: t('layout.header.menu.algorand'), chain: 'mainnet-v1.0' },
            { label: t('layout.header.menu.voi'), chain: 'voimain-v1.0' },
            { label: t('layout.header.menu.testnet'), chain: 'testnet-v1.0' },
            { label: t('layout.header.menu.localnet'), chain: 'dockernet-v1' }
          ] as const
        ).map(({ label, chain }) => {
          const isActive = store.state.env === chain
          return {
            label,
            // Active chain gets a checkmark + bold label so users always see
            // which network they are on when opening the menu.
            icon: isActive ? 'pi pi-check' : 'pi pi-cog',
            class: isActive ? 'active-network-item' : undefined,
            command: async () => {
              const switched = store.state.env !== chain
              const previousEnv = store.state.env
              // The node in use before the switch: a refused switch goes back to it, not to
              // the previous network's default node (a custom algod from Settings stays).
              const previousNode = {
                host: store.state.algodHost,
                port: store.state.algodPort,
                token: store.state.algodToken
              }
              if (switched) {
                store.setChain(chain)
              }
              // The codes setChain picked for the new network (the old network's codes name
              // other or no assets there), read before the old page's watchers run.
              const env = store.state.env
              const assetCode = store.state.assetCode
              const currencyCode = store.state.currencyCode
              if (switched) {
                // Let the watchers setChain triggers flush first: a route-query write among
                // them (the liquidity page's LP fee) navigates on the OLD page, and a later
                // navigation cancels an earlier one - it cancelled this switch, and the
                // route watcher then switched the app back to the old network.
                await nextTick()
              }
              if (route.name && route.params) {
                // The network already active and the page of it: the page stays exactly as it is
                // (the store codes can lag behind the route while useRouteParams still
                // resolves an asa<id> code, so writing them back would jump to the previous
                // pair). A page of ANOTHER network (a refused / cancelled navigation, history)
                // is put back on the active one - the pages skip a route of another network.
                if (!switched && (!route.params.network || route.params.network === env)) return
                // A pool page names an app of the previous chain: go to the new network's pair
                // page of the same kind instead (the pool id is another app, or none, there) -
                // the trading screen from a pool swap, the liquidity page otherwise.
                // The page settings in the query (?tick=, &lpFee=, ...) travel along - read once
                // the query writer's pending writes landed, or this replace would cancel one
                // and carry the older query. A price range (low/high) does not: it is the
                // previous pair's, of the previous chain.
                await routeWritesSettled()
                const query = withoutRange(route.query)
                const target = route.params.ammAppId
                  ? {
                      name:
                        route.name === 'pool-swap' ? 'tradeWithAssets' : 'liquidity-with-assets',
                      params: { lang: route.params.lang, network: env, assetCode, currencyCode },
                      query
                    }
                  : {
                      name: route.name as string,
                      params: {
                        ...route.params,
                        network: env,
                        ...(route.params.assetCode ? { assetCode } : {}),
                        ...(route.params.currencyCode ? { currencyCode } : {})
                      },
                      query
                    }
                // A later navigation of the old page (a query write landing after the wait
                // above) cancels this one: one more try once it landed.
                let failure = await router.replace(target)
                if (isNavigationFailure(failure, NavigationFailureType.cancelled)) {
                  await routeWritesSettled()
                  if (route.params.network !== store.state.env) {
                    failure = await router.replace({ ...target, query: withoutRange(route.query) })
                  }
                }
                // Still on the old network's page (a guard refused the new one, or it was
                // cancelled again): the app follows the page that stays - otherwise the
                // store's network and the route's disagree for good, and the pages that skip a
                // route of another network never load again.
                const routeNetwork = route.params.network as string | undefined
                if (failure && routeNetwork && routeNetwork !== store.state.env) {
                  // The node goes back only to the network it belonged to (a switch made here,
                  // refused): any other network - a drifted route's - gets its own defaults,
                  // never another chain's algod.
                  store.setChain(
                    routeNetwork as Parameters<typeof store.setChain>[0],
                    switched && routeNetwork === previousEnv ? previousNode : undefined
                  )
                }
              } else {
                // By name: every route starts with /:lang, so a bare /<network>/<a>/<c> path
                // matched no page.
                router.push({
                  name: 'tradeWithAssets',
                  params: { lang: getCurrentLocale(), network: env, assetCode, currencyCode }
                })
              }
            }
          }
        }),
        {
          label: t('layout.header.menu.configuration'),
          icon: 'pi pi-sliders-h',
          command: () => {
            router.push('/settings')
          }
        }
      ]
    },
    {
      label: t('layout.header.menu.language'),
      icon: 'pi pi-globe',
      tooltip: t('tooltips.header.language'),
      items: supportedLocales.map((code) => ({
        label: t(`common.languages.${code}` as const),
        icon: selectedLocale.value === code ? 'pi pi-check' : undefined,
        command: async () => {
          await changeLocale(code)
        }
      }))
    }
  ]

  items.value = menuItems
  console.log('menuItems', menuItems)
}
// Legacy menu builder kept for the multi-network menu revival — underscore keeps lint quiet.
const _makeCurrencies = (): MenuItem[] => {
  const ret: MenuItem[] = []
  const currencies = AssetsService.getCurrencies() ?? []

  for (const currency of currencies) {
    if (!currency) continue
    if (currency.network != store.state.env) continue

    if (currency.code == store.state.assetCode) {
      ret.push({
        label: currency.name,
        command: async () => {
          // For routes with assetCode and currencyCode parameters
          if (
            route.name &&
            route.params &&
            (route.name === 'tradeWithAssets' || route.name === 'liquidity-with-assets')
          ) {
            router.replace({
              name: route.name as string,
              params: {
                ...route.params,
                assetCode: store.state.currencyCode,
                currencyCode: currency.code
              }
            })
          } else if (route.name === 'home') {
            // Navigate to tradeWithAssets when switching from home route
            router.push({
              name: 'tradeWithAssets',
              params: {
                network: store.state.env,
                assetCode: store.state.currencyCode,
                currencyCode: currency.code
              }
            })
          } else if (route.name === 'liquidity') {
            // Navigate to liquidity-with-assets when switching from liquidity route
            router.push({
              name: 'liquidity-with-assets',
              params: {
                network: store.state.env,
                assetCode: store.state.currencyCode,
                currencyCode: currency.code
              }
            })
          } else {
            // Fallback for other routes
            router.push(`/${store.state.env}/${store.state.currencyCode}/${currency.code}`)
          }
        }
      })
    } else {
      ret.push({
        label: currency.name,
        command: async () => {
          // For routes with assetCode and currencyCode parameters
          if (
            route.name &&
            route.params &&
            (route.name === 'tradeWithAssets' || route.name === 'liquidity-with-assets')
          ) {
            router.replace({
              name: route.name as string,
              params: {
                ...route.params,
                currencyCode: currency.code
              }
            })
          } else if (route.name === 'home') {
            // Navigate to tradeWithAssets when switching from home route
            router.push({
              name: 'tradeWithAssets',
              params: {
                network: store.state.env,
                assetCode: store.state.assetCode,
                currencyCode: currency.code
              }
            })
          } else if (route.name === 'liquidity') {
            // Navigate to liquidity-with-assets when switching from liquidity route
            router.push({
              name: 'liquidity-with-assets',
              params: {
                network: store.state.env,
                assetCode: store.state.assetCode,
                currencyCode: currency.code
              }
            })
          } else {
            // Fallback for other routes
            router.push(`/${store.state.env}/${store.state.assetCode}/${currency.code}`)
          }
        }
      })
    }
  }
  return ret
}
// Legacy menu builder kept for the multi-network menu revival — underscore keeps lint quiet.
const _makeAssets = (): MenuItem[] => {
  const ret: MenuItem[] = []
  const assets = AssetsService.getAssets() ?? []

  for (const asset of assets) {
    if (!asset) continue
    if (asset.code == store.state.currencyCode) continue
    if (asset.network != store.state.env) continue

    ret.push({
      label: asset.name,
      command: async () => {
        if (route.name && route.params && route.params.assetCode) {
          router.push({
            params: {
              ...route.params,
              assetCode: asset.code
            }
          })
        } else {
          router.push(`/${store.state.env}/${asset.code}/${store.state.currencyCode}`)
        }
      }
    })
  }
  return ret
}

// Legacy menu builder kept for the theme menu revival — underscore keeps lint quiet.
const _makeThemes = () => {
  const allowed = [
    { name: 'Lara Dark Teal', file: 'lara-dark-teal', icon: 'pi pi-moon' },
    { name: 'Lara Light Teal', file: 'lara-light-teal', icon: 'pi pi-sun' },

    { name: 'Aura Dark Teal', file: 'aura-dark-teal', icon: 'pi pi-moon' },
    { name: 'Aura Light Teal', file: 'aura-light-teal', icon: 'pi pi-sun' },

    { name: 'Saga Blue', file: 'saga-blue', icon: 'pi pi-sun' },
    { name: 'Rhea Light', file: 'rhea', icon: 'pi pi-sun' },
    { name: 'Arya Purple', file: 'arya-purple', icon: 'pi pi-moon' },
    { name: 'Nova Alt', file: 'nova-alt', icon: 'pi pi-sun' },

    { name: 'Soho Dark', file: 'soho-dark', icon: 'pi pi-moon' },
    { name: 'Soho Light', file: 'soho-light', icon: 'pi pi-sun' },

    {
      name: 'Bootstrap Dark Purple',
      file: 'bootstrap4-dark-purple',
      icon: 'pi pi-moon'
    },
    {
      name: 'Bootstrap Light Purple',
      file: 'bootstrap4-light-purple',
      icon: 'pi pi-sun'
    }
  ]

  const ret = []
  for (const item of allowed) {
    ret.push({
      label: item.name,
      icon: item.icon,
      command: async () => {
        store.state.theme = item.file
        localStorage.setItem('lastTheme', item.file)
      }
    })
  }
  return ret
}

const copyAddressToClipboard = () => {
  if (authStore.account) {
    navigator.clipboard.writeText(authStore.account)
    toast.add({
      severity: 'success',
      detail: t('layout.header.menu.addressCopied', { address: authStore.account }),
      life: 5000
    })
  }
}

watch(
  () => [
    store.state.assetCode,
    store.state.assetName,
    store.state.currencyCode,
    store.state.currencyName,
    store.state.env,
    store.state.envName
  ],
  () => {
    makeMenu()
  },
  { immediate: true }
)

watch(locale, (newLocale) => {
  selectedLocale.value = (newLocale ?? getCurrentLocale()) as SupportedLocale
  makeMenu()
})
</script>

<template>
  <div class="card m-2 mb-0">
    <Menubar :model="items" class="app-menubar mb-2">
      <template #start>
        <RouterLink to="/" class="flex items-center">
          <img class="app-logo max-sm:hidden" :src="logoUrl" alt="Biatec DEX" />
          <span class="app-emblem sm:hidden" role="img" aria-label="Biatec DEX"></span>
        </RouterLink>
      </template>
      <template #end>
        <div class="flex items-center gap-1.5">
          <!-- Authenticated account badge or login button -->
          <template v-if="authStore.isAuthenticated">
            <span
              class="account-chip text-sm cursor-pointer flex items-center gap-1.5 transition-colors"
              @click="copyAddressToClipboard"
              v-tooltip.top="t('tooltips.wallet.address')"
            >
              <i class="pi pi-wallet text-xs"></i>
              {{ authStore.account.substring(0, 4) }}…{{
                authStore.account.substring(authStore.account.length - 4)
              }}
            </span>
            <Button
              :label="t('layout.header.actions.logout')"
              icon="pi pi-sign-out"
              size="small"
              severity="secondary"
              @click="onLogout"
              v-tooltip.top="t('tooltips.wallet.disconnect')"
            />
          </template>
          <template v-else>
            <Button
              :label="t('layout.header.actions.login')"
              icon="pi pi-user"
              size="small"
              @click="
                () => {
                  // Raise the sign-in wall on the page the user is on (like every other
                  // Authenticate button) - navigating elsewhere first lost their page.
                  store.state.forceAuth = true
                }
              "
              class="ml-2"
              v-tooltip.top="t('tooltips.wallet.connect')"
            />
          </template>
          <!-- Light / dark theme toggle -->
          <Button
            type="button"
            :icon="isDark ? 'pi pi-sun' : 'pi pi-moon'"
            class="p-button-rounded p-button-text"
            data-cy="theme-toggle"
            @click="toggleTheme"
            v-tooltip.top="
              isDark ? t('tooltips.header.themeLight') : t('tooltips.header.themeDark')
            "
            :aria-label="isDark ? t('tooltips.header.themeLight') : t('tooltips.header.themeDark')"
          />
          <!-- Help button always visible -->
          <Button
            type="button"
            icon="pi pi-question-circle"
            class="p-button-rounded p-button-text"
            data-cy="help-button"
            @click="() => router.push(helpIndexPath())"
            v-tooltip.top="t('tooltips.header.help')"
            :aria-label="t('tooltips.header.help')"
          />
          <!-- Settings cog button always visible -->
          <Menu ref="settingsMenuRef" :model="settingsMenuItems" popup />
          <Button
            type="button"
            icon="pi pi-cog"
            class="p-button-rounded p-button-text"
            data-cy="settings-button"
            @click="(event) => settingsMenuRef?.toggle(event)"
            v-tooltip.top="t('tooltips.header.settings')"
          />
        </div>
      </template>
      <template #item="{ item, props, hasSubmenu, root }">
        <RouterLink
          v-if="item.route"
          :to="item.route"
          class="flex items-center p-menuitem-link p-2"
          v-tooltip.top="item.tooltip"
        >
          <span :class="item.icon" />
          <span class="ml-2">{{ item.label }}</span>
          <Badge
            v-if="item.badge"
            :class="{ 'ml-auto': !root, 'ml-2': root }"
            :value="item.badge"
          />
          <span
            v-if="item.shortcut"
            class="ml-auto border border-gray-200 dark:border-surface-600 rounded bg-gray-100 dark:bg-surface-700 text-xs p-2"
            >{{ item.shortcut }}</span
          >
          <i
            v-if="hasSubmenu"
            :class="[
              'pi pi-angle-down',
              { 'pi-angle-down ml-2': root, 'pi-angle-right ml-auto': !root }
            ]"
          ></i>
        </RouterLink>

        <a
          v-else-if="item.url"
          :href="item.url"
          v-ripple
          class="flex items-center"
          v-bind="props.action"
          target="_blank"
          v-tooltip.top="item.tooltip"
        >
          <span :class="item.icon" />
          <span class="ml-2">{{ item.label }}</span>
          <Badge
            v-if="item.badge"
            :class="{ 'ml-auto': !root, 'ml-2': root }"
            :value="item.badge"
          />
          <span
            v-if="item.shortcut"
            class="ml-auto border border-gray-200 dark:border-surface-600 rounded bg-gray-100 dark:bg-surface-700 text-xs p-2"
            >{{ item.shortcut }}</span
          >
          <i
            v-if="hasSubmenu"
            :class="[
              'pi pi-angle-down',
              { 'pi-angle-down ml-2': root, 'pi-angle-right ml-auto': !root }
            ]"
          ></i>
        </a>
        <a
          v-else
          v-ripple
          class="flex items-center p-2"
          v-bind="props.action"
          v-tooltip.top="item.tooltip"
        >
          <span :class="item.icon" />
          <span class="ml-2">{{ item.label }}</span>
          <Badge
            v-if="item.badge"
            :class="{ 'ml-auto': !root, 'ml-2': root }"
            :value="item.badge"
          />
          <span
            v-if="item.shortcut"
            class="ml-auto border border-gray-200 dark:border-surface-600 rounded bg-gray-100 dark:bg-surface-700 text-xs p-2"
            >{{ item.shortcut }}</span
          >
          <i
            v-if="hasSubmenu"
            :class="[
              'pi pi-angle-down',
              { 'pi-angle-down ml-2': root, 'pi-angle-right ml-auto': !root }
            ]"
          ></i>
        </a>
      </template>
    </Menubar>
  </div>
</template>
<style>
.p-submenu-list {
  min-width: 300px;
}

/* Currently selected network in the settings menu: bold + primary tint to pair
   with its pi-check icon (popup Menu renders in body, so this stays global). */
.active-network-item .p-menu-item-label,
.active-network-item .p-menuitem-text {
  font-weight: 700;
}
.active-network-item .pi-check {
  color: var(--p-primary-color, #14b8a6);
}

/* Frosted, theme-aware menubar (replaces the old light-only bg-white/50) */
.app-menubar.p-menubar {
  background: var(--surface-card);
  border: 1px solid var(--surface-border);
  box-shadow: var(--shadow-sm);
  backdrop-filter: blur(var(--blur));
  -webkit-backdrop-filter: blur(var(--blur));
}

/* Wallet address chip */
.account-chip {
  padding: 0.3rem 0.7rem;
  border-radius: 999px;
  border: 1px solid var(--surface-border);
  background: var(--surface-inset);
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}
.account-chip:hover {
  color: var(--brand);
  border-color: var(--brand);
}

/* Brand rules: the badge is never narrower than 120px and keeps 10% of its height clear around it.
   Phones have no room for that, so they get the rider emblem instead. */
.app-logo {
  aspect-ratio: 499.3 / 180;
  height: 48px;
  width: auto;
  max-width: none;
  margin: 5px;
}
.app-emblem {
  aspect-ratio: 187 / 135.1;
  height: 36px;
  margin: 5px;
  background: var(--logo-color);
  -webkit-mask: url('../assets/projects/biatec-emblem.svg') center / contain no-repeat;
  mask: url('../assets/projects/biatec-emblem.svg') center / contain no-repeat;
}
</style>
