import { definePreset } from '@primeuix/themes'
import Aura from '@primeuix/themes/aura'

/**
 * Biatec DEX palette, https://www.biatec.io/branding. 50, 200, 300, 500, 700 and 950 are the official
 * colors (emblem top, Tint, emblem bottom, End, Mid, Start); the other steps are mixes of their
 * neighbours, because PrimeVue needs a full ramp.
 */
export const dexPrimary = {
  50: '#faf7ff',
  100: '#eae0ff',
  200: '#d9c8ff',
  300: '#cdb5ff',
  400: '#ac81fa',
  500: '#8b4df5',
  600: '#6b36cf',
  700: '#4a1fa8',
  800: '#3c188a',
  900: '#2d116b',
  950: '#1f0a4d'
} as const

/** Neutrals with a trace of the brand violet. app.css maps Tailwind's gray / slate to the same tokens. */
export const dexSurface = {
  0: '#ffffff',
  50: '#f8f6fc',
  100: '#f0edf7',
  200: '#e2ddee',
  300: '#cbc4dc',
  400: '#a49bba',
  500: '#675e83',
  600: '#4f4669',
  700: '#3a3152',
  800: '#28203c',
  900: '#1a142a',
  950: '#110c1e'
} as const

/** Mid carries the primary color on light backgrounds, Tint on dark ones (brand rules). */
const BiatecDex = definePreset(Aura, {
  semantic: {
    primary: {
      ...dexPrimary,
      color: 'light-dark({primary.700}, {primary.200})',
      contrastColor: 'light-dark(#ffffff, {primary.950})',
      hoverColor: 'light-dark({primary.800}, {primary.100})',
      activeColor: 'light-dark({primary.900}, {primary.50})'
    },
    surface: dexSurface
  },
  components: {
    inputgroup: {
      addon: { color: 'light-dark({surface.500}, {surface.400})' }
    },
    button: {
      // Buy / sell: white labels need darker steps than Aura's 500 on light backgrounds.
      root: {
        success: {
          background: 'light-dark({green.700}, {green.400})',
          hoverBackground: 'light-dark({green.800}, {green.300})',
          activeBackground: 'light-dark({green.900}, {green.200})',
          borderColor: 'light-dark({green.700}, {green.400})',
          hoverBorderColor: 'light-dark({green.800}, {green.300})',
          activeBorderColor: 'light-dark({green.900}, {green.200})'
        },
        danger: {
          background: 'light-dark({red.600}, {red.400})',
          hoverBackground: 'light-dark({red.700}, {red.300})',
          activeBackground: 'light-dark({red.800}, {red.200})',
          borderColor: 'light-dark({red.600}, {red.400})',
          hoverBorderColor: 'light-dark({red.700}, {red.300})',
          activeBorderColor: 'light-dark({red.800}, {red.200})'
        }
      },
      outlined: {
        // The outline marks the selected tick width / LP fee; Aura's is barely visible in this palette.
        primary: { borderColor: '{primary.500}' },
        // Small bid / offer prices in the market depth: Aura's 500 steps are too pale on white.
        success: { color: 'light-dark({green.700}, {green.400})' },
        danger: { color: 'light-dark({red.700}, {red.400})' }
      }
    }
  }
})

export default BiatecDex
